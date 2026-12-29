import { mergeGlassOptions } from "./config.js";
import { createLiquidGlass, createLiquidGlassController } from "./controller.js";
import { getMediaQueries, observeSharedElementResize } from "./observer.js";
import { registerGlassRuntimeClassSync } from "./runtimeClasses.js";
import { buildSpringPropagator, type SpringPropagator } from "./spring.js";
import { ensureGlassStyles } from "./styles.js";
import type {
    GlassEngine,
    LiquidGlassInstance,
    LiquidGlassOptions,
    LiquidGlassSwitchInstance,
    LiquidGlassSwitchOptions,
} from "./types.js";

const POSITION_STIFFNESS = 540;
const POSITION_DAMPING = 40;

const SWELL_STIFFNESS = 590;
const SWELL_DAMPING = 35;
const SWELL_PEAK = 1.10;
const MOUSE_SWELL = 1.055;
const INV_SWELL_SPAN = 1 / (SWELL_PEAK - 1);
const FLIGHT_SWELL_COEFF = 0.045 / 800;
const TAP_HOP_DURATION_MS = 50;

const WOBBLE_STIFFNESS = 620;
const WOBBLE_DAMPING = 31;
const WOBBLE_MAX_STRETCH = 0.075;
const WOBBLE_MAX_SQUASH = -0.055;
const WOBBLE_IMPACT_FACTOR = 0.00009;

const DRAG_THRESHOLD_PX = 4;
const RUBBER_OVERDRAG_RANGE_PX = 38;
const CONTAINER_PADDING_PX = 4;
const FALLBACK_ITEM_WIDTH_PX = 96;
const FALLBACK_ITEM_HEIGHT_PX = 40;
const DEFAULT_ITEM_SELECTOR = "[data-switch-item], .lg-switch-item, button, a, [role='tab']";

const LUT_DT_MIN = 0.002;
const LUT_DT_MAX = 0.034;
const LUT_SLOTS = 128;
const LUT_INV_STEP = LUT_SLOTS / (LUT_DT_MAX - LUT_DT_MIN);

const SWITCH_GLASS_OWN_OPTION_KEYS = new Set([
    "value",
    "defaultValue",
    "orientation",
    "itemSelector",
    "gliderElement",
    "trackOptions",
    "gliderOptions",
    "onChange",
]);

interface SwitchItemAnchor {
    element: HTMLElement;
    value: string;
    left: number;
    width: number;
    index: number;
    labelEl: HTMLElement | null;
    labelRelLeft: number;
    labelWidth: number;
    iconEl: SVGElement | null;
    iconRelLeft: number;
    iconWidth: number;
    lastCoverageQuant: number;
    lastHitStartQuant: number;
    lastHitEndQuant: number;
    lastLabelStartQuant: number;
    lastLabelEndQuant: number;
    lastIconCovQuant: number;
    lastLitState: number;
}

function buildOscillatorPropagator(
    stiffness: number,
    damping: number,
    dt: number,
): SpringPropagator {
    return buildSpringPropagator(dt, { stiffness, gamma: damping * 0.5 });
}

type SwitchPropagatorTuple = readonly [SpringPropagator, SpringPropagator, SpringPropagator, number];
const SHARED_SWITCH_PROPAGATOR_LUT: Array<SwitchPropagatorTuple | undefined> = new Array(LUT_SLOTS + 1);
const DEFAULT_SWITCH_PROPAGATOR_TUPLE: SwitchPropagatorTuple = [
    buildOscillatorPropagator(POSITION_STIFFNESS, POSITION_DAMPING, 1 / 60),
    buildOscillatorPropagator(SWELL_STIFFNESS, SWELL_DAMPING, 1 / 60),
    buildOscillatorPropagator(WOBBLE_STIFFNESS, WOBBLE_DAMPING, 1 / 60),
    Math.exp(-12 * (1 / 60)),
];

function getSharedSwitchPropagator(slot: number): SwitchPropagatorTuple {
    let entry = SHARED_SWITCH_PROPAGATOR_LUT[slot];
    if (!entry) {
        const quantizedDt = LUT_DT_MIN + slot / LUT_INV_STEP;
        entry = [
            buildOscillatorPropagator(POSITION_STIFFNESS, POSITION_DAMPING, quantizedDt),
            buildOscillatorPropagator(SWELL_STIFFNESS, SWELL_DAMPING, quantizedDt),
            buildOscillatorPropagator(WOBBLE_STIFFNESS, WOBBLE_DAMPING, quantizedDt),
            Math.exp(-12 * quantizedDt),
        ];
        SHARED_SWITCH_PROPAGATOR_LUT[slot] = entry;
    }
    return entry;
}

function applyRubberResistance(overflow: number, range = RUBBER_OVERDRAG_RANGE_PX): number {
    if (overflow <= 0) {
        return 0;
    }
    return (1 - 1 / ((overflow * 0.55) / range + 1)) * range;
}

function stripSwitchOwnOptions(
    options: Partial<LiquidGlassSwitchOptions>,
): Partial<LiquidGlassOptions> {
    const glassOptions: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(options)) {
        if (!SWITCH_GLASS_OWN_OPTION_KEYS.has(key) && entry !== undefined) {
            glassOptions[key] = entry;
        }
    }
    return glassOptions as Partial<LiquidGlassOptions>;
}

function updateGlassPart(
    instance: LiquidGlassInstance,
    previous: LiquidGlassOptions,
    next: LiquidGlassOptions,
): void {
    const patch: Partial<LiquidGlassOptions> = {};
    const keys = new Set([...Object.keys(previous), ...Object.keys(next)] as (keyof LiquidGlassOptions)[]);
    for (const key of keys) {
        if (!Object.is(previous[key], next[key])) Object.assign(patch, { [key]: next[key] });
    }
    if (Object.keys(patch).length > 0) instance.update(patch);
}

function resolveItemValue(item: HTMLElement, index: number): string {
    const attrValue = item.dataset.switchValue || item.dataset.value;
    if (attrValue) return attrValue;
    const textValue = item.textContent?.trim();
    if (textValue && textValue.length > 0) {
        return textValue;
    }
    return String(index);
}

function findSpatialSegmentIndex(posPx: number, spatialAnchors: SwitchItemAnchor[]): number {
    if (posPx <= spatialAnchors[0]!.left) {
        return 0;
    }
    const maxSegment = spatialAnchors.length - 2;
    if (posPx >= spatialAnchors[maxSegment]!.left) {
        return maxSegment;
    }
    let low = 0;
    let high = maxSegment;
    while (low < high) {
        const mid = (low + high + 1) >> 1;
        if (spatialAnchors[mid]!.left <= posPx) {
            low = mid;
        } else {
            high = mid - 1;
        }
    }
    return low;
}

function computeMidpointDetent(rawPos: number, spatialAnchors: SwitchItemAnchor[]): number {
    if (spatialAnchors.length < 2) {
        return rawPos;
    }

    const segmentIndex = findSpatialSegmentIndex(rawPos, spatialAnchors);
    const segmentStart = spatialAnchors[segmentIndex]!.left;
    const segmentEnd = spatialAnchors[segmentIndex + 1]!.left;
    const segmentSpan = segmentEnd - segmentStart;
    if (segmentSpan <= 0) {
        return rawPos;
    }

    const normSegment = (rawPos - segmentStart) / segmentSpan;
    if (normSegment > 0.35 && normSegment < 0.65) {
        const detentOffset = (normSegment - 0.5) / 0.15;
        const oneMinusSquared = 1 - detentOffset * detentOffset;
        const deflection = segmentSpan * 0.05 * (oneMinusSquared * oneMinusSquared) * detentOffset;
        return rawPos + deflection;
    }

    return rawPos;
}

function interpolateGliderWidth(posPx: number, spatialAnchors: SwitchItemAnchor[]): number {
    if (spatialAnchors.length === 0) {
        return FALLBACK_ITEM_WIDTH_PX;
    }
    if (spatialAnchors.length === 1 || posPx <= spatialAnchors[0]!.left) {
        return spatialAnchors[0]!.width;
    }

    const lastAnchor = spatialAnchors[spatialAnchors.length - 1]!;
    if (posPx >= lastAnchor.left) {
        return lastAnchor.width;
    }

    const segmentIndex = findSpatialSegmentIndex(posPx, spatialAnchors);
    const startAnchor = spatialAnchors[segmentIndex]!;
    const endAnchor = spatialAnchors[segmentIndex + 1]!;
    const span = endAnchor.left - startAnchor.left;
    const fraction = span > 0 ? Math.max(0, Math.min(1, (posPx - startAnchor.left) / span)) : 0;
    return startAnchor.width + (endAnchor.width - startAnchor.width) * fraction;
}

function isItemDisabled(el?: HTMLElement | null): boolean {
    if (!el) return false;
    // Native :disabled includes disabled fieldsets and the first legend exception.
    if (el.hasAttribute("disabled")) return true;
    if ("form" in el ? el.matches(":disabled") : (el as HTMLButtonElement).disabled === true) return true;
    const className = el.className;
    if (
        typeof className === "string" &&
        className.includes("disabled") &&
        (el.classList.contains("disabled") || el.classList.contains("is-disabled"))
    ) {
        return true;
    }
    return el.getAttribute("aria-disabled") === "true";
}

function findClosestAnchorIndex(
    posPx: number,
    spatialAnchors: SwitchItemAnchor[],
    anchors: SwitchItemAnchor[],
    fallbackIndex = 0,
): number {
    const count = spatialAnchors.length;
    if (count === 0) {
        return fallbackIndex;
    }
    if (count === 1) {
        const onlyAnchor = spatialAnchors[0]!;
        return !isItemDisabled(onlyAnchor.element) ? onlyAnchor.index : fallbackIndex;
    }

    let low = 0;
    let high = count;
    while (low < high) {
        const mid = (low + high) >> 1;
        if (spatialAnchors[mid]!.left < posPx) {
            low = mid + 1;
        } else {
            high = mid;
        }
    }

    let leftAnchor: SwitchItemAnchor | null = null;
    for (let leftCursor = low - 1; leftCursor >= 0; leftCursor -= 1) {
        const candidate = spatialAnchors[leftCursor]!;
        if (!isItemDisabled(candidate.element)) {
            leftAnchor = candidate;
            break;
        }
    }

    let rightAnchor: SwitchItemAnchor | null = null;
    for (let rightCursor = low; rightCursor < count; rightCursor += 1) {
        const candidate = spatialAnchors[rightCursor]!;
        if (!isItemDisabled(candidate.element)) {
            rightAnchor = candidate;
            break;
        }
    }

    if (leftAnchor && rightAnchor) {
        const leftDist = Math.abs(leftAnchor.left - posPx);
        const rightDist = Math.abs(rightAnchor.left - posPx);
        if (leftDist < rightDist) {
            return leftAnchor.index;
        }
        if (rightDist < leftDist) {
            return rightAnchor.index;
        }
        return leftAnchor.index <= rightAnchor.index ? leftAnchor.index : rightAnchor.index;
    }
    if (leftAnchor) {
        return leftAnchor.index;
    }
    if (rightAnchor) {
        return rightAnchor.index;
    }

    if (fallbackIndex >= 0 && fallbackIndex < anchors.length && !isItemDisabled(anchors[fallbackIndex]!.element)) {
        return fallbackIndex;
    }
    for (let idx = 0; idx < anchors.length; idx += 1) {
        if (!isItemDisabled(anchors[idx]!.element)) {
            return idx;
        }
    }
    return fallbackIndex;
}

function saveInlineStyles(element: HTMLElement, properties: string[]): () => void {
    const { style } = element;
    const saved = properties.map((name) => ({
        name,
        value: style.getPropertyValue(name),
        priority: style.getPropertyPriority(name),
    }));
    return () => {
        for (const { name, value, priority } of saved) {
            if (value) style.setProperty(name, value, priority);
            else style.removeProperty(name);
        }
    };
}

export function createGlassSwitch(
    element: HTMLElement,
    options: LiquidGlassSwitchOptions = {},
): LiquidGlassSwitchInstance {
    let itemSelector = options.itemSelector ?? DEFAULT_ITEM_SELECTOR;
    // Let the browser reject malformed selectors before installing either controller.
    if (itemSelector !== DEFAULT_ITEM_SELECTOR) element.querySelector(itemSelector);
    if (options.injectStyles !== false) {
        ensureGlassStyles(element, { nonce: options.styleNonce });
    }
    const hadSwitchClass = element.classList.contains("lg-switch");
    const restoreSweep = saveInlineStyles(element, ["--sweep"]);
    const assignedRole = !element.getAttribute("role");
    const originalAriaOrientation = element.getAttribute("aria-orientation");

    let isVertical = options.orientation === "vertical";
    const syncOrientationAttribute = (): void => {
        if (isVertical) {
            element.setAttribute("data-lg-switch-orientation", "vertical");
            element.setAttribute("aria-orientation", "vertical");
        } else {
            element.removeAttribute("data-lg-switch-orientation");
            element.setAttribute("aria-orientation", "horizontal");
        }
    };

    const ownerDoc = element.ownerDocument ?? document;
    const existingTrack = element.querySelector<HTMLElement>(":scope > .lg-switch-track");
    const createdTrack = !existingTrack;
    const trackEl: HTMLElement = existingTrack ?? ownerDoc.createElement("span");
    const existingGlider =
        options.gliderElement ??
        element.querySelector<HTMLElement>(":scope > .lg-switch-glider");
    const createdGlider = !existingGlider;
    const gliderEl: HTMLElement = existingGlider ?? ownerDoc.createElement("span");
    const hadGliderClass = gliderEl.classList.contains("lg-switch-glider");
    const restoreGliderStyles = existingGlider && saveInlineStyles(existingGlider, [
        "--p", "transform", "width", "height", "left", "top", "opacity",
    ]);

    let onChangeCallback = options.onChange;
    let userOnEngineChange = options.onEngineChange;
    let isSwitchInitialized = false;
    let isGliderHighlightActive = false;
    let appliedGliderHighlight: number | null = null;
    let syncingGliderHighlight = false;
    let trackGlass: LiquidGlassInstance;
    let gliderGlass: ReturnType<typeof createLiquidGlassController>;

    function syncGliderHighlightForEngine(engine: GlassEngine): void {
        if (!gliderGlass || syncingGliderHighlight) return;
        const baseHighlight = gliderOptions.highlight ?? 0.62;
        const desiredHighlight = engine === "webgl" && !isGliderHighlightActive ? 0 : baseHighlight;
        if (appliedGliderHighlight === desiredHighlight) return;
        appliedGliderHighlight = desiredHighlight;
        syncingGliderHighlight = true;
        try {
            gliderGlass.update({ highlight: desiredHighlight });
        } finally {
            syncingGliderHighlight = false;
        }
    }

    function syncGlassAttribute(nextEngine: GlassEngine): void {
        if (isDestroyed) return;
        if (nextEngine === "css") {
            element.removeAttribute("data-lg-switch-glass");
        } else {
            element.setAttribute("data-lg-switch-glass", "1");
        }
        syncGliderHighlightForEngine(nextEngine);
        if (isSwitchInitialized) {
            renderGliderTransform(true);
        }
    }

    let switchOptions = options;
    const onGliderEngineChange = (nextEngine: GlassEngine): void => {
        syncGlassAttribute(nextEngine);
        userOnEngineChange?.(nextEngine);
    };

    function resolvePartOptions(glider: boolean): LiquidGlassOptions {
        const base: LiquidGlassOptions = {
            adaptiveRefraction: true,
            refractionDirection: isVertical ? "vertical" : "horizontal",
            ior: glider ? 1.48 : 1.32,
            bezel: glider ? 10 : 8,
            thickness: glider ? 28 : 20,
            scaleRatio: glider ? 2.1 : 1.05,
            maxScaleMultiplier: glider ? 2.8 : 1.8,
            tintOpacity: glider ? 0.07 : 0.06,
            highlight: glider ? 0.62 : 0.48,
            ...stripSwitchOwnOptions(switchOptions),
            blur: 0,
            pill: true,
        };
        const overrides = glider ? switchOptions.gliderOptions : switchOptions.trackOptions;
        const part = mergeGlassOptions(base, overrides ?? {});
        return {
            ...part,
            sceneElement: glider
                ? (part.sceneElement ?? (part.sceneCanvas ? null : element))
                : part.sceneElement,
            onEngineChange: glider ? onGliderEngineChange : undefined,
            interactive: false,
            draggable: false,
            coalesce: false,
        };
    }

    let trackOptions = resolvePartOptions(false);
    let gliderOptions = resolvePartOptions(true);

    function syncGliderWebglHighlight(active: boolean): void {
        if (isGliderHighlightActive === active) return;
        isGliderHighlightActive = active;
        syncGliderHighlightForEngine(gliderGlass.engine);
    }

    const { reducedMotionQuery } = getMediaQueries();
    const isMotionReduced = () => gliderEl.hasAttribute("data-lg-lite") || Boolean(reducedMotionQuery?.matches);

    let lastPropagatorDt = -1;
    let lastPropagatorSlot = -1;
    let posProp: SpringPropagator = DEFAULT_SWITCH_PROPAGATOR_TUPLE[0];
    let swellProp: SpringPropagator = DEFAULT_SWITCH_PROPAGATOR_TUPLE[1];
    let wobbleProp: SpringPropagator = DEFAULT_SWITCH_PROPAGATOR_TUPLE[2];
    let cachedDragDecay = DEFAULT_SWITCH_PROPAGATOR_TUPLE[3];

    function syncPropagator(dt: number): void {
        if (dt === lastPropagatorDt) {
            return;
        }
        lastPropagatorDt = dt;

        if (dt >= LUT_DT_MIN && dt <= LUT_DT_MAX) {
            const slot = ((dt - LUT_DT_MIN) * LUT_INV_STEP + 0.5) | 0;
            if (slot === lastPropagatorSlot) {
                return;
            }
            lastPropagatorSlot = slot;
            const entry = getSharedSwitchPropagator(slot);
            posProp = entry[0];
            swellProp = entry[1];
            wobbleProp = entry[2];
            cachedDragDecay = entry[3];
            return;
        }

        lastPropagatorSlot = -1;
        posProp = buildOscillatorPropagator(POSITION_STIFFNESS, POSITION_DAMPING, dt);
        swellProp = buildOscillatorPropagator(SWELL_STIFFNESS, SWELL_DAMPING, dt);
        wobbleProp = buildOscillatorPropagator(WOBBLE_STIFFNESS, WOBBLE_DAMPING, dt);
        cachedDragDecay = Math.exp(-12 * dt);
    }

    let anchors: SwitchItemAnchor[] = [];
    let spatialAnchors: SwitchItemAnchor[] = [];
    let enabledAnchors: SwitchItemAnchor[] = [];
    let enabledSpatialAnchors: SwitchItemAnchor[] = [];
    const anchorByElement = new Map<HTMLElement, SwitchItemAnchor>();
    const anchorIndexByValue = new Map<string, number>();
    const itemResizeSubscriptions = new Map<HTMLElement, () => void>();
    const managedSelection = new WeakMap<HTMLElement, {
        wasActive: boolean;
        attribute: "aria-selected" | "aria-pressed" | null;
        originalValue: string | null;
    }>();
    let layoutRefreshRaf: number | null = null;
    let layoutChangedWhilePressed = false;
    let currentIndex = 0;
    let pendingWantedValue: string | undefined = options.value ?? options.defaultValue;
    let baseOffsetLeft = CONTAINER_PADDING_PX;

    let posX = 0;
    let velX = 0;
    let targetPosX = 0;

    let swell = 1.0;
    let velSwell = 0;
    let targetSwell = 1.0;
    let holdSwellUntil = 0;

    let wobble = 0;
    let velWobble = 0;
    let targetWobble = 0;
    let prevVelX = 0;

    let smoothedDragVel = 0;
    let lastPointerX = 0;
    let lastPointerTime = 0;

    let isPointerDown = false;
    let isDragging = false;
    let activePointerId = -1;
    let activeDragWindow: Window | null = null;
    let startPointerX = 0;
    let dragStartTime = 0;
    let dragAnchorX = 0;
    let preventClickUntil = 0;

    let lastP = -1;
    let lastTxQuant = -999999;
    let lastWidthQuant = -1;
    let lastSxQuant = -1;
    let lastSyQuant = -1;
    let lastSweepQuant = -999999;
    let lastHighlightIndex = -1;
    let coveredStart = 0;
    let coveredEnd = 0;
    let rightmostEdges: number[] = [];
    let maxLeftOverflow = 0;
    let cachedTravelSpan = FALLBACK_ITEM_WIDTH_PX;

    let rafId = 0;
    let lastFrameTime = 0;
    let isDestroyed = false;

    function getHostWindow(): Window | null {
        return element.ownerDocument?.defaultView ?? (typeof window !== "undefined" ? window : null);
    }

    function restoreSelectionAttribute(item: HTMLElement, attribute: string, value: string | null): void {
        if (value === null) item.removeAttribute(attribute);
        else item.setAttribute(attribute, value);
    }

    function clearAnchorState(anchor: SwitchItemAnchor): void {
        const selection = managedSelection.get(anchor.element);
        if (selection) {
            anchor.element.classList.toggle("active", selection.wasActive);
            if (selection.attribute) {
                restoreSelectionAttribute(anchor.element, selection.attribute, selection.originalValue);
            }
            managedSelection.delete(anchor.element);
        }
        anchor.element.style.removeProperty("--lg-switch-coverage");
        anchor.element.style.removeProperty("--lg-switch-hit-start");
        anchor.element.style.removeProperty("--lg-switch-hit-end");
        anchor.element.style.removeProperty("--lg-switch-icon-coverage");
        if (anchor.labelEl) {
            anchor.labelEl.removeAttribute("data-lg-switch-lit");
            anchor.labelEl.style.removeProperty("--lg-switch-label-hit-start");
            anchor.labelEl.style.removeProperty("--lg-switch-label-hit-end");
        }
    }

    function resolveHitAnchor(target: HTMLElement | null): SwitchItemAnchor | null {
        let cursor: HTMLElement | null = target;
        while (cursor && cursor !== element) {
            const found = anchorByElement.get(cursor);
            if (found) {
                return found;
            }
            cursor = cursor.parentElement;
        }
        return null;
    }

    function measureAnchors(): void {
        // A full measurement includes any DOM changes awaiting observer delivery.
        switchMutationObserver?.takeRecords();
        if (switchMutationObserver && enclosingFieldsetsChanged()) observeSwitchMutations();
        const previousSelection = anchors[currentIndex]?.element;
        const rawNodeList = element.querySelectorAll<HTMLElement>(itemSelector);
        const candidateSet = new Set<HTMLElement>();
        const candidates: HTMLElement[] = [];
        let hasLayoutGeometry = false;

        for (let idx = 0; idx < rawNodeList.length; idx += 1) {
            const candidate = rawNodeList[idx]!;
            if (
                candidate === gliderEl ||
                candidate === trackEl ||
                gliderEl.contains(candidate) ||
                trackEl.contains(candidate)
            ) {
                continue;
            }
            let ancestor = candidate.parentElement;
            let isNested = false;
            while (ancestor && ancestor !== element) {
                if (candidateSet.has(ancestor)) {
                    isNested = true;
                    break;
                }
                ancestor = ancestor.parentElement;
            }
            if (isNested) continue;
            candidateSet.add(candidate);
            candidates.push(candidate);
            if (hasLayoutGeometry) continue;
            const extent = isVertical ? candidate.offsetHeight : candidate.offsetWidth;
            const coord = isVertical ? candidate.offsetTop : candidate.offsetLeft;
            if (extent > 0 || coord > 0) {
                hasLayoutGeometry = true;
            }
        }

        for (let idx = 0; idx < anchors.length; idx += 1) {
            const previousAnchor = anchors[idx]!;
            if (!candidateSet.has(previousAnchor.element)) {
                clearAnchorState(previousAnchor);
            }
        }

        for (const [item, unsubscribe] of itemResizeSubscriptions) {
            if (!candidateSet.has(item)) {
                unsubscribe();
                itemResizeSubscriptions.delete(item);
            }
        }
        if (typeof ResizeObserver === "function") {
            for (const item of candidates) {
                if (!itemResizeSubscriptions.has(item)) {
                    itemResizeSubscriptions.set(item, observeSharedElementResize(item, scheduleLayoutRefresh));
                }
            }
        }

        lastHighlightIndex = -1;
        coveredStart = 0;
        coveredEnd = candidates.length;
        rightmostEdges = [];
        maxLeftOverflow = 0;

        const fallbackItemSpan = isVertical ? FALLBACK_ITEM_HEIGHT_PX : FALLBACK_ITEM_WIDTH_PX;

        if (candidates.length === 0) {
            anchorByElement.clear();
            anchorIndexByValue.clear();
            anchors = [];
            spatialAnchors = [];
            enabledAnchors = [];
            enabledSpatialAnchors = [];
            currentIndex = 0;
            targetPosX = 0;
            baseOffsetLeft = CONTAINER_PADDING_PX;
            if (isVertical) {
                gliderEl.style.left = "";
                gliderEl.style.top = `${baseOffsetLeft}px`;
            } else {
                gliderEl.style.top = "";
                gliderEl.style.left = `${baseOffsetLeft}px`;
            }
            gliderEl.style.opacity = "0";
            return;
        }

        const firstOffset = isVertical ? candidates[0]!.offsetTop : candidates[0]!.offsetLeft;
        baseOffsetLeft = hasLayoutGeometry ? firstOffset : CONTAINER_PADDING_PX;

        const nextAnchors = new Array<SwitchItemAnchor>(candidates.length);
        enabledAnchors = [];
        let isMonotonicLeft = true;
        let previousLeft = -Infinity;

        for (let idx = 0; idx < candidates.length; idx += 1) {
            const item = candidates[idx]!;
            const rawExtent = isVertical ? item.offsetHeight : item.offsetWidth;
            const rawCoord = isVertical ? item.offsetTop : item.offsetLeft;
            const width =
                hasLayoutGeometry && rawExtent > 0
                    ? rawExtent
                    : fallbackItemSpan;
            const left =
                hasLayoutGeometry
                    ? rawCoord - baseOffsetLeft
                    : idx * fallbackItemSpan;
            const resolvedLeft = left;
            const itemValue = resolveItemValue(item, idx);
            const labelEl = item.querySelector<HTMLElement>(":scope > span, span");
            const iconEl = item.querySelector<SVGElement>(":scope > svg, svg");
            let labelRelLeft = 0;
            let labelWidth = 0;
            let iconRelLeft = 0;
            let iconWidth = 0;

            if (hasLayoutGeometry && (labelEl || iconEl)) {
                const itemRect = item.getBoundingClientRect?.();
                const rectExtent = itemRect ? (isVertical ? itemRect.height : itemRect.width) : 0;
                const rectScale = rectExtent > 0 ? width / rectExtent : 1;
                if (labelEl) {
                    const labelExtent = isVertical ? labelEl.offsetHeight : labelEl.offsetWidth;
                    const labelOffsetParent = labelEl.offsetParent;
                    if (labelExtent > 0 && (labelOffsetParent === item || labelOffsetParent === null)) {
                        labelRelLeft = isVertical ? labelEl.offsetTop : labelEl.offsetLeft;
                        labelWidth = labelExtent;
                    } else if (itemRect && rectExtent > 0) {
                        const labelRect = labelEl.getBoundingClientRect?.();
                        const labelRectExtent = labelRect
                            ? isVertical
                                ? labelRect.height
                                : labelRect.width
                            : 0;
                        if (labelRect && labelRectExtent > 0) {
                            const itemOrigin = isVertical ? itemRect.top : itemRect.left;
                            const labelOrigin = isVertical ? labelRect.top : labelRect.left;
                            labelRelLeft = (labelOrigin - itemOrigin) * rectScale;
                            labelWidth = labelRectExtent * rectScale;
                        }
                    }
                }
                if (iconEl && itemRect && rectExtent > 0) {
                    const iconRect = iconEl.getBoundingClientRect?.();
                    const iconRectExtent = iconRect
                        ? isVertical
                            ? iconRect.height
                            : iconRect.width
                        : 0;
                    if (iconRect && iconRectExtent > 0) {
                        const itemOrigin = isVertical ? itemRect.top : itemRect.left;
                        const iconOrigin = isVertical ? iconRect.top : iconRect.left;
                        iconRelLeft = (iconOrigin - itemOrigin) * rectScale;
                        iconWidth = iconRectExtent * rectScale;
                    }
                }
            }

            const prevAnchor = anchorByElement.get(item);
            const sameLabelEl = prevAnchor !== undefined && prevAnchor.labelEl === labelEl;
            const sameIconEl = prevAnchor !== undefined && prevAnchor.iconEl === iconEl;
            if (prevAnchor?.labelEl && !sameLabelEl) {
                prevAnchor.labelEl.removeAttribute("data-lg-switch-lit");
                prevAnchor.labelEl.style.removeProperty("--lg-switch-label-hit-start");
                prevAnchor.labelEl.style.removeProperty("--lg-switch-label-hit-end");
            }
            const anchor: SwitchItemAnchor = {
                element: item,
                value: itemValue,
                left: resolvedLeft,
                width,
                index: idx,
                labelEl,
                labelRelLeft,
                labelWidth,
                iconEl,
                iconRelLeft,
                iconWidth,
                lastCoverageQuant: prevAnchor ? prevAnchor.lastCoverageQuant : -1,
                lastHitStartQuant: prevAnchor ? prevAnchor.lastHitStartQuant : -1,
                lastHitEndQuant: prevAnchor ? prevAnchor.lastHitEndQuant : -1,
                lastLabelStartQuant: sameLabelEl ? prevAnchor.lastLabelStartQuant : -1,
                lastLabelEndQuant: sameLabelEl ? prevAnchor.lastLabelEndQuant : -1,
                lastIconCovQuant: sameIconEl ? prevAnchor.lastIconCovQuant : -1,
                lastLitState: sameLabelEl ? prevAnchor.lastLitState : -1,
            };
            nextAnchors[idx] = anchor;
            if (!isItemDisabled(item)) enabledAnchors.push(anchor);
            if (resolvedLeft < previousLeft) {
                isMonotonicLeft = false;
            }
            previousLeft = resolvedLeft;
        }

        gliderEl.style.opacity = "";
        if (isVertical) {
            gliderEl.style.left = "";
            gliderEl.style.top = `${baseOffsetLeft}px`;
        } else {
            gliderEl.style.top = "";
            gliderEl.style.left = `${baseOffsetLeft}px`;
        }

        anchorByElement.clear();
        anchorIndexByValue.clear();
        for (let idx = 0; idx < nextAnchors.length; idx += 1) {
            const anchor = nextAnchors[idx]!;
            anchorByElement.set(anchor.element, anchor);
            if (!anchorIndexByValue.has(anchor.value)) {
                anchorIndexByValue.set(anchor.value, idx);
            }
        }

        anchors = nextAnchors;

        const previousIndex = previousSelection ? anchorByElement.get(previousSelection)?.index : undefined;
        currentIndex = previousIndex ?? Math.min(currentIndex, anchors.length - 1);

        if (pendingWantedValue !== undefined) {
            const match = anchorIndexByValue.get(pendingWantedValue);
            if (match !== undefined && !isItemDisabled(anchors[match]!.element)) {
                currentIndex = match;
                pendingWantedValue = undefined;
            }
        }

        if (isItemDisabled(anchors[currentIndex]!.element) && enabledAnchors.length > 0) {
            currentIndex = enabledAnchors[0]!.index;
        }

        // Reconcile membership and role changes even while a frame is pending.
        for (const anchor of anchors) syncSelectionAria(anchor);

        spatialAnchors = isMonotonicLeft
            ? anchors
            : [...anchors].sort((first, second) => first.left - second.left);
        enabledSpatialAnchors = isMonotonicLeft
            ? enabledAnchors
            : [...enabledAnchors].sort((first, second) => first.left - second.left);
        if (hasLayoutGeometry) {
            anchorsDirty = false;
        }
        if (spatialAnchors.length < 2) {
            cachedTravelSpan = spatialAnchors[0]?.width ?? FALLBACK_ITEM_WIDTH_PX;
        } else {
            const span = spatialAnchors[spatialAnchors.length - 1]!.left - spatialAnchors[0]!.left;
            cachedTravelSpan = span > 0 ? span : spatialAnchors[0]!.width;
        }
        if (spatialAnchors.length > 8) {
            let rightmost = -Infinity;
            for (const anchor of spatialAnchors) {
                maxLeftOverflow = Math.max(maxLeftOverflow, -anchor.labelRelLeft, -anchor.iconRelLeft);
                rightmost = Math.max(
                    rightmost,
                    anchor.left + Math.max(
                        anchor.width,
                        anchor.labelRelLeft + anchor.labelWidth,
                        anchor.iconRelLeft + anchor.iconWidth,
                    ),
                );
                rightmostEdges.push(rightmost);
            }
        }
    }

    function getTravelSpan(): number {
        return cachedTravelSpan;
    }

    function resolveManagedAriaAttribute(item: HTMLElement): "aria-selected" | "aria-pressed" | null {
        const itemRole = item.getAttribute("role")?.trim().toLowerCase() ?? "";
        const containerRole = element.getAttribute("role")?.trim().toLowerCase() ?? "";
        if (itemRole === "tab" || itemRole === "option" || containerRole === "tablist") {
            return "aria-selected";
        }
        if (item.tagName === "BUTTON" || itemRole === "button") {
            return "aria-pressed";
        }
        return null;
    }

    function syncSelectionAria(anchor: SwitchItemAnchor): void {
        const item = anchor.element;
        const desiredAttr = resolveManagedAriaAttribute(item);
        const previous = managedSelection.get(item);
        if (previous?.attribute !== desiredAttr) {
            if (previous?.attribute) {
                restoreSelectionAttribute(item, previous.attribute, previous.originalValue);
            }
            managedSelection.set(item, {
                wasActive: previous?.wasActive ?? item.classList.contains("active"),
                attribute: desiredAttr,
                originalValue: desiredAttr && item.getAttribute(desiredAttr),
            });
        }
        const selected = anchor.index === currentIndex ? "true" : "false";
        if (desiredAttr && item.getAttribute(desiredAttr) !== selected) {
            item.setAttribute(desiredAttr, selected);
        }
    }

    function syncVisualHighlight(
        visualPosX = posX,
        visualWidth = interpolateGliderWidth(posX, spatialAnchors),
        visualScaleX = 1,
        force = false,
    ): void {
        if (anchors.length === 0 || spatialAnchors.length === 0) {
            return;
        }

        const travelSpan = getTravelSpan();
        const firstLeft = spatialAnchors[0]!.left;
        const normalizedPos = travelSpan > 0 ? (visualPosX - firstLeft) / travelSpan : 0;
        const clampedNorm = Math.max(0, Math.min(1, normalizedPos));
        const sweepRaw = -150 + clampedNorm * 1300;
        const sweepQuant = (sweepRaw + (sweepRaw >= 0 ? 0.5 : -0.5)) | 0;

        if (force || sweepQuant !== lastSweepQuant) {
            lastSweepQuant = sweepQuant;
            element.style.setProperty("--sweep", `${(sweepQuant * 0.1).toFixed(1)}%`);
        }

        const closestIndex = closestEnabledIndex(visualPosX);
        if (lastHighlightIndex === -1) {
            for (let idx = 0; idx < anchors.length; idx += 1) {
                anchors[idx]!.element.classList.toggle("active", idx === closestIndex);
            }
        } else if (closestIndex !== lastHighlightIndex) {
            anchors[lastHighlightIndex]!.element.classList.remove("active");
            anchors[closestIndex]!.element.classList.add("active");
        }
        lastHighlightIndex = closestIndex;

        if (!force && gliderEl.hasAttribute("data-lg-lite")) return;
        const hasLiquidGlass = gliderGlass.engine !== "css";
        const effectiveScaleX = Math.max(0.5, visualScaleX);
        const gliderCenter = visualPosX + visualWidth * 0.5;
        const halfVisualWidth = visualWidth * effectiveScaleX * 0.5;
        const visualLeft = gliderCenter - halfVisualWidth;
        const visualRight = gliderCenter + halfVisualWidth;
        const fullVisualSpan = Math.max(1, visualRight - visualLeft);
        const lensCapInset = Math.min(fullVisualSpan * 0.14, 7);
        const lensLeft = Math.min(gliderCenter, visualLeft + lensCapInset);
        const lensRight = Math.max(gliderCenter, visualRight - lensCapInset);

        let first = 0;
        let end = spatialAnchors.length;
        if (rightmostEdges.length > 0) {
            let low = 0;
            let high = rightmostEdges.length;
            while (low < high) {
                const mid = (low + high) >> 1;
                if (rightmostEdges[mid]! <= visualLeft) low = mid + 1;
                else high = mid;
            }
            first = low;
            high = spatialAnchors.length;
            while (low < high) {
                const mid = (low + high) >> 1;
                if (spatialAnchors[mid]!.left < visualRight + maxLeftOverflow) low = mid + 1;
                else high = mid;
            }
            end = low;
        }
        const repaintFirst = force ? 0 : Math.min(first, coveredStart);
        const repaintEnd = force ? spatialAnchors.length : Math.max(end, coveredEnd);
        const gapStart = Math.min(end, coveredEnd);
        const gapEnd = Math.max(first, coveredStart);
        coveredStart = first;
        coveredEnd = end;
        for (let idx = repaintFirst; idx < repaintEnd; idx += 1) {
            if (!force && idx === gapStart && gapEnd > gapStart) idx = gapEnd;
            if (idx >= repaintEnd) break;
            const anchor = spatialAnchors[idx]!;
            const itemLeft = anchor.left;
            const itemRight = anchor.left + anchor.width;
            const itemWidth = Math.max(1, anchor.width);
            const overlapStart = Math.max(itemLeft, visualLeft);
            const overlapEnd = Math.min(itemRight, visualRight);
            const overlapWidth = Math.max(0, overlapEnd - overlapStart);
            const maxOverlap = Math.min(itemWidth, fullVisualSpan);
            const coverage = Math.max(0, Math.min(1, overlapWidth / maxOverlap));
            const hitStartPct =
                overlapWidth > 0
                    ? Math.max(
                          0,
                          Math.min(100, ((overlapStart - itemLeft) / itemWidth) * 100),
                      )
                    : 0;
            const hitEndPct =
                overlapWidth > 0
                    ? Math.max(
                          hitStartPct,
                          Math.min(100, ((overlapEnd - itemLeft) / itemWidth) * 100),
                      )
                    : 0;

            const covQuant = (coverage * 1000 + 0.5) | 0;
            const startQuant = (hitStartPct * 10 + 0.5) | 0;
            const endQuant = (hitEndPct * 10 + 0.5) | 0;
            if (force || covQuant !== anchor.lastCoverageQuant) {
                anchor.lastCoverageQuant = covQuant;
                anchor.element.style.setProperty("--lg-switch-coverage", (covQuant * 0.001).toFixed(3));
            }
            if (force || startQuant !== anchor.lastHitStartQuant) {
                anchor.lastHitStartQuant = startQuant;
                anchor.element.style.setProperty(
                    "--lg-switch-hit-start",
                    `${(startQuant * 0.1).toFixed(1)}%`,
                );
            }
            if (force || endQuant !== anchor.lastHitEndQuant) {
                anchor.lastHitEndQuant = endQuant;
                anchor.element.style.setProperty(
                    "--lg-switch-hit-end",
                    `${(endQuant * 0.1).toFixed(1)}%`,
                );
            }

            if (anchor.labelEl) {
                if (hasLiquidGlass && anchor.labelWidth > 0) {
                    const labelLeft = itemLeft + anchor.labelRelLeft;
                    const labelRight = labelLeft + anchor.labelWidth;
                    const labelOverlapStart = Math.max(labelLeft, lensLeft);
                    const labelOverlapEnd = Math.min(labelRight, lensRight);
                    const labelOverlap = Math.max(0, labelOverlapEnd - labelOverlapStart);
                    if (labelOverlap > 0.5) {
                        const labelStartPct = Math.max(
                            0,
                            Math.min(100, ((labelOverlapStart - labelLeft) / anchor.labelWidth) * 100),
                        );
                        const labelEndPct = Math.max(
                            labelStartPct,
                            Math.min(100, ((labelOverlapEnd - labelLeft) / anchor.labelWidth) * 100),
                        );
                        const lStartQuant = (labelStartPct * 10 + 0.5) | 0;
                        const lEndQuant = (labelEndPct * 10 + 0.5) | 0;
                        if (force || anchor.lastLitState !== 1) {
                            anchor.lastLitState = 1;
                            anchor.labelEl.setAttribute("data-lg-switch-lit", "1");
                        }
                        if (force || lStartQuant !== anchor.lastLabelStartQuant) {
                            anchor.lastLabelStartQuant = lStartQuant;
                            anchor.labelEl.style.setProperty(
                                "--lg-switch-label-hit-start",
                                `${(lStartQuant * 0.1).toFixed(1)}%`,
                            );
                        }
                        if (force || lEndQuant !== anchor.lastLabelEndQuant) {
                            anchor.lastLabelEndQuant = lEndQuant;
                            anchor.labelEl.style.setProperty(
                                "--lg-switch-label-hit-end",
                                `${(lEndQuant * 0.1).toFixed(1)}%`,
                            );
                        }
                    } else if (force || anchor.lastLitState !== 0) {
                        anchor.lastLitState = 0;
                        anchor.lastLabelStartQuant = 0;
                        anchor.lastLabelEndQuant = 0;
                        anchor.labelEl.removeAttribute("data-lg-switch-lit");
                        anchor.labelEl.style.setProperty("--lg-switch-label-hit-start", "0.0%");
                        anchor.labelEl.style.setProperty("--lg-switch-label-hit-end", "0.0%");
                    }
                } else if (
                    hasLiquidGlass &&
                    lensRight - lensLeft > 0.5 &&
                    Math.min(itemRight, lensRight) - Math.max(itemLeft, lensLeft) > 0.5
                ) {
                    if (force || anchor.lastLitState !== 2) {
                        anchor.lastLitState = 2;
                        anchor.lastLabelStartQuant = -1;
                        anchor.lastLabelEndQuant = -1;
                        anchor.labelEl.setAttribute("data-lg-switch-lit", "1");
                        anchor.labelEl.style.removeProperty("--lg-switch-label-hit-start");
                        anchor.labelEl.style.removeProperty("--lg-switch-label-hit-end");
                    }
                } else if (force || anchor.lastLitState !== 0) {
                    anchor.lastLitState = 0;
                    anchor.lastLabelStartQuant = 0;
                    anchor.lastLabelEndQuant = 0;
                    anchor.labelEl.removeAttribute("data-lg-switch-lit");
                    anchor.labelEl.style.setProperty("--lg-switch-label-hit-start", "0.0%");
                    anchor.labelEl.style.setProperty("--lg-switch-label-hit-end", "0.0%");
                }
            }

            if (anchor.iconEl) {
                let iconCoverage = 0;
                if (hasLiquidGlass) {
                    const rawIconRatio =
                        anchor.iconWidth > 0
                            ? Math.max(
                                  0,
                                  Math.min(
                                      1,
                                      Math.max(
                                          0,
                                          Math.min(itemLeft + anchor.iconRelLeft + anchor.iconWidth, lensRight) -
                                              Math.max(itemLeft + anchor.iconRelLeft, lensLeft),
                                      ) / anchor.iconWidth,
                                  ),
                              )
                            : coverage;
                    iconCoverage =
                        rawIconRatio <= 0.35
                            ? 0
                            : Math.max(0, Math.min(1, (rawIconRatio - 0.35) / 0.5));
                }
                const iconQuant = (iconCoverage * 1000 + 0.5) | 0;
                if (force || iconQuant !== anchor.lastIconCovQuant) {
                    anchor.lastIconCovQuant = iconQuant;
                    anchor.element.style.setProperty(
                        "--lg-switch-icon-coverage",
                        (iconQuant * 0.001).toFixed(3),
                    );
                }
            }
        }
    }

    function renderGliderTransform(forceWidth = false): void {
        if (isDestroyed || anchors.length === 0) {
            return;
        }

        const widthPx = interpolateGliderWidth(posX, spatialAnchors);
        const widthQuant = (widthPx * 10 + 0.5) | 0;
        const widthChanged = widthQuant !== lastWidthQuant;
        if (forceWidth || widthChanged) {
            lastWidthQuant = widthQuant;
            const extentCss = `${(widthQuant * 0.1).toFixed(1)}px`;
            if (isVertical) {
                gliderEl.style.width = "";
                gliderEl.style.height = extentCss;
            } else {
                gliderEl.style.height = "";
                gliderEl.style.width = extentCss;
            }
        }

        const rawVel = isMotionReduced() ? 0 : isDragging ? smoothedDragVel : velX * 0.001;
        const speedMs = Math.abs(rawVel);
        const direction = rawVel > 0 ? 1 : rawVel < 0 ? -1 : 0;
        const stepSpan =
            anchors.length >= 2
                ? getTravelSpan() / Math.max(1, anchors.length - 1)
                : anchors[0]!.width;
        const lead = direction * Math.min(4, speedMs * 0.03 * stepSpan);

        const clampedWobble = Math.max(
            WOBBLE_MAX_SQUASH,
            Math.min(WOBBLE_MAX_STRETCH, wobble),
        );
        const onePlusWobble = 1 + clampedWobble;
        const scaleX = swell * onePlusWobble;
        const scaleY = swell / onePlusWobble;

        const rawP =
            (swell - 1) * INV_SWELL_SPAN +
            (clampedWobble > 0 ? clampedWobble * 1.5 : -clampedWobble * 2.0);
        const clampedP = Math.max(0, Math.min(1, rawP));
        if (Math.abs(clampedP - lastP) >= 0.015 || (clampedP === 0 && lastP !== 0)) {
            lastP = clampedP;
            gliderEl.style.setProperty("--p", clampedP.toFixed(3));
        }

        const tx = posX + lead;
        const txQuant = (tx * 100 + (tx >= 0 ? 0.5 : -0.5)) | 0;
        const sxQuant = (scaleX * 10000 + 0.5) | 0;
        const syQuant = (scaleY * 10000 + 0.5) | 0;

        if (
            forceWidth ||
            lastHighlightIndex === -1 ||
            widthChanged ||
            txQuant !== lastTxQuant ||
            sxQuant !== lastSxQuant ||
            syQuant !== lastSyQuant
        ) {
            lastTxQuant = txQuant;
            lastSxQuant = sxQuant;
            lastSyQuant = syQuant;
            const translatePx = (txQuant * 0.01).toFixed(2);
            const curSx = (sxQuant * 0.0001).toFixed(4);
            const curSy = (syQuant * 0.0001).toFixed(4);
            gliderEl.style.transform = isVertical
                ? `translate3d(0, ${translatePx}px, 0) scale(${curSy}, ${curSx})`
                : `translate3d(${translatePx}px, 0, 0) scale(${curSx}, ${curSy})`;
            syncVisualHighlight(tx, widthPx, scaleX, forceWidth);
            if (gliderGlass.engine === "webgl" || gliderGlass.engine === "lite") {
                gliderGlass.refreshMotion();
            } else if (forceWidth || widthChanged) {
                gliderGlass.refresh();
            }
        }
    }

    function checkSettled(restingSwell: number, nowMs = performance.now()): boolean {
        if (isDragging && Math.abs(smoothedDragVel) >= 0.005) return false;
        if (nowMs < holdSwellUntil) {
            return false;
        }

        const isPosSettled =
            Math.abs(posX - targetPosX) < 0.2 && Math.abs(velX) < 10;
        const isSwellSettled =
            Math.abs(swell - restingSwell) < 0.005 && Math.abs(velSwell) < 0.05;
        const isWobbleSettled =
            Math.abs(wobble) < 0.004 && Math.abs(velWobble) < 0.04;
        return isPosSettled && isSwellSettled && isWobbleSettled;
    }

    function stepPhysics(dt: number, nowMs = performance.now()): void {
        if (anchors.length === 0) {
            return;
        }

        syncPropagator(dt);
        const isHoldingSwell = nowMs < holdSwellUntil;

        if (!isDragging) {
            const dispPos = posX - targetPosX;
            const currentVel = velX;
            posX = targetPosX + posProp.c00 * dispPos + posProp.c01 * currentVel;
            velX = posProp.c10 * dispPos + posProp.c11 * currentVel;
        }

        const absVelX = Math.abs(velX);
        const flightSwell = 1 + Math.min(absVelX, 800) * FLIGHT_SWELL_COEFF;
        const desiredSwell = isHoldingSwell
            ? Math.max(MOUSE_SWELL, flightSwell)
            : Math.max(targetSwell, flightSwell);

        const dispSwell = swell - desiredSwell;
        const currentVelSwell = velSwell;
        swell = desiredSwell + swellProp.c00 * dispSwell + swellProp.c01 * currentVelSwell;
        velSwell = swellProp.c10 * dispSwell + swellProp.c11 * currentVelSwell;

        if (isDragging) {
            smoothedDragVel *= cachedDragDecay;
        }

        const rawVel = isDragging ? smoothedDragVel : velX * 0.001;
        const speedMs = Math.abs(rawVel);

        if (isDragging) {
            targetWobble = Math.min(WOBBLE_MAX_STRETCH, speedMs * 0.045);
        } else {
            targetWobble = Math.min(WOBBLE_MAX_STRETCH, speedMs * 0.04);
            const distToTarget = Math.abs(posX - targetPosX);
            if (
                distToTarget < 14 &&
                absVelX > 25 &&
                (velX * (targetPosX - posX) <= 0 || absVelX < Math.abs(prevVelX))
            ) {
                velWobble -= WOBBLE_IMPACT_FACTOR * absVelX * (dt * 60);
            }
        }
        prevVelX = velX;

        const dispWobble = wobble - targetWobble;
        const currentVelWobble = velWobble;
        wobble =
            targetWobble +
            wobbleProp.c00 * dispWobble +
            wobbleProp.c01 * currentVelWobble;
        velWobble = wobbleProp.c10 * dispWobble + wobbleProp.c11 * currentVelWobble;

        renderGliderTransform();
    }

    function resetPhysicsState(): void {
        velX = 0;
        swell = 1.0;
        velSwell = 0;
        targetSwell = 1.0;
        holdSwellUntil = 0;
        wobble = 0;
        velWobble = 0;
        targetWobble = 0;
        prevVelX = 0;
        smoothedDragVel = 0;
    }

    function stopLoop(): void {
        if (rafId) {
            if (typeof cancelAnimationFrame === "function") {
                cancelAnimationFrame(rafId);
            }
            rafId = 0;
        }
        element.classList.remove("is-animating");
    }

    function settleGlider(restingSwell = 1): void {
        posX = targetPosX;
        velX = 0;
        swell = restingSwell;
        velSwell = 0;
        wobble = 0;
        velWobble = 0;
        prevVelX = 0;
        renderGliderTransform();
        stopLoop();
    }

    function onReducedMotionChange(): void {
        if (!isMotionReduced()) return;
        holdSwellUntil = 0;
        targetSwell = 1;
        settleGlider();
    }

    function onAnimationFrame(timestamp: number): void {
        rafId = 0;
        if (isDestroyed) {
            return;
        }

        if (anchors.length === 0) {
            posX = 0;
            resetPhysicsState();
            stopLoop();
            return;
        }

        if (isMotionReduced()) {
            onReducedMotionChange();
            return;
        }

        const dt = Math.min(0.064, Math.max(0.001, (timestamp - lastFrameTime) * 0.001));
        lastFrameTime = timestamp;

        stepPhysics(dt, timestamp);

        if (checkSettled(targetSwell, timestamp)) {
            if (isDragging) smoothedDragVel = 0;
            settleGlider(targetSwell);
            return;
        }

        if (typeof requestAnimationFrame === "function") {
            rafId = requestAnimationFrame(onAnimationFrame);
        } else {
            if (isDragging) smoothedDragVel = 0;
            settleGlider(targetSwell);
        }
    }

    function startLoop(): void {
        if (isDestroyed || anchors.length === 0) {
            return;
        }
        if (isMotionReduced()) {
            onReducedMotionChange();
            return;
        }
        if (typeof requestAnimationFrame !== "function") {
            holdSwellUntil = 0;
            settleGlider(targetSwell);
            return;
        }
        if (!rafId) {
            element.classList.add("is-animating");
            lastFrameTime = performance.now();
            rafId = requestAnimationFrame(onAnimationFrame);
        }
    }

    function commitActiveIndex(
        nextIndex: number,
        animate = true,
        emitChange = true,
        fromTapHop = false,
    ): void {
        if (anchors.length === 0) {
            posX = 0;
            resetPhysicsState();
            stopLoop();
            return;
        }

        const boundedIndex = Math.max(0, Math.min(anchors.length - 1, nextIndex));
        const previousIndex = currentIndex;
        currentIndex = boundedIndex;
        // A cancelled gesture settles silently without superseding a pending value.
        if (emitChange) pendingWantedValue = undefined;
        const targetAnchor = anchors[boundedIndex]!;
        targetPosX = targetAnchor.left;
        // Only the visual highlight follows the glider through intermediate items.
        if (boundedIndex !== previousIndex) {
            syncSelectionAria(anchors[previousIndex]!);
            syncSelectionAria(targetAnchor);
        }

        if (!animate || isMotionReduced()) {
            holdSwellUntil = 0;
            settleGlider();
        } else {
            if (fromTapHop) {
                targetSwell = 1.0;
                holdSwellUntil = performance.now() + TAP_HOP_DURATION_MS;
                velWobble += 0.10;
            }
            startLoop();
        }

        if (emitChange && boundedIndex !== previousIndex) {
            onChangeCallback?.(targetAnchor.value, boundedIndex, targetAnchor.element);
        }
    }

    function cleanupWindowPointerListeners(): void {
        const dragWindow = activeDragWindow;
        if (!dragWindow) {
            return;
        }
        activeDragWindow = null;
        dragWindow.removeEventListener("pointermove", handlePointerMove);
        dragWindow.removeEventListener("pointerup", handlePointerEnd);
        dragWindow.removeEventListener("pointercancel", handlePointerCancel);
        dragWindow.removeEventListener("blur", handleWindowBlur);
    }

    function cancelActivePointerGesture(): void {
        if (!isPointerDown && !isDragging && activePointerId === -1 && !activeDragWindow) {
            return;
        }
        cleanupWindowPointerListeners();
        isPointerDown = false;
        isDragging = false;
        smoothedDragVel = 0;
        targetSwell = 1.0;
        holdSwellUntil = 0;
        layoutChangedWhilePressed = false;
        element.classList.remove("is-pressed", "is-dragging");
        syncGliderWebglHighlight(false);
        releaseActivePointerCapture();
    }

    function handlePointerDown(event: PointerEvent): void {
        if (isDestroyed || isPointerDown) {
            return;
        }
        if (event.button !== 0 && event.pointerType === "mouse") {
            return;
        }
        preventClickUntil = 0;

        measureAnchors();
        if (enabledAnchors.length === 0) {
            return;
        }

        const eventTarget = event.target as HTMLElement | null;
        if (eventTarget) {
            const hitAnchor = resolveHitAnchor(eventTarget);
            if (hitAnchor && isItemDisabled(hitAnchor.element)) {
                return;
            }
        }

        isPointerDown = true;
        isDragging = false;
        activePointerId = event.pointerId;
        const pointerCoord = isVertical ? event.clientY : event.clientX;
        startPointerX = pointerCoord;
        lastPointerX = pointerCoord;
        dragStartTime = performance.now();
        lastPointerTime = dragStartTime;
        dragAnchorX = posX;
        smoothedDragVel = 0;

        element.classList.add("is-pressed");
        syncGliderWebglHighlight(true);

        if (!isMotionReduced()) {
            targetSwell = event.pointerType === "touch" || event.pointerType === "pen" ? SWELL_PEAK : MOUSE_SWELL;
            holdSwellUntil = 0;
            startLoop();
        }

        const hostWindow = getHostWindow();
        if (hostWindow) {
            activeDragWindow = hostWindow;
            hostWindow.addEventListener("pointermove", handlePointerMove, { passive: true });
            hostWindow.addEventListener("pointerup", handlePointerEnd);
            hostWindow.addEventListener("pointercancel", handlePointerCancel);
            hostWindow.addEventListener("blur", handleWindowBlur);
        }
    }

    function handlePointerMove(event: PointerEvent): void {
        if (!isPointerDown || isDestroyed) {
            return;
        }
        if (activePointerId !== -1 && event.pointerId !== activePointerId) {
            return;
        }

        const pointerCoord = isVertical ? event.clientY : event.clientX;
        const deltaX = pointerCoord - startPointerX;
        const now = performance.now();
        const elapsedMs = now - lastPointerTime;

        if (!isDragging && Math.abs(deltaX) > DRAG_THRESHOLD_PX) {
            isDragging = true;
            dragAnchorX = posX;
            velX = 0;
            element.classList.add("is-dragging");
            if (activePointerId >= 0) {
                try {
                    element.setPointerCapture(activePointerId);
                } catch {
                    void 0;
                }
            }
        }

        if (elapsedMs >= 4) {
            const rawVel = (pointerCoord - lastPointerX) / elapsedMs;
            const clampedRawVel = Math.max(-3.0, Math.min(3.0, rawVel));
            const velAlpha = 1 - Math.exp(-elapsedMs / 32);
            smoothedDragVel = smoothedDragVel + (clampedRawVel - smoothedDragVel) * velAlpha;
            lastPointerX = pointerCoord;
            lastPointerTime = now;
        }

        if (isDragging && spatialAnchors.length > 0) {
            let rawPos = dragAnchorX + deltaX;
            const minLeft = spatialAnchors[0]!.left;
            const maxLeft = spatialAnchors[spatialAnchors.length - 1]!.left;

            if (rawPos < minLeft) {
                rawPos = minLeft - applyRubberResistance(minLeft - rawPos);
            } else if (rawPos > maxLeft) {
                rawPos = maxLeft + applyRubberResistance(rawPos - maxLeft);
            }

            rawPos = computeMidpointDetent(rawPos, spatialAnchors);
            posX = rawPos;
            targetPosX = rawPos;
            renderGliderTransform();
            if (!rafId && !isMotionReduced()) startLoop();
        }
    }

    function releaseActivePointerCapture(): void {
        if (activePointerId < 0) {
            return;
        }
        try {
            const hasCaptureFn = element.hasPointerCapture;
            if (
                typeof element.releasePointerCapture === "function" &&
                (typeof hasCaptureFn !== "function" || hasCaptureFn.call(element, activePointerId))
            ) {
                element.releasePointerCapture(activePointerId);
            }
        } catch {
            void 0;
        }
        activePointerId = -1;
    }

    function handlePointerEnd(event: PointerEvent): void {
        if (!isPointerDown) {
            return;
        }
        if (activePointerId !== -1 && event.pointerId !== activePointerId) {
            return;
        }
        cleanupWindowPointerListeners();
        isPointerDown = false;
        element.classList.remove("is-pressed");
        syncGliderWebglHighlight(false);
        if (layoutChangedWhilePressed || hasPendingMutations()) {
            layoutChangedWhilePressed = false;
            measureAnchors();
        }

        if (isDragging) {
            isDragging = false;
            preventClickUntil = performance.now() + 250;
            element.classList.remove("is-dragging");
            releaseActivePointerCapture();

            const now = performance.now();
            const pauseMs = Math.max(0, now - lastPointerTime);
            const pauseDecay = Math.exp(-pauseMs / 55);
            const decayedSmoothedVel = smoothedDragVel * pauseDecay;
            const pointerCoord = isVertical ? event.clientY : event.clientX;
            const deltaX = pointerCoord - startPointerX;
            const totalElapsedMs = Math.max(1, now - dragStartTime);
            const rawReleaseVel =
                Math.abs(decayedSmoothedVel) > 0.05
                    ? decayedSmoothedVel
                    : (deltaX / totalElapsedMs) * pauseDecay;
            const releaseVel = Math.max(-3.0, Math.min(3.0, rawReleaseVel));

            const projectedPosX = posX + releaseVel * 1000 * 0.12;
            const nextIndex = closestEnabledIndex(projectedPosX);
            targetSwell = 1.0;
            holdSwellUntil = 0;

            // With no enabled destination, settle like a cancellation. A pending
            // controlled value must survive until its item becomes available.
            if (anchors.length === 0 || isItemDisabled(anchors[nextIndex]!.element)) {
                commitActiveIndex(currentIndex, true, false);
                return;
            }

            velX = releaseVel * 1000;
            velWobble += Math.abs(releaseVel) * 0.12;

            commitActiveIndex(nextIndex, true, true, false);
        } else {
            releaseActivePointerCapture();
            if (anchors.length === 0) {
                posX = 0;
                resetPhysicsState();
                stopLoop();
                return;
            }
            targetSwell = 1.0;
            targetPosX = anchors[currentIndex]?.left ?? 0;
            startLoop();
        }
    }

    function handlePointerCancel(event?: PointerEvent): void {
        if (!isPointerDown) {
            return;
        }
        // An item's implicit touch capture is lost when the switch takes over the drag.
        if (event?.type === "lostpointercapture" && event.target !== element) return;
        if (event && activePointerId !== -1 && event.pointerId !== activePointerId) {
            return;
        }
        const needsMeasure = layoutChangedWhilePressed || hasPendingMutations();
        cancelActivePointerGesture();
        if (needsMeasure) {
            measureAnchors();
        }
        commitActiveIndex(currentIndex, true, false, false);
    }

    function handleWindowBlur(): void {
        handlePointerCancel();
    }

    function handleContainerClick(event: MouseEvent): void {
        // Keyboard and programmatic clicks can carry a negative pointer ID.
        if (
            isPointerDown && activePointerId >= 0 && "pointerId" in event &&
            typeof event.pointerId === "number" && event.pointerId >= 0 && event.pointerId !== activePointerId
        ) {
            event.preventDefault();
            return;
        }
        if (performance.now() < preventClickUntil) {
            preventClickUntil = 0;
            event.preventDefault();
            event.stopPropagation();
            return;
        }

        const eventTarget = event.target as HTMLElement | null;
        if (!eventTarget) {
            return;
        }

        ensureCurrentAnchors();

        let matchedAnchor = resolveHitAnchor(eventTarget);
        if (!matchedAnchor) {
            measureAnchors();
            matchedAnchor = resolveHitAnchor(eventTarget);
        }
        if (!matchedAnchor) {
            return;
        }
        const matchedIndex = matchedAnchor.index;
        if (isItemDisabled(anchors[matchedIndex]!.element)) {
            event.preventDefault();
            return;
        }

        if (isPointerDown) {
            cancelActivePointerGesture();
        }
        commitActiveIndex(matchedIndex, true, true, true);
    }

    function closestEnabledIndex(position: number): number {
        // Without observation or during deferred layout, check disabled state live.
        const candidates = switchMutationObserver && !layoutChangedWhilePressed
            ? enabledSpatialAnchors : spatialAnchors;
        return findClosestAnchorIndex(position, candidates, anchors, currentIndex);
    }

    function findEnabledAnchorIndex(startIndex: number, step: 1 | -1): number {
        if (switchMutationObserver) {
            let low = 0;
            let high = enabledAnchors.length;
            const boundary = step === 1 ? startIndex : startIndex + 1;
            while (low < high) {
                const mid = (low + high) >> 1;
                if (enabledAnchors[mid]!.index < boundary) low = mid + 1;
                else high = mid;
            }
            return enabledAnchors[step === 1 ? low : low - 1]?.index ?? -1;
        }
        for (let idx = startIndex; idx >= 0 && idx < anchors.length; idx += step) {
            if (!isItemDisabled(anchors[idx]!.element)) {
                return idx;
            }
        }
        return -1;
    }

    function handleKeyDown(event: KeyboardEvent): void {
        if (event.altKey || event.ctrlKey || event.metaKey) {
            return;
        }
        const key = event.key;
        if (
            key !== "ArrowRight" &&
            key !== "ArrowLeft" &&
            key !== "ArrowDown" &&
            key !== "ArrowUp" &&
            key !== "Home" &&
            key !== "End" &&
            key !== "Enter" &&
            key !== " "
        ) {
            return;
        }
        preventClickUntil = 0;
        ensureCurrentAnchors();
        if (anchors.length === 0) {
            return;
        }

        let targetIndex = -1;
        if (key === "ArrowRight" || key === "ArrowLeft") {
            const hostWindow = getHostWindow();
            const rtl = !isVertical && (hostWindow?.getComputedStyle?.(element)?.direction ?? "") === "rtl";
            const step = (key === "ArrowRight") !== rtl ? 1 : -1;
            targetIndex = findEnabledAnchorIndex(currentIndex + step, step);
        } else if (key === "ArrowDown" || key === "ArrowUp") {
            const step = key === "ArrowDown" ? 1 : -1;
            targetIndex = findEnabledAnchorIndex(currentIndex + step, step);
        } else if (key === "Home") {
            targetIndex = findEnabledAnchorIndex(0, 1);
        } else if (key === "End") {
            targetIndex = findEnabledAnchorIndex(anchors.length - 1, -1);
        } else {
            const matched = resolveHitAnchor(event.target as HTMLElement | null);
            if (matched && !isItemDisabled(matched.element)) {
                const tagName = matched.element.tagName;
                const handlesNatively =
                    tagName === "BUTTON" ||
                    tagName === "INPUT" ||
                    (tagName === "A" && key === "Enter" && matched.element.hasAttribute("href"));
                if (!handlesNatively) {
                    targetIndex = matched.index;
                }
            }
        }

        if (targetIndex === -1) {
            return;
        }

        event.preventDefault();
        if (isPointerDown) {
            cancelActivePointerGesture();
        }
        commitActiveIndex(targetIndex, true, true, true);
        // onChange can reorder or disable items before the observer runs.
        if (isDestroyed) return;
        if (hasPendingMutations()) refreshAnchorLayout();
        const selected = anchors[currentIndex];
        if (selected && (switchMutationObserver ? enabledAnchors.length > 0 : !isItemDisabled(selected.element))) {
            selected.element.focus();
        }
    }

    function syncHostClasses(): void {
        if (isDestroyed) return;
        element.classList.add("lg-switch", "lg-surface");
        if (
            trackGlass.engine === "css" ||
            trackGlass.engine === "webgl" ||
            trackOptions.alwaysOn !== false
        ) {
            element.classList.add("lg-on");
        }
        element.classList.toggle("is-pressed", isPointerDown);
        element.classList.toggle("is-dragging", isDragging);
        element.classList.toggle("is-animating", rafId !== 0);
    }

    let anchorsDirty = true;

    function refreshAnchorLayout(): void {
        if (isDestroyed) return;
        if (isPointerDown) {
            layoutChangedWhilePressed = true;
            return;
        }
        measureAnchors();
        if (anchors.length === 0) {
            posX = 0;
            resetPhysicsState();
            stopLoop();
            return;
        }
        targetPosX = anchors[currentIndex]!.left;
        if (!rafId) {
            posX = targetPosX;
            renderGliderTransform(true);
        }
    }

    function scheduleLayoutRefresh(): void {
        anchorsDirty = true;
        if (isDestroyed || layoutRefreshRaf !== null) return;
        if (typeof requestAnimationFrame !== "function") {
            refreshAnchorLayout();
            return;
        }
        layoutRefreshRaf = requestAnimationFrame(() => {
            layoutRefreshRaf = null;
            refreshAnchorLayout();
        });
    }

    let unregisterRuntimeClassSync: (() => void) | undefined;
    let unobserveSwitchResize: (() => void) | undefined;
    let switchMutationObserver: MutationObserver | null = null;
    const enclosingFieldsets: HTMLElement[] = [];

    // Reparenting the entire switch need not produce any records in its subtree.
    function enclosingFieldsetsChanged(): boolean {
        let index = 0;
        for (let parent = element.parentElement; parent; parent = parent.parentElement) {
            if (parent.localName === "fieldset" && enclosingFieldsets[index++] !== parent) return true;
        }
        return index !== enclosingFieldsets.length;
    }

    function relevantMutation(record: MutationRecord): boolean {
        const target = record.target;
        if (gliderEl.contains(target) || trackEl.contains(target)) return false;
        if (record.type === "childList" || record.type === "characterData") return true;
        if (target === element) return record.attributeName === "role" || record.attributeName === "disabled";
        if (record.attributeName !== "class") return true;
        // The glider toggles active as it crosses tabs. Ignore only that token.
        const withoutActive = (value: string | null) =>
            (value ?? "").split(/\s+/).filter(token => token && token !== "active").join(" ");
        return withoutActive(record.oldValue) !== withoutActive((target as Element).getAttribute("class"));
    }

    function hasPendingMutations(): boolean {
        return switchMutationObserver !== null &&
            (switchMutationObserver.takeRecords().some(relevantMutation) || enclosingFieldsetsChanged());
    }

    function ensureCurrentAnchors(): void {
        const pending = hasPendingMutations();
        if (pending && !isPointerDown) {
            refreshAnchorLayout();
        } else if (pending || anchorsDirty || anchors.length === 0) {
            measureAnchors();
        }
    }

    function observeSwitchMutations(): void {
        if (typeof MutationObserver !== "function") return;
        switchMutationObserver?.disconnect();
        switchMutationObserver ??= new MutationObserver((records) => {
            if (!isDestroyed && records.some(relevantMutation)) {
                anchorsDirty = true;
                refreshAnchorLayout();
            }
        });
        switchMutationObserver.observe(element, {
            childList: true,
            characterData: true,
            subtree: true,
            attributes: true,
            attributeOldValue: true,
            attributeFilter: [
                "disabled", "aria-disabled", "data-value", "data-switch-value", "value",
                "class", "role", "data-switch-item", "hidden",
            ],
        });
        // A fieldset outside the switch can change which controls are enabled.
        // Direct child changes can also change which legend is exempt.
        enclosingFieldsets.length = 0;
        for (let parent = element.parentElement; parent; parent = parent.parentElement) {
            if (parent.localName === "fieldset") {
                enclosingFieldsets.push(parent);
                switchMutationObserver.observe(parent, { attributeFilter: ["disabled"], childList: true });
            }
        }
    }

    try {
        element.classList.add("lg-switch");
        if (assignedRole) {
            element.setAttribute("role", "tablist");
        }
        syncOrientationAttribute();
        trackEl.classList.add("lg-switch-track");
        if (createdTrack) {
            trackEl.setAttribute("aria-hidden", "true");
            element.prepend(trackEl);
        }

        gliderEl.classList.add("lg-switch-glider");
        if (createdGlider) {
            gliderEl.setAttribute("aria-hidden", "true");
            element.prepend(gliderEl);
        }

        trackGlass = createLiquidGlass(element, trackOptions);
        gliderGlass = createLiquidGlassController(gliderEl, gliderOptions);
        appliedGliderHighlight = gliderOptions.highlight ?? 0.62;
        syncGlassAttribute(gliderGlass.engine);

        measureAnchors();

        isSwitchInitialized = true;
        if (anchors.length > 0) {
            posX = anchors[currentIndex]!.left;
            targetPosX = posX;
            gliderEl.style.setProperty("--p", "0.000");
            renderGliderTransform(true);
        }

        unregisterRuntimeClassSync = registerGlassRuntimeClassSync(element, syncHostClasses);
        element.addEventListener("pointerdown", handlePointerDown);
        element.addEventListener("lostpointercapture", handlePointerCancel);
        element.addEventListener("click", handleContainerClick);
        element.addEventListener("keydown", handleKeyDown);
        reducedMotionQuery?.addEventListener?.("change", onReducedMotionChange);
        unobserveSwitchResize = observeSharedElementResize(element, scheduleLayoutRefresh);
        observeSwitchMutations();
    } catch (error) {
        // A failed mount never returns a handle to release the completed stages.
        try {
            destroy();
        } catch (cleanupError) {
            console.error("[LiquidGlass] Switch rollback failed", cleanupError);
        }
        throw error;
    }

    return {
        get element(): HTMLElement {
            return element;
        },
        get engine(): GlassEngine {
            return gliderGlass.engine;
        },
        get value(): string {
            return anchors[currentIndex]?.value ?? pendingWantedValue ?? "";
        },
        get activeIndex(): number {
            return currentIndex;
        },
        setValue(value: string, animate = true): void {
            if (isDestroyed) return;
            pendingWantedValue = undefined;
            ensureCurrentAnchors();
            const foundIndex = anchorIndexByValue.get(value);
            if (foundIndex !== undefined) {
                if (!isItemDisabled(anchors[foundIndex]!.element)) {
                    if (isPointerDown) cancelActivePointerGesture();
                    commitActiveIndex(foundIndex, animate, true, true);
                }
            } else {
                pendingWantedValue = value;
            }
        },
        setActiveIndex(index: number, animate = true): void {
            if (isDestroyed || !Number.isFinite(index)) return;
            pendingWantedValue = undefined;
            ensureCurrentAnchors();
            if (anchors.length === 0) return;
            const boundedIndex = Math.max(0, Math.min(anchors.length - 1, Math.round(index)));
            if (isItemDisabled(anchors[boundedIndex]!.element)) return;
            if (isPointerDown) cancelActivePointerGesture();
            commitActiveIndex(boundedIndex, animate, true, true);
        },
        update(nextOptions: Partial<LiquidGlassSwitchOptions>): void {
            if (isDestroyed || Object.keys(nextOptions).length === 0) return;
            const nextSelector = "itemSelector" in nextOptions
                ? nextOptions.itemSelector ?? DEFAULT_ITEM_SELECTOR
                : itemSelector;
            if (nextSelector !== itemSelector) element.querySelector(nextSelector);
            switchOptions = { ...switchOptions, ...nextOptions };
            if ("onChange" in nextOptions) onChangeCallback = nextOptions.onChange;
            if ("onEngineChange" in nextOptions) userOnEngineChange = nextOptions.onEngineChange;
            if ("orientation" in nextOptions) {
                const nextVertical = nextOptions.orientation === "vertical";
                if (nextVertical !== isVertical) {
                    handlePointerCancel();
                    stopLoop();
                    isVertical = nextVertical;
                    syncOrientationAttribute();
                    lastWidthQuant = -1;
                    lastTxQuant = -999999;
                    measureAnchors();
                    if (anchors.length > 0) {
                        posX = anchors[currentIndex]?.left ?? 0;
                        targetPosX = posX;
                        resetPhysicsState();
                        renderGliderTransform(true);
                    } else {
                        posX = 0;
                        resetPhysicsState();
                    }
                }
            }
            if (nextSelector !== itemSelector) {
                itemSelector = nextSelector;
                anchorsDirty = true;
                lastWidthQuant = -1;
                lastTxQuant = -999999;
                refreshAnchorLayout();
            }
            if ("value" in nextOptions) pendingWantedValue = undefined;
            if (nextOptions.value !== undefined) {
                ensureCurrentAnchors();
                const foundIndex = anchorIndexByValue.get(nextOptions.value);
                if (foundIndex === undefined || isItemDisabled(anchors[foundIndex]!.element)) {
                    pendingWantedValue = nextOptions.value;
                } else if (foundIndex !== currentIndex || posX !== anchors[foundIndex]!.left || isPointerDown) {
                    if (isPointerDown) cancelActivePointerGesture();
                    commitActiveIndex(foundIndex, true, false, true);
                }
            }
            if (
                "orientation" in nextOptions ||
                "trackOptions" in nextOptions ||
                "gliderOptions" in nextOptions ||
                Object.keys(nextOptions).some((key) => !SWITCH_GLASS_OWN_OPTION_KEYS.has(key) && key !== "onEngineChange")
            ) {
                const prevTrack = trackOptions;
                const prevGlider = gliderOptions;
                const nextTrack = resolvePartOptions(false);
                const nextGlider = resolvePartOptions(true);
                trackOptions = nextTrack;
                gliderOptions = nextGlider;
                if (nextGlider.highlight !== prevGlider.highlight) {
                    appliedGliderHighlight = nextGlider.highlight ?? 0.62;
                }
                updateGlassPart(trackGlass, prevTrack, nextTrack);
                updateGlassPart(gliderGlass, prevGlider, nextGlider);
                syncGlassAttribute(gliderGlass.engine);
            }
        },
        refresh(): void {
            if (isDestroyed) return;
            anchorsDirty = true;
            measureAnchors();
            if (anchors.length === 0) {
                posX = 0;
                resetPhysicsState();
                stopLoop();
            } else if (!isPointerDown) {
                targetPosX = anchors[currentIndex]?.left ?? 0;
                if (!rafId) {
                    posX = targetPosX;
                    renderGliderTransform(true);
                }
            }
            trackGlass.refresh();
            gliderGlass.refresh();
        },
        setLightTilt(horizontal: number, vertical: number): void {
            if (isDestroyed) return;
            trackGlass.setLightTilt?.(horizontal, vertical);
            gliderGlass.setLightTilt?.(horizontal, vertical);
        },
        setSceneCanvas(
            canvas: HTMLCanvasElement | null,
            sceneElement?: HTMLElement | null,
        ): void {
            if (isDestroyed) return;
            switchOptions = {
                ...switchOptions,
                sceneCanvas: canvas,
                ...(sceneElement !== undefined ? { sceneElement } : {}),
            };
            const nextTrackSceneElement =
                sceneElement !== undefined ? sceneElement : trackOptions.sceneElement;
            const nextGliderSceneElement =
                sceneElement !== undefined
                    ? (sceneElement ?? (canvas ? null : element))
                    : canvas !== null
                      ? (nextTrackSceneElement ?? null)
                      : (nextTrackSceneElement ?? element);
            trackOptions = {
                ...trackOptions,
                sceneCanvas: canvas,
                sceneElement: nextTrackSceneElement,
            };
            gliderOptions = {
                ...gliderOptions,
                sceneCanvas: canvas,
                sceneElement: nextGliderSceneElement,
            };
            trackGlass.setSceneCanvas(canvas, sceneElement);
            gliderGlass.setSceneCanvas(canvas, nextGliderSceneElement);
            syncGlassAttribute(gliderGlass.engine);
            renderGliderTransform(true);
        },
        destroy,
    };

    function destroy(): void {
        if (isDestroyed) return;
        isDestroyed = true;
        unregisterRuntimeClassSync?.();
        stopLoop();
        isPointerDown = false;
        isDragging = false;
        cleanupWindowPointerListeners();
        releaseActivePointerCapture();
        element.removeEventListener("pointerdown", handlePointerDown);
        element.removeEventListener("lostpointercapture", handlePointerCancel);
        element.removeEventListener("click", handleContainerClick);
        element.removeEventListener("keydown", handleKeyDown);
        reducedMotionQuery?.removeEventListener?.("change", onReducedMotionChange);
        unobserveSwitchResize?.();
        for (const unsubscribe of itemResizeSubscriptions.values()) unsubscribe();
        itemResizeSubscriptions.clear();
        if (layoutRefreshRaf !== null) {
            if (typeof cancelAnimationFrame === "function") {
                cancelAnimationFrame(layoutRefreshRaf);
            }
            layoutRefreshRaf = null;
        }
        switchMutationObserver?.disconnect();
        switchMutationObserver = null;
        enclosingFieldsets.length = 0;
        // Releasing either WebGL slot can synchronously invoke a peer's callback.
        let failure: { error: unknown } | undefined;
        for (const layer of [gliderGlass, trackGlass]) {
            try {
                layer?.destroy();
            } catch (error) {
                failure ??= { error };
            }
        }
        if (createdGlider) {
            gliderEl.remove();
        } else {
            restoreGliderStyles?.();
            if (!hadGliderClass) gliderEl.classList.remove("lg-switch-glider");
        }
        if (createdTrack) {
            trackEl.remove();
        }
        if (assignedRole) {
            element.removeAttribute("role");
        }
        if (originalAriaOrientation === null) {
            element.removeAttribute("aria-orientation");
        } else {
            element.setAttribute("aria-orientation", originalAriaOrientation);
        }
        element.removeAttribute("data-lg-switch-orientation");
        element.removeAttribute("data-lg-switch-glass");
        if (!hadSwitchClass) element.classList.remove("lg-switch");
        element.classList.remove("is-pressed", "is-dragging", "is-animating");
        restoreSweep();
        for (const anchor of anchors) {
            clearAnchorState(anchor);
        }
        if (failure) throw failure.error;
    }
}
