import { readDevicePixelRatio } from "./renderBudget.js";
import { physicalBorderSize } from "./resize.js";
import { createLiteScene, findLiteBackground } from "./liteScene.js";
import { liteStats, releaseLiteSurface, updateLiteSurface } from "./lite.js";
import { materialFallback } from "./material.js";
import {
    DEFAULT_GLASS_CONFIG,
    MAX_ELEMENT_DEVICE_AREA,
    MAX_TOTAL_DEVICE_AREA,
    PREBLUR_MODE,
    formatCssFallbackFilter,
    formatGlassCoreFilter,
    formatGlassFilterStyle,
    mergeGlassOptions,
    parseCssCornerRadiusPx,
    parseElementGlassAttributes,
    pickMapScale,
    resolveEffectiveChromaticAberration,
    resolveGlassConfigFromEffective,
    resolveGlassSharpness,
    resolveGlassTheme,
    resolvePresetOptions,
    resolveSharpnessPixelRatio,
} from "./config.js";
import {
    activeBlobUrlCount,
    acquireSharedFilter,
    buildFilterElement,
    clearFilterElementPools,
    clearLruEvictionTimer,
    decrementActiveBlobUrlCount,
    disposeSharedFilter,
    ensureLocalFilter,
    filterArchetypeCache,
    lruUnusedFilterKeys,
    releaseSharedFilter,
    resetActiveBlobUrlCount,
    resetArchetypeHotSlots,
    resolveSvgMapScale,
    sharedFilters,
    startMapPreload,
    tryUpdateFilterScalesInPlace,
    type SharedFilterRecord,
} from "./filter.js";
import {
    attachGlobalListeners,
    canUseSvgGlass,
    checkIsChromium,
    resolveGlassEngine,
    detachGlobalListeners,
    getMediaQueries,
    setDprResizeCallback,
    shouldUseLiteGlass,
    subscribeBatteryChanges,
} from "./observer.js";
import {
    downgradeLiquidGlass,
    isGlassDowngraded,
    notifyRenderPressure,
    qualityDowngrades,
    qualityTier,
    qualityUpgrades,
    setMinimumQualityTier,
    setTierChangeCallback,
    subscribeRenderPressure,
} from "./telemetry.js";
import { resolveRefractionBezel } from "./refractionBounds.js";
import { ensureSvgDefs, filterPrefix, releaseDocumentDefs, releaseEmptyDefs } from "./svgScope.js";
import { ensureGlassStyles, resolveGlassStyleRoot } from "./styles.js";
import type { GlassConfig, GlassSurface, LiquidGlassOptions, LiquidGlassStats } from "./types.js";
import { clearDisplacementCache, isWasmReady, onWasmReady, releaseCachedDisplacementBlobUrl } from "./wasm.js";

interface PremeasuredBox {
    w: number;
    h: number;
    rawRadiusStr: string;
}

export interface ElementGlassState {
    readonly element: HTMLElement;
    config: GlassConfig;
    sharedKey: string | null;
    pendingFilter: { record: SharedFilterRecord; meta: FilterCommitMeta } | null;
    revision: number;
    lastW: number;
    lastH: number;
    deviceArea: number;
    reservedArea: number;
    observedW: number;
    observedH: number;
    cachedRadiusStr: string | null;
    appliedFilterVal: string | null;
    appliedBezel: string | null;
    appliedRadius: string | null;
    appliedInnerRadius: string | null;
    appliedCoreFilter: string | null;
    isHollow: boolean;
    isIntersecting: boolean;
    rejectionReason: string | null;
    nestedParent?: Element;
    premeasured?: PremeasuredBox;
}

export const elementStateMap = new WeakMap<HTMLElement, ElementGlassState>();
export const activeElements = new Set<HTMLElement>();
export const dirtyElements = new Set<HTMLElement>();
const observedElements = new Set<HTMLElement>();
let nestedChildren = new WeakMap<Element, Set<HTMLElement>>();
const evictableElements = new Set<ElementGlassState>();
let evictableArea = 0;
const liteSelectors = new Set<HTMLElement>();
const selectorScenes = new WeakMap<HTMLElement, NonNullable<ReturnType<typeof createLiteScene>>>();

function releaseSelectorScene(element: HTMLElement) {
    selectorScenes.get(element)?.destroy();
    selectorScenes.delete(element);
}
// Config objects can be reused by a replacement registered during a DOM reaction.
interface ManagedRegistration { config: GlassConfig }
const managedElements = new Map<HTMLElement, ManagedRegistration>();
const unregistering = new WeakSet<HTMLElement>();
const controllerOwnedElements = new WeakSet<HTMLElement>();
let activeGlobalConfigs: GlassConfig[] = [DEFAULT_GLASS_CONFIG];

export function isSvgElementActive(element: HTMLElement): boolean {
    const state = elementStateMap.get(element);
    return Boolean(state && (activeElements.has(element) || state.sharedKey !== null));
}

let currentTotalDeviceArea = 0;
let lastKnownDpr = 1;
let sharedResizeObserver: ResizeObserver | null = null;
let sharedIntersectionObserver: IntersectionObserver | null = null;
let resizeLiquidTimer: ReturnType<typeof setTimeout> | null = null;
let resizeLastScheduleTime = 0;
let intersectionFlushRafId: number | null = null;
let resizeFlushRafId: number | null = null;
let isEngineInitialized = false;
let destroyingEngine = false;
let lifecycleListenersAttached = false;
let unsubEngineWasmReady: (() => void) | null = null;
let unsubscribePressure: (() => void) | null = null;
let unsubscribeEngineBattery: (() => void) | null = null;

const warnedAreaExceededElements = new WeakSet<HTMLElement>();
const warnedFailedElements = new WeakSet<HTMLElement>();


export function getElementState(
    element: HTMLElement,
    config: GlassConfig,
): ElementGlassState | undefined {
    let state = elementStateMap.get(element);
    if (!state) {
        state = {
            element,
            config,
            sharedKey: null,
            pendingFilter: null,
            revision: 0,
            lastW: 0,
            lastH: 0,
            deviceArea: 0,
            reservedArea: 0,
            observedW: 0,
            observedH: 0,
            cachedRadiusStr: null,
            appliedFilterVal: null,
            appliedBezel: null,
            appliedRadius: null,
            appliedInnerRadius: null,
            appliedCoreFilter: null,
            isHollow: false,
            isIntersecting: config.alwaysOn,
            rejectionReason: null,
        };
        elementStateMap.set(element, state);
    } else {
        const revision = state.revision;
        if (state.config.radius !== config.radius || state.config.pill !== config.pill || state.config.variant !== config.variant) {
            state.cachedRadiusStr = null;
            if (!controllerOwnedElements.has(element)) {
                if (config.pill || config.variant) {
                    if (state.appliedRadius !== null) {
                        state.appliedRadius = null;
                        element.style.removeProperty("--lg-radius");
                    }
                } else {
                    const nextRadiusVal = `${config.radius}px`;
                    if (state.appliedRadius !== nextRadiusVal) {
                        state.appliedRadius = nextRadiusVal;
                        element.style.setProperty("--lg-radius", nextRadiusVal);
                    }
                }
            }
        }
        if (state.revision !== revision) return;
        if (filterProperty(state.config) !== filterProperty(config)) {
            state.appliedFilterVal = null;
            element.style.removeProperty(filterProperty(state.config));
            if (state.revision !== revision) return;
            element.removeAttribute("data-lg-refracting");
            if (state.revision !== revision) return;
        }
        state.config = config;
    }
    return state;
}

export function cancelPendingCommit(state: ElementGlassState, element?: HTMLElement): void {
    cancelPendingFilter(state);
    if (element) {
        pendingBackdropStage1.delete(element);
        pendingBackdropStage2.delete(element);
    }
}

// The old filter stays visible during a resize. Charge the larger of the
// committed and pending areas until the replacement commits or is cancelled.
function reserveDeviceArea(state: ElementGlassState, area: number): void {
    currentTotalDeviceArea += area - state.reservedArea;
    if (evictableElements.has(state)) evictableArea -= state.reservedArea;
    if (area > 0 && !state.config.alwaysOn) {
        evictableElements.add(state);
        evictableArea += area;
    } else {
        evictableElements.delete(state);
    }
    state.reservedArea = area;
}

function cancelPendingFilter(state: ElementGlassState): void {
    const pending = state.pendingFilter;
    if (!pending) return;
    state.pendingFilter = null;
    reserveDeviceArea(state, state.deviceArea);
    releaseSharedFilter(pending.record.key, pending.record);
}

const pendingBackdropStage1 = new Map<HTMLElement, ElementGlassState>();
const pendingBackdropStage2 = new Map<HTMLElement, ElementGlassState>();
let backdropRefreshRafId: number | null = null;
let flushInProgress: Promise<void> | null = null;
let flushPendingReRun = false;

function filterProperty(config: GlassConfig): string {
    return config.variant ? "--_lg-filter" : "--lg-filter";
}

function runSharedBackdropRefresh(): void {
    backdropRefreshRafId = null;
    if (pendingBackdropStage2.size > 0) {
        for (const [element, state] of pendingBackdropStage2) {
            if (element.isConnected && state.appliedFilterVal) {
                element.style.setProperty(filterProperty(state.config), state.appliedFilterVal);
            }
        }
        pendingBackdropStage2.clear();
    }
    if (pendingBackdropStage1.size > 0) {
        // A style reaction can remove and reinsert the same target. Iterating
        // the live Map would repeatedly refresh it in the same animation frame.
        for (const [element, state] of Array.from(pendingBackdropStage1)) {
            if (pendingBackdropStage1.get(element) !== state) continue;
            pendingBackdropStage1.delete(element);
            if (element.isConnected && state.appliedFilterVal) {
                pendingBackdropStage2.set(element, state);
                element.style.setProperty(filterProperty(state.config), `${state.appliedFilterVal} contrast(1)`);
            }
        }
    }
    if (backdropRefreshRafId === null && (pendingBackdropStage1.size || pendingBackdropStage2.size) &&
        typeof requestAnimationFrame === "function") {
        backdropRefreshRafId = requestAnimationFrame(runSharedBackdropRefresh);
    }
}

function scheduleSvgBackdropRefresh(
    element: HTMLElement,
    state: ElementGlassState,
): void {
    if (typeof requestAnimationFrame !== "function") return;
    pendingBackdropStage2.delete(element);
    pendingBackdropStage1.set(element, state);
    if (backdropRefreshRafId === null) {
        backdropRefreshRafId = requestAnimationFrame(runSharedBackdropRefresh);
    }
}

export function detachElementFilter(element: HTMLElement, state: ElementGlassState): void {
    if (!state) return;
    state.revision++;

    cancelPendingCommit(state, element);

    if (state.sharedKey) {
        const keyToRelease = state.sharedKey;
        state.sharedKey = null;
        releaseSharedFilter(keyToRelease);
    }

    if (state.deviceArea) {
        reserveDeviceArea(state, 0);
        state.deviceArea = 0;
    }

    state.appliedFilterVal = null;
    state.appliedBezel = null;
    state.appliedRadius = null;
    state.appliedInnerRadius = null;
    state.appliedCoreFilter = null;
    state.lastW = 0;
    state.lastH = 0;
    state.isHollow = false;
    activeElements.delete(element);

    if (state.config.variant) element.removeAttribute("data-lg-refracting");
    element.style.removeProperty(filterProperty(state.config));
    element.style.removeProperty("--lg-bezel");
    if (!controllerOwnedElements.has(element) && !state.config.variant) {
        element.style.removeProperty("--lg-radius");
    }
    element.style.removeProperty("--lg-inner-radius");
    element.style.removeProperty("--lg-core-filter");
    element.classList.remove("lg-on", "lg-hollow");
    retryNestedChildren(element);
}

export function applyCssFallback(
    element: HTMLElement,
    state: ElementGlassState,
    reason: string,
    revision = ++state.revision,
): void {
    // Eviction can promote a still-loading target to CSS outside a rebuild.
    // Its ancestors or descendants may have painted since the request.
    if (reason === "budget_evicted") {
        if (blockIfNested(state)) return;
        detachNestedGlass(element);
        if (state.revision !== revision) return;
    }
    state.rejectionReason = reason;
    cancelPendingCommit(state, element);

    if (state.sharedKey) {
        const keyToRelease = state.sharedKey;
        state.sharedKey = null;
        releaseSharedFilter(keyToRelease);
    }

    if (state.deviceArea) {
        reserveDeviceArea(state, 0);
        state.deviceArea = 0;
    }

    state.appliedBezel = null;
    state.appliedInnerRadius = null;
    state.appliedCoreFilter = null;
    state.isHollow = false;
    if (state.config.variant) {
        element.removeAttribute("data-lg-refracting");
        if (state.revision !== revision) return;
    }
    element.classList.remove("lg-hollow");
    if (state.revision !== revision) return;
    element.style.removeProperty("--lg-bezel");
    if (state.revision !== revision) return;
    element.style.removeProperty("--lg-inner-radius");
    if (state.revision !== revision) return;
    element.style.removeProperty("--lg-core-filter");
    if (state.revision !== revision) return;
    if (reason === "too_small") {
        state.appliedFilterVal = null;
        activeElements.delete(element);
        element.classList.remove("lg-on");
        if (state.revision !== revision) return;
        element.style.removeProperty(filterProperty(state.config));
        if (state.revision !== revision) return;
        retryNestedChildren(element);
    } else {
        state.lastW = 0;
        state.lastH = 0;
        const filter = state.config.variant ? materialFallback(state.config, !!state.config.dark) : formatCssFallbackFilter(
            state.config.saturation,
            state.config.blur === DEFAULT_GLASS_CONFIG.blur ? undefined : state.config.blur,
        );
        state.appliedFilterVal = filter;
        activeElements.add(element);
        element.style.setProperty(filterProperty(state.config), filter);
        if (state.revision === revision) element.classList.add("lg-on");
    }
}

export function cleanupElementState(element: HTMLElement): void {
    if (!element.isConnected) managedElements.delete(element);
    if (liteSelectors.delete(element)) {
        releaseSelectorScene(element);
        releaseLiteSurface(element);
        syncSelectorPaint(element);
    }
    const state = elementStateMap.get(element);
    if (!state) {
        // Registration may have been interrupted by the very first class write.
        if (selectorPaint.has(element)) syncSelectorPaint(element);
        return;
    }

    // Stop observing the old owner before teardown can synchronously
    // register a new one for this element.
    clearNestedParent(state);
    elementStateMap.delete(element);
    dirtyElements.delete(element);
    observedElements.delete(element);
    sharedResizeObserver?.unobserve(element);
    sharedIntersectionObserver?.unobserve(element);
    detachElementFilter(element, state);

    if (!elementStateMap.has(element) && !controllerOwnedElements.has(element)) {
        element.removeAttribute("data-lg-refraction-axis");
        syncSelectorPaint(element);
    }
}

export function cleanupAllTargetStates(keepLite = false): void {
    // All observed targets are leaving together. Do not schedule their retries.
    nestedChildren = new WeakMap();
    if (intersectionFlushRafId !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(intersectionFlushRafId);
        intersectionFlushRafId = null;
    }
    if (resizeFlushRafId !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(resizeFlushRafId);
        resizeFlushRafId = null;
    }
    if (resizeLiquidTimer !== null) {
        clearTimeout(resizeLiquidTimer);
        resizeLiquidTimer = null;
    }
    clearLruEvictionTimer();

    if (!keepLite) {
        for (const element of liteSelectors) cleanupElementState(element);
    }
    for (const element of observedElements) {
        cleanupElementState(element);
    }
    dirtyElements.clear();

    for (const filterKey of sharedFilters.keys()) {
        disposeSharedFilter(filterKey, true);
    }
    clearLruEvictionTimer();
    for (const arch of filterArchetypeCache.values()) {
        if (arch.blobUrl) {
            if (releaseCachedDisplacementBlobUrl(arch.blobUrl)) {
                decrementActiveBlobUrlCount();
            }
            arch.blobUrl = null;
        }
    }
    filterArchetypeCache.clear();
    clearDisplacementCache();
    clearFilterElementPools();
    resetActiveBlobUrlCount();
    lruUnusedFilterKeys.clear();
    resetArchetypeHotSlots();
    currentTotalDeviceArea = 0;
    evictableElements.clear();
    evictableArea = 0;

}

interface SelectorVariable {
    value: string;
    priority: string;
    applied: string;
}

function restoreSelectorVariable(style: CSSStyleDeclaration, key: string, saved?: SelectorVariable): void {
    if (!saved || style.getPropertyValue(key) !== saved.applied || style.getPropertyPriority(key)) return;
    if (saved.value) style.setProperty(key, saved.value, saved.priority);
    else style.removeProperty(key);
}

interface SelectorPaint {
    radius?: SelectorVariable;
    rim?: SelectorVariable;
    surface: boolean;
    revision: number;
    attrs: Map<string, string | null>;
}
const selectorPaint = new WeakMap<HTMLElement, SelectorPaint>();

function setSelectorVariable(
    element: HTMLElement, paint: SelectorPaint, field: "radius" | "rim", value: string,
): void {
    const key = field === "radius" ? "--_lg-radius" : "--_lg-rim-opacity";
    const { style } = element;
    const current = style.getPropertyValue(key);
    if (current === value) return;
    const priority = style.getPropertyPriority(key);
    // Publish ownership before writing. A style reaction may immediately
    // destroy this registration, or change a sibling property.
    const previous = paint[field];
    if (!previous || current !== previous.applied || priority) {
        paint[field] = { value: current, priority, applied: value };
    } else {
        previous.applied = value;
    }
    if (field === "radius") {
        const state = elementStateMap.get(element);
        if (state) state.cachedRadiusStr = null;
    }
    style.setProperty(key, value);
}

function syncSelectorPaint(element: HTMLElement, config?: GlassConfig, lite = false) {
    let saved = selectorPaint.get(element);
    if (config && (lite || config.variant)) {
        if (!saved) {
            const attrs = ["data-lg-variant", "data-lg-dark", "data-lg-capsule", "data-lg-refraction-axis", "data-lg-refracting", "data-lg-lite"];
            saved = {
                surface: element.classList.contains("lg-surface"),
                revision: 0,
                attrs: new Map(attrs.map(name => [name, element.getAttribute(name)])),
            };
            selectorPaint.set(element, saved);
        }
        const revision = ++saved.revision;
        if (!element.classList.contains("lg-surface")) {
            element.classList.add("lg-surface");
            if (saved.revision !== revision) return false;
        }
        if (lite) {
            element.toggleAttribute("data-lg-lite", true);
            if (saved.revision !== revision) return false;
        }
        if (!config.variant) element.removeAttribute("data-lg-variant");
        else if (element.dataset.lgVariant !== config.variant) element.dataset.lgVariant = config.variant;
        if (saved.revision !== revision) return false;
        element.toggleAttribute("data-lg-dark", config.dark ?? (lite && resolveGlassTheme(undefined, element) === "dark"));
        if (saved.revision !== revision) return false;
        element.toggleAttribute("data-lg-capsule", config.pill);
        if (saved.revision !== revision) return false;
        const radius = config.pill ? "9999px" : config.radius + "px";
        const rim = String(config.highlight ?? (config.variant === "clear" ? 0.95 : 0.5));
        setSelectorVariable(element, saved, "radius", radius);
        if (saved.revision !== revision) return false;
        setSelectorVariable(element, saved, "rim", rim);
        return saved.revision === revision;
    } else if (saved) {
        saved.revision++;
        selectorPaint.delete(element);
        if (!saved.surface) element.classList.remove("lg-surface");
        for (const [name, value] of saved.attrs) {
            if (value === null) element.removeAttribute(name);
            else element.setAttribute(name, value);
        }
        restoreSelectorVariable(element.style, "--_lg-radius", saved.radius);
        restoreSelectorVariable(element.style, "--_lg-rim-opacity", saved.rim);
    }
    return true;
}

function applyLiteSelector(element: HTMLElement, config: GlassConfig, defaultSplit = false): void {
    if (controllerOwnedElements.has(element)) return;
    if (elementStateMap.has(element)) cleanupElementState(element);
    if (!syncSelectorPaint(element, config, true)) return;
    liteSelectors.add(element);
    const enabled = element.getAttribute("data-lg-engine") !== "css" && resolveGlassEngine("lite", true) === "lite";
    const direct = enabled && checkIsChromium();
    const background = enabled && !direct ? findLiteBackground(element) : null;
    const previous = selectorScenes.get(element);
    if (previous && previous.background !== background) releaseSelectorScene(element);
    if (background) {
        if (previous?.background === background) previous.invalidate();
        else {
            const scene = createLiteScene(element, null, null, background);
            if (scene) selectorScenes.set(element, scene);
        }
    }
    if (!direct && !selectorScenes.has(element)) {
        releaseLiteSurface(element);
        return;
    }
    updateLiteSurface(element, defaultSplit && !config.chromaticAberration
        ? { ...config, chromaticAberration: 0.25 } : config);
}

export function registerTargetElement(
    element: HTMLElement,
    config: GlassConfig,
): ElementGlassState | undefined {
    ensureObserversInitialized();
    if (liteSelectors.delete(element)) {
        releaseSelectorScene(element);
        releaseLiteSurface(element);
        syncSelectorPaint(element);
    }
    if (!controllerOwnedElements.has(element) && !syncSelectorPaint(element, config)) return;
    const state = getElementState(element, config);
    if (!state) return;
    if (state.reservedArea && evictableElements.has(state) !== !config.alwaysOn) {
        reserveDeviceArea(state, state.reservedArea);
    }
    if (!observedElements.has(element)) {
        observedElements.add(element);
        sharedResizeObserver?.observe(element, { box: "border-box" });
        sharedIntersectionObserver?.observe(element);
    }
    return state;
}

export function registerControllerOwnedElement(element: HTMLElement): void {
    // Restore selector-owned attributes before the controller snapshots them.
    if (liteSelectors.has(element) || selectorPaint.has(element)) cleanupElementState(element);
    controllerOwnedElements.add(element);
}

export function unregisterControllerOwnedElement(element: HTMLElement): void {
    controllerOwnedElements.delete(element);
    // A controller may have switched from SVG to CSS before destruction.
    retryNestedChildren(element);
}

export function registerManagedElement(
    element: HTMLElement,
    config: GlassConfig,
): void {
    if (destroyingEngine) return;
    initLiquidGlassInternal(undefined, false);
    const registration = { config };
    managedElements.set(element, registration);
    // A style reaction can request another owner halfway through teardown.
    // Defer that paint until every old property and class has been removed.
    if (unregistering.has(element)) return;
    paintManagedElement(element, registration);
}

function paintManagedElement(element: HTMLElement, registration: ManagedRegistration, measured?: PremeasuredBox): void {
    const { config } = registration;
    try {
        if (!measured) {
            const mode = element.getAttribute("data-lg-engine");
            if (shouldUseLiteGlass() || mode === "lite" || mode === "css") {
                applyLiteSelector(element, config);
                return;
            }
            attachGlobalListeners();
        }
        if (!canUseBatchSvgGlass()) {
            cleanupElementState(element);
            return;
        }
        // Measure after applying variant styles, as in the selector batch.
        const state = registerTargetElement(element, config);
        if (!state || managedElements.get(element) !== registration) return;
        const revision = state.revision;
        measured ??= measureElement(element);
        if (state.revision !== revision || managedElements.get(element) !== registration) return;
        rebuildLiquidGlassFilterForElement(element, config, measured, state);
    } catch (error) {
        // A synchronous cache hit can already own pixels and a filter reference.
        if (managedElements.get(element) === registration) unregisterManagedElement(element);
        throw error;
    }
}

export function updateManagedOptics(element: HTMLElement, config: GlassConfig): void {
    if (destroyingEngine) return;
    const state = elementStateMap.get(element);
    if (
        !sharedResizeObserver || !state?.sharedKey || state.pendingFilter || !state.premeasured ||
        state.cachedRadiusStr === null || state.config.dark !== config.dark ||
        dirtyElements.has(element) || state.observedW || state.observedH || !element.isConnected
    ) {
        registerManagedElement(element, config);
        return;
    }
    const registration = { config };
    managedElements.set(element, registration);
    paintManagedElement(element, registration, state.premeasured);
}

export function unregisterManagedElement(element: HTMLElement): void {
    const wasManaged = managedElements.delete(element);
    if (unregistering.has(element)) return;
    unregistering.add(element);
    try {
        cleanupElementState(element);
    } finally {
        unregistering.delete(element);
        if (wasManaged && !observedElements.size) detachGlobalListeners();
    }
    const replacement = managedElements.get(element);
    if (replacement) registerManagedElement(element, replacement.config);
}

function onIntersectionChange(entries: IntersectionObserverEntry[]): void {
    const enabled = canUseSvgGlass();

    let needsFlush = false;
    for (let index = 0; index < entries.length; index++) {
        const entry = entries[index];
        const element = entry.target as HTMLElement;
        const state = elementStateMap.get(element);
        if (!state || !observedElements.has(element)) continue;

        if (!element.isConnected) {
            cleanupElementState(element);
            continue;
        }
        const wasIntersecting = state.isIntersecting;
        state.isIntersecting = entry.isIntersecting;
        if (!enabled) continue;

        if (entry.isIntersecting) {
            if (!activeElements.has(element) && !state.pendingFilter) {
                dirtyElements.add(element);
                needsFlush = true;
            }
        } else if (wasIntersecting && !state.config.alwaysOn) {
            detachElementFilter(element, state);
        }
    }

    if (needsFlush && dirtyElements.size > 0 && intersectionFlushRafId === null) {
        intersectionFlushRafId = requestAnimationFrame(() => {
            intersectionFlushRafId = null;
            void flushDirtyElements();
        });
    }
}

interface FilterCommitMeta {
    w: number;
    h: number;
    radius: number;
    deviceArea: number;
    blur: number;
    saturation?: number;
    clampedBezel: number;
    hasCore: boolean;
    coreFilter: string;
}

function commitFilter(
    element: HTMLElement,
    state: ElementGlassState,
    record: SharedFilterRecord,
    meta: FilterCommitMeta,
    reusedExisting = false,
): void {
    // Custom elements can synchronously release or replace this owner during
    // any paint mutation. Publish the transfer before the first DOM write.
    const revision = state.revision;
    reserveDeviceArea(state, meta.deviceArea);
    state.deviceArea = meta.deviceArea;

    const oldKey = state.sharedKey;
    state.sharedKey = record.key;

    state.lastW = meta.w;
    state.lastH = meta.h;
    activeElements.add(element);

    if (oldKey && !(reusedExisting && oldKey === record.key)) {
        releaseSharedFilter(oldKey);
    }

    const activeFilterId =
        qualityTier >= 1 && record.filterIdT1 ? record.filterIdT1 : record.filterId;
    if (state.config.variant) {
        element.toggleAttribute("data-lg-refracting", true);
        if (state.revision !== revision) return;
    }
    const filterVal = formatGlassFilterStyle(activeFilterId, state.config.variant ? 0 : meta.blur, qualityTier, meta.saturation);
    if (state.appliedFilterVal !== filterVal) {
        const attachingSvg = !state.appliedFilterVal?.includes(`url(#${activeFilterId})`);
        state.appliedFilterVal = filterVal;
        element.style.setProperty(filterProperty(state.config), filterVal);
        if (state.revision !== revision) return;
        if (attachingSvg) scheduleSvgBackdropRefresh(element, state);
    }

    if (!element.classList.contains("lg-on")) {
        element.classList.add("lg-on");
        if (state.revision !== revision) return;
    }
    if (!controllerOwnedElements.has(element) && !state.config.variant) {
        if (state.config.pill) {
            if (state.appliedRadius !== null) {
                state.appliedRadius = null;
                element.style.removeProperty("--lg-radius");
            }
        } else {
            const radiusVal = `${Number(meta.radius.toFixed(2))}px`;
            if (state.appliedRadius !== radiusVal) {
                state.appliedRadius = radiusVal;
                element.style.setProperty("--lg-radius", radiusVal);
            }
        }
    }
    if (state.revision !== revision) return;
    if (meta.hasCore) {
        if (!state.isHollow) {
            state.isHollow = true;
            element.classList.add("lg-hollow");
            if (state.revision !== revision) return;
        }
        const bezelVal = `${meta.clampedBezel}px`;
        if (state.appliedBezel !== bezelVal) {
            state.appliedBezel = bezelVal;
            element.style.setProperty("--lg-bezel", bezelVal);
            if (state.revision !== revision) return;
        }
        const innerRadiusVal = `${Math.max(0, Number((meta.radius - meta.clampedBezel).toFixed(2)))}px`;
        if (state.appliedInnerRadius !== innerRadiusVal) {
            state.appliedInnerRadius = innerRadiusVal;
            element.style.setProperty("--lg-inner-radius", innerRadiusVal);
            if (state.revision !== revision) return;
        }
        if (meta.coreFilter && state.appliedCoreFilter !== meta.coreFilter) {
            state.appliedCoreFilter = meta.coreFilter;
            element.style.setProperty("--lg-core-filter", meta.coreFilter);
        }
    } else if (state.isHollow) {
        state.isHollow = false;
        state.appliedBezel = null;
        state.appliedInnerRadius = null;
        state.appliedCoreFilter = null;
        element.classList.remove("lg-hollow");
        if (state.revision !== revision) return;
        element.style.removeProperty("--lg-bezel");
        if (state.revision !== revision) return;
        element.style.removeProperty("--lg-inner-radius");
        if (state.revision !== revision) return;
        element.style.removeProperty("--lg-core-filter");
    }
}

function reclaimDeviceArea(requester: ElementGlassState, delta: number): void {
    // Fallback callbacks can release other owners, replace the request or
    // reinsert victims. Check live capacity and bound the live Set traversal.
    const revision = requester.revision;
    let remaining = evictableElements.size;
    for (const state of evictableElements) {
        const needed = currentTotalDeviceArea + delta - MAX_TOTAL_DEVICE_AREA;
        if (needed <= 0 || needed > evictableArea || remaining-- === 0) break;
        applyCssFallback(state.element, state, "budget_evicted");
        if (requester.revision !== revision) break;
    }
}

function clearNestedParent(state: ElementGlassState): void {
    if (!state.nestedParent) return;
    nestedChildren.get(state.nestedParent)?.delete(state.element);
    state.nestedParent = undefined;
}

function blockNestedChild(parent: Element, state: ElementGlassState): void {
    clearNestedParent(state);
    let children = nestedChildren.get(parent);
    if (!children) {
        children = new Set();
        nestedChildren.set(parent, children);
    }
    children.add(state.element);
    state.nestedParent = parent;
    state.rejectionReason = "nested";
    detachElementFilter(state.element, state);
}

function blockIfNested(state: ElementGlassState): boolean {
    const element = state.element;
    const parent = element.parentElement?.closest(".lg-on");
    if (!parent || (parent.classList.contains("lg-switch") && element.classList.contains("lg-switch-glider"))) {
        clearNestedParent(state);
        return false;
    }
    blockNestedChild(parent, state);
    return true;
}

function retryNestedChildren(parent: HTMLElement): void {
    const children = nestedChildren.get(parent);
    if (!children?.size) return;
    nestedChildren.delete(parent);
    // The child may not resize or cross an intersection threshold. Recheck
    // layout and ancestry after the parent finishes its paint transition.
    for (const child of children) {
        const state = elementStateMap.get(child);
        if (state?.nestedParent !== parent) continue;
        state.nestedParent = undefined;
        dirtyElements.add(child);
    }
    scheduleDirtyFlushRaf();
}

function detachNestedGlass(element: HTMLElement): void {
    if (element.childElementCount === 0 || activeElements.size === 0) return;
    const detachIfNestedChild = (activeEl: HTMLElement) => {
        if (activeEl === element) return;
        if (
            activeEl.classList.contains("lg-switch-glider") &&
            element.classList.contains("lg-switch")
        ) {
            return;
        }
        const childState = elementStateMap.get(activeEl);
        if (childState) blockNestedChild(element, childState);
    };
    if (activeElements.size <= 32) {
        for (const activeEl of activeElements) {
            if (element.contains(activeEl)) {
                detachIfNestedChild(activeEl);
            }
        }
    } else {
        const nestedGlass = element.querySelectorAll<HTMLElement>(".lg-on");
        for (let idx = 0; idx < nestedGlass.length; idx += 1) {
            const candidate = nestedGlass[idx]!;
            if (activeElements.has(candidate)) {
                detachIfNestedChild(candidate);
            }
        }
    }
}

function canUseBatchSvgGlass(): boolean {
    // The capability check can finish WASM initialization synchronously.
    // Subscribe only if a selector or manual target still needs a retry.
    if (canUseSvgGlass()) return true;
    if (isEngineInitialized && !unsubEngineWasmReady && !isWasmReady() && !shouldUseLiteGlass()) {
        unsubEngineWasmReady = onWasmReady(() => {
            unsubEngineWasmReady = null;
            if (isEngineInitialized && canUseSvgGlass()) rebuildAllLiquidGlassFilters();
        });
    }
    return false;
}

export function rebuildLiquidGlassFilterForElement(
    element: HTMLElement,
    config: GlassConfig,
    premeasured: PremeasuredBox | null = null,
    registered?: ElementGlassState,
): void {
    if (!canUseBatchSvgGlass()) {
        cleanupElementState(element);
        return;
    }

    const state = registered ?? registerTargetElement(element, config);
    if (!state) return;
    if (premeasured) state.premeasured = premeasured;
    const revision = ++state.revision;
    if (!controllerOwnedElements.has(element)) {
        const axis = config.refractionDirection ?? "all";
        if (element.getAttribute("data-lg-refraction-axis") !== axis) {
            element.setAttribute("data-lg-refraction-axis", axis);
            if (state.revision !== revision) return;
        }
    }

    if (blockIfNested(state)) return;

    let w: number;
    let h: number;
    if (premeasured) {
        w = premeasured.w;
        h = premeasured.h;
    } else {
        w = element.offsetWidth;
        h = element.offsetHeight;
        if (!w || !h) {
            const rect = element.getBoundingClientRect ? element.getBoundingClientRect() : null;
            w = w || Math.round(rect ? rect.width : 0);
            h = h || Math.round(rect ? rect.height : 0);
        }
    }
    if (w < 10 || h < 10) {
        state.lastW = w;
        state.lastH = h;
        applyCssFallback(element, state, "too_small", revision);
        return;
    }
    state.rejectionReason = null;

    if (sharedIntersectionObserver && !state.isIntersecting && !config.alwaysOn) {
        detachElementFilter(element, state);
        return;
    }

    // Only a parent eligible to paint can block an active descendant.
    detachNestedGlass(element);
    if (state.revision !== revision) return;
    const halfMinDim = Math.min(w, h) * 0.5;
    const rawRadiusStr =
        premeasured?.rawRadiusStr ??
        state.cachedRadiusStr ??
        (typeof window !== "undefined" && window.getComputedStyle
            ? window.getComputedStyle(element).borderTopLeftRadius.trim()
            : "");
    state.cachedRadiusStr = rawRadiusStr;

    const parsedRadius = parseCssCornerRadiusPx(rawRadiusStr, w, h);

    let radius: number;
    if (config.pill && !config.variant) {
        radius =
            parsedRadius === null || !Number.isFinite(parsedRadius) || parsedRadius <= 0
                ? halfMinDim
                : Math.min(Math.max(parsedRadius, 0), halfMinDim);
    } else if (parsedRadius !== null && Number.isFinite(parsedRadius)) {
        radius = Math.min(Math.max(parsedRadius, 0), halfMinDim);
    } else {
        const fallbackRadius = config.pill ? halfMinDim : config.radius ?? Math.min(Math.round(h * 0.5), 30);
        radius = Math.min(Math.max(fallbackRadius, 0), halfMinDim);
    }

    const surface = ((element.dataset?.surface as GlassSurface | undefined) ??
        config.surface) as GlassSurface;
    const dpr = readDevicePixelRatio(element.ownerDocument);
    let chromaAmount = 0;
    let rasterScale = 1;
    if (!config.variant) {
        const sharpnessAmount = resolveGlassSharpness(config.sharpness, config.blur);
        chromaAmount = resolveEffectiveChromaticAberration(
            config.chromaticAberration, config.abbeNumber, config.ior,
        );
        const baseRasterScale = chromaAmount > 0 && sharpnessAmount <= 0
            ? Math.min(2, Math.max(1, dpr))
            : Math.min(3.5, Math.max(2, dpr + 1));
        rasterScale = radius <= 0
            ? Math.min(dpr, 0.25)
            : sharpnessAmount > 0
              ? Math.max(baseRasterScale, resolveSharpnessPixelRatio(sharpnessAmount, dpr))
              : baseRasterScale;
    }

    const adaptive = config.adaptiveRefraction === true;
    const clampedBezel = resolveRefractionBezel(config.axis === "x" ? w : Math.min(w, h), config.bezel, adaptive);
    const hasCore = Boolean(
        config.hollow &&
            !config.axis &&
            w > clampedBezel * 2 + 8 &&
            h > clampedBezel * 2 + 8,
    );
    const coreFilter = hasCore
        ? formatGlassCoreFilter(config.coreFilter || undefined, config.saturation)
        : "";

    const deviceArea = Math.round(w * h * dpr * dpr);

    if (deviceArea > MAX_ELEMENT_DEVICE_AREA) {
        if (!warnedAreaExceededElements.has(element)) {
            console.warn(
                "[LiquidGlass] Element device area exceeds limit:",
                deviceArea,
                ">",
                MAX_ELEMENT_DEVICE_AREA,
                element,
            );
            warnedAreaExceededElements.add(element);
        }
        applyCssFallback(element, state, "over_element_area", revision);
        return;
    }

    const reservation = Math.max(state.deviceArea, deviceArea);
    const delta = reservation - state.reservedArea;
    if (currentTotalDeviceArea + delta > MAX_TOTAL_DEVICE_AREA) {
        if (config.alwaysOn) {
            reclaimDeviceArea(state, delta);
            if (state.revision !== revision) return;
        }
        if (currentTotalDeviceArea + delta > MAX_TOTAL_DEVICE_AREA) {
            if (!warnedAreaExceededElements.has(element)) {
                console.warn(
                    "[LiquidGlass] Total GPU device area exceeds limit:",
                    currentTotalDeviceArea + delta,
                    ">",
                    MAX_TOTAL_DEVICE_AREA,
                    element,
                );
                warnedAreaExceededElements.add(element);
            }
            applyCssFallback(element, state, "over_total_budget", revision);
            return;
        }
    }

    const mapScale = resolveSvgMapScale(config, w, h, radius, clampedBezel, rasterScale, qualityTier);
    const scope = resolveGlassStyleRoot(element)!;
    const baseFilterKey = filterPrefix(scope) + (config.variant
        ? [
            config.variant, w, h, radius, config.bezel, config.blur, mapScale, adaptive,
            config.pill, config.axis, config.dark, qualityTier, config.highlight === 0, config.sharpness,
        ].join("|")
        : [
            surface, w, h, radius, clampedBezel, config.thickness,
            PREBLUR_MODE === "svg" ? config.blur : 0, mapScale, config.ior, config.pill, config.axis,
            config.colorMatrix, config.cornerStyle, adaptive,
            qualityTier === 2 || (qualityTier === 1 && chromaAmount > 0) ? qualityTier : 0,
            config.refractionDirection, config.refractionEdgeFade,
        ].join("|"));
    const newSharedKey = config.variant
        ? [
            baseFilterKey, config.scaleRatio, config.maxScaleMultiplier, config.chromaticAberration,
            config.abbeNumber, config.thickness, config.ior, config.highlight, config.maxRefractionPx,
        ].join("|")
        : [
            baseFilterKey, config.scaleRatio, config.maxScaleMultiplier,
            // Rounding across the split threshold aliases one- and three-channel filters.
            chromaAmount, config.maxRefractionPx,
        ].join("|");
    const meta: FilterCommitMeta = {
        w, h, radius, deviceArea, blur: config.blur, saturation: config.saturation, clampedBezel, hasCore, coreFilter,
    };

    const previous = state.pendingFilter;
    if (previous?.record.key === newSharedKey) {
        const { record } = previous;
        const local = ensureLocalFilter(record, scope);
        if (state.revision !== revision) return;
        if (local) {
            // A settled decode may already have failed to restore its SVG.
            // Transfer its reference to this update before the old catch runs.
            if (record.ready) {
                state.pendingFilter = null;
                commitFilter(element, state, record, meta);
            } else {
                previous.meta = meta;
                reserveDeviceArea(state, reservation);
            }
            return;
        }
    }

    cancelPendingFilter(state);
    if (state.sharedKey === newSharedKey) {
        const record = sharedFilters.get(newSharedKey);
        if (record && ensureLocalFilter(record, scope)) {
            commitFilter(element, state, record, meta, true);
            return;
        }
    }

    if (state.sharedKey) {
        const updatedRecord = tryUpdateFilterScalesInPlace(
            state.sharedKey,
            newSharedKey,
            baseFilterKey,
            config,
            w,
            h,
            qualityTier,
            scope,
        );
        if (updatedRecord) {
            state.sharedKey = newSharedKey;
            commitFilter(element, state, updatedRecord, meta, true);
            return;
        }
    }

    const svgDefs = ensureSvgDefs(scope);
    if (!svgDefs) {
        applyCssFallback(element, state, "missing_svg_defs", revision);
        return;
    }
    const record = acquireSharedFilter(
        {
            sharedKey: newSharedKey,
            baseKey: baseFilterKey,
            config,
            w,
            h,
            radius,
            surface,
            rasterScale,
            mapScale,
            halfMinDim,
            svgDefs,
        },
        qualityTier,
    );
    if (!record) {
        releaseEmptyDefs(svgDefs);
        applyCssFallback(element, state, "map_unavailable", revision);
        return;
    }

    if (record.ready) {
        commitFilter(element, state, record, meta);
        return;
    }

    const pending = { record, meta };
    state.pendingFilter = pending;
    reserveDeviceArea(state, reservation);
    let completionRevision: number | undefined;
    void (record.readyPromise ?? startMapPreload(record)).then(() => {
        if (state.pendingFilter !== pending) return;
        completionRevision = state.revision;
        if (!element.isConnected) {
            cleanupElementState(element);
            return;
        }
        const failed = record.archetype?.decodeFailed;
        const available = sharedFilters.get(record.key) === record && (failed || ensureLocalFilter(record, scope));
        if (state.pendingFilter !== pending) return;
        // The old root may be gone. Only an SVG commit needs local definitions.
        if (!failed && resolveGlassStyleRoot(element) !== scope) {
            // The rebuild takes its own revision before committing the local filter.
            completionRevision = state.revision + 1;
            rebuildLiquidGlassFilterForElement(element, state.config, null, state);
            return;
        }
        if (!available) {
            cancelPendingFilter(state);
            if (!activeElements.has(element)) retryNestedChildren(element);
            return;
        }
        if (blockIfNested(state)) return;
        // A descendant may have committed while this map was loading.
        detachNestedGlass(element);
        if (state.pendingFilter !== pending) return;
        // A same-key update can reuse the pending decode with fresh metadata.
        // CSS and SVG both complete that revision, leaving measured resizes valid.
        completionRevision = state.revision;
        if (failed) {
            applyCssFallback(element, state, "map_decode_failed", completionRevision);
            return;
        }
        state.pendingFilter = null;
        commitFilter(element, state, record, pending.meta);
    }).catch(error => {
        // The owner can change between the failed completion and this microtask.
        if (elementStateMap.get(element) === state &&
            (state.pendingFilter === pending || state.revision === completionRevision)) {
            handleRebuildFailure(element, error);
        }
    });
}

export function measureElement(element: HTMLElement): PremeasuredBox {
    const state = elementStateMap.get(element);
    const revision = state?.revision;
    let w = element.offsetWidth || state?.observedW || 0;
    let h = element.offsetHeight || state?.observedH || 0;
    if (state && state.revision === revision) {
        state.observedW = 0;
        state.observedH = 0;
    }
    if (!w || !h) {
        const rect = element.getBoundingClientRect ? element.getBoundingClientRect() : null;
        w = w || Math.round(rect ? rect.width : 0);
        h = h || Math.round(rect ? rect.height : 0);
    }
    let rawRadiusStr = state?.cachedRadiusStr ?? null;
    if (rawRadiusStr == null) {
        const computedStyle =
            typeof window !== "undefined" && window.getComputedStyle
                ? window.getComputedStyle(element)
                : null;
        rawRadiusStr = computedStyle ? computedStyle.borderTopLeftRadius.trim() : "";
    }
    if (state && state.revision === revision) {
        state.cachedRadiusStr = rawRadiusStr;
        if (!state.premeasured) {
            state.premeasured = { w, h, rawRadiusStr };
        } else {
            state.premeasured.w = w;
            state.premeasured.h = h;
            state.premeasured.rawRadiusStr = rawRadiusStr;
        }
        return state.premeasured;
    }
    return { w, h, rawRadiusStr };
}

function handleRebuildFailure(element: HTMLElement, err: unknown): void {
    if (!warnedFailedElements.has(element)) {
        console.warn("[LiquidGlass] rebuild failed:", err);
        warnedFailedElements.add(element);
    }
    cleanupElementState(element);
}

export function batchMeasureAndRebuild(
    elementsWithConfigs: Array<{ element: HTMLElement; config: GlassConfig }>,
): void {
    if (!elementsWithConfigs || elementsWithConfigs.length === 0) return;

    // Keep registration writes, layout reads and filter commits in separate
    // phases. A custom element may release or replace a later target in any
    // phase. Re-registering during commit would revive its stale snapshot.
    const tasks: Array<{
        owner?: ManagedRegistration;
        state?: ElementGlassState;
        revision: number;
        box?: PremeasuredBox;
    }> = elementsWithConfigs.map(({ element }) => ({ owner: managedElements.get(element), revision: 0 }));
    for (let i = 0; i < tasks.length; i++) {
        const { element, config } = elementsWithConfigs[i]!;
        const task = tasks[i]!;
        if (task.owner !== managedElements.get(element)) continue;
        try {
            task.state = registerTargetElement(element, config);
            if (task.state) task.revision = task.state.revision;
        } catch (error) {
            if (task.owner === managedElements.get(element)) handleRebuildFailure(element, error);
        }
    }
    for (const task of tasks) {
        const { state, revision } = task;
        if (!state) continue;
        if (state.revision !== revision) continue;
        try {
            task.box = measureElement(state.element);
        } catch (error) {
            if (state.revision === revision) handleRebuildFailure(state.element, error);
        }
    }

    if (typeof document !== "undefined" && !document.documentElement.classList.contains("liquid-glass-enabled")) {
        document.documentElement.classList.add("liquid-glass-enabled");
    }

    for (const { state, revision, box } of tasks) {
        if (!state || !box || state.revision !== revision) continue;
        try {
            rebuildLiquidGlassFilterForElement(state.element, state.config, box, state);
        } catch (error) {
            if (state.revision === revision + 1) handleRebuildFailure(state.element, error);
        }
    }
}

function resolveConfigWithElementAttributes(element: HTMLElement, baseConfig: GlassConfig): GlassConfig {
    const attrOverrides = parseElementGlassAttributes(element);
    if (!attrOverrides) {
        return baseConfig;
    }
    const attrFields = resolvePresetOptions(attrOverrides);
    const baseFields: LiquidGlassOptions = {
        preset: baseConfig.variant,
        theme: baseConfig.variant ? (baseConfig.dark ? "dark" : "light") : undefined,
        highlight: baseConfig.highlight,
        surface: baseConfig.surface,
        thickness: baseConfig.thickness,
        bezel: baseConfig.bezel,
        adaptiveRefraction: baseConfig.adaptiveRefraction,
        refractionDirection: baseConfig.refractionDirection,
        refractionEdgeFade: baseConfig.refractionEdgeFade,
        maxRefractionPx: baseConfig.maxRefractionPx,
        scaleRatio: baseConfig.scaleRatio,
        maxScaleMultiplier: baseConfig.maxScaleMultiplier,
        blur: baseConfig.blur,
        sharpness: baseConfig.sharpness,
        saturation: baseConfig.saturation,
        ior: baseConfig.ior,
        coreFilter: baseConfig.coreFilter,
        radius: baseConfig.radius,
        cornerStyle: baseConfig.cornerStyle,
        pill: baseConfig.pill,
        hollow: baseConfig.hollow,
        alwaysOn: baseConfig.alwaysOn,
        // The built-in default is implicit. An explicit false in a supplied
        // config must still win over an Abbe number supplied by markup.
        chromaticAberration: baseConfig === DEFAULT_GLASS_CONFIG ? undefined : baseConfig.chromaticAberration,
        abbeNumber: baseConfig.abbeNumber,
    };
    const mergedOptions = mergeGlassOptions(baseFields, attrFields);
    const resolved = resolveGlassConfigFromEffective(mergedOptions);
    return {
        ...baseConfig,
        ...resolved,
        variant: resolved.variant,
        dark: resolved.variant ? resolveGlassTheme(mergedOptions.theme, element) === "dark" : undefined,
        highlight: resolved.highlight,
        abbeNumber: resolved.abbeNumber,
        colorMatrix: baseConfig.colorMatrix,
        selector: baseConfig.selector,
        id: `${baseConfig.id}_${resolved.id}`,
    };
}

export function rebuildAllLiquidGlassFilters(
    configs: GlassConfig[] = activeGlobalConfigs,
): void {
    if (destroyingEngine) return;
    if (typeof document === "undefined") return;
    if (configs !== activeGlobalConfigs) {
        activeGlobalConfigs = configs;
    }
    const lite = shouldUseLiteGlass();
    if (lite && (observedElements.size || sharedFilters.size)) clearEngineTargets(true);

    const elementsWithConfigs: Array<{
        element: HTMLElement;
        config: GlassConfig;
        defaultSplit?: boolean;
    }> = [];
    const matchedElements = new Map<HTMLElement, number>();

    // Map insertion order preserves first encounter (including budget priority).
    // The last matching config wins, even for interleaved selectors A, B, A.
    const lastIndexBySelector = new Map<string, number>();
    configs.forEach((config, index) => {
        if (config.selector) lastIndexBySelector.set(config.selector, index);
    });
    for (const [selector, configIndex] of lastIndexBySelector) {
        const elements = document.querySelectorAll<HTMLElement>(selector);
        for (const element of elements) {
            if (managedElements.has(element) || controllerOwnedElements.has(element)) continue;
            if (selectorPaint.get(element)?.surface === false &&
                (selector === ".lg-surface" || (selector === DEFAULT_GLASS_CONFIG.selector &&
                    !element.hasAttribute("data-liquid-glass")))) continue;
            if ((matchedElements.get(element) ?? -1) < configIndex) matchedElements.set(element, configIndex);
        }
    }
    for (const [element, index] of matchedElements) {
        const config = configs[index];
        const defaultSplit = (config === DEFAULT_GLASS_CONFIG || config.chromaticAberration === undefined) &&
            !element.hasAttribute("data-lg-chromatic-aberration");
        elementsWithConfigs.push({ element, config: resolveConfigWithElementAttributes(element, config), defaultSplit });
    }

    for (const [element, { config }] of managedElements.entries()) {
        if (element.isConnected) {
            matchedElements.set(element, -1);
            elementsWithConfigs.push({ element, config });
        } else {
            managedElements.delete(element);
        }
    }

    for (const element of liteSelectors) {
        if (!matchedElements.has(element)) cleanupElementState(element);
    }
    for (const element of observedElements) {
        if (!matchedElements.has(element)) cleanupElementState(element);
    }

    const svgTargets = elementsWithConfigs.filter(({ element, config, defaultSplit }) => {
        const mode = element.getAttribute("data-lg-engine");
        if (controllerOwnedElements.has(element) || (!lite && mode !== "lite" && mode !== "css")) {
            if (liteSelectors.has(element)) cleanupElementState(element);
            return true;
        }
        applyLiteSelector(element, config, defaultSplit);
        return false;
    });
    if (lite || !svgTargets.length) {
        detachGlobalListeners();
        document.documentElement.classList.remove("liquid-glass-enabled");
        return;
    }
    if (!canUseBatchSvgGlass()) {
        document.documentElement.classList.remove("liquid-glass-enabled");
        clearEngineTargets(true);
        return;
    }
    attachGlobalListeners();
    batchMeasureAndRebuild(svgTargets);
}

export function flushDirtyElements(): Promise<void> {
    if (flushInProgress) {
        flushPendingReRun = true;
        return flushInProgress;
    }
    // Install the join promise before measuring. The first pass must still run
    // synchronously, and may itself trigger another flush before its first await.
    let start!: (work: Promise<void>) => void;
    const flush = new Promise<void>(resolve => { start = resolve; });
    flushInProgress = flush;
    start(drainDirtyElements());
    return flush;
}

async function drainDirtyElements(): Promise<void> {
    try {
        do {
            flushPendingReRun = false;
            if (!canUseSvgGlass()) {
                rebuildAllLiquidGlassFilters();
                dirtyElements.clear();
                break;
            }

            const scheduledTasks: Array<{
                el: HTMLElement;
                state: ElementGlassState;
                revision: number;
                premeasured: PremeasuredBox;
            }> = [];
            const batch = Array.from(dirtyElements);
            dirtyElements.clear();
            for (const el of batch) {
                if (!el.isConnected) {
                    cleanupElementState(el);
                    continue;
                }
                const state = elementStateMap.get(el);
                if (!state || !observedElements.has(el)) continue;
                const revision = state.revision;
                try {
                    scheduledTasks.push({ el, state, revision, premeasured: { ...measureElement(el) } });
                } catch (err) {
                    if (state.revision === revision) handleRebuildFailure(el, err);
                }
            }

            const win = typeof window !== "undefined" ? (window as unknown as { scheduler?: { yield?: () => Promise<void> } }) : null;
            let canYield = typeof win?.scheduler?.yield === "function";

            for (let index = 0; index < scheduledTasks.length; index++) {
                if (index > 0 && (index & 3) === 0 && canYield) {
                    try {
                        await win!.scheduler!.yield!();
                    } catch {
                        // A rejected yield must not discard already measured owners.
                        canYield = false;
                    }
                    if (!isEngineInitialized || !canUseSvgGlass()) return;
                }
                const task = scheduledTasks[index];
                if (elementStateMap.get(task.el) !== task.state || task.state.revision !== task.revision ||
                    dirtyElements.has(task.el)) continue;
                if (!task.el.isConnected) {
                    cleanupElementState(task.el);
                    continue;
                }
                try {
                    rebuildLiquidGlassFilterForElement(task.el, task.state.config, task.premeasured);
                } catch (err) {
                    if (elementStateMap.get(task.el) === task.state) handleRebuildFailure(task.el, err);
                }
            }
        } while (flushPendingReRun && dirtyElements.size > 0);
    } finally {
        flushInProgress = null;
    }
}

function scheduleDirtyFlushRaf(): void {
    if (resizeFlushRafId !== null) return;
    if (typeof requestAnimationFrame !== "function") {
        void flushDirtyElements();
        return;
    }
    resizeFlushRafId = requestAnimationFrame(() => {
        resizeFlushRafId = null;
        void flushDirtyElements();
    });
}

export function scheduleRebuildLiquidGlass(entries?: ResizeObserverEntry[] | Event): void {
    if (Array.isArray(entries)) {
        for (let index = 0; index < entries.length; index++) {
            const entry = entries[index];
            const targetElement = entry.target as HTMLElement;
            if (!targetElement.isConnected) {
                cleanupElementState(targetElement);
                continue;
            }
            const state = elementStateMap.get(targetElement);
            if (state) {
                const box = physicalBorderSize(entry) ?? entry.contentRect;
                const w = Math.round(box.width) || targetElement.offsetWidth;
                const h = Math.round(box.height) || targetElement.offsetHeight;

                if (
                    !state.pendingFilter &&
                    // A queued or yielded measurement can differ from the
                    // committed size even when the latest box matches it.
                    !state.observedW && !state.observedH &&
                    state.premeasured?.w === w && state.premeasured.h === h &&
                    state.lastW > 0 &&
                    w === state.lastW &&
                    h === state.lastH &&
                    (state.rejectionReason === "too_small" ||
                        (state.rejectionReason === null && state.sharedKey !== null))
                ) continue;

                state.observedW = w;
                state.observedH = h;
                dirtyElements.add(targetElement);
            }
        }
    } else {
        observedElements.forEach((targetElement) => {
            if (targetElement.isConnected) {
                const state = elementStateMap.get(targetElement);
                if (!state || (!state.isIntersecting && !state.config.alwaysOn && sharedIntersectionObserver)) return;
                dirtyElements.add(targetElement);
            } else {
                cleanupElementState(targetElement);
            }
        });
    }

    if (dirtyElements.size === 0) return;

    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    if (resizeLiquidTimer !== null) clearTimeout(resizeLiquidTimer);

    if (now - resizeLastScheduleTime > 250) {
        resizeLastScheduleTime = now;
        scheduleDirtyFlushRaf();
    } else {
        resizeLiquidTimer = setTimeout(() => {
            resizeLiquidTimer = null;
            resizeLastScheduleTime = typeof performance !== "undefined" ? performance.now() : Date.now();
            scheduleDirtyFlushRaf();
        }, 120);
    }
}

function detectDevicePerformance(): void {
    if (typeof navigator === "undefined") return;
    const nav = navigator as Navigator & {
        deviceMemory?: number;
        connection?: { saveData?: boolean };
    };
    const concurrency = typeof nav.hardwareConcurrency === "number" ? nav.hardwareConcurrency : 4;
    const memory = typeof nav.deviceMemory === "number" ? nav.deviceMemory : 8;
    const isSaveData = Boolean(nav.connection && nav.connection.saveData);

    if ((concurrency <= 2 && memory <= 2) || isSaveData) {
        setMinimumQualityTier(2);
    } else if (concurrency <= 4 && memory <= 4) {
        setMinimumQualityTier(1);
    } else {
        setMinimumQualityTier(0);
    }
}

export function downgradeLiquidGlassToCss(): void {
    if (isGlassDowngraded) return;
    downgradeLiquidGlass();

    if (typeof document !== "undefined") {
        document.documentElement.classList.remove("liquid-glass-enabled");
        document.documentElement.classList.add("low-end-device");
    }
    clearEngineTargets();

    if (typeof window !== "undefined") {
        window.removeEventListener("resize", scheduleRebuildLiquidGlass);
    }

    sharedResizeObserver?.disconnect();
    sharedResizeObserver = null;
    sharedIntersectionObserver?.disconnect();
    sharedIntersectionObserver = null;

    notifyRenderPressure();
}

function ensureObserversInitialized(): void {
    if (typeof window === "undefined") return;

    if (!sharedResizeObserver) {
        const ResizeObserverClass = window.ResizeObserver;
        if (ResizeObserverClass) {
            sharedResizeObserver = new ResizeObserverClass(scheduleRebuildLiquidGlass);
        } else {
            window.addEventListener("resize", scheduleRebuildLiquidGlass, { passive: true });
        }
    }

    if (!sharedIntersectionObserver && typeof window.IntersectionObserver === "function") {
        sharedIntersectionObserver = new window.IntersectionObserver(onIntersectionChange, {
            rootMargin: "200px 0px 200px 0px",
        });
    }
}

function handleVisibilityChange(): void {
    if (typeof document !== "undefined" && !document.hidden && !shouldUseLiteGlass()) {
        rebuildAllLiquidGlassFilters();
    }
}

function handlePageShow(event: PageTransitionEvent): void {
    if (event.persisted) {
        rebuildAllLiquidGlassFilters();
    }
}

function handlePageHide(): void {
    clearEngineTargets();
}

function clearEngineTargets(keepLite = false): void {
    detachGlobalListeners();
    cleanupAllTargetStates(keepLite);
    pendingBackdropStage1.clear();
    pendingBackdropStage2.clear();
    if (backdropRefreshRafId !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(backdropRefreshRafId);
        backdropRefreshRafId = null;
    }
}

function onSelectorThemeChange(): void {
    if (liteSelectors.size > 0) rebuildAllLiquidGlassFilters();
}

function onMediaQueryChange(): void {
    rebuildAllLiquidGlassFilters();
}

function bindGlobalEngineCallbacks(): void {
    setTierChangeCallback((tier, prevTier) => {
        const rebuildAll = tier === 2 || prevTier === 2;
        let needsFlush = false;
        for (const element of observedElements) {
            const state = elementStateMap.get(element);
            if (!state || (!activeElements.has(element) && !state.pendingFilter)) continue;
            if (
                rebuildAll || state.config.variant ||
                resolveEffectiveChromaticAberration(
                    state.config.chromaticAberration,
                    state.config.abbeNumber,
                    state.config.ior,
                ) > 0
            ) {
                dirtyElements.add(element);
                needsFlush = true;
                continue;
            }
            if (!state.sharedKey) continue;
            const record = sharedFilters.get(state.sharedKey);
            if (!record) continue;
            const targetId = qualityTier >= 1 && record.filterIdT1 ? record.filterIdT1 : record.filterId;
            const blur = state.config?.blur || 0;
            const nextFilterVal = formatGlassFilterStyle(targetId, blur, qualityTier, state.config.saturation);
            if (state.appliedFilterVal !== nextFilterVal) {
                element.style.setProperty(filterProperty(state.config), nextFilterVal);
                state.appliedFilterVal = nextFilterVal;
            }
        }
        if (needsFlush) {
            scheduleDirtyFlushRaf();
        }
    });

    setDprResizeCallback(() => {
        const dpr = readDevicePixelRatio();
        if (Math.abs(dpr - lastKnownDpr) <= 0.01) return;
        lastKnownDpr = dpr;
        scheduleRebuildLiquidGlass();
    });
}

function initLiquidGlassInternal(
    configs: GlassConfig[] = activeGlobalConfigs,
    explicitInit = true,
): void {
    if (destroyingEngine) return;
    activeGlobalConfigs = configs;
    if (typeof window === "undefined" || typeof document === "undefined") return;
    if (explicitInit) {
        ensureGlassStyles(document);
        if (document.readyState === "loading") {
            document.addEventListener("DOMContentLoaded", handleDomReady, { once: true });
        }
    }
    if (isEngineInitialized) {
        if (explicitInit) rebuildAllLiquidGlassFilters();
        return;
    }
    isEngineInitialized = true;

    bindGlobalEngineCallbacks();
    unsubscribePressure = subscribeRenderPressure(rebuildAllLiquidGlassFilters);
    if (!shouldUseLiteGlass()) unsubscribeEngineBattery = subscribeBatteryChanges(rebuildAllLiquidGlassFilters);
    detectDevicePerformance();
    lastKnownDpr = readDevicePixelRatio();

    if (!lifecycleListenersAttached) {
        lifecycleListenersAttached = true;
        const {
            reducedMotionQuery,
            mobileOrTouchQuery,
            reducedTransparencyQuery,
            highContrastQuery,
            forcedColorsQuery,
            darkColorSchemeQuery,
        } = getMediaQueries();
        reducedMotionQuery?.addEventListener?.("change", onMediaQueryChange);
        mobileOrTouchQuery?.addEventListener?.("change", onMediaQueryChange);
        reducedTransparencyQuery?.addEventListener?.("change", onMediaQueryChange);
        highContrastQuery?.addEventListener?.("change", onMediaQueryChange);
        forcedColorsQuery?.addEventListener?.("change", onMediaQueryChange);
        darkColorSchemeQuery?.addEventListener?.("change", onSelectorThemeChange);
        document.addEventListener("visibilitychange", handleVisibilityChange, { passive: true });
        window.addEventListener("pageshow", handlePageShow, { passive: true });
        window.addEventListener("pagehide", handlePageHide, { passive: true });
    }

    rebuildAllLiquidGlassFilters(activeGlobalConfigs);
}

function handleDomReady(): void {
    rebuildAllLiquidGlassFilters();
}

export function initLiquidGlass(configs: GlassConfig[] = activeGlobalConfigs): void {
    initLiquidGlassInternal(configs, true);
}

export function destroyLiquidGlass(): void {
    // Removing paint can synchronously trigger custom elements. Global teardown
    // owns this transition until listeners, observer sets and caches are empty.
    if (destroyingEngine) return;
    destroyingEngine = true;
    try {
        shutdownEngine();
    } finally {
        destroyingEngine = false;
    }
}

function shutdownEngine(): void {
    isEngineInitialized = false;
    setMinimumQualityTier(0);
    unsubEngineWasmReady?.();
    unsubEngineWasmReady = null;
    unsubscribePressure?.();
    unsubscribePressure = null;
    unsubscribeEngineBattery?.();
    unsubscribeEngineBattery = null;
    setTierChangeCallback(null);
    setDprResizeCallback(null);
    activeGlobalConfigs = [DEFAULT_GLASS_CONFIG];
    if (typeof document !== "undefined" && typeof window !== "undefined" && lifecycleListenersAttached) {
        lifecycleListenersAttached = false;
        const {
            reducedMotionQuery,
            mobileOrTouchQuery,
            reducedTransparencyQuery,
            highContrastQuery,
            forcedColorsQuery,
            darkColorSchemeQuery,
        } = getMediaQueries();
        reducedMotionQuery?.removeEventListener?.("change", onMediaQueryChange);
        mobileOrTouchQuery?.removeEventListener?.("change", onMediaQueryChange);
        reducedTransparencyQuery?.removeEventListener?.("change", onMediaQueryChange);
        highContrastQuery?.removeEventListener?.("change", onMediaQueryChange);
        forcedColorsQuery?.removeEventListener?.("change", onMediaQueryChange);
        darkColorSchemeQuery?.removeEventListener?.("change", onSelectorThemeChange);
        document.removeEventListener("DOMContentLoaded", handleDomReady);
        document.removeEventListener("visibilitychange", handleVisibilityChange);
        window.removeEventListener("pageshow", handlePageShow);
        window.removeEventListener("pagehide", handlePageHide);
    }
    if (typeof window !== "undefined") {
        window.removeEventListener("resize", scheduleRebuildLiquidGlass);
    }
    clearEngineTargets();
    releaseDocumentDefs();
    if (typeof document !== "undefined") document.documentElement.classList.remove("liquid-glass-enabled");
    managedElements.clear();
    sharedResizeObserver?.disconnect();
    sharedResizeObserver = null;
    sharedIntersectionObserver?.disconnect();
    sharedIntersectionObserver = null;
}

/** Device pixels charged to WASM/SVG owners, including pending decodes. */
export function getSvgBudgetStats() {
    return {
        reservedPixels: currentTotalDeviceArea,
        evictablePixels: evictableArea,
        maxPixels: MAX_TOTAL_DEVICE_AREA,
        maxElementPixels: MAX_ELEMENT_DEVICE_AREA,
    };
}

export function getLiquidGlassStats(): LiquidGlassStats {
    let filterNodeCount = 0;
    let expectedNodes = 0;
    const uniqueBlobUrls = new Set<string>();
    for (const record of sharedFilters.values()) {
        expectedNodes += record.nodeT1 ? 2 : 1;
        if (record.node?.isConnected) filterNodeCount++;
        if (record.nodeT1?.isConnected) filterNodeCount++;
        const blobUrl = record.blobUrl ?? record.archetype?.blobUrl;
        if (blobUrl) {
            uniqueBlobUrls.add(blobUrl);
        }
    }
    const poolConsistent =
        filterNodeCount === expectedNodes && activeBlobUrlCount >= uniqueBlobUrls.size;

    let tierLabel: LiquidGlassStats["qualityTier"] = "T0";
    const compact = liteStats();
    if (isGlassDowngraded) {
        tierLabel = "CSS fallback";
    } else if (compact.active > 0) {
        tierLabel = "Lite";
    } else if (qualityTier === 1) {
        tierLabel = "T1";
    } else if (qualityTier === 2) {
        tierLabel = "T2";
    }

    return {
        liveFilters: sharedFilters.size + compact.filters,
        filterNodeCount: filterNodeCount + compact.nodes,
        activeBlobUrls: activeBlobUrlCount + compact.blobs,
        poolConsistent: poolConsistent && compact.filters === compact.nodes,
        qualityTier: tierLabel,
        downgrades: qualityDowngrades,
        upgrades: qualityUpgrades,
        activeElements: activeElements.size + compact.active,
        wasmReady: isWasmReady(),
    };
}

export { pickMapScale, buildFilterElement };
