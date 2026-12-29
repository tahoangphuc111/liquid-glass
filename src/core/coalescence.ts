import { evaluateDerjaguinEffectiveRadius } from "./optics.js";

export interface CoalescencePeer {
    readonly relCenterX: number;
    readonly relCenterY: number;
    readonly halfWidth: number;
    readonly halfHeight: number;
    readonly radius: number;
    readonly mergeRadius: number;
    readonly wavePhase: number;
    readonly priorityWinsTie: boolean;
}

export interface CoalescenceSnapshot {
    readonly peers: readonly CoalescencePeer[];
    readonly interferenceIntensity: number;
    readonly requiredBleedPx: number;
}

export interface CoalescenceParticipant {
    readonly element: HTMLElement;
    readonly notifyPeerUpdate: () => void;
    readonly readBounds: () => {
        left: number;
        top: number;
        width: number;
        height: number;
        radius: number;
        bezel: number;
    } | null;
}

const MAX_PEERS_PER_ELEMENT = 4;
const DEFAULT_INTERACTION_RANGE_PX = 42;
const MAX_CANVAS_BLEED_PX = 24;
const GRID_MIN_PARTICIPANTS = 16;
const GRID_CELL_SIZE = 128;
const INV_GRID_CELL_SIZE = 1 / GRID_CELL_SIZE;
const COARSE_GRID_CELL_SIZE = 1024;
const INV_COARSE_GRID_CELL_SIZE = 1 / COARSE_GRID_CELL_SIZE;
const MAX_GRID_CELLS = 16;
const EMPTY_PEERS: readonly CoalescencePeer[] = Object.freeze([]);
export const EMPTY_COALESCENCE_SNAPSHOT: CoalescenceSnapshot = Object.freeze({
    peers: EMPTY_PEERS,
    interferenceIntensity: 0,
    requiredBleedPx: 0,
});

function containsSurface(ancestor: HTMLElement, element: HTMLElement): boolean {
    if (ancestor.childElementCount !== 0 && ancestor.contains(element)) return true;
    // Node.contains stops at shadow boundaries, including for closed roots.
    let root = element.getRootNode();
    while (root.nodeType === 11 && "host" in root) {
        const host = (root as ShadowRoot).host;
        if (ancestor === host || ancestor.contains(host)) return true;
        root = host.getRootNode();
    }
    return false;
}

function cannotCoalesce(firstElement: HTMLElement, secondElement: HTMLElement): boolean {
    const firstParent = firstElement.parentNode;
    if (firstParent !== null && firstParent !== undefined && firstParent === secondElement.parentNode) {
        return false;
    }
    if (firstElement.ownerDocument !== secondElement.ownerDocument) return true;
    return containsSurface(firstElement, secondElement) || containsSurface(secondElement, firstElement);
}

// Wrappers and shadow hosts can move without changing the direct parent or
// rectangle. Remember the path even if a glass ancestor registers later.
function syncAncestry(node: InternalNodeState): boolean {
    const element = node.participant.element;
    const ancestors = node.ancestors;
    let changed = node.ownerDocument !== element.ownerDocument;
    node.ownerDocument = element.ownerDocument;
    let count = 0;
    let parent = element.parentNode;
    while (parent) {
        if (ancestors[count] !== parent) {
            ancestors[count] = parent;
            changed = true;
        }
        count++;
        parent = parent.nodeType === 11 && "host" in parent ? (parent as ShadowRoot).host : parent.parentNode;
    }
    if (ancestors.length !== count) {
        ancestors.length = count;
        changed = true;
    }
    return changed;
}

function exceedsAxialRange(
    leftA: number,
    topA: number,
    widthA: number,
    heightA: number,
    leftB: number,
    topB: number,
    widthB: number,
    heightB: number,
    maxRange: number,
): boolean {
    return (
        leftB > leftA + widthA + maxRange ||
        leftA > leftB + widthB + maxRange ||
        topB > topA + heightA + maxRange ||
        topA > topB + heightB + maxRange
    );
}

function markNodeBoundsProbed(node: InternalNodeState): void {
    if (node.boundsState === "probed") return;
    if (node.boundsState === "unread") unprobedNodeCount--;
    node.boundsState = "probed";
}

function ensureNodeBounds(node: InternalNodeState): boolean {
    if (node.width >= 2 && node.height >= 2) return true;
    if (node.boundsState !== "unread") return false;
    node.boundsState = "reading";
    unprobedNodeCount--;
    let bounds;
    try {
        bounds = node.participant.readBounds();
    } catch (error) {
        // Keep the failed probe retryable without resurrecting a retired participant.
        if (node.boundsState === "reading" && participantNodes.get(node.participant.element) === node) {
            node.boundsState = "unread";
            unprobedNodeCount++;
            spatialGrid?.update(node);
        }
        throw error;
    }
    if (participantNodes.get(node.participant.element) !== node) return false;
    // A synchronous sync or clear supersedes this read, even for collapsed bounds.
    if (node.boundsState !== "reading") return node.width >= 2 && node.height >= 2;
    node.boundsState = "probed";
    if (!bounds) return false;
    syncAncestry(node);
    node.left = bounds.left;
    node.top = bounds.top;
    node.width = bounds.width;
    node.height = bounds.height;
    node.radius = bounds.radius;
    node.bezel = bounds.bezel;
    node.notifiedLeft = bounds.left;
    node.notifiedTop = bounds.top;
    node.notifiedWidth = bounds.width;
    node.notifiedHeight = bounds.height;
    node.notifiedRadius = bounds.radius;
    if (node.width < 2 || node.height < 2) return false;
    invalidateSilentChange(node, 0, 0, 0, 0);
    spatialGrid?.update(node);
    return true;
}

let nextParticipantOrder = 1;
let currentNotifyEpoch = 0;
let currentQueryEpoch = 0;
let currentGeometryEpoch = 1;
let globalInvalidationEpoch = 1;

// Silent updates cannot walk all neighbors (quadratic for dense frame batches).
// Stamp the old and new coarse cells instead. Hash collisions only cause extra
// cache misses. Large/unsafe spans fall back to a global invalidation.
const cellEpochs = new Float64Array(4096);

function geometryCellEpoch(
    left: number, top: number, right: number, bottom: number, writeEpoch = 0,
): number {
    const x0 = Math.floor(left * INV_COARSE_GRID_CELL_SIZE);
    const y0 = Math.floor(top * INV_COARSE_GRID_CELL_SIZE);
    const x1 = Math.floor(right * INV_COARSE_GRID_CELL_SIZE);
    const y1 = Math.floor(bottom * INV_COARSE_GRID_CELL_SIZE);
    if (x1 < x0 || y1 < y0 || !fitsGridCoords(x0, y0, x1, y1, MAX_GRID_CELLS)) {
        if (writeEpoch) globalInvalidationEpoch = writeEpoch;
        return currentGeometryEpoch;
    }
    let newest = 0;
    for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
            const index = (x ^ Math.imul(y, 0x9e3779b1)) & (cellEpochs.length - 1);
            if (writeEpoch) cellEpochs[index] = writeEpoch;
            else newest = Math.max(newest, cellEpochs[index]!);
        }
    }
    return newest;
}

function invalidateSilentChange(
    node: InternalNodeState, oldLeft: number, oldTop: number, oldWidth: number, oldHeight: number,
): void {
    const epoch = ++currentGeometryEpoch;
    if (!spatialGrid) {
        globalInvalidationEpoch = epoch;
        return;
    }
    if (oldWidth >= 2 && oldHeight >= 2) {
        geometryCellEpoch(oldLeft, oldTop, oldLeft + oldWidth, oldTop + oldHeight, epoch);
    }
    if (node.width >= 2 && node.height >= 2) {
        geometryCellEpoch(node.left, node.top, node.left + node.width, node.top + node.height, epoch);
    }
}

function geometryIsCurrent(node: InternalNodeState): boolean {
    if (node.lastSnapshotEpoch === currentGeometryEpoch) return true;
    if (node.lastSnapshotEpoch < globalInvalidationEpoch) return false;
    const range = DEFAULT_INTERACTION_RANGE_PX;
    const newest = geometryCellEpoch(
        node.left - range, node.top - range,
        node.left + node.width + range, node.top + node.height + range,
    );
    if (newest > node.lastSnapshotEpoch) return false;
    node.lastSnapshotEpoch = currentGeometryEpoch;
    return true;
}

let unprobedNodeCount = 0;

interface MutableCoalescencePeer {
    relCenterX: number;
    relCenterY: number;
    halfWidth: number;
    halfHeight: number;
    radius: number;
    mergeRadius: number;
    wavePhase: number;
    priorityWinsTie: boolean;
}

interface MutableCoalescenceSnapshot {
    peers: readonly CoalescencePeer[];
    interferenceIntensity: number;
    requiredBleedPx: number;
}

interface InternalNodeState {
    readonly order: number;
    readonly participant: CoalescenceParticipant;
    ownerDocument: Document;
    readonly ancestors: Node[];
    left: number;
    top: number;
    width: number;
    height: number;
    radius: number;
    bezel: number;
    notifiedLeft: number;
    notifiedTop: number;
    notifiedWidth: number;
    notifiedHeight: number;
    notifiedRadius: number;
    notificationPending: boolean;
    boundsState: "unread" | "reading" | "probed";
    gridLevel: 0 | 1 | 2;
    gridFirstX: number;
    gridFirstY: number;
    gridLastX: number;
    gridLastY: number;
    selectedPeers: InternalNodeState[] | null;
    dependents: Set<InternalNodeState> | null;
    lastNotifyEpoch: number;
    lastQueryEpoch: number;
    lastSnapshotEpoch: number;
    lastSnapshotWaveEpoch: number;
    waveEpoch: number;
    wavePhase: number;
    lastWaveClockMs: number;
    bufferSlot: 0 | 1;
    peerBuffers: [MutableCoalescencePeer[] | null, MutableCoalescencePeer[] | null];
    snapshotBuffers: [MutableCoalescenceSnapshot | null, MutableCoalescenceSnapshot | null];
    snapshotDirty: boolean;
    lastSnapshot: CoalescenceSnapshot | null;
}

const participantNodes = new Map<HTMLElement, InternalNodeState>();

function fitsGridCoords(
    firstX: number,
    firstY: number,
    lastX: number,
    lastY: number,
    limit: number,
): boolean {
    return (
        Number.isSafeInteger(firstX) &&
        Number.isSafeInteger(firstY) &&
        Number.isSafeInteger(lastX) &&
        Number.isSafeInteger(lastY) &&
        (lastX - firstX + 1) * (lastY - firstY + 1) <= limit
    );
}

// A number certifies that Set iteration follows registration order and bounds
// the last order from above. A re-entry can break that order. For unordered
// cells cache only the earliest registrations, leaving notification order alone.
const DENSE_CELL_SIZE = 16;
const PREFIX_LENGTH = MAX_PEERS_PER_ELEMENT + 1; // The query itself may be in the prefix.
const cellPrefixes = new WeakMap<Set<InternalNodeState>, number | InternalNodeState[]>();

function updateCellPrefix(cell: Set<InternalNodeState>, node: InternalNodeState, adding: boolean): void {
    const prefix = cellPrefixes.get(cell);
    if (typeof prefix === "number") {
        // Removal preserves order, including when the last node leaves.
        if (!adding) return;
        if (node.order > prefix) cellPrefixes.set(cell, node.order);
        else cellPrefixes.delete(cell);
    } else if (prefix && node.order <= prefix[PREFIX_LENGTH - 1]!.order) {
        cellPrefixes.delete(cell);
    }
}

function earliestRegistrations(cell: Set<InternalNodeState>): InternalNodeState[] {
    const prefix: InternalNodeState[] = [];
    for (const node of cell) {
        if (prefix.length === PREFIX_LENGTH && node.order > prefix[PREFIX_LENGTH - 1]!.order) continue;
        let i = prefix.length;
        while (i > 0 && node.order < prefix[i - 1]!.order) i--;
        prefix.splice(i, 0, node);
        if (prefix.length > PREFIX_LENGTH) prefix.pop();
    }
    return prefix;
}

function buildCellPrefix(cell: Set<InternalNodeState>): number | InternalNodeState[] {
    let lastOrder = 0;
    for (const node of cell) {
        if (node.order < lastOrder) return earliestRegistrations(cell);
        lastOrder = node.order;
    }
    return lastOrder;
}

function visitSearchCell(
    cell: Set<InternalNodeState>,
    queryEpoch: number,
    visit: (node: InternalNodeState) => void,
): void {
    lastAstarExpandedCells += 1;
    if (cell.size >= DENSE_CELL_SIZE) {
        let prefix = cellPrefixes.get(cell);
        if (prefix === undefined) {
            prefix = buildCellPrefix(cell);
            cellPrefixes.set(cell, prefix);
        }
        const last = MAX_PEERS_PER_ELEMENT - 1;
        const candidates = typeof prefix === "number" ? cell : prefix;
        for (const node of candidates) {
            if (node.lastQueryEpoch !== queryEpoch) {
                node.lastQueryEpoch = queryEpoch;
                lastAstarEvaluatedNodes += 1;
                visit(node);
            }
            // Four overlaps can come from another cell. Keep looking until
            // all earlier registrations in this cell have had a chance.
            const fourth = scratchSelectedPeers[last];
            if (fourth && scratchSelectedGaps[last] === 0 && fourth.order <= node.order) return;
        }
        if (candidates === cell) return;
    }
    for (const node of cell) {
        if (node.lastQueryEpoch === queryEpoch) continue;
        node.lastQueryEpoch = queryEpoch;
        lastAstarEvaluatedNodes += 1;
        visit(node);
    }
}

class SpatialHashLevel {
    private readonly rows = new Map<number, Map<number, Set<InternalNodeState>>>();

    constructor(
        readonly levelId: 1 | 2,
        readonly cellSize: number,
        readonly maxCells: number,
    ) {}

    insertCoords(
        node: InternalNodeState,
        firstX: number,
        firstY: number,
        lastX: number,
        lastY: number,
    ): void {
        if (
            node.gridLevel === this.levelId &&
            node.gridFirstX === firstX &&
            node.gridFirstY === firstY &&
            node.gridLastX === lastX &&
            node.gridLastY === lastY
        ) {
            return;
        }
        this.remove(node);
        node.gridLevel = this.levelId;
        node.gridFirstX = firstX;
        node.gridFirstY = firstY;
        node.gridLastX = lastX;
        node.gridLastY = lastY;
        for (let y = firstY; y <= lastY; y += 1) {
            let row = this.rows.get(y);
            if (!row) {
                row = new Map();
                this.rows.set(y, row);
            }
            for (let x = firstX; x <= lastX; x += 1) {
                let cell = row.get(x);
                if (!cell) {
                    cell = new Set();
                    row.set(x, cell);
                }
                if (cell.size >= DENSE_CELL_SIZE) updateCellPrefix(cell, node, true);
                cell.add(node);
            }
        }
    }

    remove(node: InternalNodeState): void {
        if (node.gridLevel !== this.levelId) return;
        const { gridFirstX, gridFirstY, gridLastX, gridLastY } = node;
        node.gridLevel = 0;
        for (let y = gridFirstY; y <= gridLastY; y += 1) {
            const row = this.rows.get(y);
            if (!row) continue;
            for (let x = gridFirstX; x <= gridLastX; x += 1) {
                const cell = row.get(x);
                if (!cell) continue;
                if (cell.size === DENSE_CELL_SIZE) cellPrefixes.delete(cell);
                else if (cell.size > DENSE_CELL_SIZE) updateCellPrefix(cell, node, false);
                cell.delete(node);
                if (cell.size === 0) row.delete(x);
            }
            if (row.size === 0) this.rows.delete(y);
        }
    }

    enqueueCellsInBounds(
        firstX: number,
        firstY: number,
        lastX: number,
        lastY: number,
        coreMinX: number,
        coreMinY: number,
        coreMaxX: number,
        coreMaxY: number,
        initialMaxCoreDistSq: number,
        getCutoffCoreDistSq: () => number,
        queryEpoch: number,
        visit: (node: InternalNodeState) => void,
    ): void {
        if (this.rows.size === 0) return;
        const size = this.cellSize;
        const safeRange =
            Number.isSafeInteger(firstX) &&
            Number.isSafeInteger(lastX) &&
            Number.isSafeInteger(firstY) &&
            Number.isSafeInteger(lastY);
        const spanY = safeRange ? lastY - firstY + 1 : Infinity;
        const spanX = safeRange ? lastX - firstX + 1 : Infinity;

        const processCell = (x: number, cell: Set<InternalNodeState>, dySq: number): void => {
            const cellMinX = x * size;
            const cellMaxX = cellMinX + size;
            const dx =
                cellMaxX < coreMinX
                    ? coreMinX - cellMaxX
                    : cellMinX > coreMaxX
                      ? cellMinX - coreMaxX
                      : 0;
            const distSq = dx * dx + dySq;
            if (distSq > initialMaxCoreDistSq) return;
            if (distSq === 0) {
                visitSearchCell(cell, queryEpoch, visit);
                return;
            }
            const liveBoundSq = Math.min(initialMaxCoreDistSq, getCutoffCoreDistSq());
            if (distSq > liveBoundSq) {
                lastAstarPrunedCells += 1;
                return;
            }
            pushAstarCell(cell, distSq);
        };

        const processRow = (y: number, row: Map<number, Set<InternalNodeState>>): void => {
            const cellMinY = y * size;
            const cellMaxY = cellMinY + size;
            const dy =
                cellMaxY < coreMinY
                    ? coreMinY - cellMaxY
                    : cellMinY > coreMaxY
                      ? cellMinY - coreMaxY
                      : 0;
            const dySq = dy * dy;
            if (dySq > initialMaxCoreDistSq) return;
            const rowLiveBoundSq = Math.min(initialMaxCoreDistSq, getCutoffCoreDistSq());
            if (dySq > rowLiveBoundSq) {
                if (row.size > 0 && spanX > 0) {
                    lastAstarPrunedCells += Math.min(row.size, spanX);
                }
                return;
            }
            if (spanX > row.size * 2) {
                for (const [x, cell] of row) {
                    if (x < firstX || x > lastX) continue;
                    processCell(x, cell, dySq);
                }
                return;
            }
            for (let x = firstX; x <= lastX; x += 1) {
                const cell = row.get(x);
                if (!cell) continue;
                processCell(x, cell, dySq);
            }
        };

        if (spanY > this.rows.size * 2) {
            for (const [y, row] of this.rows) {
                if (y < firstY || y > lastY) continue;
                processRow(y, row);
            }
            return;
        }
        const coreRowStart = Math.max(firstY, Math.floor(coreMinY / size));
        const coreRowEnd = Math.min(lastY, Math.floor(coreMaxY / size));
        for (let y = coreRowStart; y <= coreRowEnd; y += 1) {
            const row = this.rows.get(y);
            if (!row) continue;
            const coreColStart = Math.max(firstX, Math.floor(coreMinX / size));
            const coreColEnd = Math.min(lastX, Math.floor(coreMaxX / size));
            if (coreColEnd - coreColStart + 1 <= row.size * 2) {
                for (let x = coreColStart; x <= coreColEnd; x += 1) {
                    const cell = row.get(x);
                    if (cell) processCell(x, cell, 0);
                }
                if (spanX > row.size * 2) {
                    for (const [x, cell] of row) {
                        if (x < firstX || x > lastX || (x >= coreColStart && x <= coreColEnd)) continue;
                        processCell(x, cell, 0);
                    }
                } else {
                    for (let x = firstX; x < coreColStart; x += 1) {
                        const cell = row.get(x);
                        if (cell) processCell(x, cell, 0);
                    }
                    for (let x = coreColEnd + 1; x <= lastX; x += 1) {
                        const cell = row.get(x);
                        if (cell) processCell(x, cell, 0);
                    }
                }
            } else {
                processRow(y, row);
            }
        }
        for (let y = firstY; y < coreRowStart; y += 1) {
            const row = this.rows.get(y);
            if (row) processRow(y, row);
        }
        for (let y = coreRowEnd + 1; y <= lastY; y += 1) {
            const row = this.rows.get(y);
            if (row) processRow(y, row);
        }
    }

    forEachInBounds(
        firstX: number,
        firstY: number,
        lastX: number,
        lastY: number,
        visit: (node: InternalNodeState) => void,
        queryEpoch: number,
        coreMinX = -Infinity,
        coreMinY = -Infinity,
        coreMaxX = Infinity,
        coreMaxY = Infinity,
        maxCoreDistSq = Infinity,
    ): void {
        if (this.rows.size === 0) return;
        const pruneCorners = Number.isFinite(maxCoreDistSq);
        const size = this.cellSize;
        const safeRange =
            Number.isSafeInteger(firstX) &&
            Number.isSafeInteger(lastX) &&
            Number.isSafeInteger(firstY) &&
            Number.isSafeInteger(lastY);
        const spanY = safeRange ? lastY - firstY + 1 : Infinity;
        const spanX = safeRange ? lastX - firstX + 1 : Infinity;

        if (spanY > this.rows.size * 2) {
            for (const [y, row] of this.rows) {
                if (y < firstY || y > lastY) continue;
                let dySq = 0;
                if (pruneCorners) {
                    const cellMinY = y * size;
                    const cellMaxY = cellMinY + size;
                    const dy =
                        cellMaxY < coreMinY
                            ? coreMinY - cellMaxY
                            : cellMinY > coreMaxY
                              ? cellMinY - coreMaxY
                              : 0;
                    dySq = dy * dy;
                    if (dySq > maxCoreDistSq) continue;
                }
                if (spanX > row.size * 2) {
                    for (const [x, cell] of row) {
                        if (x < firstX || x > lastX) continue;
                        if (pruneCorners) {
                            const cellMinX = x * size;
                            const cellMaxX = cellMinX + size;
                            const dx =
                                cellMaxX < coreMinX
                                    ? coreMinX - cellMaxX
                                    : cellMinX > coreMaxX
                                      ? cellMinX - coreMaxX
                                      : 0;
                            if (dx * dx + dySq > maxCoreDistSq) continue;
                        }
                        for (const node of cell) {
                            if (node.lastQueryEpoch === queryEpoch) continue;
                            node.lastQueryEpoch = queryEpoch;
                            visit(node);
                        }
                    }
                } else {
                    for (let x = firstX; x <= lastX; x += 1) {
                        const cell = row.get(x);
                        if (!cell) continue;
                        if (pruneCorners) {
                            const cellMinX = x * size;
                            const cellMaxX = cellMinX + size;
                            const dx =
                                cellMaxX < coreMinX
                                    ? coreMinX - cellMaxX
                                    : cellMinX > coreMaxX
                                      ? cellMinX - coreMaxX
                                      : 0;
                            if (dx * dx + dySq > maxCoreDistSq) continue;
                        }
                        for (const node of cell) {
                            if (node.lastQueryEpoch === queryEpoch) continue;
                            node.lastQueryEpoch = queryEpoch;
                            visit(node);
                        }
                    }
                }
            }
            return;
        }

        for (let y = firstY; y <= lastY; y += 1) {
            const row = this.rows.get(y);
            if (!row) continue;
            let dySq = 0;
            if (pruneCorners) {
                const cellMinY = y * size;
                const cellMaxY = cellMinY + size;
                const dy =
                    cellMaxY < coreMinY
                        ? coreMinY - cellMaxY
                        : cellMinY > coreMaxY
                          ? cellMinY - coreMaxY
                          : 0;
                dySq = dy * dy;
                if (dySq > maxCoreDistSq) continue;
            }
            if (spanX > row.size * 2) {
                for (const [x, cell] of row) {
                    if (x < firstX || x > lastX) continue;
                    if (pruneCorners) {
                        const cellMinX = x * size;
                        const cellMaxX = cellMinX + size;
                        const dx =
                            cellMaxX < coreMinX
                                ? coreMinX - cellMaxX
                                : cellMinX > coreMaxX
                                  ? cellMinX - coreMaxX
                                  : 0;
                        if (dx * dx + dySq > maxCoreDistSq) continue;
                    }
                    for (const node of cell) {
                        if (node.lastQueryEpoch === queryEpoch) continue;
                        node.lastQueryEpoch = queryEpoch;
                        visit(node);
                    }
                }
            } else {
                for (let x = firstX; x <= lastX; x += 1) {
                    const cell = row.get(x);
                    if (!cell) continue;
                    if (pruneCorners) {
                        const cellMinX = x * size;
                        const cellMaxX = cellMinX + size;
                        const dx =
                            cellMaxX < coreMinX
                                ? coreMinX - cellMaxX
                                : cellMinX > coreMaxX
                                  ? cellMinX - coreMaxX
                                  : 0;
                        if (dx * dx + dySq > maxCoreDistSq) continue;
                    }
                    for (const node of cell) {
                        if (node.lastQueryEpoch === queryEpoch) continue;
                        node.lastQueryEpoch = queryEpoch;
                        visit(node);
                    }
                }
            }
        }
    }
}

const INITIAL_ASTAR_HEAP_CAPACITY = 96;
const astarHeapCells: Array<Set<InternalNodeState> | null> = new Array(INITIAL_ASTAR_HEAP_CAPACITY).fill(null);
let astarHeapDistSq = new Float64Array(INITIAL_ASTAR_HEAP_CAPACITY);
let astarHeapSize = 0;

let lastAstarExpandedCells = 0;
let lastAstarPrunedCells = 0;
let lastAstarEvaluatedNodes = 0;

export interface CoalescenceSearchStats {
    readonly expandedCells: number;
    readonly prunedCells: number;
    readonly evaluatedNodes: number;
}

export function getLastCoalescenceSearchStatsForTesting(): CoalescenceSearchStats {
    return {
        expandedCells: lastAstarExpandedCells,
        prunedCells: lastAstarPrunedCells,
        evaluatedNodes: lastAstarEvaluatedNodes,
    };
}

function pushAstarCell(cell: Set<InternalNodeState>, distSq: number): void {
    let idx = astarHeapSize;
    if (idx >= astarHeapDistSq.length) {
        const nextCapacity = astarHeapDistSq.length * 2;
        const nextDist = new Float64Array(nextCapacity);
        nextDist.set(astarHeapDistSq);
        astarHeapDistSq = nextDist;
        astarHeapCells.length = nextCapacity;
    }
    astarHeapSize = idx + 1;
    while (idx > 0) {
        const parent = (idx - 1) >> 1;
        const parentDist = astarHeapDistSq[parent]!;
        if (parentDist <= distSq) break;
        astarHeapDistSq[idx] = parentDist;
        astarHeapCells[idx] = astarHeapCells[parent]!;
        idx = parent;
    }
    astarHeapDistSq[idx] = distSq;
    astarHeapCells[idx] = cell;
}

function popAstarCell(): Set<InternalNodeState> {
    const topCell = astarHeapCells[0]!;
    const lastIdx = --astarHeapSize;
    if (lastIdx > 0) {
        const movedCell = astarHeapCells[lastIdx]!;
        const movedDist = astarHeapDistSq[lastIdx]!;
        let idx = 0;
        const half = lastIdx >> 1;
        while (idx < half) {
            let child = (idx << 1) + 1;
            const right = child + 1;
            if (right < lastIdx && astarHeapDistSq[right]! < astarHeapDistSq[child]!) {
                child = right;
            }
            if (movedDist <= astarHeapDistSq[child]!) break;
            astarHeapDistSq[idx] = astarHeapDistSq[child]!;
            astarHeapCells[idx] = astarHeapCells[child]!;
            idx = child;
        }
        astarHeapDistSq[idx] = movedDist;
        astarHeapCells[idx] = movedCell;
    }
    astarHeapCells[lastIdx] = null;
    return topCell;
}

function clearAstarHeap(): void {
    for (let idx = 0; idx < astarHeapSize; idx += 1) {
        astarHeapCells[idx] = null;
    }
    astarHeapSize = 0;
}

class CoalescenceGrid {
    private readonly fine = new SpatialHashLevel(1, GRID_CELL_SIZE, MAX_GRID_CELLS);
    private readonly coarse = new SpatialHashLevel(2, COARSE_GRID_CELL_SIZE, MAX_GRID_CELLS);
    private readonly oversized = new Set<InternalNodeState>();
    private readonly unread = new Set<InternalNodeState>();

    drainUnread(): void {
        // A layout read may retire this grid or throw. Leave unfinished
        // probes available for the next query against the live participants.
        for (const node of this.unread) {
            if (this !== spatialGrid) return;
            ensureNodeBounds(node);
            this.unread.delete(node);
        }
    }

    update(node: InternalNodeState): void {
        if (node.width < 2 || node.height < 2) {
            this.remove(node);
            if (node.boundsState === "unread") {
                this.unread.add(node);
            }
            return;
        }
        const left = node.left;
        const top = node.top;
        const right = left + node.width;
        const bottom = top + node.height;

        const fineFirstX = Math.floor(left * INV_GRID_CELL_SIZE);
        const fineFirstY = Math.floor(top * INV_GRID_CELL_SIZE);
        const fineLastX = Math.floor(right * INV_GRID_CELL_SIZE);
        const fineLastY = Math.floor(bottom * INV_GRID_CELL_SIZE);
        if (fitsGridCoords(fineFirstX, fineFirstY, fineLastX, fineLastY, MAX_GRID_CELLS)) {
            if (node.gridLevel === 2) this.coarse.remove(node);
            this.fine.insertCoords(node, fineFirstX, fineFirstY, fineLastX, fineLastY);
            this.unread.delete(node);
            this.oversized.delete(node);
            return;
        }

        if (node.gridLevel === 1) this.fine.remove(node);
        const coarseFirstX = Math.floor(left * INV_COARSE_GRID_CELL_SIZE);
        const coarseFirstY = Math.floor(top * INV_COARSE_GRID_CELL_SIZE);
        const coarseLastX = Math.floor(right * INV_COARSE_GRID_CELL_SIZE);
        const coarseLastY = Math.floor(bottom * INV_COARSE_GRID_CELL_SIZE);
        if (fitsGridCoords(coarseFirstX, coarseFirstY, coarseLastX, coarseLastY, MAX_GRID_CELLS)) {
            this.coarse.insertCoords(node, coarseFirstX, coarseFirstY, coarseLastX, coarseLastY);
            this.unread.delete(node);
            this.oversized.delete(node);
            return;
        }

        this.remove(node);
        this.oversized.add(node);
    }

    remove(node: InternalNodeState): void {
        this.unread.delete(node);
        this.oversized.delete(node);
        if (node.gridLevel === 1) this.fine.remove(node);
        else if (node.gridLevel === 2) this.coarse.remove(node);
    }

    forEachInBounds(
        fineFirstX: number,
        fineFirstY: number,
        fineLastX: number,
        fineLastY: number,
        left: number,
        top: number,
        right: number,
        bottom: number,
        visit: (node: InternalNodeState) => void,
        coreMinX = -Infinity,
        coreMinY = -Infinity,
        coreMaxX = Infinity,
        coreMaxY = Infinity,
        maxCoreDistSq = Infinity,
    ): void {
        const queryEpoch = ++currentQueryEpoch;

        if (this.oversized.size > 0) {
            for (const node of this.oversized) {
                if (
                    node.left > right ||
                    left > node.left + node.width ||
                    node.top > bottom ||
                    top > node.top + node.height
                ) {
                    continue;
                }
                node.lastQueryEpoch = queryEpoch;
                visit(node);
            }
        }
        this.coarse.forEachInBounds(
            Math.floor(left * INV_COARSE_GRID_CELL_SIZE),
            Math.floor(top * INV_COARSE_GRID_CELL_SIZE),
            Math.floor(right * INV_COARSE_GRID_CELL_SIZE),
            Math.floor(bottom * INV_COARSE_GRID_CELL_SIZE),
            visit,
            queryEpoch,
            coreMinX,
            coreMinY,
            coreMaxX,
            coreMaxY,
            maxCoreDistSq,
        );
        this.fine.forEachInBounds(
            fineFirstX,
            fineFirstY,
            fineLastX,
            fineLastY,
            visit,
            queryEpoch,
            coreMinX,
            coreMinY,
            coreMaxX,
            coreMaxY,
            maxCoreDistSq,
        );
    }

    visitBestFirstInBounds(
        fineFirstX: number,
        fineFirstY: number,
        fineLastX: number,
        fineLastY: number,
        left: number,
        top: number,
        right: number,
        bottom: number,
        coreMinX: number,
        coreMinY: number,
        coreMaxX: number,
        coreMaxY: number,
        initialMaxCoreDistSq: number,
        getCutoffCoreDistSq: () => number,
        visit: (node: InternalNodeState) => void,
    ): void {
        const queryEpoch = ++currentQueryEpoch;
        lastAstarExpandedCells = 0;
        lastAstarPrunedCells = 0;
        lastAstarEvaluatedNodes = 0;

        if (this.oversized.size > 0) {
            for (const node of this.oversized) {
                if (
                    node.left > right ||
                    left > node.left + node.width ||
                    node.top > bottom ||
                    top > node.top + node.height
                ) {
                    continue;
                }
                if (node.lastQueryEpoch === queryEpoch) continue;
                node.lastQueryEpoch = queryEpoch;
                lastAstarEvaluatedNodes += 1;
                visit(node);
            }
        }

        clearAstarHeap();
        try {
            this.fine.enqueueCellsInBounds(
                fineFirstX,
                fineFirstY,
                fineLastX,
                fineLastY,
                coreMinX,
                coreMinY,
                coreMaxX,
                coreMaxY,
                initialMaxCoreDistSq,
                getCutoffCoreDistSq,
                queryEpoch,
                visit,
            );
            this.coarse.enqueueCellsInBounds(
                Math.floor(left * INV_COARSE_GRID_CELL_SIZE),
                Math.floor(top * INV_COARSE_GRID_CELL_SIZE),
                Math.floor(right * INV_COARSE_GRID_CELL_SIZE),
                Math.floor(bottom * INV_COARSE_GRID_CELL_SIZE),
                coreMinX,
                coreMinY,
                coreMaxX,
                coreMaxY,
                initialMaxCoreDistSq,
                getCutoffCoreDistSq,
                queryEpoch,
                visit,
            );

            while (astarHeapSize > 0) {
                const cellDistSq = astarHeapDistSq[0]!;
                if (cellDistSq > getCutoffCoreDistSq()) {
                    lastAstarPrunedCells += astarHeapSize;
                    break;
                }
                visitSearchCell(popAstarCell(), queryEpoch, visit);
            }
        } finally {
            clearAstarHeap();
        }
    }
}

let spatialGrid: CoalescenceGrid | null = null;

function ensureSpatialGrid(): CoalescenceGrid {
    if (!spatialGrid) {
        spatialGrid = new CoalescenceGrid();
        for (const node of participantNodes.values()) spatialGrid.update(node);
    }
    return spatialGrid;
}

function visitCandidates(
    left: number,
    top: number,
    right: number,
    bottom: number,
    visit: (node: InternalNodeState) => void,
    coreMinX = -Infinity,
    coreMinY = -Infinity,
    coreMaxX = Infinity,
    coreMaxY = Infinity,
    maxCoreDistSq = Infinity,
): void {
    if (participantNodes.size < GRID_MIN_PARTICIPANTS) {
        for (const node of participantNodes.values()) visit(node);
        return;
    }
    const firstX = Math.floor(left * INV_GRID_CELL_SIZE);
    const firstY = Math.floor(top * INV_GRID_CELL_SIZE);
    const lastX = Math.floor(right * INV_GRID_CELL_SIZE);
    const lastY = Math.floor(bottom * INV_GRID_CELL_SIZE);
    ensureSpatialGrid().forEachInBounds(
        firstX,
        firstY,
        lastX,
        lastY,
        left,
        top,
        right,
        bottom,
        visit,
        coreMinX,
        coreMinY,
        coreMaxX,
        coreMaxY,
        maxCoreDistSq,
    );
}

function updateSelectedPeers(node: InternalNodeState, peers: InternalNodeState[] | null): void {
    if (node.selectedPeers) {
        for (const peer of node.selectedPeers) {
            if (peers?.includes(peer)) continue;
            peer.dependents?.delete(node);
            if (peer.dependents?.size === 0) peer.dependents = null;
        }
    }
    if (peers) {
        for (const peer of peers) {
            (peer.dependents ??= new Set()).add(node);
        }
    }
    node.selectedPeers = peers;
}

function forgetSelectedPeer(dependent: InternalNodeState, peer: InternalNodeState): void {
    const selected = dependent.selectedPeers;
    if (!selected) return;
    const index = selected.indexOf(peer);
    if (index < 0) return;
    if (selected.length === 1) dependent.selectedPeers = null;
    else selected.splice(index, 1);
    dependent.snapshotDirty = true;
}

function releaseCoalescencePeers(node: InternalNodeState): void {
    updateSelectedPeers(node, null);
    const dependents = node.dependents;
    node.dependents = null;
    if (!dependents) return;
    // Removing a candidate only changes snapshots which selected it.
    // Invalidate the entire set before reentrant reads from any callback.
    for (const dependent of dependents) forgetSelectedPeer(dependent, node);
    for (const dependent of dependents) notifyLivePeer(dependent);
}

function notifyLivePeer(node: InternalNodeState): void {
    if (participantNodes.get(node.participant.element) === node) node.participant.notifyPeerUpdate();
}

export function clearCoalescenceGeometry(element: HTMLElement): void {
    const node = participantNodes.get(element);
    if (!node) return;
    markNodeBoundsProbed(node);
    node.ancestors.length = 0;
    node.ownerDocument = element.ownerDocument;
    node.width = 0;
    node.height = 0;
    node.notifiedWidth = 0;
    node.notifiedHeight = 0;
    node.notificationPending = false;
    node.lastSnapshot = null;
    spatialGrid?.remove(node);
    releaseCoalescencePeers(node);
}

function advanceClusterWavePhase(
    origin: InternalNodeState,
    toNotify: InternalNodeState[] | null,
    motionImpulse: number,
): void {
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    const elapsedSec =
        origin.lastWaveClockMs > 0
            ? Math.min(0.05, Math.max(0, (now - origin.lastWaveClockMs) * 0.001))
            : 0.016;
    origin.lastWaveClockMs = now;
    const nextPhase =
        (origin.wavePhase + elapsedSec * (3.2 + motionImpulse * 0.08)) % (Math.PI * 2);
    origin.wavePhase = nextPhase;
    origin.waveEpoch += 1;
    if (toNotify) {
        for (let idx = 0; idx < toNotify.length; idx += 1) {
            const peer = toNotify[idx]!;
            peer.wavePhase = nextPhase;
            peer.lastWaveClockMs = now;
            peer.waveEpoch += 1;
        }
    }
}

function isWithinRoundedGap(
    selfLeft: number,
    selfTop: number,
    selfWidth: number,
    selfHeight: number,
    selfRadius: number,
    peerLeft: number,
    peerTop: number,
    peerWidth: number,
    peerHeight: number,
    peerRadius: number,
    maxGap: number,
): boolean {
    const selfHalfW = selfWidth * 0.5;
    const selfHalfH = selfHeight * 0.5;
    const peerHalfW = peerWidth * 0.5;
    const peerHalfH = peerHeight * 0.5;
    const safeSelfRadius = Math.max(0, Math.min(selfRadius, selfHalfW, selfHalfH));
    const safePeerRadius = Math.max(0, Math.min(peerRadius, peerHalfW, peerHalfH));

    const selfCenterX = selfLeft + selfHalfW;
    const selfCenterY = selfTop + selfHalfH;
    const peerCenterX = peerLeft + peerHalfW;
    const peerCenterY = peerTop + peerHalfH;

    const coreDeltaX = Math.max(
        0,
        Math.abs(peerCenterX - selfCenterX) - (selfHalfW - safeSelfRadius) - (peerHalfW - safePeerRadius),
    );
    const coreDeltaY = Math.max(
        0,
        Math.abs(peerCenterY - selfCenterY) - (selfHalfH - safeSelfRadius) - (peerHalfH - safePeerRadius),
    );
    const maxCoreDist = maxGap + safeSelfRadius + safePeerRadius;
    return coreDeltaX * coreDeltaX + coreDeltaY * coreDeltaY <= maxCoreDist * maxCoreDist;
}

export function registerCoalescenceParticipant(participant: CoalescenceParticipant): () => void {
    const node: InternalNodeState = {
        order: nextParticipantOrder++,
        participant,
        ownerDocument: participant.element.ownerDocument,
        ancestors: [],
        left: 0,
        top: 0,
        width: 0,
        height: 0,
        radius: 18,
        bezel: 14,
        notifiedLeft: 0,
        notifiedTop: 0,
        notifiedWidth: 0,
        notifiedHeight: 0,
        notifiedRadius: 18,
        notificationPending: false,
        boundsState: "unread",
        gridLevel: 0,
        gridFirstX: 0,
        gridFirstY: 0,
        gridLastX: 0,
        gridLastY: 0,
        selectedPeers: null,
        dependents: null,
        lastNotifyEpoch: 0,
        lastQueryEpoch: 0,
        lastSnapshotEpoch: -1,
        lastSnapshotWaveEpoch: -1,
        waveEpoch: 1,
        wavePhase: 0,
        lastWaveClockMs: 0,
        bufferSlot: 0,
        peerBuffers: [null, null],
        snapshotBuffers: [null, null],
        snapshotDirty: true,
        lastSnapshot: null,
    };
    if (!participantNodes.has(participant.element)) {
        participantNodes.set(participant.element, node);
        // A pending measurement already prevents cache hits. Once known,
        // its bounds invalidate only the neighbourhood it can influence.
        unprobedNodeCount += 1;
        spatialGrid?.update(node);
    }

    return () => {
        if (participantNodes.get(participant.element) !== node) return;
        participantNodes.delete(participant.element);
        if (node.boundsState === "unread") unprobedNodeCount--;
        node.lastSnapshot = null;
        node.ancestors.length = 0;
        spatialGrid?.remove(node);
        if (participantNodes.size < GRID_MIN_PARTICIPANTS && spatialGrid !== null) {
            for (const remaining of participantNodes.values()) {
                remaining.gridLevel = 0;
            }
            spatialGrid = null;
        }
        releaseCoalescencePeers(node);
    };
}

export function syncCoalescenceGeometry(
    element: HTMLElement,
    left: number,
    top: number,
    width: number,
    height: number,
    radius: number,
    bezel: number,
    motionImpulse = 0,
    notifyPeers = true,
): void {
    const node = participantNodes.get(element);
    if (!node) return;

    const prevLeft = node.left;
    const prevTop = node.top;
    const prevWidth = node.width;
    const prevHeight = node.height;
    const prevRadius = node.radius;
    const ancestryChanged = syncAncestry(node);
    const opticalChanged = radius !== prevRadius || bezel !== node.bezel;
    const boundsChanged = left !== prevLeft || top !== prevTop || width !== prevWidth || height !== prevHeight;
    node.left = left;
    node.top = top;
    node.width = width;
    node.height = height;
    node.radius = radius;
    node.bezel = bezel;
    markNodeBoundsProbed(node);
    if (ancestryChanged) updateSelectedPeers(node, null);
    if (boundsChanged || opticalChanged || ancestryChanged) {
        node.snapshotDirty = true;
        if (!notifyPeers || participantNodes.size < 2) {
            node.notificationPending = false;
            invalidateSilentChange(node, prevLeft, prevTop, prevWidth, prevHeight);
            node.notifiedLeft = left;
            node.notifiedTop = top;
            node.notifiedWidth = width;
            node.notifiedHeight = height;
            node.notifiedRadius = radius;
        }
    }
    if (boundsChanged) spatialGrid?.update(node);

    if (!notifyPeers || participantNodes.size < 2) return;

    const notifiedLeft = node.notifiedLeft;
    const notifiedTop = node.notifiedTop;
    const notifiedWidth = node.notifiedWidth;
    const notifiedHeight = node.notifiedHeight;
    const notifiedRadius = node.notifiedRadius;
    const moved =
        Math.abs(left - notifiedLeft) > 0.25 ||
        Math.abs(top - notifiedTop) > 0.25 ||
        Math.abs(width - notifiedWidth) > 0.5 ||
        Math.abs(height - notifiedHeight) > 0.5;
    if (!moved && !opticalChanged && !ancestryChanged && motionImpulse <= 0 && !node.notificationPending) {
        // Throttle callbacks, but an explicit read must still see a new top four.
        if (boundsChanged) invalidateSilentChange(node, prevLeft, prevTop, prevWidth, prevHeight);
        return;
    }

    if (unprobedNodeCount > 0) {
        // Layout callbacks can read cached neighbors, replace the grid, or
        // supersede this sync. Publish geometry before probing and build the
        // notification list only afterwards, against the live registrations.
        if (boundsChanged || opticalChanged || ancestryChanged) {
            invalidateSilentChange(node, prevLeft, prevTop, prevWidth, prevHeight);
        }
        // A failed probe leaves the notification retryable, even for an
        // optical-only change. A nested sync or clear consumes it instead.
        node.notificationPending = true;
        probePendingBounds();
        if (!node.notificationPending || participantNodes.get(element) !== node) return;
    }
    node.notificationPending = false;
    node.notifiedLeft = left;
    node.notifiedTop = top;
    node.notifiedWidth = width;
    node.notifiedHeight = height;
    node.notifiedRadius = radius;

    const hasPrevBounds = notifiedWidth >= 2 && notifiedHeight >= 2;
    const unionLeft = hasPrevBounds ? Math.min(notifiedLeft, left) : left;
    const unionTop = hasPrevBounds ? Math.min(notifiedTop, top) : top;
    const unionRight = hasPrevBounds ? Math.max(notifiedLeft + notifiedWidth, left + width) : left + width;
    const unionBottom = hasPrevBounds ? Math.max(notifiedTop + notifiedHeight, top + height) : top + height;
    const notifyRange = DEFAULT_INTERACTION_RANGE_PX + 8;

    const epoch = ++currentNotifyEpoch;
    node.lastNotifyEpoch = epoch;
    let toNotify: InternalNodeState[] | null = null;
    if (node.dependents) {
        toNotify = [];
        for (const dependent of node.dependents) {
            dependent.lastNotifyEpoch = epoch;
            toNotify.push(dependent);
            // Send one departure update even if the next render is deferred.
            if (exceedsAxialRange(
                left, top, width, height,
                dependent.left, dependent.top, dependent.width, dependent.height, notifyRange,
            ) || cannotCoalesce(element, dependent.participant.element)) {
                node.dependents.delete(dependent);
                forgetSelectedPeer(dependent, node);
            }
        }
        if (node.dependents.size === 0) node.dependents = null;
    }

    const unionWidth = unionRight - unionLeft;
    const unionHeight = unionBottom - unionTop;
    const inspectCandidate = (candidate: InternalNodeState): void => {
        if (candidate.lastNotifyEpoch === epoch || !ensureNodeBounds(candidate)) return;
        candidate.lastNotifyEpoch = epoch;
        if (exceedsAxialRange(
            unionLeft, unionTop, unionWidth, unionHeight,
            candidate.left, candidate.top, candidate.width, candidate.height, notifyRange,
        )) return;
        if (
            isWithinRoundedGap(
                left, top, width, height, radius,
                candidate.left, candidate.top, candidate.width, candidate.height, candidate.radius,
                notifyRange,
            ) ||
            (hasPrevBounds && isWithinRoundedGap(
                notifiedLeft, notifiedTop, notifiedWidth, notifiedHeight, notifiedRadius,
                candidate.left, candidate.top, candidate.width, candidate.height, candidate.radius,
                notifyRange,
            ))
        ) {
            if (!cannotCoalesce(element, candidate.participant.element)) {
                (toNotify ??= []).push(candidate);
            }
        }
    };

    if (
        participantNodes.size >= GRID_MIN_PARTICIPANTS &&
        hasPrevBounds &&
        exceedsAxialRange(
            left, top, width, height, notifiedLeft, notifiedTop, notifiedWidth, notifiedHeight, notifyRange * 2,
        )
    ) {
        const oldLeft = notifiedLeft - notifyRange;
        const oldTop = notifiedTop - notifyRange;
        const oldRight = notifiedLeft + notifiedWidth + notifyRange;
        const oldBottom = notifiedTop + notifiedHeight + notifyRange;
        const newLeft = left - notifyRange;
        const newTop = top - notifyRange;
        const newRight = left + width + notifyRange;
        const newBottom = top + height + notifyRange;
        const oldFirstX = Math.floor(oldLeft * INV_GRID_CELL_SIZE);
        const oldFirstY = Math.floor(oldTop * INV_GRID_CELL_SIZE);
        const oldLastX = Math.floor(oldRight * INV_GRID_CELL_SIZE);
        const oldLastY = Math.floor(oldBottom * INV_GRID_CELL_SIZE);
        const newFirstX = Math.floor(newLeft * INV_GRID_CELL_SIZE);
        const newFirstY = Math.floor(newTop * INV_GRID_CELL_SIZE);
        const newLastX = Math.floor(newRight * INV_GRID_CELL_SIZE);
        const newLastY = Math.floor(newBottom * INV_GRID_CELL_SIZE);
        const safePrevR = Math.max(0, Math.min(notifiedRadius, notifiedWidth * 0.5, notifiedHeight * 0.5));
        const oldBound = notifyRange + safePrevR;
        const safeNewR = Math.max(0, Math.min(radius, width * 0.5, height * 0.5));
        const newBound = notifyRange + safeNewR;
        const grid = ensureSpatialGrid();
        grid.forEachInBounds(
            oldFirstX, oldFirstY, oldLastX, oldLastY,
            oldLeft, oldTop, oldRight, oldBottom, inspectCandidate,
            notifiedLeft + safePrevR, notifiedTop + safePrevR,
            notifiedLeft + notifiedWidth - safePrevR, notifiedTop + notifiedHeight - safePrevR,
            oldBound * oldBound * (1 + 1e-12),
        );
        grid.forEachInBounds(
            newFirstX, newFirstY, newLastX, newLastY,
            newLeft, newTop, newRight, newBottom, inspectCandidate,
            left + safeNewR, top + safeNewR,
            left + width - safeNewR, top + height - safeNewR,
            newBound * newBound * (1 + 1e-12),
        );
    } else {
        visitCandidates(
            unionLeft - notifyRange, unionTop - notifyRange, unionRight + notifyRange, unionBottom + notifyRange,
            inspectCandidate,
            unionLeft, unionTop, unionRight, unionBottom,
            notifyRange * notifyRange * (1 + 1e-12),
        );
    }

    // The endpoint query already covers live selections. A previous selection
    // may still point at a distant cluster until the mover renders again.
    if (toNotify !== null) {
        advanceClusterWavePhase(node, toNotify, motionImpulse);
        // An observer can synchronously query any other participant.
        for (const target of toNotify) target.snapshotDirty = true;
        for (const target of toNotify) notifyLivePeer(target);
    }
}

const scratchSelectedPeers: Array<InternalNodeState | null> = [null, null, null, null];
const scratchSelectedGaps = new Float64Array(MAX_PEERS_PER_ELEMENT);

function probePendingBounds(): void {
    if (participantNodes.size >= GRID_MIN_PARTICIPANTS) ensureSpatialGrid().drainUnread();
    // Small groups and any probes left over if a callback retired the grid.
    if (unprobedNodeCount === 0) return;
    for (const node of participantNodes.values()) {
        if (node.boundsState === "unread") ensureNodeBounds(node);
        if (unprobedNodeCount === 0) break;
    }
}

export function collectCoalescenceSnapshot(element: HTMLElement): CoalescenceSnapshot {
    const selfNode = participantNodes.get(element);
    if (!selfNode || participantNodes.size < 2 || selfNode.width < 2 || selfNode.height < 2) {
        if (selfNode) updateSelectedPeers(selfNode, null);
        return EMPTY_COALESCENCE_SNAPSHOT;
    }

    // readBounds can collect another snapshot or change membership and geometry.
    // Finish those callbacks before capturing the query or using shared scratch.
    if (unprobedNodeCount > 0) {
        probePendingBounds();
        if (participantNodes.get(element) !== selfNode) return EMPTY_COALESCENCE_SNAPSHOT;
        if (participantNodes.size < 2 || selfNode.width < 2 || selfNode.height < 2) {
            updateSelectedPeers(selfNode, null);
            return EMPTY_COALESCENCE_SNAPSHOT;
        }
    }

    if (
        !selfNode.snapshotDirty &&
        selfNode.lastSnapshot !== null &&
        geometryIsCurrent(selfNode) &&
        (selfNode.selectedPeers === null || selfNode.lastSnapshotWaveEpoch === selfNode.waveEpoch)
    ) {
        return selfNode.lastSnapshot;
    }

    const range = DEFAULT_INTERACTION_RANGE_PX;
    const selfLeft = selfNode.left;
    const selfTop = selfNode.top;
    const selfWidth = selfNode.width;
    const selfHeight = selfNode.height;
    const selfHalfW = selfWidth * 0.5;
    const selfHalfH = selfHeight * 0.5;
    const safeSelfRadius = Math.max(0, Math.min(selfNode.radius, selfHalfW, selfHalfH));
    const selfInnerHalfW = selfHalfW - safeSelfRadius;
    const selfInnerHalfH = selfHalfH - safeSelfRadius;
    const selfCenterX = selfLeft + selfHalfW;
    const selfCenterY = selfTop + selfHalfH;

    let selectedCount = 0;
    const inspectPeerCandidate = (other: InternalNodeState): void => {
        if (other === selfNode || !(other.width >= 2 && other.height >= 2)) return;
        if (exceedsAxialRange(
            selfLeft, selfTop, selfWidth, selfHeight,
            other.left, other.top, other.width, other.height, range,
        )) return;

        const peerHalfW = other.width * 0.5;
        const peerHalfH = other.height * 0.5;
        const safePeerRadius = Math.max(0, Math.min(other.radius, peerHalfW, peerHalfH));
        const coreDeltaX = Math.max(
            0,
            Math.abs(other.left + peerHalfW - selfCenterX) - selfInnerHalfW - (peerHalfW - safePeerRadius),
        );
        const coreDeltaY = Math.max(
            0,
            Math.abs(other.top + peerHalfH - selfCenterY) - selfInnerHalfH - (peerHalfH - safePeerRadius),
        );
        const radiusSum = safeSelfRadius + safePeerRadius;
        const cutoffGap =
            selectedCount === MAX_PEERS_PER_ELEMENT
                ? scratchSelectedGaps[MAX_PEERS_PER_ELEMENT - 1]!
                : range;
        const maxCoreDist = cutoffGap + radiusSum;
        const coreDistSq = coreDeltaX * coreDeltaX + coreDeltaY * coreDeltaY;
        if (coreDistSq > maxCoreDist * maxCoreDist * (1 + 1e-12)) return;
        const gap = coreDistSq <= radiusSum * radiusSum ? 0 : Math.sqrt(coreDistSq) - radiusSum;
        if (gap > range) return;

        let insertAt = selectedCount;
        while (insertAt > 0) {
            const previous = insertAt - 1;
            const previousGap = scratchSelectedGaps[previous]!;
            if (gap > previousGap || (gap === previousGap && other.order > scratchSelectedPeers[previous]!.order)) {
                break;
            }
            insertAt = previous;
        }
        if (insertAt === MAX_PEERS_PER_ELEMENT) return;
        if (cannotCoalesce(element, other.participant.element)) return;

        const limit = Math.min(selectedCount, MAX_PEERS_PER_ELEMENT - 1);
        for (let index = limit; index > insertAt; index -= 1) {
            scratchSelectedPeers[index] = scratchSelectedPeers[index - 1]!;
            scratchSelectedGaps[index] = scratchSelectedGaps[index - 1]!;
        }
        scratchSelectedPeers[insertAt] = other;
        scratchSelectedGaps[insertAt] = gap;
        if (selectedCount < MAX_PEERS_PER_ELEMENT) selectedCount += 1;
    };

    try {
        const queryLeft = selfLeft - range;
        const queryTop = selfTop - range;
        const queryRight = selfLeft + selfWidth + range;
        const queryBottom = selfTop + selfHeight + range;
        const fineFirstX = Math.floor(queryLeft * INV_GRID_CELL_SIZE);
        const fineFirstY = Math.floor(queryTop * INV_GRID_CELL_SIZE);
        const fineLastX = Math.floor(queryRight * INV_GRID_CELL_SIZE);
        const fineLastY = Math.floor(queryBottom * INV_GRID_CELL_SIZE);

        if (participantNodes.size >= GRID_MIN_PARTICIPANTS) {
            const coreMinX = selfLeft + safeSelfRadius;
            const coreMinY = selfTop + safeSelfRadius;
            const coreMaxX = selfLeft + selfWidth - safeSelfRadius;
            const coreMaxY = selfTop + selfHeight - safeSelfRadius;
            const rangeCoreDist = range + safeSelfRadius;
            const rangeCoreDistSq = rangeCoreDist * rangeCoreDist * (1 + 1e-12);
            ensureSpatialGrid().visitBestFirstInBounds(
                fineFirstX,
                fineFirstY,
                fineLastX,
                fineLastY,
                queryLeft,
                queryTop,
                queryRight,
                queryBottom,
                coreMinX,
                coreMinY,
                coreMaxX,
                coreMaxY,
                rangeCoreDistSq,
                () => {
                    if (selectedCount < MAX_PEERS_PER_ELEMENT) return rangeCoreDistSq;
                    const bound = scratchSelectedGaps[MAX_PEERS_PER_ELEMENT - 1]! + safeSelfRadius;
                    return bound * bound * (1 + 1e-12);
                },
                inspectPeerCandidate,
            );
        } else {
            lastAstarExpandedCells = 0;
            lastAstarPrunedCells = 0;
            lastAstarEvaluatedNodes = 0;
            for (const other of participantNodes.values()) {
                lastAstarEvaluatedNodes += 1;
                inspectPeerCandidate(other);
            }
        }

        if (selectedCount === 0) {
            updateSelectedPeers(selfNode, null);
            selfNode.snapshotDirty = false;
            selfNode.lastSnapshotEpoch = currentGeometryEpoch;
            selfNode.lastSnapshotWaveEpoch = selfNode.waveEpoch;
            selfNode.lastSnapshot = EMPTY_COALESCENCE_SNAPSHOT;
            return EMPTY_COALESCENCE_SNAPSHOT;
        }

        const prevSelected = selfNode.selectedPeers;
        let sameSelection = prevSelected !== null && prevSelected.length === selectedCount;
        if (sameSelection && prevSelected) {
            for (let idx = 0; idx < selectedCount; idx += 1) {
                if (prevSelected[idx] !== scratchSelectedPeers[idx]) {
                    sameSelection = false;
                    break;
                }
            }
        }
        const selected = sameSelection ? null : new Array<InternalNodeState>(selectedCount);
        const previousSlot = selfNode.bufferSlot;
        const nextSlot: 0 | 1 = previousSlot === 0 ? 1 : 0;
        let peers = selfNode.peerBuffers[nextSlot];
        if (!peers) {
            peers = new Array<MutableCoalescencePeer>(selectedCount);
            selfNode.peerBuffers[nextSlot] = peers;
        } else if (peers.length !== selectedCount) {
            peers.length = selectedCount;
        }
        const safeSelfBezel = Math.max(8, selfNode.bezel);
        const selfWavePhase = selfNode.wavePhase;
        for (let idx = 0; idx < selectedCount; idx += 1) {
            const other = scratchSelectedPeers[idx]!;
            if (selected) selected[idx] = other;
            const halfWidth = other.width * 0.5;
            const halfHeight = other.height * 0.5;
            const safePeerBezel = Math.max(8, other.bezel);
            const effectiveMeniscusRadius = evaluateDerjaguinEffectiveRadius(
                safeSelfBezel,
                safePeerBezel,
            );
            const relCenterX = other.left + halfWidth - selfCenterX;
            const relCenterY = other.top + halfHeight - selfCenterY;
            const peerRadius = Math.min(other.radius, halfWidth, halfHeight);
            const mergeRadius = Math.min(48, Math.max(28, effectiveMeniscusRadius * 2.85));
            const wavePhase = selfWavePhase + (other.order % 4) * 0.65;
            const priorityWinsTie = selfNode.order < other.order;
            const existingPeer = peers[idx];
            if (existingPeer) {
                existingPeer.relCenterX = relCenterX;
                existingPeer.relCenterY = relCenterY;
                existingPeer.halfWidth = halfWidth;
                existingPeer.halfHeight = halfHeight;
                existingPeer.radius = peerRadius;
                existingPeer.mergeRadius = mergeRadius;
                existingPeer.wavePhase = wavePhase;
                existingPeer.priorityWinsTie = priorityWinsTie;
            } else {
                peers[idx] = {
                    relCenterX,
                    relCenterY,
                    halfWidth,
                    halfHeight,
                    radius: peerRadius,
                    mergeRadius,
                    wavePhase,
                    priorityWinsTie,
                };
            }
        }
        if (selected) {
            updateSelectedPeers(selfNode, selected);
        }

        const normalizedGap = Math.min(1, Math.max(0, scratchSelectedGaps[0]! / range));
        const quinticFalloff =
            normalizedGap * normalizedGap * normalizedGap * (normalizedGap * (normalizedGap * 6 - 15) + 10);
        const interferenceIntensity = 1 - quinticFalloff;
        const requiredBleedPx = Math.min(MAX_CANVAS_BLEED_PX, Math.ceil(12 + interferenceIntensity * 12));

        const previousSnapshot = selfNode.lastSnapshot;
        if (
            previousSnapshot !== null &&
            previousSnapshot.requiredBleedPx === requiredBleedPx &&
            previousSnapshot.interferenceIntensity === interferenceIntensity &&
            previousSnapshot.peers.length === selectedCount
        ) {
            let matchesPrevious = true;
            for (let idx = 0; idx < selectedCount; idx += 1) {
                const previousPeer = previousSnapshot.peers[idx]!;
                const candidatePeer = peers[idx]!;
                if (
                    previousPeer.relCenterX !== candidatePeer.relCenterX ||
                    previousPeer.relCenterY !== candidatePeer.relCenterY ||
                    previousPeer.halfWidth !== candidatePeer.halfWidth ||
                    previousPeer.halfHeight !== candidatePeer.halfHeight ||
                    previousPeer.radius !== candidatePeer.radius ||
                    previousPeer.mergeRadius !== candidatePeer.mergeRadius ||
                    previousPeer.wavePhase !== candidatePeer.wavePhase ||
                    previousPeer.priorityWinsTie !== candidatePeer.priorityWinsTie
                ) {
                    matchesPrevious = false;
                    break;
                }
            }
            if (matchesPrevious) {
                selfNode.snapshotDirty = false;
                selfNode.lastSnapshotEpoch = currentGeometryEpoch;
                selfNode.lastSnapshotWaveEpoch = selfNode.waveEpoch;
                return previousSnapshot;
            }
        }

        selfNode.bufferSlot = nextSlot;
        let snapshot = selfNode.snapshotBuffers[nextSlot];
        if (!snapshot) {
            snapshot = { peers, interferenceIntensity, requiredBleedPx };
            selfNode.snapshotBuffers[nextSlot] = snapshot;
        } else {
            snapshot.peers = peers;
            snapshot.interferenceIntensity = interferenceIntensity;
            snapshot.requiredBleedPx = requiredBleedPx;
        }
        selfNode.snapshotDirty = false;
        selfNode.lastSnapshotEpoch = currentGeometryEpoch;
        selfNode.lastSnapshotWaveEpoch = selfNode.waveEpoch;
        selfNode.lastSnapshot = snapshot;
        return snapshot;
    } finally {
        scratchSelectedPeers.fill(null);
    }
}

export function resetCoalescenceForTesting(): void {
    participantNodes.clear();
    spatialGrid = null;
    scratchSelectedPeers.fill(null);
    clearAstarHeap();
    nextParticipantOrder = 1;
    currentNotifyEpoch = 0;
    currentQueryEpoch = 0;
    currentGeometryEpoch = 1;
    globalInvalidationEpoch = 1;
    cellEpochs.fill(0);
    unprobedNodeCount = 0;
    lastAstarExpandedCells = 0;
    lastAstarPrunedCells = 0;
    lastAstarEvaluatedNodes = 0;
}
