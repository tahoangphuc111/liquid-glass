import { useSmallMemoryBudget } from "./renderBudget.js";

export const DEFAULT_MAX_ACTIVE_WEBGL_CONTEXTS = 8;

export interface WebglPoolEntry {
    readonly token: symbol;
    isVisible: boolean;
    lastUsedOrder: number;
    evictToCss: () => void;
    restoreWebgl: () => void;
}

function deviceContextLimit(): number {
    return useSmallMemoryBudget() ? 2 : DEFAULT_MAX_ACTIVE_WEBGL_CONTEXTS;
}

let maxActiveContextsOverride: number | null = null;
let sequenceCounter = 0;
let promotingStandby = false;

function resolveMaxActiveContexts(): number {
    return maxActiveContextsOverride ?? deviceContextLimit();
}

const activeEntries = new Map<symbol, WebglPoolEntry>();
const standbyEntries = new Map<symbol, WebglPoolEntry>();

export function setMaxActiveWebglContextsForTesting(limit: number | null): void {
    maxActiveContextsOverride = limit === null ? null : Math.max(1, Math.floor(limit));
}

export function resetWebglPoolForTesting(): void {
    activeEntries.clear();
    standbyEntries.clear();
    visibleLinks.clear();
    newestVisible = null;
    maxActiveContextsOverride = null;
    sequenceCounter = 0;
}

export function getWebglPoolStats(): {
    activeCount: number;
    standbyCount: number;
    maxActiveContexts: number;
} {
    return {
        activeCount: activeEntries.size,
        standbyCount: standbyEntries.size,
        maxActiveContexts: resolveMaxActiveContexts(),
    };
}

function findEvictionCandidate(allowEvictVisible: boolean): WebglPoolEntry | null {
    let offscreenCandidate: WebglPoolEntry | null = null;
    let visibleCandidate: WebglPoolEntry | null = null;

    for (const candidate of activeEntries.values()) {
        if (!candidate.isVisible) {
            if (!offscreenCandidate || candidate.lastUsedOrder < offscreenCandidate.lastUsedOrder) {
                offscreenCandidate = candidate;
            }
        } else if (allowEvictVisible) {
            if (!visibleCandidate || candidate.lastUsedOrder < visibleCandidate.lastUsedOrder) {
                visibleCandidate = candidate;
            }
        }
    }

    return offscreenCandidate ?? visibleCandidate;
}

// Keep active slots in the same recency order. Eviction must not make an
// older slot more recent than the users already waiting for a context.
interface VisibleLink {
    entry: WebglPoolEntry;
    newer: VisibleLink | null;
    older: VisibleLink | null;
}

const visibleLinks = new Map<symbol, VisibleLink>();
let newestVisible: VisibleLink | null = null;

function unlinkVisible(token: symbol): void {
    const link = visibleLinks.get(token);
    if (!link) return;
    if (link.newer) link.newer.older = link.older;
    else newestVisible = link.older;
    if (link.older) link.older.newer = link.newer;
    visibleLinks.delete(token);
}

function touchSlot(entry: WebglPoolEntry): void {
    entry.lastUsedOrder = ++sequenceCounter;
    unlinkVisible(entry.token);
    if (!entry.isVisible) return;
    const link = { entry, newer: null, older: newestVisible };
    if (newestVisible) newestVisible.newer = link;
    newestVisible = link;
    visibleLinks.set(entry.token, link);
}

function findBestStandbyCandidate(excluded?: Set<symbol>): WebglPoolEntry | null {
    // Normally skip at most the active context budget (2 or 8).
    for (let link = newestVisible; link; link = link.older) {
        const { token } = link.entry;
        if (standbyEntries.has(token) && !excluded?.has(token)) return link.entry;
    }
    return null;
}

function restoreStandby(entry: WebglPoolEntry): void {
    standbyEntries.delete(entry.token);
    unlinkVisible(entry.token);
    // Successful restoration re-enters acquireWebglSlot and updates recency.
    entry.restoreWebgl();
}

function promoteStandbyIfPossible(): void {
    if (promotingStandby) return;
    promotingStandby = true;
    let failedTokens: Set<symbol> | undefined;
    let failure: { error: unknown } | undefined;
    try {
        const maxContexts = resolveMaxActiveContexts();
        while (activeEntries.size < maxContexts) {
            const candidate = findBestStandbyCandidate(failedTokens);
            if (!candidate) break;
            try {
                restoreStandby(candidate);
            } catch (error) {
                // Finish filling free slots before forwarding the first callback error.
                failure ??= { error };
            }
            if (standbyEntries.has(candidate.token)) {
                failedTokens ??= new Set();
                failedTokens.add(candidate.token);
            }
        }
    } finally {
        promotingStandby = false;
    }
    if (failure) throw failure.error;
}

function evict(entry: WebglPoolEntry): void {
    activeEntries.delete(entry.token);
    standbyEntries.set(entry.token, entry);
    try {
        entry.evictToCss();
    } catch (error) {
        try {
            promoteStandbyIfPossible();
        } catch (restoreError) {
            console.error("[LiquidGlass] WebGL rollback failed", restoreError);
        }
        throw error;
    }
}

export function acquireWebglSlot(entry: WebglPoolEntry, allowEvictVisible = !useSmallMemoryBudget()): boolean {
    const maxContexts = resolveMaxActiveContexts();
    touchSlot(entry);
    standbyEntries.delete(entry.token);

    if (activeEntries.has(entry.token)) {
        return true;
    }

    if (activeEntries.size < maxContexts) {
        activeEntries.set(entry.token, entry);
        return true;
    }

    if (!entry.isVisible) {
        standbyEntries.set(entry.token, entry);
        return false;
    }

    const candidate = findEvictionCandidate(allowEvictVisible);
    if (!candidate) {
        standbyEntries.set(entry.token, entry);
        return false;
    }

    try {
        evict(candidate);
    } catch (error) {
        if (!activeEntries.has(entry.token) && !standbyEntries.has(entry.token)) unlinkVisible(entry.token);
        throw error;
    }
    // The evicted controller can re-enter acquisition via onEngineChange.
    if (activeEntries.has(entry.token)) return true;
    if (standbyEntries.has(entry.token)) return false;
    // Only a visible request can evict. A nested release removes its recency
    // link even though the incoming slot has not yet entered either map.
    if (!visibleLinks.has(entry.token)) {
        promoteStandbyIfPossible();
        return false;
    }

    if (activeEntries.size < maxContexts) {
        activeEntries.set(entry.token, entry);
        return true;
    }

    standbyEntries.set(entry.token, entry);
    return false;
}

export function updateWebglSlotVisibility(entry: WebglPoolEntry, isVisible: boolean): void {
    entry.isVisible = isVisible;
    if (!standbyEntries.has(entry.token) && !activeEntries.has(entry.token)) return;
    touchSlot(entry);

    if (isVisible) {
        if (standbyEntries.has(entry.token)) {
            if (activeEntries.size < resolveMaxActiveContexts() || findEvictionCandidate(false) !== null) {
                restoreStandby(entry);
            }
        }
        return;
    }

    if (activeEntries.has(entry.token)) {
        const waitingVisible = findBestStandbyCandidate();
        if (waitingVisible) {
            evict(entry);
            promoteStandbyIfPossible();
        }
    }
}

export function isWebglSlotOnStandby(entry: WebglPoolEntry): boolean {
    return standbyEntries.has(entry.token);
}

export function releaseWebglSlot(entry: WebglPoolEntry, removeStandby = true): void {
    const wasActive = activeEntries.delete(entry.token);
    if (removeStandby) {
        standbyEntries.delete(entry.token);
    }
    if (wasActive || removeStandby) unlinkVisible(entry.token);
    if (wasActive) {
        promoteStandbyIfPossible();
    }
}
