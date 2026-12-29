import { readDevicePixelRatio } from "./renderBudget.js";
import { createLiteScene, findLiteBackground } from "./liteScene.js";
import { releaseLiteSurface, syncLiteDensity, updateLiteSurface } from "./lite.js";
import { materialFallback } from "./material.js";
import { resolveRefractionBezel } from "./refractionBounds.js";
import {
    formatCssFallbackFilter,
    formatGlassCoreFilter,
    parseCssCornerRadiusPx,
    resolveGlassConfigFromEffective,
    resolveGlassSharpness,
    resolveGlassTheme,
    resolvePresetOptions,
    resolveSharpnessPixelRatio,
} from "./config.js";
import {
    EMPTY_COALESCENCE_SNAPSHOT,
    clearCoalescenceGeometry,
    collectCoalescenceSnapshot,
    registerCoalescenceParticipant,
    syncCoalescenceGeometry,
} from "./coalescence.js";
import {
    elementStateMap,
    isSvgElementActive,
    registerControllerOwnedElement,
    registerManagedElement,
    unregisterControllerOwnedElement,
    unregisterManagedElement,
    updateManagedOptics,
} from "./engine.js";
import {
    attachGlobalListeners,
    canUseSvgGlass,
    checkIsChromium,
    detachGlobalListeners,
    getMediaQueries,
    observeSharedElementResize,
    observeElementVisibility,
    resolveGlassEngine,
    shouldUseLiteGlass,
    subscribeBatteryChanges,
    subscribeSharedWindowScroll,
} from "./observer.js";
import { registerGlassRuntimeClassSync } from "./runtimeClasses.js";
import { acquireSharedSceneCapture, subscribeSceneCanvas } from "./sceneCapture.js";
import { createInteractiveSpring, predictMomentumOffset, type SpringController } from "./spring.js";
import { computeLightTiltAngleDeg, ensureGlassStyles } from "./styles.js";
import type {
    GlassConfig,
    GlassEngine,
    GlassEngineMode,
    GlassLightTiltMode,
    LiquidGlassInstance,
    LiquidGlassOptions,
    SceneCaptureController,
} from "./types.js";
import { recordRenderDuration, subscribeRenderPressure } from "./telemetry.js";
import { isWasmReady, onWasmReady } from "./wasm.js";
import {
    acquireWebglSlot,
    getWebglPoolStats,
    isWebglSlotOnStandby,
    releaseWebglSlot,
    updateWebglSlotVisibility,
    type WebglPoolEntry,
} from "./webglPool.js";
import { GlassWebglRenderer, parseCssColorToRgb, type GlassFrameParams } from "./webglRenderer.js";

const DEFAULT_DARK_TINT_RGB: [number, number, number] = [28 / 255, 28 / 255, 30 / 255];
const DEFAULT_DARK_GLIDER_TINT_RGB: [number, number, number] = [142 / 255, 142 / 255, 147 / 255];
const PRESERVED_DATA_ATTRS = [
    "data-lg-surface",
    "data-lg-engine",
    "data-lg-lite",
    "data-lg-scene",
    "data-lg-variant",
    "data-lg-refracting",
    "data-lg-theme",
    "data-lg-pill",
    "data-lg-corner-style",
    "data-lg-refraction-axis",
    "data-lg-draggable",
    "data-lg-drag-layer",
] as const;

function formatRimOpacityCss(highlight: number | undefined): string | null {
    if (typeof highlight !== "number" || !Number.isFinite(highlight)) {
        return null;
    }
    return String(Math.min(1, Math.max(0, highlight)));
}

function isDomElementLike(value: unknown): value is Element {
    return Boolean(
        value &&
            typeof value === "object" &&
            (value as Node).nodeType === 1 &&
            typeof (value as Element).getBoundingClientRect === "function",
    );
}

const pointerTiltListeners = new Set<(horizontal: number, vertical: number) => void>();
const gyroTiltListeners = new Set<(horizontal: number, vertical: number) => void>();
let pointerTiltBound = false;
let gyroTiltBound = false;
let pendingPointerTiltH = 0;
let pendingPointerTiltV = 0;
let pointerTiltRafId: number | null = null;
let pendingGyroTiltH = 0;
let pendingGyroTiltV = 0;
let gyroTiltRafId: number | null = null;

function flushAmbientPointerTilt(): void {
    pointerTiltRafId = null;
    for (const listener of pointerTiltListeners) {
        listener(pendingPointerTiltH, pendingPointerTiltV);
    }
}

function flushAmbientGyroTilt(): void {
    gyroTiltRafId = null;
    for (const listener of gyroTiltListeners) {
        listener(pendingGyroTiltH, pendingGyroTiltV);
    }
}

function handleGlobalPointerTilt(event: PointerEvent): void {
    if (typeof window === "undefined") return;
    const viewportW = Math.max(1, window.innerWidth || 1);
    const viewportH = Math.max(1, window.innerHeight || 1);
    pendingPointerTiltH = Math.max(-1, Math.min(1, (event.clientX / viewportW) * 2 - 1));
    pendingPointerTiltV = Math.max(-1, Math.min(1, -((event.clientY / viewportH) * 2 - 1)));
    if (typeof requestAnimationFrame !== "function") {
        flushAmbientPointerTilt();
        return;
    }
    if (pointerTiltRafId === null) {
        pointerTiltRafId = requestAnimationFrame(flushAmbientPointerTilt);
    }
}

function resolveScreenOrientationAngle(): number {
    if (typeof window === "undefined") return 0;
    const screenOrientationAngle =
        typeof screen !== "undefined" &&
        screen.orientation &&
        typeof screen.orientation.angle === "number"
            ? screen.orientation.angle
            : typeof (window as Window & { orientation?: number }).orientation === "number"
              ? (window as Window & { orientation?: number }).orientation!
              : 0;
    const normalized = ((Math.round(screenOrientationAngle / 90) * 90) % 360 + 360) % 360;
    return normalized;
}

function handleGlobalDeviceOrientation(event: DeviceOrientationEvent): void {
    const gamma = typeof event.gamma === "number" && Number.isFinite(event.gamma) ? event.gamma : 0;
    const rawBeta = typeof event.beta === "number" && Number.isFinite(event.beta) ? event.beta : 45;
    const orientationAngle = resolveScreenOrientationAngle();
    let tiltX: number;
    let tiltY: number;
    if (orientationAngle === 90) {
        tiltX = rawBeta;
        tiltY = gamma + 45;
    } else if (orientationAngle === 270) {
        tiltX = -rawBeta;
        tiltY = -(gamma - 45);
    } else if (orientationAngle === 180) {
        tiltX = -gamma;
        tiltY = rawBeta + 45;
    } else {
        tiltX = gamma;
        tiltY = -(rawBeta - 45);
    }
    pendingGyroTiltH = Math.max(-1, Math.min(1, tiltX / 45));
    pendingGyroTiltV = Math.max(-1, Math.min(1, tiltY / 45));
    if (typeof requestAnimationFrame !== "function") {
        flushAmbientGyroTilt();
        return;
    }
    if (gyroTiltRafId === null) {
        gyroTiltRafId = requestAnimationFrame(flushAmbientGyroTilt);
    }
}

export async function requestDeviceTiltPermission(): Promise<boolean> {
    if (typeof window === "undefined") return false;
    const deviceOrientationCtor = (
        window as Window & {
            DeviceOrientationEvent?: {
                requestPermission?: () => Promise<string>;
            };
        }
    ).DeviceOrientationEvent;
    if (!deviceOrientationCtor) return false;
    if (typeof deviceOrientationCtor.requestPermission === "function") {
        try {
            const state = await deviceOrientationCtor.requestPermission();
            return state === "granted";
        } catch {
            return false;
        }
    }
    return true;
}

export function prepareDragLayer(element: HTMLElement, direct: boolean): () => void {
    let visible = true;
    let frame: number | null = null;
    const clear = () => {
        if (frame !== null) cancelAnimationFrame(frame);
        frame = null;
        element.removeAttribute("data-lg-drag-layer");
    };
    const schedule = () => {
        if (!visible || frame !== null || typeof requestAnimationFrame !== "function" || element.hasAttribute("data-lg-drag-layer")) return;
        frame = requestAnimationFrame(() => {
            frame = null;
            element.setAttribute("data-lg-drag-layer", direct ? "direct" : "");
        });
    };
    const stopSize = observeSharedElementResize(element, schedule, true);
    const stopVisibility = observeElementVisibility(element, next => {
        visible = next;
        if (visible) schedule();
        else clear();
    });
    return () => {
        stopSize();
        stopVisibility();
        clear();
    };
}

function subscribeAmbientLightTilt(
    mode: "pointer" | "gyro",
    listener: (horizontal: number, vertical: number) => void,
): () => void {
    if (typeof window === "undefined") return () => {};
    if (mode === "pointer") {
        pointerTiltListeners.add(listener);
        if (!pointerTiltBound) {
            pointerTiltBound = true;
            window.addEventListener("pointermove", handleGlobalPointerTilt, { passive: true });
        }
        return () => {
            pointerTiltListeners.delete(listener);
            if (pointerTiltListeners.size === 0 && pointerTiltBound) {
                pointerTiltBound = false;
                if (pointerTiltRafId !== null && typeof cancelAnimationFrame === "function") {
                    cancelAnimationFrame(pointerTiltRafId);
                    pointerTiltRafId = null;
                }
                window.removeEventListener("pointermove", handleGlobalPointerTilt);
            }
        };
    }

    gyroTiltListeners.add(listener);
    if (!gyroTiltBound) {
        gyroTiltBound = true;
        window.addEventListener("deviceorientation", handleGlobalDeviceOrientation, { passive: true });
    }
    return () => {
        gyroTiltListeners.delete(listener);
        if (gyroTiltListeners.size === 0 && gyroTiltBound) {
            gyroTiltBound = false;
            if (gyroTiltRafId !== null && typeof cancelAnimationFrame === "function") {
                cancelAnimationFrame(gyroTiltRafId);
                gyroTiltRafId = null;
            }
            window.removeEventListener("deviceorientation", handleGlobalDeviceOrientation);
        }
    };
}

function extractStaticLightTilt(lightTilt: GlassLightTiltMode | undefined): {
    horizontal: number;
    vertical: number;
} {
    if (lightTilt && typeof lightTilt === "object") {
        const h = Number.isFinite(lightTilt.horizontal) ? lightTilt.horizontal : 0;
        const v = Number.isFinite(lightTilt.vertical) ? lightTilt.vertical : 0;
        return {
            horizontal: Math.max(-1, Math.min(1, h)),
            vertical: Math.max(-1, Math.min(1, v)),
        };
    }
    return { horizontal: 0, vertical: 0 };
}

function formatTintCssValue(
    tintColor: string | undefined,
    tintOpacity: number | undefined,
): string | null {
    if (tintColor !== undefined) {
        if (tintOpacity === undefined || !Number.isFinite(tintOpacity)) {
            return tintColor;
        }
        const [r, g, b] = parseCssColorToRgb(tintColor);
        const alpha = Math.min(1, Math.max(0, tintOpacity));
        return `rgba(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)}, ${Number(alpha.toFixed(4))})`;
    }
    if (tintOpacity !== undefined && Number.isFinite(tintOpacity)) {
        const alpha = Math.min(1, Math.max(0, tintOpacity));
        return `rgba(255, 255, 255, ${Number(alpha.toFixed(4))})`;
    }
    return null;
}

function scrollContains(target: Node, element: HTMLElement): boolean {
    if (target.contains(element)) return true;
    // A scroll outside a shadow tree also moves the host and its contents.
    let root = element.getRootNode();
    while (root.nodeType === 11 && "host" in root) {
        const host = (root as ShadowRoot).host;
        if (target.contains(host)) return true;
        root = host.getRootNode();
    }
    return false;
}

interface ViewportSubscriber {
    isAffectedByScrollTarget(target: Node): boolean;
    readonly coalescing: boolean;
    prepareViewportFrame(viewportChanged: boolean): void;
    commitViewportFrame(): void;
    onDocumentVisibilityChange(): void;
}

interface ViewportGroup {
    subscribers: Set<ViewportSubscriber>;
    disconnect: () => void;
}
const viewports = new WeakMap<Window, ViewportGroup>();
let viewportCount = 0;
let sharedViewportRafId: number | null = null;
const viewportSourceRects = new Map<HTMLElement, DOMRect>();
let queuedViewportSubscribers = new Set<ViewportSubscriber>();
let spareViewportSubscribers = new Set<ViewportSubscriber>();
let preparingViewportSubscribers: Set<ViewportSubscriber> | null = null;
let viewportChanged = false;

function scheduleViewportFrame(): void {
    if (sharedViewportRafId !== null || typeof requestAnimationFrame !== "function") return;
    sharedViewportRafId = requestAnimationFrame(flushViewportFrame);
}

function flushViewportFrame(): void {
    const start = performance.now();
    sharedViewportRafId = null;
    const subscribers = queuedViewportSubscribers;
    const movedViewport = viewportChanged;
    viewportChanged = false;
    queuedViewportSubscribers = spareViewportSubscribers;
    queuedViewportSubscribers.clear();
    preparingViewportSubscribers = subscribers;
    try {
        for (const subscriber of subscribers) {
            try {
                subscriber.prepareViewportFrame(movedViewport);
            } catch (error) {
                subscribers.delete(subscriber);
                console.warn("[LiquidGlass] WebGL measurement failed:", error);
            }
        }
        preparingViewportSubscribers = null;
        for (const subscriber of subscribers) {
            try {
                subscriber.commitViewportFrame();
            } catch (error) {
                console.warn("[LiquidGlass] WebGL fallback failed:", error);
            }
        }
    } finally {
        preparingViewportSubscribers = null;
        subscribers.clear();
        spareViewportSubscribers = subscribers;
        viewportSourceRects.clear();
        recordRenderDuration(start, performance.now());
    }
}

function createViewportGroup(view: Window): ViewportGroup {
    const subscribers = new Set<ViewportSubscriber>();
    const doc = view.document;
    const onViewportChange = (event: Event) => {
        const target = event.target;
        const local = event.type === "scroll" && target && target !== view && target !== doc &&
            "nodeType" in target ? target as Node : null;
        let moved = false;
        let movedCluster = false;
        for (const subscriber of subscribers) {
            if (local && !subscriber.isAffectedByScrollTarget(local)) continue;
            queuedViewportSubscribers.add(subscriber);
            moved = true;
            if (subscriber.coalescing) movedCluster = true;
        }
        if (!moved) return;
        // A surface entering or leaving a cluster changes stationary peers too.
        if (local && movedCluster) {
            for (const subscriber of subscribers) {
                if (subscriber.coalescing) queuedViewportSubscribers.add(subscriber);
            }
        }
        viewportChanged = true;
        scheduleViewportFrame();
    };
    const onVisibility = () => {
        for (const subscriber of subscribers) subscriber.onDocumentVisibilityChange();
    };
    const unsubscribe = subscribeSharedWindowScroll(onViewportChange, view);
    const disconnect = () => {
        unsubscribe();
        view.removeEventListener("resize", onViewportChange);
        doc.removeEventListener("visibilitychange", onVisibility);
    };
    try {
        view.addEventListener("resize", onViewportChange, { passive: true });
        doc.addEventListener("visibilitychange", onVisibility, { passive: true });
    } catch (error) {
        disconnect();
        throw error;
    }
    return { subscribers, disconnect };
}

function registerViewportSubscriber(subscriber: ViewportSubscriber, view: Window): () => void {
    let group = viewports.get(view);
    if (!group) {
        group = createViewportGroup(view);
        viewports.set(view, group);
        if (++viewportCount === 1) attachGlobalListeners("webgl");
    }
    group.subscribers.add(subscriber);
    return () => {
        if (!group.subscribers.delete(subscriber)) return;
        queuedViewportSubscribers.delete(subscriber);
        preparingViewportSubscribers?.delete(subscriber);
        if (group.subscribers.size) return;
        group.disconnect();
        viewports.delete(view);
        if (--viewportCount === 0) {
            detachGlobalListeners("webgl");
            viewportChanged = false;
            if (sharedViewportRafId !== null && typeof cancelAnimationFrame === "function") {
                cancelAnimationFrame(sharedViewportRafId);
                sharedViewportRafId = null;
            }
        }
    };
}

function computeCornerRadiusPx(
    el: HTMLElement,
    width: number,
    height: number,
    config: GlassConfig,
    cachedRadiusStr?: string | null,
): { radius: number; rawRadiusStr: string } {
    const halfMin = Math.min(width, height) * 0.5;
    if (config.pill && !config.variant) return { radius: halfMin, rawRadiusStr: "" };

    const rawRadius =
        cachedRadiusStr ??
        (typeof window !== "undefined" && typeof window.getComputedStyle === "function"
            ? window.getComputedStyle(el).borderTopLeftRadius.trim()
            : "");
    const parsed = parseCssCornerRadiusPx(rawRadius, width, height);
    if (parsed !== null && Number.isFinite(parsed)) {
        return { radius: Math.min(Math.max(parsed, 0), halfMin), rawRadiusStr: rawRadius };
    }
    const fallback = config.pill ? halfMin : config.radius ?? Math.min(Math.round(height * 0.5), 24);
    return { radius: Math.min(Math.max(fallback, 0), halfMin), rawRadiusStr: rawRadius };
}

const CORE_FILTER_BLUR_PATTERN = /blur\(\s*([\d.]+)px\s*\)/i;
let lastCoreFilterRaw: string | undefined;
let lastCoreFilterBlurPx = 6;

function parseCoreFilterBlurPx(coreFilter?: string): number {
    if (!coreFilter) return 6;
    if (coreFilter === lastCoreFilterRaw) return lastCoreFilterBlurPx;
    const match = CORE_FILTER_BLUR_PATTERN.exec(coreFilter);
    let resolved = 6;
    if (match) {
        const parsed = Number.parseFloat(match[1]!);
        if (Number.isFinite(parsed) && parsed >= 0) resolved = parsed;
    }
    lastCoreFilterRaw = coreFilter;
    lastCoreFilterBlurPx = resolved;
    return resolved;
}

function sameWebglFrame(frame: GlassFrameParams, previous: GlassFrameParams): boolean {
    if (
        frame.variant !== previous.variant || frame.dark !== previous.dark ||
        frame.width !== previous.width || frame.height !== previous.height ||
        frame.radius !== previous.radius || frame.cornerStyle !== previous.cornerStyle ||
        frame.bezel !== previous.bezel || frame.thickness !== previous.thickness ||
        frame.scaleRatio !== previous.scaleRatio || frame.ior !== previous.ior ||
        frame.adaptiveRefraction !== previous.adaptiveRefraction ||
        frame.refractionDirection !== previous.refractionDirection ||
        frame.refractionEdgeFade !== previous.refractionEdgeFade ||
        frame.maxRefractionPx !== previous.maxRefractionPx ||
        frame.maxScaleMultiplier !== previous.maxScaleMultiplier ||
        frame.blur !== previous.blur || frame.hollow !== previous.hollow || frame.hollowBlur !== previous.hollowBlur ||
        frame.sharpness !== previous.sharpness || frame.saturation !== previous.saturation || frame.surface !== previous.surface ||
        frame.tintColor !== previous.tintColor || frame.tintOpacity !== previous.tintOpacity ||
        frame.highlight !== previous.highlight || frame.darkRimScale !== previous.darkRimScale ||
        frame.pixelRatio !== previous.pixelRatio || frame.chromaticAberration !== previous.chromaticAberration ||
        frame.abbeNumber !== previous.abbeNumber || frame.bleedPx !== previous.bleedPx ||
        frame.lightTilt?.horizontal !== previous.lightTilt?.horizontal ||
        frame.lightTilt?.vertical !== previous.lightTilt?.vertical ||
        frame.sceneRect?.relX !== previous.sceneRect?.relX || frame.sceneRect?.relY !== previous.sceneRect?.relY ||
        frame.sceneRect?.relW !== previous.sceneRect?.relW || frame.sceneRect?.relH !== previous.sceneRect?.relH
    ) {
        return false;
    }

    const peers = frame.coalescePeers;
    const previousPeers = previous.coalescePeers;
    if (peers === previousPeers) return true;
    if (!peers || !previousPeers || peers.length !== previousPeers.length) return false;
    for (let index = 0; index < peers.length; index += 1) {
        const peer = peers[index]!;
        const old = previousPeers[index]!;
        if (
            peer.relCenterX !== old.relCenterX ||
            peer.relCenterY !== old.relCenterY ||
            peer.halfWidth !== old.halfWidth ||
            peer.halfHeight !== old.halfHeight ||
            peer.radius !== old.radius ||
            peer.mergeRadius !== old.mergeRadius ||
            peer.wavePhase !== old.wavePhase ||
            peer.priorityWinsTie !== old.priorityWinsTie
        ) {
            return false;
        }
    }
    return true;
}

const UNIFORM_ONLY_OPTION_KEYS = new Set([
    "tintColor",
    "tintOpacity",
    "highlight",
    "lightTilt",
    "saturation",
]);

const MATERIAL_OPTICS_KEYS = new Set([
    "highlight",
    "scaleRatio",
    "chromaticAberration",
    "abbeNumber",
    "maxRefractionPx",
    "maxScaleMultiplier",
    "thickness",
    "ior",
]);

const LITE_OPTICS_KEYS = new Set([
    ...MATERIAL_OPTICS_KEYS, "blur", "sharpness", "saturation", "pixelRatio", "bezel", "adaptiveRefraction",
]);

const MATERIAL_UNIFORM_KEYS = new Set([...UNIFORM_ONLY_OPTION_KEYS, ...MATERIAL_OPTICS_KEYS]);

export function createLiquidGlass(
    element: HTMLElement,
    initialOptions: LiquidGlassOptions = {},
): LiquidGlassInstance {
    return createLiquidGlassController(element, initialOptions);
}

export function createLiquidGlassController(
    element: HTMLElement,
    initialOptions: LiquidGlassOptions,
): LiquidGlassInstance & { refreshMotion(sceneChanged?: boolean): void } {
    let options: LiquidGlassOptions = { ...initialOptions };
    let effectiveOptions: LiquidGlassOptions = resolvePresetOptions(options);
    let config = resolveGlassConfigFromEffective(effectiveOptions);
    let webglCoreFilter = "";
    let lite = false;
    let instantDrag = false;
    let motionReduced = false;
    let renderMode: GlassEngineMode = "auto";
    let liteScene: ReturnType<typeof createLiteScene>;
    let coalescing = false;
    let activeEngine: GlassEngine = "css";
    let hasInitializedEngine = false;
    // Engine selection and pool callbacks may synchronously start a newer transition.
    let engineRevision = 0;
    let destroyed = false;

    let cachedRadiusStr: string | null = null;
    const isSwitchGlider = element.classList.contains("lg-switch-glider");
    let webglCanvas: HTMLCanvasElement | null = null;
    let webglRenderer: GlassWebglRenderer | null = null;
    let webglContextLost = false;
    let viewportWindow: Window | null = null;
    let unregisterViewport: (() => void) | null = null;
    let localSceneCapture: SceneCaptureController | null = null;
    let unsubscribeCapture: (() => void) | null = null;
    let externalSceneCanvas: HTMLCanvasElement | null = options.sceneCanvas ?? null;
    let observedSceneCanvas: HTMLCanvasElement | null = null;
    let unsubscribeSceneCanvas: (() => void) | null = null;
    let observedSceneSource: HTMLElement | null = null;
    let unobserveSceneSource: (() => void) | null = null;
    let capturedSceneCanvas: HTMLCanvasElement | null = null;
    let sceneUploadPending = false;
    let lastSceneWidth = 0;
    let lastSceneHeight = 0;
    let lastSceneSharpness = 0;
    let lastCaptureQualityKey = "";
    let sceneEl: HTMLElement | null = options.sceneElement ?? null;
    let notifyPeersOnRender = false;
    let lastSceneBackdropKey = "";
    let lastFastBackdropAttrKey = "";
    let mediaListenersAttached = false;
    let unsubscribeBattery: (() => void) | null = null;
    let isViewportVisible = true;
    let pendingVisibleRender = false;
    let unobserveVisibility: (() => void) | null = null;

    const getFastSceneBackdropAttrKey = (): string => {
        if (typeof document === "undefined") return "";
        const source = sceneEl ?? options.sceneElement;
        const docEl = document.documentElement;
        const body = document.body;
        return `${docEl.className}|${docEl.getAttribute("data-theme") ?? ""}|${docEl.getAttribute("data-color-scheme") ?? ""}|${body?.className ?? ""}|${source?.className ?? ""}|${source?.getAttribute("style") ?? ""}`;
    };

    const getSceneBackdropKey = (): string => {
        if (typeof document === "undefined" || typeof window === "undefined") return "";
        const fastKey = getFastSceneBackdropAttrKey();
        if (lastSceneBackdropKey && fastKey === lastFastBackdropAttrKey) {
            return lastSceneBackdropKey;
        }
        lastFastBackdropAttrKey = fastKey;
        const source = sceneEl ?? options.sceneElement;
        const sourceStyle =
            source && source.isConnected && typeof window.getComputedStyle === "function"
                ? window.getComputedStyle(source)
                : null;
        const sourceBg = sourceStyle ? `${sourceStyle.backgroundColor}|${sourceStyle.backgroundImage}` : "";
        return `${fastKey}|${sourceBg}`;
    };
    let springController: SpringController | null = null;
    let interactiveListenersAttached = false;
    let isInteractiveActive = false;
    let pressGlow = 0;
    let springTiltHorizontal = 0;
    let springTiltVertical = 0;
    const initialStaticTilt = extractStaticLightTilt(effectiveOptions.lightTilt);
    let baseLightTiltHorizontal = initialStaticTilt.horizontal;
    let baseLightTiltVertical = initialStaticTilt.vertical;
    let lightTiltHorizontal = baseLightTiltHorizontal;
    let lightTiltVertical = baseLightTiltVertical;
    let unsubAmbientLightTilt: (() => void) | null = null;
    let ambientLightMode: "pointer" | "gyro" | null = null;
    let pendingAmbientLightSync = false;
    let unsubWasmReady: (() => void) | null = null;
    let dragMotionSpeed = 0;
    let useDragResolution = false;
    let lastSpringDragX = 0;
    let lastSpringDragY = 0;
    let isPointerPressed = false;
    let isKeyPressed = false;
    let isPointerDragging = false;
    let activeDragPointerId: number | null = null;
    let activeFreeDragBounds: { minX: number; maxX: number; minY: number; maxY: number } | null = null;
    let dragStartClientX = 0;
    let dragStartClientY = 0;
    let lastDragClientX = 0;
    let lastDragClientY = 0;
    let lastDragTimestamp = 0;
    let dragVelocityX = 0;
    let dragVelocityY = 0;
    let hasDraggedBeyondThreshold = false;
    let preventClickUntil = 0;
    let freeDragRestX = 0;
    let freeDragRestY = 0;
    let dragOriginOffsetX = 0;
    let dragOriginOffsetY = 0;
    let activeDragMode: "elastic" | "free" | null = null;
    let lastConfiguredDragMode: "elastic" | "free" | null = null;
    let unregisterCoalescence: (() => void) | null = null;
    let unobserveSharedElementResize: (() => void) | null = null;
    let cachedDragBaseBounds: {
        baseLeft: number;
        baseTop: number;
        width: number;
        height: number;
        radius: number;
        bezel: number;
    } | null = null;
    let cachedDragSceneRect: DOMRect | null = null;

    const runtimeProperty = (name: string) => {
        const publicRadius = name === "radius" && !initialPaint.get("radius")?.value;
        return ((lite || config.variant) && !publicRadius ? "--_lg-" : "--lg-") + name;
    };
    const paintKeys = ["filter", "tint", "bg", "rim-opacity", "radius"];
    const initialPaint = new Map(paintKeys.map(name => {
        const key = "--lg-" + name;
        return [name, { value: element.style.getPropertyValue(key), priority: element.style.getPropertyPriority(key) }];
    }));
    const restoreProperty = (name: string) => {
        const saved = initialPaint.get(name);
        if (saved?.value) element.style.setProperty("--lg-" + name, saved.value, saved.priority);
        else element.style.removeProperty("--lg-" + name);
    };
    const restorePaint = () => {
        for (const name of paintKeys) {
            restoreProperty(name);
            element.style.removeProperty("--_lg-" + name);
        }
    };

    let liteBackground: HTMLElement | null = null;
    let autoDrag = false;
    const hasSceneInput = (): boolean => {
        liteBackground = !externalSceneCanvas && !sceneEl && (autoDrag || shouldUseLiteGlass(effectiveOptions.engine)) && !checkIsChromium()
            ? findLiteBackground(element) : null;
        return Boolean(externalSceneCanvas || sceneEl || liteBackground);
    };

    const useSharedDragLens = (hasScene: boolean) => {
        if (checkIsChromium()) return true;
        if (!hasScene) return false;
        if (liteBackground || (!externalSceneCanvas && sceneEl instanceof HTMLImageElement)) return true;
        if (activeEngine === "webgl") return false;
        const pool = getWebglPoolStats();
        return pool.activeCount >= pool.maxActiveContexts;
    };

    const setEngine = (engine: GlassEngine) => {
        const changed = !hasInitializedEngine || activeEngine !== engine;
        hasInitializedEngine = true;
        activeEngine = engine;
        if (element.getAttribute("data-lg-engine") !== engine) element.setAttribute("data-lg-engine", engine);
        return changed;
    };

    let resolvedTheme: "light" | "dark" = "light";
    let lastThemeAttr = "";
    let lastThemeSig = "";
    let lastRefractionAxisAttr = "";
    let lastRefractionFadeCss: string | null = null;
    let lastPillAttr: boolean | null = null;
    let lastRadiusCss: string | null | undefined = undefined;
    let lastCornerStyleAttr: string | undefined;
    let lastRimOpacityCss: string | null | undefined = undefined;
    let lastSvgBgCss: string | null | undefined = undefined;
    let lastSvgGeometrySig = "";

    const syncThemeAttribute = (force = false) => {
        if (effectiveOptions.theme === "light" || effectiveOptions.theme === "dark") {
            resolvedTheme = effectiveOptions.theme;
            lastThemeSig = "";
            if (lastThemeAttr !== resolvedTheme) {
                lastThemeAttr = resolvedTheme;
                element.setAttribute("data-lg-theme", resolvedTheme);
            }
            return;
        }
        const doc = element.ownerDocument ?? (typeof document !== "undefined" ? document : null);
        const docEl = doc?.documentElement ?? null;
        const bodyEl = doc?.body ?? null;
        const ancestorTheme = element.closest?.("[data-theme]")?.getAttribute("data-theme") ?? "";
        const view = doc?.defaultView ?? (typeof window !== "undefined" ? window : null);
        const darkMatches =
            view && typeof window !== "undefined" && view !== window && typeof view.matchMedia === "function"
                ? Boolean(view.matchMedia("(prefers-color-scheme: dark)")?.matches)
                : Boolean(getMediaQueries().darkColorSchemeQuery?.matches);
        const nextThemeSig = `${effectiveOptions.theme ?? "auto"}|${ancestorTheme}|${darkMatches ? "1" : "0"}|${docEl?.className ?? ""}|${docEl?.getAttribute("data-theme") ?? ""}|${docEl?.getAttribute("data-color-scheme") ?? ""}|${docEl?.getAttribute("style") ?? ""}|${bodyEl?.className ?? ""}|${bodyEl?.getAttribute("data-theme") ?? ""}`;
        if (!force && lastThemeAttr && nextThemeSig === lastThemeSig) {
            return;
        }
        lastThemeSig = nextThemeSig;
        resolvedTheme = resolveGlassTheme(effectiveOptions.theme, element);
        if (lastThemeAttr !== resolvedTheme) {
            lastThemeAttr = resolvedTheme;
            element.setAttribute("data-lg-theme", resolvedTheme);
        }
    };

    const syncRimOpacity = () => {
        const nextRimOpacity = formatRimOpacityCss(effectiveOptions.highlight);
        if (lastRimOpacityCss !== nextRimOpacity) {
            lastRimOpacityCss = nextRimOpacity;
            if (nextRimOpacity === null) {
                element.style.removeProperty(runtimeProperty("rim-opacity"));
            } else {
                element.style.setProperty(runtimeProperty("rim-opacity"), nextRimOpacity);
            }
        }
    };

    const syncPillAttribute = () => {
        syncThemeAttribute();
        if (config.variant) {
            if (element.dataset.lgVariant !== config.variant) element.dataset.lgVariant = config.variant;
            config.dark = resolvedTheme === "dark";
            if (!lite && effectiveOptions.coreFilter === undefined) webglCoreFilter = materialFallback(config, config.dark);
        } else {
            element.removeAttribute("data-lg-variant");
        }
        const direction = config.refractionDirection ?? "all";
        if (lastRefractionAxisAttr !== direction) {
            lastRefractionAxisAttr = direction;
            element.setAttribute("data-lg-refraction-axis", direction);
        }
        const nextRefractionFade =
            direction === "all" ? null : `${(config.refractionEdgeFade ?? 0.35) * 50}%`;
        if (lastRefractionFadeCss !== nextRefractionFade) {
            lastRefractionFadeCss = nextRefractionFade;
            if (nextRefractionFade === null) {
                element.style.removeProperty("--lg-refraction-fade");
            } else {
                element.style.setProperty("--lg-refraction-fade", nextRefractionFade);
            }
        }
        syncShape();
        syncRimOpacity();
    };

    const syncShape = () => {
        let radiusShapeChanged = false;
        if (lastPillAttr !== config.pill) {
            lastPillAttr = config.pill;
            radiusShapeChanged = true;
            if (config.pill) {
                element.setAttribute("data-lg-pill", "true");
            } else {
                element.removeAttribute("data-lg-pill");
            }
        }
        const nextRadiusCss = config.pill
            ? null
            : effectiveOptions.radius !== undefined
              ? `${Math.max(0, config.radius)}px`
              : null;
        if (lastRadiusCss !== nextRadiusCss) {
            lastRadiusCss = nextRadiusCss;
            radiusShapeChanged = true;
            if (nextRadiusCss === null) {
                element.style.removeProperty(runtimeProperty("radius"));
            } else {
                element.style.setProperty(runtimeProperty("radius"), nextRadiusCss);
            }
        }
        const nextCornerStyle = config.cornerStyle === "squircle" ? "squircle" : "";
        if (lastCornerStyleAttr !== nextCornerStyle) {
            lastCornerStyleAttr = nextCornerStyle;
            radiusShapeChanged = true;
            if (nextCornerStyle) {
                element.setAttribute("data-lg-corner-style", nextCornerStyle);
            } else {
                element.removeAttribute("data-lg-corner-style");
            }
        }
        if (radiusShapeChanged) {
            cachedRadiusStr = null;
            const existingState = elementStateMap.get(element);
            if (existingState) {
                existingState.cachedRadiusStr = null;
            }
        }
    };

    let cachedTintColorRaw: string | undefined;
    let cachedTintColorRgb: [number, number, number] = parseCssColorToRgb(effectiveOptions.tintColor);
    let lastCoalescingState = false;
    let lastBleedPx = -1;
    let lastInterferenceStr = "";
    let lastWebglSceneState = "";
    let lastWebglCoreFilter = "";

    let lastRenderedFrame: GlassFrameParams | null = null;
    let lastDevicePixelRatio = 0;
    const lightTiltSlots: [{ horizontal: number; vertical: number }, { horizontal: number; vertical: number }] = [
        { horizontal: 0, vertical: 0 },
        { horizontal: 0, vertical: 0 },
    ];
    const sceneRectSlots: [
        { relX: number; relY: number; relW: number; relH: number },
        { relX: number; relY: number; relW: number; relH: number },
    ] = [
        { relX: 0, relY: 0, relW: 1, relH: 1 },
        { relX: 0, relY: 0, relW: 1, relH: 1 },
    ];
    const frameSlots: [GlassFrameParams, GlassFrameParams] = [
        {
            width: 0, height: 0, radius: 0, bezel: 0, thickness: 0, scaleRatio: 0,
            ior: 1.5, blur: 0, surface: config.surface, tintColor: cachedTintColorRgb,
            tintOpacity: 0.07, highlight: 0.62,
        },
        {
            width: 0, height: 0, radius: 0, bezel: 0, thickness: 0, scaleRatio: 0,
            ior: 1.5, blur: 0, surface: config.surface, tintColor: cachedTintColorRgb,
            tintOpacity: 0.07, highlight: 0.62,
        },
    ];
    let nextFrameSlot = 0;

    const computeSceneRect = (
        bounds: { left: number; top: number; width: number; height: number },
        targetSlot: { relX: number; relY: number; relW: number; relH: number },
    ) => {
        const source = sceneEl ?? options.sceneElement;
        if (!source) {
            targetSlot.relX = 0;
            targetSlot.relY = 0;
            targetSlot.relW = 1;
            targetSlot.relH = 1;
            return targetSlot;
        }
        if (!source.isConnected) return undefined;
        let sourceRect = viewportSourceRects.get(source);
        if (!sourceRect) {
            sourceRect = source.getBoundingClientRect();
            viewportSourceRects.set(source, sourceRect);
        }
        if (sourceRect.width < 2 || sourceRect.height < 2) return undefined;
        targetSlot.relX = (bounds.left - sourceRect.left) / sourceRect.width;
        targetSlot.relY = (bounds.top - sourceRect.top) / sourceRect.height;
        targetSlot.relW = bounds.width / sourceRect.width;
        targetSlot.relH = bounds.height / sourceRect.height;
        return targetSlot;
    };

    const readCoalescenceBounds = () => {
        if (destroyed || !isViewportVisible || !element.isConnected) return null;
        const rect = element.getBoundingClientRect();
        const rawOffsetWidth = element.offsetWidth;
        const rawOffsetHeight = element.offsetHeight;
        const width =
            rawOffsetWidth > 0
                ? rect.width > 0 && Math.abs(rect.width - rawOffsetWidth) < 1
                    ? rect.width
                    : rawOffsetWidth
                : rect.width;
        const height =
            rawOffsetHeight > 0
                ? rect.height > 0 && Math.abs(rect.height - rawOffsetHeight) < 1
                    ? rect.height
                    : rawOffsetHeight
                : rect.height;
        if (width < 2 || height < 2) return null;
        const radiusResult = computeCornerRadiusPx(element, width, height, config, cachedRadiusStr);
        cachedRadiusStr = radiusResult.rawRadiusStr;
        const radius = radiusResult.radius;
        const bezel = resolveRefractionBezel(Math.min(width, height), config.bezel, config.adaptiveRefraction === true);
        const unstretchedLeft = (rect.left + rect.right) * 0.5 - width * 0.5;
        const unstretchedTop = (rect.top + rect.bottom) * 0.5 - height * 0.5;
        return { left: unstretchedLeft, top: unstretchedTop, width, height, radius, bezel, rect };
    };

    const syncCoalescenceState = (motionImpulse = 0, notifyPeers = true) => {
        if (!coalescing) return;
        const bounds = readCoalescenceBounds();
        if (!bounds) {
            clearCoalescenceGeometry(element);
            return;
        }
        syncCoalescenceGeometry(
            element,
            bounds.left,
            bounds.top,
            bounds.width,
            bounds.height,
            bounds.radius,
            bounds.bezel,
            motionImpulse,
            notifyPeers,
        );
    };

    const applyCoalescenceVisuals = () => {
        if (!coalescing) {
            if (lastCoalescingState) {
                lastCoalescingState = false;
                lastBleedPx = -1;
                lastInterferenceStr = "";
                element.removeAttribute("data-lg-coalescing");
                element.style.removeProperty("--lg-bleed");
                element.style.removeProperty("--lg-interference");
            }
            return EMPTY_COALESCENCE_SNAPSHOT;
        }
        const snapshot = collectCoalescenceSnapshot(element);
        if (snapshot.peers.length > 0) {
            if (!lastCoalescingState) {
                lastCoalescingState = true;
                element.setAttribute("data-lg-coalescing", "1");
            }
            if (snapshot.requiredBleedPx !== lastBleedPx) {
                lastBleedPx = snapshot.requiredBleedPx;
                element.style.setProperty("--lg-bleed", `${snapshot.requiredBleedPx}px`);
            }
            const nextInterference = snapshot.interferenceIntensity.toFixed(3);
            if (nextInterference !== lastInterferenceStr) {
                lastInterferenceStr = nextInterference;
                element.style.setProperty("--lg-interference", nextInterference);
            }
        } else if (lastCoalescingState) {
            lastCoalescingState = false;
            lastBleedPx = -1;
            lastInterferenceStr = "";
            element.removeAttribute("data-lg-coalescing");
            element.style.removeProperty("--lg-bleed");
            element.style.removeProperty("--lg-interference");
        }
        return snapshot;
    };

    let lastLightXCss = "";
    let lastLightYCss = "";
    let lastLightAngleCss = "";
    let lastLightXQuant = 0;
    let lastLightYQuant = 0;

    const clearLightTiltCssVars = () => {
        lastLightXQuant = 0;
        lastLightYQuant = 0;
        if (lastLightXCss) {
            lastLightXCss = "";
            element.style.removeProperty("--lg-light-x");
        }
        if (lastLightYCss) {
            lastLightYCss = "";
            element.style.removeProperty("--lg-light-y");
        }
        if (lastLightAngleCss) {
            lastLightAngleCss = "";
            element.style.removeProperty("--lg-light-angle");
        }
    };

    const syncEffectiveLightTilt = () => {
        if (lite) {
            clearLightTiltCssVars();
            return;
        }
        lightTiltHorizontal = config.variant ? baseLightTiltHorizontal
            : Math.max(-1, Math.min(1, baseLightTiltHorizontal + springTiltHorizontal));
        lightTiltVertical = config.variant ? baseLightTiltVertical
            : Math.max(-1, Math.min(1, baseLightTiltVertical + springTiltVertical));
        if (Math.abs(lightTiltHorizontal) > 0.002 || Math.abs(lightTiltVertical) > 0.002) {
            const xQuant = Math.round(lightTiltHorizontal * 1000);
            const yQuant = Math.round(lightTiltVertical * 1000);
            if (xQuant === lastLightXQuant && yQuant === lastLightYQuant && lastLightAngleCss) {
                return;
            }
            if (xQuant !== lastLightXQuant || !lastLightXCss) {
                lastLightXQuant = xQuant;
                const nextLightX = (xQuant * 0.001).toFixed(3);
                lastLightXCss = nextLightX;
                element.style.setProperty("--lg-light-x", nextLightX);
            }
            if (yQuant !== lastLightYQuant || !lastLightYCss) {
                lastLightYQuant = yQuant;
                const nextLightY = (yQuant * 0.001).toFixed(3);
                lastLightYCss = nextLightY;
                element.style.setProperty("--lg-light-y", nextLightY);
            }
            const angleDeg = computeLightTiltAngleDeg(lightTiltHorizontal, lightTiltVertical);
            const nextAngle = `${angleDeg.toFixed(1)}deg`;
            if (nextAngle !== lastLightAngleCss) {
                lastLightAngleCss = nextAngle;
                element.style.setProperty("--lg-light-angle", nextAngle);
            }
        } else {
            clearLightTiltCssVars();
        }
    };

    interface PreparedWebglSnapshot {
        bounds: {
            left: number;
            top: number;
            width: number;
            height: number;
            radius: number;
            bezel: number;
        };
        activeSceneCanvas: HTMLCanvasElement | null;
        sceneRect: { relX: number; relY: number; relW: number; relH: number } | undefined;
    }
    const preparedSnapshotSlot: PreparedWebglSnapshot = {
        bounds: { left: 0, top: 0, width: 0, height: 0, radius: 0, bezel: 0 },
        activeSceneCanvas: null,
        sceneRect: undefined,
    };
    let hasPreparedViewportSnapshot = false;

    const syncWebglBackdrop = (hasScene: boolean) => {
        const nextState = hasScene ? "1" : "0";
        if (lastWebglSceneState !== nextState) {
            lastWebglSceneState = nextState;
            element.setAttribute("data-lg-webgl-scene", nextState);
        }
        const nextFilter = hasScene ? "" : webglCoreFilter;
        if (lastWebglCoreFilter !== nextFilter) {
            lastWebglCoreFilter = nextFilter;
            if (nextFilter) element.style.setProperty(runtimeProperty("filter"), nextFilter);
            else element.style.removeProperty(runtimeProperty("filter"));
        }
    };

    const drawWebglFrame = ({ bounds, activeSceneCanvas, sceneRect }: PreparedWebglSnapshot) => {
        if (destroyed || activeEngine !== "webgl" || !webglRenderer || webglContextLost) return;
        if (!isViewportVisible || element.ownerDocument.hidden) {
            pendingVisibleRender = true;
            return;
        }

        const { width, height, radius, bezel } = bounds;
        const usableScene = sceneRect ? activeSceneCanvas : null;
        const sceneWidth = usableScene?.width ?? 0;
        const sceneHeight = usableScene?.height ?? 0;
        const effectiveSharpness = resolveGlassSharpness(config.sharpness, config.blur);
        if (
            (usableScene && (sceneUploadPending || effectiveSharpness !== lastSceneSharpness)) ||
            sceneWidth !== lastSceneWidth ||
            sceneHeight !== lastSceneHeight
        ) {
            lastRenderedFrame = null;
            if (effectiveSharpness > 0) {
                webglRenderer.setSceneCanvas(usableScene, effectiveSharpness);
            } else {
                webglRenderer.setSceneCanvas(usableScene);
            }
            lastSceneWidth = webglRenderer.hasSceneTexture ? sceneWidth : 0;
            lastSceneHeight = webglRenderer.hasSceneTexture ? sceneHeight : 0;
            lastSceneSharpness = webglRenderer.hasSceneTexture ? effectiveSharpness : 0;
        }
        sceneUploadPending = false;
        const hasSceneTex = webglRenderer.hasSceneTexture && sceneRect !== undefined;
        const coalescenceSnapshot = applyCoalescenceVisuals();

        if (effectiveOptions.tintColor !== cachedTintColorRaw) {
            cachedTintColorRaw = effectiveOptions.tintColor;
            cachedTintColorRgb = parseCssColorToRgb(effectiveOptions.tintColor);
        }
        const isDarkTheme = resolvedTheme === "dark";
        const tintColor: [number, number, number] =
            effectiveOptions.tintColor === undefined && isDarkTheme
                ? (isSwitchGlider ? DEFAULT_DARK_GLIDER_TINT_RGB : DEFAULT_DARK_TINT_RGB)
                : cachedTintColorRgb;
        const rawTintOpacity = effectiveOptions.tintOpacity;
        const tintOpacity =
            typeof rawTintOpacity === "number" && Number.isFinite(rawTintOpacity)
                ? Math.min(1, Math.max(0, rawTintOpacity))
                : isDarkTheme
                  ? 0.36
                  : 0.07;
        const rawHighlight = effectiveOptions.highlight;
        const baseHighlight =
            typeof rawHighlight === "number" && Number.isFinite(rawHighlight)
                ? Math.min(1, Math.max(0, rawHighlight))
                : 0.62;
        const highlight = Math.min(1, Math.max(0, (isDarkTheme ? baseHighlight * 0.80 : baseHighlight) + pressGlow));
        const explicitPixelRatio =
            typeof effectiveOptions.pixelRatio === "number" &&
            Number.isFinite(effectiveOptions.pixelRatio) &&
            effectiveOptions.pixelRatio > 0
                ? effectiveOptions.pixelRatio
                : undefined;
        const rawDeviceDpr = readDevicePixelRatio(element.ownerDocument);
        const sharpnessPixelRatio =
            effectiveSharpness > 0 ? resolveSharpnessPixelRatio(effectiveSharpness, rawDeviceDpr) : undefined;
        const baseDpr =
            explicitPixelRatio ??
            sharpnessPixelRatio ??
            Math.min(2, rawDeviceDpr);
        const keepWarmTransferResolution = Boolean(
            webglRenderer?.hasWarmTransferCache &&
                coalescenceSnapshot.peers.length === 0 &&
                coalescenceSnapshot.requiredBleedPx === 0,
        );
        const effectivePixelRatio =
            useDragResolution &&
            !keepWarmTransferResolution &&
            (radius > 0 || explicitPixelRatio !== undefined || sharpnessPixelRatio !== undefined)
                ? Math.min(baseDpr, Math.max(0.75, baseDpr * 0.7))
                : (explicitPixelRatio ?? sharpnessPixelRatio);

        syncWebglBackdrop(hasSceneTex);
        if (config.variant && !hasSceneTex) {
            lastRenderedFrame = null;
            return;
        }

        const frame = frameSlots[nextFrameSlot]!;
        frame.variant = config.variant;
        frame.dark = isDarkTheme;
        frame.width = width;
        frame.height = height;
        frame.radius = radius;
        frame.cornerStyle = config.cornerStyle;
        frame.bezel = config.variant ? config.bezel : bezel;
        frame.thickness = config.thickness;
        frame.scaleRatio = config.scaleRatio;
        frame.adaptiveRefraction = config.adaptiveRefraction;
        frame.refractionDirection = config.refractionDirection;
        frame.refractionEdgeFade = config.refractionEdgeFade;
        frame.maxRefractionPx = config.maxRefractionPx;
        frame.maxScaleMultiplier = config.maxScaleMultiplier;
        const hasCore = Boolean(
            config.hollow &&
                !config.axis &&
                width > bezel * 2 + 8 &&
                height > bezel * 2 + 8,
        );
        frame.hollow = hasCore;
        frame.hollowBlur = hasCore ? parseCoreFilterBlurPx(config.coreFilter) : 0;
        frame.ior = config.ior;
        frame.blur = config.blur;
        frame.sharpness = config.sharpness;
        const autoDarkSaturation = (() => {
            if (!isDarkTheme || config.blur <= 0) return undefined;
            const ramp = Math.min(1, config.blur / 1.5);
            const smoothRamp = ramp * ramp * (3 - 2 * ramp);
            return 1.05 + (1.32 - 1.05) * smoothRamp;
        })();
        frame.saturation = config.saturation ?? (config.variant ? undefined : autoDarkSaturation);
        frame.surface = config.surface;
        frame.tintColor = tintColor;
        frame.tintOpacity = config.variant && rawTintOpacity === undefined && !effectiveOptions.tintColor ? 0 : tintOpacity;
        frame.highlight = config.variant ? baseHighlight : highlight;
        frame.darkRimScale = isSwitchGlider ? 0 : (isDarkTheme ? 0.60 : 1);
        frame.pixelRatio = effectivePixelRatio;
        frame.chromaticAberration = config.chromaticAberration;
        frame.abbeNumber = config.abbeNumber;
        if (lightTiltHorizontal !== 0 || lightTiltVertical !== 0) {
            const tiltSlot = lightTiltSlots[nextFrameSlot]!;
            tiltSlot.horizontal = lightTiltHorizontal;
            tiltSlot.vertical = lightTiltVertical;
            frame.lightTilt = tiltSlot;
        } else {
            frame.lightTilt = undefined;
        }
        frame.sceneRect = hasSceneTex ? sceneRect : undefined;
        frame.coalescePeers = coalescenceSnapshot.peers;
        frame.bleedPx = coalescenceSnapshot.requiredBleedPx;

        if (
            lastRenderedFrame &&
            rawDeviceDpr === lastDevicePixelRatio &&
            sameWebglFrame(frame, lastRenderedFrame)
        ) {
            lastRenderedFrame.coalescePeers = frame.coalescePeers;
            return;
        }
        webglRenderer.render(frame);
        lastRenderedFrame = frame;
        nextFrameSlot ^= 1;
        lastDevicePixelRatio = rawDeviceDpr;
    };

    const scheduleWebglRender = () => {
        if (destroyed || activeEngine !== "webgl" || webglContextLost) return;
        if (!isViewportVisible || element.ownerDocument.hidden) {
            pendingVisibleRender = true;
            return;
        }
        if (preparingViewportSubscribers) {
            preparingViewportSubscribers.add(viewportSubscriber);
            return;
        }
        queuedViewportSubscribers.add(viewportSubscriber);
        scheduleViewportFrame();
    };

    const observeExternalScene = (canvas: HTMLCanvasElement | null, source: HTMLElement | null) => {
        if (canvas !== observedSceneCanvas) {
            unsubscribeSceneCanvas?.();
            observedSceneCanvas = canvas;
            unsubscribeSceneCanvas = canvas && subscribeSceneCanvas(canvas, () => {
                sceneUploadPending = true;
                scheduleWebglRender();
            });
        }
        if (source !== observedSceneSource) {
            unobserveSceneSource?.();
            observedSceneSource = source;
            unobserveSceneSource = source && observeSharedElementResize(source, scheduleWebglRender);
        }
    };

    const handleVisibilityChange = (nextVisible: boolean) => {
        if (destroyed || isViewportVisible === nextVisible) return;
        isViewportVisible = nextVisible;
        updateWebglSlotVisibility(webglPoolEntry, nextVisible);
        if (activeEngine !== "webgl") return;
        const effectiveActive = nextVisible && !element.ownerDocument.hidden;
        localSceneCapture?.setActive?.(effectiveActive);
        if (!nextVisible) {
            cachedDragBaseBounds = null;
            cachedDragSceneRect = null;
            clearCoalescenceGeometry(element);
        } else {
            // Intersection can return while the tab is still hidden.
            pendingVisibleRender = true;
            notifyPeersOnRender = true;
        }
        if (!effectiveActive) {
            if (queuedViewportSubscribers.delete(viewportSubscriber)) pendingVisibleRender = true;
            return;
        }
        if (pendingAmbientLightSync) {
            pendingAmbientLightSync = false;
            syncEffectiveLightTilt();
            pendingVisibleRender = true;
        }
        pendingVisibleRender = false;
        scheduleWebglRender();
    };

    const onDocumentVisibilityChange = () => {
        if (destroyed || activeEngine !== "webgl") return;
        const isTabVisible = !element.ownerDocument.hidden;
        localSceneCapture?.setActive?.(isViewportVisible && isTabVisible);
        if (!isTabVisible) {
            if (queuedViewportSubscribers.delete(viewportSubscriber)) pendingVisibleRender = true;
            return;
        }
        if (isViewportVisible && pendingAmbientLightSync) {
            pendingAmbientLightSync = false;
            syncEffectiveLightTilt();
            pendingVisibleRender = true;
        }
        if (isViewportVisible && pendingVisibleRender) {
            pendingVisibleRender = false;
            scheduleWebglRender();
        }
    };

    const prepareViewportFrame = (movedViewport: boolean) => {
        if (movedViewport) {
            activeFreeDragBounds = null;
            cachedDragBaseBounds = null;
            cachedDragSceneRect = null;
        }
        hasPreparedViewportSnapshot = false;
        if (
            destroyed ||
            activeEngine !== "webgl" ||
            !webglRenderer ||
            webglContextLost ||
            !isViewportVisible ||
            element.ownerDocument.hidden
        ) {
            return;
        }
        const bounds = readCoalescenceBounds();
        if (!bounds) {
            clearCoalescenceGeometry(element);
            return;
        }
        const { left, top, width, height, radius, bezel } = bounds;
        const notifyPeers = notifyPeersOnRender;
        notifyPeersOnRender = false;
        syncCoalescenceGeometry(element, left, top, width, height, radius, bezel, dragMotionSpeed, notifyPeers);
        const activeSceneCanvas = externalSceneCanvas ?? capturedSceneCanvas;
        const hasSceneTex =
            !!activeSceneCanvas && activeSceneCanvas.width > 0 && activeSceneCanvas.height > 0;
        const sceneRect = hasSceneTex
            ? computeSceneRect(config.variant && bounds.rect.width && bounds.rect.height ? bounds.rect : bounds, sceneRectSlots[nextFrameSlot]!)
            : undefined;
        preparedSnapshotSlot.bounds.left = left;
        preparedSnapshotSlot.bounds.top = top;
        preparedSnapshotSlot.bounds.width = width;
        preparedSnapshotSlot.bounds.height = height;
        preparedSnapshotSlot.bounds.radius = radius;
        preparedSnapshotSlot.bounds.bezel = bezel;
        preparedSnapshotSlot.activeSceneCanvas = activeSceneCanvas;
        preparedSnapshotSlot.sceneRect = sceneRect;
        hasPreparedViewportSnapshot = true;
    };

    const commitViewportFrame = () => {
        if (!hasPreparedViewportSnapshot) return;
        hasPreparedViewportSnapshot = false;
        try {
            drawWebglFrame(preparedSnapshotSlot);
        } catch (error) {
            console.warn("[LiquidGlass] WebGL frame failed:", error);
            mountCss();
        } finally {
            preparedSnapshotSlot.activeSceneCanvas = null;
            preparedSnapshotSlot.sceneRect = undefined;
        }
    };

    const isAffectedByScrollTarget = (target: Node): boolean => {
        if (target.nodeType !== 1 || scrollContains(target, element)) return true;
        const source = sceneEl ?? options.sceneElement;
        return Boolean(source && scrollContains(target, source));
    };

    const viewportSubscriber: ViewportSubscriber = {
        get coalescing() { return coalescing; },
        isAffectedByScrollTarget,
        prepareViewportFrame,
        commitViewportFrame,
        onDocumentVisibilityChange,
    };

    const syncViewportWindow = () => {
        const view = element.ownerDocument.defaultView ?? window;
        if (view === viewportWindow) return;
        // Subscribe before releasing the previous group in case setup fails.
        const release = registerViewportSubscriber(viewportSubscriber, view);
        unregisterViewport?.();
        unregisterViewport = release;
        viewportWindow = view;
    };

    const onWebglContextLost = (event: Event) => {
        if (event.target !== webglCanvas) return;
        event.preventDefault();
        webglContextLost = true;
        webglRenderer?.dispose();
        webglRenderer = null;
        if (autoDrag && (externalSceneCanvas || sceneEl)) {
            selectEngine(true);
            return;
        }
        lastRenderedFrame = null;
        lastSceneWidth = 0;
        lastSceneHeight = 0;
        lastSceneSharpness = 0;
        lastCaptureQualityKey = "";
        syncWebglBackdrop(false);
        syncElementResizeObserver();
    };

    const onWebglContextRestored = (event: Event) => {
        if (destroyed || activeEngine !== "webgl" || event.target !== webglCanvas || !webglContextLost) return;
        webglContextLost = false;
        mountWebgl();
    };

    const teardownWebgl = (preserveVisibilityObserver = false) => {
        webglContextLost = false;
        observeExternalScene(null, null);
        notifyPeersOnRender = false;
        hasPreparedViewportSnapshot = false;
        preparedSnapshotSlot.activeSceneCanvas = null;
        preparedSnapshotSlot.sceneRect = undefined;
        pendingAmbientLightSync = false;
        unregisterViewport?.();
        unregisterViewport = null;
        viewportWindow = null;
        if (!preserveVisibilityObserver) {
            unobserveVisibility?.();
            unobserveVisibility = null;
            isViewportVisible = true;
        }
        pendingVisibleRender = false;
        unsubscribeCapture?.();
        unsubscribeCapture = null;
        localSceneCapture?.destroy();
        localSceneCapture = null;
        capturedSceneCanvas = null;
        lastRenderedFrame = null;
        lastSceneWidth = 0;
        lastSceneHeight = 0;
        lastSceneSharpness = 0;
        lastCaptureQualityKey = "";
        webglRenderer?.dispose(true);
        webglRenderer = null;
        if (webglCanvas) {
            webglCanvas.removeEventListener("webglcontextlost", onWebglContextLost);
            webglCanvas.removeEventListener("webglcontextrestored", onWebglContextRestored);
            if (webglCanvas.parentNode === element) {
                webglCanvas.remove();
            }
        }
        webglCanvas = null;
        lastWebglSceneState = "";
        lastWebglCoreFilter = "";
        element.removeAttribute("data-lg-webgl-scene");
    };

    let liteOpticsChanged = false;
    const liteConfig = () => {
        if (liteOpticsChanged) {
            config = resolveGlassConfigFromEffective(effectiveOptions);
            if (config.variant) config.dark = resolvedTheme === "dark";
            liteOpticsChanged = false;
        }
        if (options.chromaticAberration === undefined && !config.chromaticAberration) {
            config.chromaticAberration = 0.25;
        }
        return config;
    };

    const teardownLite = () => {
        liteScene?.destroy();
        liteScene = undefined;
        releaseLiteSurface(element);
    };

    const leaveWebgl = (commit: () => void) => {
        const revision = ++engineRevision;
        teardownWebgl();
        let failure: { error: unknown } | undefined;
        try {
            releaseWebglSlot(webglPoolEntry, true);
        } catch (error) {
            // The old renderer is already gone. Finish our transition even
            // when a peer throws from its promotion callback.
            failure = { error };
        }
        if (!destroyed && revision === engineRevision) commit();
        if (failure) throw failure.error;
    };

    const mountLite = () => {
        if (unobserveVisibility || (activeEngine !== "lite" && hasInitializedEngine)) {
            leaveWebgl(commitLite);
        } else {
            commitLite();
        }
    };

    const commitLite = () => {
        if (activeEngine !== "lite") unregisterManagedElement(element);
        element.classList.add("lg-on");
        const tint = formatTintCssValue(effectiveOptions.tintColor, effectiveOptions.tintOpacity);
        if (tint) element.style.setProperty("--_lg-tint", tint);
        else element.style.removeProperty("--_lg-tint");
        if (!checkIsChromium()) {
            if (!liteScene || liteScene.ownerDocument !== element.ownerDocument || liteScene.canvas !== externalSceneCanvas ||
                liteScene.source !== sceneEl || liteScene.background !== liteBackground) {
                liteScene?.destroy();
                liteScene = createLiteScene(element, externalSceneCanvas, sceneEl, liteBackground);
                if (!liteScene) {
                    releaseLiteSurface(element);
                    mountCss();
                    return;
                }
            } else liteScene.invalidate();
        }
        const changed = setEngine("lite");
        syncElementResizeObserver();
        updateLiteSurface(element, liteConfig);
        if (changed) options.onEngineChange?.("lite");
    };

    const mountCss = (preservePoolStandby = false) => {
        if (!lite || hasInitializedEngine || unobserveVisibility) {
            if (!preservePoolStandby) return leaveWebgl(commitCss);
            teardownWebgl(true);
        }
        commitCss();
    };

    const commitCss = () => {
        unregisterManagedElement(element);
        if (lastRadiusCss) {
            element.style.setProperty(runtimeProperty("radius"), lastRadiusCss);
        }
        element.classList.add("lg-on");
        element.style.removeProperty(runtimeProperty("bg"));
        const cssFilter = lite ? "none" : effectiveOptions.coreFilter !== undefined
            ? formatGlassCoreFilter(effectiveOptions.coreFilter, config.saturation)
            : config.variant ? materialFallback(config, resolvedTheme === "dark")
            : formatCssFallbackFilter(config.saturation, effectiveOptions.blur === undefined ? undefined : config.blur);
        element.style.setProperty(runtimeProperty("filter"), cssFilter);
        const cssTint = formatTintCssValue(effectiveOptions.tintColor, effectiveOptions.tintOpacity);
        if (cssTint !== null) {
            element.style.setProperty(runtimeProperty("tint"), cssTint);
        } else {
            element.style.removeProperty(runtimeProperty("tint"));
        }
        const changed = setEngine("css");
        syncElementResizeObserver();
        syncCoalescenceState(0, true);
        applyCoalescenceVisuals();
        if (changed) options.onEngineChange?.("css");
    };

    const fallbackFromWebgl = (standby: boolean) => {
        if (autoDrag && (externalSceneCanvas || sceneEl)) selectEngine(true);
        else mountCss(standby);
    };

    const webglPoolEntry: WebglPoolEntry = {
        token: Symbol("lg-webgl-slot"),
        isVisible: true,
        lastUsedOrder: 0,
        evictToCss: () => {
            fallbackFromWebgl(true);
        },
        restoreWebgl: () => {
            if (destroyed) return;
            const targetEngine = resolveGlassEngine(renderMode, hasSceneInput());
            if (targetEngine === "webgl") {
                mountWebgl();
            }
        },
    };

    const mountWebgl = () => {
        unregisterManagedElement(element);
        if (lastRadiusCss) {
            element.style.setProperty(runtimeProperty("radius"), lastRadiusCss);
        }
        if (!unobserveVisibility) {
            unobserveVisibility = observeElementVisibility(element, handleVisibilityChange);
        }
        webglPoolEntry.isVisible = isViewportVisible;
        // A nested transition owns any slot it reacquired during eviction.
        const revision = ++engineRevision;
        let acquired: boolean;
        try {
            acquired = acquireWebglSlot(webglPoolEntry);
        } catch (error) {
            // SVG or Lite has already been detached. A live controller must
            // retain a usable surface while its caller decides whether to retry.
            if (!destroyed && hasInitializedEngine && revision === engineRevision) mountCss();
            throw error;
        }
        if (destroyed || revision !== engineRevision) return;
        if (!acquired) {
            fallbackFromWebgl(true);
            return;
        }
        if (webglContextLost) {
            syncWebglBackdrop(false);
            return;
        }

        if (!webglCanvas) {
            webglCanvas = document.createElement("canvas");
            webglCanvas.className = "lg-webgl-canvas";
            webglCanvas.setAttribute("aria-hidden", "true");
            webglCanvas.addEventListener("webglcontextlost", onWebglContextLost);
            webglCanvas.addEventListener("webglcontextrestored", onWebglContextRestored);
            element.insertBefore(webglCanvas, element.firstChild);
        }

        if (!webglRenderer) {
            webglRenderer = GlassWebglRenderer.create(webglCanvas);
            if (!webglRenderer) {
                fallbackFromWebgl(false);
                return;
            }
            sceneUploadPending = true;
        }

        observeExternalScene(externalSceneCanvas, externalSceneCanvas ? sceneEl : null);
        if (!externalSceneCanvas && sceneEl) {
            const targetSource = sceneEl;
            const resolveCaptureQuality = () => {
                const sharpness = resolveGlassSharpness(config.sharpness, config.blur);
                const pixelRatio = effectiveOptions.pixelRatio;
                const resolvedRadius = config.pill
                    ? 1
                    : (() => {
                          cachedRadiusStr ??= window.getComputedStyle(element).borderTopLeftRadius.trim();
                          return parseCssCornerRadiusPx(cachedRadiusStr, 2, 2) ?? config.radius;
                      })();
                return {
                    ...(pixelRatio !== undefined && Number.isFinite(pixelRatio) && pixelRatio > 0 ? { pixelRatio } : {}),
                    radius: resolvedRadius,
                    ...(sharpness > 0 ? { sharpness } : {}),
                };
            };
            const nextQuality = resolveCaptureQuality();
            const nextQualityKey = `${nextQuality.pixelRatio ?? ""}|${nextQuality.radius}|${nextQuality.sharpness ?? 0}`;
            if (!localSceneCapture || localSceneCapture.source !== targetSource) {
                unsubscribeCapture?.();
                localSceneCapture?.destroy();
                capturedSceneCanvas = null;
                sceneUploadPending = true;
                lastCaptureQualityKey = nextQualityKey;
                localSceneCapture = acquireSharedSceneCapture(targetSource, resolveCaptureQuality);
                localSceneCapture.setActive?.(
                    isViewportVisible && !element.ownerDocument.hidden,
                );
                unsubscribeCapture = localSceneCapture.subscribe((canvas, source) => {
                    // During context loss the old lease can outlive a source change.
                    if (source !== sceneEl) return;
                    capturedSceneCanvas = canvas;
                    lastSceneBackdropKey = getSceneBackdropKey();
                    sceneUploadPending = true;
                    scheduleWebglRender();
                });
            } else if (nextQualityKey !== lastCaptureQualityKey) {
                lastCaptureQualityKey = nextQualityKey;
                localSceneCapture.scheduleCapture();
            }
        } else {
            unsubscribeCapture?.();
            unsubscribeCapture = null;
            localSceneCapture?.destroy();
            localSceneCapture = null;
            capturedSceneCanvas = null;
        }

        syncViewportWindow();

        element.style.removeProperty(runtimeProperty("tint"));
        element.style.removeProperty(runtimeProperty("bg"));
        element.classList.add("lg-on");
        const changed = setEngine("webgl");
        syncElementResizeObserver();
        syncCoalescenceState(0, true);
        scheduleWebglRender();
        if (changed) options.onEngineChange?.("webgl");
    };

    const mountSvg = () => {
        // A pending acquisition can already have detached the old SVG.
        if (activeEngine === "wasm-svg" && !unobserveVisibility) commitSvg(true);
        else leaveWebgl(commitSvg);
    };

    const commitSvg = (wasSvg = false) => {
        if (!wasSvg) {
            element.style.removeProperty(runtimeProperty("tint"));
            lastSvgBgCss = undefined;
            lastSvgGeometrySig = "";
        }
        const svgTint = formatTintCssValue(effectiveOptions.tintColor, effectiveOptions.tintOpacity);
        if (lastSvgBgCss !== svgTint) {
            lastSvgBgCss = svgTint;
            if (svgTint !== null) {
                element.style.setProperty(runtimeProperty("bg"), svgTint);
            } else {
                element.style.removeProperty(runtimeProperty("bg"));
            }
        }
        const changed = setEngine("wasm-svg");
        syncElementResizeObserver();
        registerManagedElement(element, config);
        const nextSvgGeometrySig = `${config.pill ? 1 : 0}|${config.radius}|${config.bezel}|${config.adaptiveRefraction ? 1 : 0}|${coalescing ? 1 : 0}`;
        if (!wasSvg || nextSvgGeometrySig !== lastSvgGeometrySig) {
            lastSvgGeometrySig = nextSvgGeometrySig;
            syncCoalescenceState(0, true);
            applyCoalescenceVisuals();
        }
        if (changed) options.onEngineChange?.("wasm-svg");
    };

    const MAX_BUTTON_DRAG_PX = 4;
    const DEFAULT_MAX_FREE_DRAG_PX = 24;
    const FREE_DRAG_RUBBER_RESISTANCE_PX = 14;
    const FREE_DRAG_MAX_MOMENTUM_PX = 20;

    const isButtonElement = (): boolean =>
        element.tagName === "BUTTON" ||
        element.tagName === "A" ||
        element.getAttribute("role") === "button";

    const isCircularOrPillElement = (): boolean => {
        if (config.pill || element.getAttribute("data-lg-pill") === "true") {
            return true;
        }
        const rect = element.getBoundingClientRect();
        const width = element.offsetWidth || rect.width;
        const height = element.offsetHeight || rect.height;
        let rawRadius = cachedRadiusStr ?? "";
        if (width >= 2 && height >= 2) {
            const halfMin = Math.min(width, height) * 0.5;
            const computed = computeCornerRadiusPx(element, width, height, config, cachedRadiusStr);
            if (computed.radius >= halfMin * 0.85) {
                return true;
            }
            rawRadius = computed.rawRadiusStr.trim();
        } else if (
            !rawRadius &&
            typeof window !== "undefined" &&
            typeof window.getComputedStyle === "function"
        ) {
            rawRadius = window.getComputedStyle(element).borderTopLeftRadius?.trim() ?? "";
        }
        if (rawRadius === "50%" || rawRadius === "100%") {
            return true;
        }
        const pxVal = Number.parseFloat(rawRadius);
        if (rawRadius.endsWith("px") && Number.isFinite(pxVal) && pxVal >= 999) {
            return true;
        }
        return false;
    };

    const resolveDragMode = (): "elastic" | "free" | null => {
        if (effectiveOptions.interactive === false || effectiveOptions.draggable === false) return null;
        if (!isButtonElement() || !isCircularOrPillElement()) return null;
        if (effectiveOptions.draggable === "free") {
            return "free";
        }
        if (
            effectiveOptions.draggable === undefined ||
            effectiveOptions.draggable === true ||
            effectiveOptions.draggable === "elastic"
        ) {
            return "elastic";
        }
        return null;
    };

    const isInteractiveElement = (): boolean =>
        effectiveOptions.interactive ?? isButtonElement();

    const resolveFreeDragBounds = (): {
        minX: number;
        maxX: number;
        minY: number;
        maxY: number;
    } => {
        const boundsOption = effectiveOptions.dragBounds;
        if (!boundsOption) {
            return {
                minX: -DEFAULT_MAX_FREE_DRAG_PX,
                maxX: DEFAULT_MAX_FREE_DRAG_PX,
                minY: -DEFAULT_MAX_FREE_DRAG_PX,
                maxY: DEFAULT_MAX_FREE_DRAG_PX,
            };
        }
        if (typeof boundsOption === "object" && !isDomElementLike(boundsOption)) {
            const minX =
                typeof boundsOption.minX === "number" && Number.isFinite(boundsOption.minX)
                    ? boundsOption.minX
                    : -DEFAULT_MAX_FREE_DRAG_PX;
            const maxX =
                typeof boundsOption.maxX === "number" && Number.isFinite(boundsOption.maxX)
                    ? boundsOption.maxX
                    : DEFAULT_MAX_FREE_DRAG_PX;
            const minY =
                typeof boundsOption.minY === "number" && Number.isFinite(boundsOption.minY)
                    ? boundsOption.minY
                    : -DEFAULT_MAX_FREE_DRAG_PX;
            const maxY =
                typeof boundsOption.maxY === "number" && Number.isFinite(boundsOption.maxY)
                    ? boundsOption.maxY
                    : DEFAULT_MAX_FREE_DRAG_PX;
            return {
                minX: Math.min(minX, maxX),
                maxX: Math.max(minX, maxX),
                minY: Math.min(minY, maxY),
                maxY: Math.max(minY, maxY),
            };
        }
        const elRect = element.getBoundingClientRect();
        const unstretchedWidth = element.offsetWidth || elRect.width;
        const unstretchedHeight = element.offsetHeight || elRect.height;
        const centerX = (elRect.left + elRect.right) * 0.5 - lastSpringDragX;
        const centerY = (elRect.top + elRect.bottom) * 0.5 - lastSpringDragY;
        const baseLeft = centerX - unstretchedWidth * 0.5;
        const baseTop = centerY - unstretchedHeight * 0.5;
        const baseRight = baseLeft + unstretchedWidth;
        const baseBottom = baseTop + unstretchedHeight;
        let containerLeft = 0;
        let containerTop = 0;
        const dragView =
            element.ownerDocument?.defaultView ?? (typeof window !== "undefined" ? window : null);
        let containerRight = dragView ? dragView.innerWidth : baseRight;
        let containerBottom = dragView ? dragView.innerHeight : baseBottom;
        if (boundsOption === "parent") {
            const parentEl = element.parentElement;
            if (parentEl) {
                const parentRect = parentEl.getBoundingClientRect();
                containerLeft = parentRect.left;
                containerTop = parentRect.top;
                containerRight = parentRect.right;
                containerBottom = parentRect.bottom;
            }
        } else if (isDomElementLike(boundsOption)) {
            const containerRect = boundsOption.getBoundingClientRect();
            containerLeft = containerRect.left;
            containerTop = containerRect.top;
            containerRight = containerRect.right;
            containerBottom = containerRect.bottom;
        }
        let minX = containerLeft - baseLeft;
        let maxX = containerRight - baseRight;
        let minY = containerTop - baseTop;
        let maxY = containerBottom - baseBottom;
        if (minX > maxX) {
            const midX = (minX + maxX) * 0.5;
            minX = midX;
            maxX = midX;
        }
        if (minY > maxY) {
            const midY = (minY + maxY) * 0.5;
            minY = midY;
            maxY = midY;
        }
        return { minX, maxX, minY, maxY };
    };

    const applyRubberBand = (
        value: number,
        minVal: number,
        maxVal: number,
        resistance = FREE_DRAG_RUBBER_RESISTANCE_PX,
    ): number => {
        if (value < minVal) {
            const over = minVal - value;
            return minVal - resistance * (over / (over + resistance));
        }
        if (value > maxVal) {
            const over = value - maxVal;
            return maxVal + resistance * (over / (over + resistance));
        }
        return value;
    };

    const clampToRange = (value: number, minVal: number, maxVal: number): number =>
        Math.min(maxVal, Math.max(minVal, value));

    const getDragTimestamp = (): number =>
        typeof performance !== "undefined" ? performance.now() : Date.now();

    let activeDragWindow: Window | null = null;
    const stopDragWindowListeners = () => {
        element.removeEventListener("pointermove", onInteractivePointerMove);
        if (activeDragWindow) {
            activeDragWindow.removeEventListener("pointermove", onDragWindowMove);
            activeDragWindow.removeEventListener("pointerup", onInteractivePointerUp);
            activeDragWindow.removeEventListener("pointercancel", onInteractivePointerCancel);
            activeDragWindow.removeEventListener("blur", onInteractivePointerCancel);
            activeDragWindow = null;
        }
    };

    const onInteractivePointerDown = (event: PointerEvent) => {
        if (event.pointerType === "mouse" && event.button !== 0) return;
        if (isPointerDragging || activeDragPointerId !== null) return;
        if (activeEngine === "lite") syncLiteDensity(element.ownerDocument);
        if (!instantDrag && config.variant) {
            const rect = element.getBoundingClientRect();
            if (rect.width && rect.height) {
                element.style.setProperty("--_lg-spot-x", `${100 * (event.clientX - rect.left) / rect.width}%`);
                element.style.setProperty("--_lg-spot-y", `${100 * (event.clientY - rect.top) / rect.height}%`);
            }
        }
        isPointerPressed = true;
        hasDraggedBeyondThreshold = false;
        preventClickUntil = 0;
        springController?.press(event.pointerType === "touch" || event.pointerType === "pen");
        const dragMode = resolveDragMode();
        if (dragMode !== null) {
            isPointerDragging = true;
            activeDragMode = dragMode;
            activeDragPointerId = event.pointerId;
            activeFreeDragBounds = dragMode === "free" ? resolveFreeDragBounds() : null;
            if (coalescing || activeEngine === "webgl") {
                const initialBounds = readCoalescenceBounds();
                if (initialBounds) {
                    cachedDragBaseBounds = {
                        baseLeft: initialBounds.left - lastSpringDragX,
                        baseTop: initialBounds.top - lastSpringDragY,
                        width: initialBounds.width,
                        height: initialBounds.height,
                        radius: initialBounds.radius,
                        bezel: initialBounds.bezel,
                    };
                }
                const source = sceneEl ?? options.sceneElement;
                cachedDragSceneRect =
                    source && source.isConnected ? source.getBoundingClientRect() : null;
            }
            dragStartClientX = event.clientX;
            dragStartClientY = event.clientY;
            dragOriginOffsetX = lastSpringDragX;
            dragOriginOffsetY = lastSpringDragY;
            lastDragClientX = event.clientX;
            lastDragClientY = event.clientY;
            lastDragTimestamp = event.timeStamp || getDragTimestamp();
            dragVelocityX = 0;
            dragVelocityY = 0;
            element.addEventListener("pointermove", onInteractivePointerMove, { passive: true });
            let hasCapture = false;
            try {
                element.setPointerCapture?.(event.pointerId);
                hasCapture = element.hasPointerCapture?.(event.pointerId) === true;
            } catch {
            }
            activeDragWindow =
                element.ownerDocument?.defaultView ?? (typeof window !== "undefined" ? window : null);
            if (!hasCapture) {
                activeDragWindow?.addEventListener("pointermove", onDragWindowMove, { passive: true });
            }
            activeDragWindow?.addEventListener("pointerup", onInteractivePointerUp, { passive: true });
            activeDragWindow?.addEventListener("pointercancel", onInteractivePointerCancel, { passive: true });
            activeDragWindow?.addEventListener("blur", onInteractivePointerCancel, { passive: true });
        }
    };

    const onInteractivePointerMove = (event: PointerEvent) => {
        if (!springController || !isPointerDragging || activeDragMode === null) return;
        if (event.pointerId !== activeDragPointerId) return;
        const dragMode = activeDragMode;
        const rawDeltaX = event.clientX - dragStartClientX;
        const rawDeltaY = event.clientY - dragStartClientY;
        const distanceSq = rawDeltaX * rawDeltaX + rawDeltaY * rawDeltaY;
        if (!hasDraggedBeyondThreshold && distanceSq > 16) {
            hasDraggedBeyondThreshold = true;
            element.setAttribute("data-lg-dragging", "1");
        }

        if (!motionReduced) {
            const now = event.timeStamp || getDragTimestamp();
            const elapsedSec = Math.max(0.002, Math.min(0.12, (now - lastDragTimestamp) * 0.001));
            const instVelX = Math.max(-1600, Math.min(1600, (event.clientX - lastDragClientX) / elapsedSec));
            const instVelY = Math.max(-1600, Math.min(1600, (event.clientY - lastDragClientY) / elapsedSec));
            const alpha = 1 - Math.exp(-elapsedSec / 0.032);
            dragVelocityX += (instVelX - dragVelocityX) * alpha;
            dragVelocityY += (instVelY - dragVelocityY) * alpha;
            lastDragClientX = event.clientX;
            lastDragClientY = event.clientY;
            lastDragTimestamp = now;
        }

        if (dragMode === "free") {
            const bounds = activeFreeDragBounds ?? (activeFreeDragBounds = resolveFreeDragBounds());
            const targetX = applyRubberBand(dragOriginOffsetX + rawDeltaX, bounds.minX, bounds.maxX);
            const targetY = applyRubberBand(dragOriginOffsetY + rawDeltaY, bounds.minY, bounds.maxY);
            freeDragRestX = targetX;
            freeDragRestY = targetY;
            springController.setDrag(targetX, targetY, false);
            if (!lite && !config.variant) springController.setTilt(Math.tanh(dragVelocityX / 600), -Math.tanh(dragVelocityY / 600));
            effectiveOptions.onDragChange?.(targetX, targetY, true);
            return;
        }

        let targetX = 0;
        let targetY = 0;
        if (distanceSq > 0.000001) {
            const factor = MAX_BUTTON_DRAG_PX / (Math.sqrt(distanceSq) + 72);
            targetX = rawDeltaX * factor;
            targetY = rawDeltaY * factor;
        }

        springController.setDrag(targetX, targetY, false);
        if (!lite && !config.variant) springController.setTilt(Math.tanh(rawDeltaX / 36), -Math.tanh(rawDeltaY / 36));
        effectiveOptions.onDragChange?.(targetX, targetY, true);
    };

    const onDragWindowMove = (event: PointerEvent) => {
        if (isPointerDragging && !event.composedPath().includes(element)) onInteractivePointerMove(event);
    };

    const finishDragInteraction = (event: Event | null, isCancel: boolean, resetOffset = false) => {
        if (!isPointerDragging) return;
        stopDragWindowListeners();
        const finishedMode = activeDragMode;
        isPointerDragging = false;
        activeDragMode = null;
        const capturedId = activeDragPointerId;
        activeDragPointerId = null;
        element.removeAttribute("data-lg-dragging");
        if (capturedId !== null) {
            try {
                element.releasePointerCapture?.(capturedId);
            } catch {
            }
        }

        const releaseTime = event?.timeStamp || performance.now();
        const skipMomentum = isCancel || motionReduced;
        const idleDecay = skipMomentum ? 0 : Math.exp(-Math.max(0, releaseTime - lastDragTimestamp) / 55);

        if (finishedMode === "free" && !resetOffset) {
            const bounds = activeFreeDragBounds ?? resolveFreeDragBounds();
            activeFreeDragBounds = null;
            if (skipMomentum) {
                freeDragRestX = clampToRange(freeDragRestX, bounds.minX, bounds.maxX);
                freeDragRestY = clampToRange(freeDragRestY, bounds.minY, bounds.maxY);
                springController?.setDrag(freeDragRestX, freeDragRestY, false);
            } else {
                const vx = dragVelocityX * idleDecay;
                const vy = dragVelocityY * idleDecay;
                const rawMomentumX = predictMomentumOffset(0, vx, 12);
                const rawMomentumY = predictMomentumOffset(0, vy, 12);
                const clampedMomentumX = clampToRange(
                    rawMomentumX,
                    -FREE_DRAG_MAX_MOMENTUM_PX,
                    FREE_DRAG_MAX_MOMENTUM_PX,
                );
                const clampedMomentumY = clampToRange(
                    rawMomentumY,
                    -FREE_DRAG_MAX_MOMENTUM_PX,
                    FREE_DRAG_MAX_MOMENTUM_PX,
                );
                freeDragRestX = clampToRange(freeDragRestX + clampedMomentumX, bounds.minX, bounds.maxX);
                freeDragRestY = clampToRange(freeDragRestY + clampedMomentumY, bounds.minY, bounds.maxY);
                springController?.setDrag(freeDragRestX, freeDragRestY, false);
                springController?.impulseDrag(vx * 0.1, vy * 0.1);
            }
        } else {
            activeFreeDragBounds = null;
            freeDragRestX = 0;
            freeDragRestY = 0;
            springController?.setDrag(0, 0, false);
            if (!skipMomentum && !lite) {
                springController?.impulseDrag(-dragVelocityX * 0.025 * idleDecay, -dragVelocityY * 0.025 * idleDecay);
            }
        }

        dragVelocityX = 0;
        dragVelocityY = 0;
        if (isCancel) {
            hasDraggedBeyondThreshold = false;
            preventClickUntil = 0;
        } else if (hasDraggedBeyondThreshold) {
            preventClickUntil = getDragTimestamp() + 80;
            hasDraggedBeyondThreshold = false;
        }

    };

    const onInteractivePointerUp = (event: PointerEvent) => {
        if (!isPointerPressed && !isPointerDragging) return;
        if (activeDragPointerId !== null && event.pointerId !== activeDragPointerId) {
            return;
        }
        isPointerPressed = false;
        const wasDragging = isPointerDragging;
        finishDragInteraction(event, false);
        if (wasDragging) {
            springController?.setTilt(0, 0);
        }
        springController?.release(true);
        if (wasDragging) effectiveOptions.onDragChange?.(freeDragRestX, freeDragRestY, false);
    };

    const onInteractivePointerCancel = (event: Event) => {
        if (event.type === "blur" && isKeyPressed) {
            isKeyPressed = false;
            if (!isPointerPressed && !isPointerDragging) {
                springController?.release(false);
                return;
            }
        }
        if (!isPointerPressed && !isPointerDragging) return;
        if (isPointerDragging && event.type === "pointerleave") return;
        if (!isPointerDragging && event.type === "lostpointercapture") return;
        const pointerEvent = event as PointerEvent;
        if (
            typeof pointerEvent.pointerId === "number" &&
            activeDragPointerId !== null &&
            pointerEvent.pointerId !== activeDragPointerId &&
            event.type !== "blur"
        ) {
            return;
        }
        isPointerPressed = false;
        const wasDragging = isPointerDragging;
        finishDragInteraction(event, true);
        springController?.setTilt(0, 0);
        springController?.release(false);
        if (wasDragging) effectiveOptions.onDragChange?.(freeDragRestX, freeDragRestY, false);
    };

    const onInteractiveClickCapture = (event: MouseEvent) => {
        if (hasDraggedBeyondThreshold) {
            event.preventDefault();
            event.stopPropagation();
            hasDraggedBeyondThreshold = false;
            preventClickUntil = 0;
            return;
        }
        if (preventClickUntil > 0) {
            const withinSuppressionWindow = getDragTimestamp() <= preventClickUntil;
            preventClickUntil = 0;
            if (withinSuppressionWindow) {
                event.preventDefault();
                event.stopPropagation();
            }
        }
    };

    const onInteractiveKeyDown = (event: KeyboardEvent) => {
        if ((event.key === " " || event.key === "Enter") && !event.repeat) {
            if (config.variant) {
                element.style.removeProperty("--_lg-spot-x");
                element.style.removeProperty("--_lg-spot-y");
            }
            isKeyPressed = true;
            springController?.press();
        }
    };

    const onInteractiveKeyUp = (event: KeyboardEvent) => {
        if (event.key === " " || event.key === "Enter") {
            isKeyPressed = false;
            springController?.release(true);
        }
    };

    let stopDragLayer: (() => void) | undefined;
    let directLayer = false;
    const syncDragLayer = (enabled: boolean) => {
        if (!enabled || directLayer !== instantDrag) {
            stopDragLayer?.();
            stopDragLayer = undefined;
        }
        if (!enabled) return;
        directLayer = instantDrag;
        stopDragLayer ??= prepareDragLayer(element, directLayer);
    };

    const detachInteractive = () => {
        syncDragLayer(false);
        element.style.removeProperty("--_lg-spot-x");
        element.style.removeProperty("--_lg-spot-y");
        if (interactiveListenersAttached) {
            interactiveListenersAttached = false;
            element.removeEventListener("pointerdown", onInteractivePointerDown);
            element.removeEventListener("pointermove", onInteractivePointerMove);
            element.removeEventListener("pointerup", onInteractivePointerUp);
            element.removeEventListener("pointercancel", onInteractivePointerCancel);
            element.removeEventListener("pointerleave", onInteractivePointerCancel);
            element.removeEventListener("lostpointercapture", onInteractivePointerCancel);
            element.removeEventListener("click", onInteractiveClickCapture, true);
            element.removeEventListener("keydown", onInteractiveKeyDown);
            element.removeEventListener("keyup", onInteractiveKeyUp);
            element.removeEventListener("blur", onInteractivePointerCancel);
        }
        if (isPointerDragging || activeDragWindow) stopDragWindowListeners();
        if (activeDragPointerId !== null) {
            try {
                element.releasePointerCapture?.(activeDragPointerId);
            } catch {
            }
        }
        springController?.destroy();
        springController = null;
        isInteractiveActive = false;
        isPointerPressed = false;
        isKeyPressed = false;
        isPointerDragging = false;
        activeDragMode = null;
        lastConfiguredDragMode = null;
        freeDragRestX = 0;
        freeDragRestY = 0;
        activeDragPointerId = null;
        hasDraggedBeyondThreshold = false;
        preventClickUntil = 0;
        lastSpringDragX = 0;
        lastSpringDragY = 0;
        dragMotionSpeed = 0;
        useDragResolution = false;
        pressGlow = 0;
        springTiltHorizontal = 0;
        springTiltVertical = 0;
        syncEffectiveLightTilt();
        element.classList.remove("lg-interactive");
        element.removeAttribute("data-lg-draggable");
        element.removeAttribute("data-lg-dragging");
        element.removeAttribute("data-lg-offset");
        clearSpringCssVars(false);
    };

    let lastSpringScaleXCss = "";
    let lastSpringScaleYCss = "";
    let lastStretchMatrixCss = "";
    let lastDragXCss = "";
    let lastDragYCss = "";
    let lastPressGlowCss = "";
    let lastScaleXQuant = -999999;
    let lastScaleYQuant = -999999;
    let lastM11Quant = -999999;
    let lastM12Quant = -999999;
    let lastM21Quant = -999999;
    let lastM22Quant = -999999;
    let lastDragXQuant = -999999;
    let lastDragYQuant = -999999;
    let lastGlowQuant = -999999;

    function clearSpringCssVars(preserveNonZeroDragOffset = false): void {
        lastScaleXQuant = -999999;
        lastScaleYQuant = -999999;
        lastM11Quant = -999999;
        lastM12Quant = -999999;
        lastM21Quant = -999999;
        lastM22Quant = -999999;
        lastGlowQuant = -999999;
        if (lastSpringScaleXCss) {
            lastSpringScaleXCss = "";
            element.style.removeProperty("--lg-spring-scale-x");
        }
        if (lastSpringScaleYCss) {
            lastSpringScaleYCss = "";
            element.style.removeProperty("--lg-spring-scale-y");
        }
        if (lastStretchMatrixCss) {
            lastStretchMatrixCss = "";
            element.style.removeProperty("--lg-stretch-matrix");
        }
        if (!preserveNonZeroDragOffset || (Math.abs(freeDragRestX) < 0.01 && Math.abs(freeDragRestY) < 0.01)) {
            lastDragXQuant = -999999;
            lastDragYQuant = -999999;
            if (lastDragXCss) {
                lastDragXCss = "";
                element.style.removeProperty("--lg-drag-x");
            }
            if (lastDragYCss) {
                lastDragYCss = "";
                element.style.removeProperty("--lg-drag-y");
            }
            element.removeAttribute("data-lg-offset");
        } else {
            lastDragXQuant = Math.round(freeDragRestX * 100);
            lastDragYQuant = Math.round(freeDragRestY * 100);
            const settledX = `${freeDragRestX.toFixed(2)}px`;
            if (settledX !== lastDragXCss) {
                lastDragXCss = settledX;
                element.style.setProperty("--lg-drag-x", settledX);
            }
            const settledY = `${freeDragRestY.toFixed(2)}px`;
            if (settledY !== lastDragYCss) {
                lastDragYCss = settledY;
                element.style.setProperty("--lg-drag-y", settledY);
            }
            if (element.dataset.lgOffset !== "1") element.setAttribute("data-lg-offset", "1");
        }
        if (lastPressGlowCss) {
            lastPressGlowCss = "";
            element.style.removeProperty("--lg-press-glow");
        }
    }

    const syncInteractive = (dragMode: ReturnType<typeof resolveDragMode>) => {
        if (lite && dragMode === null && springController) detachInteractive();
        if (!isInteractiveElement() && dragMode === null) {
            if (isInteractiveActive || !lite) detachInteractive();
            return;
        }
        if (lastConfiguredDragMode === "free" && dragMode !== "free") {
            freeDragRestX = 0;
            freeDragRestY = 0;
            springController?.setDrag(0, 0, true);
        }
        lastConfiguredDragMode = dragMode;
        syncDragLayer(dragMode === "free" && !!config.variant && checkIsChromium() && renderMode !== "css");

        if (dragMode !== null) {
            element.setAttribute("data-lg-draggable", dragMode);
        } else {
            element.removeAttribute("data-lg-draggable");
        }
        isInteractiveActive = true;
        element.classList.add("lg-interactive");
        if (lite && dragMode === null && !springController) return;
        if (!springController) {
            springController = createInteractiveSpring(
                (frame) => {
                    const dragXQuant = Math.round(frame.dragX * 100);
                    if (dragXQuant !== lastDragXQuant) {
                        lastDragXQuant = dragXQuant;
                        const nextDragXCss = `${frame.dragX.toFixed(2)}px`;
                        lastDragXCss = nextDragXCss;
                        element.style.setProperty("--lg-drag-x", nextDragXCss);
                    }
                    const dragYQuant = Math.round(frame.dragY * 100);
                    if (dragYQuant !== lastDragYQuant) {
                        lastDragYQuant = dragYQuant;
                        const nextDragYCss = `${frame.dragY.toFixed(2)}px`;
                        lastDragYCss = nextDragYCss;
                        element.style.setProperty("--lg-drag-y", nextDragYCss);
                    }
                    const glowQuant = Math.round(frame.glow * 1000);
                    if (glowQuant !== lastGlowQuant && (!lite || glowQuant || lastPressGlowCss)) {
                        lastGlowQuant = glowQuant;
                        const nextPressGlowCss = frame.glow.toFixed(3);
                        lastPressGlowCss = nextPressGlowCss;
                        element.style.setProperty("--lg-press-glow", nextPressGlowCss);
                    }
                    if (lite) {
                        liteScene?.schedule();
                        lastSpringDragX = frame.dragX;
                        lastSpringDragY = frame.dragY;
                        return;
                    }
                    if (!config.variant) {
                        const scaleXQuant = Math.round(frame.scaleX * 10000);
                        if (scaleXQuant !== lastScaleXQuant) {
                            lastScaleXQuant = scaleXQuant;
                            const nextScaleXCss = frame.scaleX.toFixed(4);
                            lastSpringScaleXCss = nextScaleXCss;
                            element.style.setProperty("--lg-spring-scale-x", nextScaleXCss);
                        }
                        const scaleYQuant = Math.round(frame.scaleY * 10000);
                        if (scaleYQuant !== lastScaleYQuant) {
                            lastScaleYQuant = scaleYQuant;
                            const nextScaleYCss = frame.scaleY.toFixed(4);
                            lastSpringScaleYCss = nextScaleYCss;
                            element.style.setProperty("--lg-spring-scale-y", nextScaleYCss);
                        }
                        const [m11, m12, m21, m22] = frame.stretchMatrix;
                        const m11Quant = Math.round(m11 * 10000);
                        const m12Quant = Math.round(m12 * 10000);
                        const m21Quant = Math.round(m21 * 10000);
                        const m22Quant = Math.round(m22 * 10000);
                        if (
                            m11Quant !== lastM11Quant ||
                            m12Quant !== lastM12Quant ||
                            m21Quant !== lastM21Quant ||
                            m22Quant !== lastM22Quant
                        ) {
                            lastM11Quant = m11Quant;
                            lastM12Quant = m12Quant;
                            lastM21Quant = m21Quant;
                            lastM22Quant = m22Quant;
                            const nextStretchMatrixCss = `matrix(${m11.toFixed(4)}, ${m12.toFixed(4)}, ${m21.toFixed(4)}, ${m22.toFixed(4)}, 0, 0)`;
                            lastStretchMatrixCss = nextStretchMatrixCss;
                            element.style.setProperty("--lg-stretch-matrix", nextStretchMatrixCss);
                        }
                    }
                    const prevGlow = pressGlow;
                    const prevTiltH = lightTiltHorizontal;
                    const prevTiltV = lightTiltVertical;
                    const dragMoved =
                        Math.abs(frame.dragX - lastSpringDragX) > 0.25 ||
                        Math.abs(frame.dragY - lastSpringDragY) > 0.25;
                    pressGlow = frame.glow;
                    springTiltHorizontal = frame.tiltHorizontal;
                    springTiltVertical = frame.tiltVertical;
                    syncEffectiveLightTilt();
                    lastSpringDragX = frame.dragX;
                    lastSpringDragY = frame.dragY;
                    dragMotionSpeed = Math.hypot(frame.velocityX, frame.velocityY);
                    const enteredDragResolution = !useDragResolution && dragMotionSpeed > 0.3;
                    useDragResolution ||= enteredDragResolution;
                    if (dragMoved) {
                        let movedBounds = cachedDragBaseBounds
                            ? {
                                  left: cachedDragBaseBounds.baseLeft + frame.dragX,
                                  top: cachedDragBaseBounds.baseTop + frame.dragY,
                                  width: cachedDragBaseBounds.width,
                                  height: cachedDragBaseBounds.height,
                                  radius: cachedDragBaseBounds.radius,
                                  bezel: cachedDragBaseBounds.bezel,
                              }
                            : null;
                        if (!movedBounds && (coalescing || activeEngine === "webgl")) {
                            const measured = readCoalescenceBounds();
                            if (measured) {
                                cachedDragBaseBounds = {
                                    baseLeft: measured.left - frame.dragX,
                                    baseTop: measured.top - frame.dragY,
                                    width: measured.width,
                                    height: measured.height,
                                    radius: measured.radius,
                                    bezel: measured.bezel,
                                };
                                movedBounds = measured;
                            }
                        }
                        if (movedBounds && coalescing) {
                            syncCoalescenceGeometry(
                                element,
                                movedBounds.left,
                                movedBounds.top,
                                movedBounds.width,
                                movedBounds.height,
                                movedBounds.radius,
                                movedBounds.bezel,
                                dragMotionSpeed,
                                true,
                            );
                        }
                    }
                    if (
                        activeEngine === "webgl" &&
                        (dragMoved ||
                            enteredDragResolution ||
                            Math.abs(frame.glow - prevGlow) > 0.004 ||
                            Math.abs(lightTiltHorizontal - prevTiltH) > 0.004 ||
                            Math.abs(lightTiltVertical - prevTiltV) > 0.004)
                    ) {
                        if (!config.variant && dragMoved && cachedDragBaseBounds && webglRenderer && !webglContextLost && isViewportVisible) {
                            const movedBounds = {
                                left: cachedDragBaseBounds.baseLeft + frame.dragX,
                                top: cachedDragBaseBounds.baseTop + frame.dragY,
                                width: cachedDragBaseBounds.width,
                                height: cachedDragBaseBounds.height,
                                radius: cachedDragBaseBounds.radius,
                                bezel: cachedDragBaseBounds.bezel,
                            };
                            const activeSceneCanvas = externalSceneCanvas ?? capturedSceneCanvas;
                            const hasSceneTex =
                                !!activeSceneCanvas && activeSceneCanvas.width > 0 && activeSceneCanvas.height > 0;
                            const sceneRect = hasSceneTex
                                ? (() => {
                                      const source = sceneEl ?? options.sceneElement;
                                      if (!source) {
                                          const slot = sceneRectSlots[nextFrameSlot]!;
                                          slot.relX = 0;
                                          slot.relY = 0;
                                          slot.relW = 1;
                                          slot.relH = 1;
                                          return slot;
                                      }
                                      if (!source.isConnected) return undefined;
                                      const srcRect =
                                          cachedDragSceneRect ??
                                          viewportSourceRects.get(source) ??
                                          (cachedDragSceneRect = source.getBoundingClientRect());
                                      if (srcRect.width < 2 || srcRect.height < 2) return undefined;
                                      const slot = sceneRectSlots[nextFrameSlot]!;
                                      slot.relX = (movedBounds.left - srcRect.left) / srcRect.width;
                                      slot.relY = (movedBounds.top - srcRect.top) / srcRect.height;
                                      slot.relW = movedBounds.width / srcRect.width;
                                      slot.relH = movedBounds.height / srcRect.height;
                                      return slot;
                                  })()
                                : undefined;
                            preparedSnapshotSlot.bounds.left = movedBounds.left;
                            preparedSnapshotSlot.bounds.top = movedBounds.top;
                            preparedSnapshotSlot.bounds.width = movedBounds.width;
                            preparedSnapshotSlot.bounds.height = movedBounds.height;
                            preparedSnapshotSlot.bounds.radius = movedBounds.radius;
                            preparedSnapshotSlot.bounds.bezel = movedBounds.bezel;
                            preparedSnapshotSlot.activeSceneCanvas = activeSceneCanvas;
                            preparedSnapshotSlot.sceneRect = sceneRect;
                            hasPreparedViewportSnapshot = true;
                            queuedViewportSubscribers.delete(viewportSubscriber);
                            commitViewportFrame();
                        } else {
                            scheduleWebglRender();
                        }
                    }
                },
                () => {
                    if (lite) {
                        if (lastPressGlowCss || (Math.abs(freeDragRestX) < 0.01 && Math.abs(freeDragRestY) < 0.01)) {
                            clearSpringCssVars(true);
                        } else if (element.dataset.lgOffset !== "1") {
                            element.setAttribute("data-lg-offset", "1");
                        }
                        return;
                    }
                    const prevGlow = pressGlow;
                    const prevTiltH = lightTiltHorizontal;
                    const prevTiltV = lightTiltVertical;
                    const restoreResolution = useDragResolution;
                    const prevDrag =
                        Math.abs(lastSpringDragX - freeDragRestX) > 0.25 ||
                        Math.abs(lastSpringDragY - freeDragRestY) > 0.25;
                    pressGlow = 0;
                    springTiltHorizontal = 0;
                    springTiltVertical = 0;
                    syncEffectiveLightTilt();
                    dragMotionSpeed = 0;
                    useDragResolution = false;
                    cachedDragBaseBounds = null;
                    cachedDragSceneRect = null;
                    lastSpringDragX = freeDragRestX;
                    lastSpringDragY = freeDragRestY;
                    clearSpringCssVars(true);
                    syncCoalescenceState(0, true);
                    if (
                        activeEngine === "webgl" &&
                        (prevDrag ||
                            restoreResolution ||
                            prevGlow > 0.004 ||
                            Math.abs(lightTiltHorizontal - prevTiltH) > 0.004 ||
                            Math.abs(lightTiltVertical - prevTiltV) > 0.004)
                    ) {
                        scheduleWebglRender();
                    }
                },
            );
        }

        springController.setFreeDragMode?.(dragMode === "free");
        motionReduced = instantDrag || Boolean(media.reducedMotionQuery?.matches);
        if (motionReduced) {
            useDragResolution = false;
            dragVelocityX = dragVelocityY = 0;
        }
        springController.setReducedMotion(motionReduced);

        if (!interactiveListenersAttached) {
            interactiveListenersAttached = true;
            element.addEventListener("pointerdown", onInteractivePointerDown, { passive: true });
            element.addEventListener("pointerup", onInteractivePointerUp, { passive: true });
            element.addEventListener("pointercancel", onInteractivePointerCancel, { passive: true });
            element.addEventListener("pointerleave", onInteractivePointerCancel, { passive: true });
            element.addEventListener("lostpointercapture", onInteractivePointerCancel, { passive: true });
            element.addEventListener("click", onInteractiveClickCapture, true);
            element.addEventListener("keydown", onInteractiveKeyDown);
            element.addEventListener("keyup", onInteractiveKeyUp);
            element.addEventListener("blur", onInteractivePointerCancel, { passive: true });
        }
    };

    const syncAmbientLightTiltSubscription = () => {
        const nextMode =
            !lite && !config.variant && (effectiveOptions.lightTilt === "pointer" || effectiveOptions.lightTilt === "gyro")
                ? effectiveOptions.lightTilt
                : null;
        if (nextMode === ambientLightMode) return;
        unsubAmbientLightTilt?.();
        unsubAmbientLightTilt = null;
        ambientLightMode = nextMode;
        if (nextMode) {
            unsubAmbientLightTilt = subscribeAmbientLightTilt(nextMode, (horizontal, vertical) => {
                if (destroyed) return;
                if (horizontal === baseLightTiltHorizontal && vertical === baseLightTiltVertical) return;
                baseLightTiltHorizontal = horizontal;
                baseLightTiltVertical = vertical;
                if (activeEngine === "webgl" && (!isViewportVisible || element.ownerDocument.hidden)) {
                    pendingAmbientLightSync = true;
                    return;
                }
                syncEffectiveLightTilt();
                if (activeEngine === "webgl") {
                    scheduleWebglRender();
                }
            });
        }
    };

    const applyEngine = () => selectEngine(false);
    const selectEngine = (preferScene: boolean) => {
        if (destroyed) return;
        const revision = ++engineRevision;
        activeFreeDragBounds = null;
        cachedDragBaseBounds = null;
        cachedDragSceneRect = null;
        const oldVariant = config.variant;
        if (hasInitializedEngine) config = resolveGlassConfigFromEffective(effectiveOptions);
        const requestedEngine = effectiveOptions.engine ?? "auto";
        instantDrag = shouldUseLiteGlass(requestedEngine);
        const candidate = !instantDrag && requestedEngine === "auto" && !!config.variant &&
            effectiveOptions.draggable === "free";
        if (candidate && !config.pill) syncShape();
        autoDrag = candidate && resolveDragMode() === "free";
        const hasScene = hasSceneInput();
        const fastDrag = autoDrag && ((preferScene && hasScene) || useSharedDragLens(hasScene));
        renderMode = fastDrag ? "lite" : requestedEngine;
        const nextLite = instantDrag || fastDrag;
        const targetEngine = resolveGlassEngine(renderMode, hasScene);
        if (activeEngine === "lite" && targetEngine !== "lite") teardownLite();
        const nextCoalescing = !nextLite && effectiveOptions.coalesce !== false;
        liteOpticsChanged = false;
        if (!!oldVariant !== !!config.variant || (hasInitializedEngine && lite !== nextLite)) {
            if (activeEngine === "wasm-svg") unregisterManagedElement(element);
            restorePaint();
            cachedRadiusStr = null;
            element.style.removeProperty("--_lg-spot-x");
            element.style.removeProperty("--_lg-spot-y");
            lastRadiusCss = lastRimOpacityCss = lastSvgBgCss = undefined;
            lastWebglCoreFilter = "";
        }
        if (nextLite && !lite && springController) {
            pressGlow = springTiltHorizontal = springTiltVertical = dragMotionSpeed = 0;
            lastSpringDragX = freeDragRestX;
            lastSpringDragY = freeDragRestY;
            clearSpringCssVars(true);
        }
        lite = nextLite;
        syncMediaListeners(true);
        element.toggleAttribute("data-lg-lite", lite);
        if (coalescing !== nextCoalescing || (!hasInitializedEngine && !lite)) {
            coalescing = nextCoalescing;
            syncCoalescenceRegistration();
        }
        if (!lite) webglCoreFilter = formatGlassCoreFilter(config.coreFilter, config.saturation);
        syncPillAttribute();
        const dragMode = resolveDragMode();
        let dragFailure: { error: unknown } | undefined;
        if (isPointerDragging && activeDragMode !== dragMode) {
            isPointerPressed = false;
            finishDragInteraction(null, true, true);
            springController?.setTilt(0, 0);
            springController?.release(false);
            try {
                effectiveOptions.onDragChange?.(freeDragRestX, freeDragRestY, false);
            } catch (error) {
                // Finish the requested transition before reporting the callback failure.
                dragFailure = { error };
            }
            if (destroyed || revision !== engineRevision) {
                if (dragFailure) throw dragFailure.error;
                return;
            }
        }
        syncInteractive(dragMode);
        if (destroyed || revision !== engineRevision) return;
        syncEffectiveLightTilt();
        syncAmbientLightTiltSubscription();
        if (lite || requestedEngine === "css") {
            unsubscribeBattery?.();
            unsubscribeBattery = null;
        } else {
            unsubscribeBattery ??= subscribeBatteryChanges(applyEngine);
        }
        if (!lite && targetEngine !== "wasm-svg" && (requestedEngine === "auto" || requestedEngine === "wasm-svg") && !isWasmReady()) {
            unsubWasmReady ??= onWasmReady(() => {
                unsubWasmReady = null;
                if (canUseSvgGlass()) applyEngine();
            });
        } else {
            unsubWasmReady?.();
            unsubWasmReady = null;
        }

        if (targetEngine === "lite") {
            mountLite();
        } else if (targetEngine === "wasm-svg") {
            mountSvg();
        } else if (targetEngine === "webgl") {
            mountWebgl();
        } else {
            mountCss();
        }
        if (dragFailure) throw dragFailure.error;
    };

    const syncElementResizeObserver = () => {
        const needsResizeObserver =
            coalescing || (activeEngine === "webgl" && !webglContextLost);
        if (!needsResizeObserver) {
            unobserveSharedElementResize?.();
            unobserveSharedElementResize = null;
            return;
        }
        if (unobserveSharedElementResize) return;
        unobserveSharedElementResize = observeSharedElementResize(element, () => {
            cachedRadiusStr = null;
            cachedDragBaseBounds = null;
            cachedDragSceneRect = null;
            if (activeEngine === "webgl" && !webglContextLost) {
                notifyPeersOnRender = true;
                scheduleWebglRender();
                return;
            }
            if (coalescing) {
                syncCoalescenceState(0, true);
                applyCoalescenceVisuals();
            }
        });
    };

    const syncCoalescenceRegistration = () => {
        if (!coalescing) {
            unregisterCoalescence?.();
            unregisterCoalescence = null;
            lastCoalescingState = false;
            lastBleedPx = -1;
            lastInterferenceStr = "";
            element.removeAttribute("data-lg-coalescing");
            element.style.removeProperty("--lg-bleed");
            element.style.removeProperty("--lg-interference");
            syncElementResizeObserver();
            return;
        }
        if (!unregisterCoalescence) {
            unregisterCoalescence = registerCoalescenceParticipant({
                element,
                readBounds: readCoalescenceBounds,
                notifyPeerUpdate: () => {
                    if (destroyed) return;
                    if (activeEngine === "webgl") {
                        scheduleWebglRender();
                    } else {
                        applyCoalescenceVisuals();
                    }
                },
            });
        }
        syncElementResizeObserver();
    };

    const onColorSchemeChange = () => {
        if (destroyed) return;
        const prevTheme = resolvedTheme;
        syncThemeAttribute(true);
        if (resolvedTheme !== prevTheme) {
            if (config.variant) {
                applyEngine();
                if (activeEngine === "webgl") localSceneCapture?.scheduleCapture();
                return;
            }
            if (activeEngine === "webgl") {
                localSceneCapture?.scheduleCapture();
                scheduleWebglRender();
            } else if (activeEngine === "css") {
                mountCss();
            }
        }
    };

    const syncRuntimeClasses = () => {
        if (destroyed) return;
        element.classList.add("lg-surface");
        if (isInteractiveActive) {
            element.classList.add("lg-interactive");
        }
        if (!hasInitializedEngine) return;
        if (activeEngine === "wasm-svg") {
            const svgState = elementStateMap.get(element);
            if (isSvgElementActive(element)) {
                element.classList.add("lg-on");
            }
            if (svgState?.isHollow) {
                element.classList.add("lg-hollow");
            }
        } else {
            element.classList.add("lg-on");
        }
    };

    const media = getMediaQueries();
    const syncMediaListeners = (enabled: boolean) => {
        if (mediaListenersAttached === enabled) return;
        mediaListenersAttached = enabled;
        const method = enabled ? "addEventListener" : "removeEventListener";
        media.reducedMotionQuery?.[method]?.("change", applyEngine);
        media.mobileOrTouchQuery?.[method]?.("change", applyEngine);
        media.reducedTransparencyQuery?.[method]?.("change", applyEngine);
        media.highContrastQuery?.[method]?.("change", applyEngine);
        media.forcedColorsQuery?.[method]?.("change", applyEngine);
    };
    if (options.injectStyles !== false) {
        ensureGlassStyles(element, { nonce: options.styleNonce });
    }
    registerControllerOwnedElement(element);
    const hadSurfaceClass = element.classList.contains("lg-surface");
    const initialDataAttrs = new Map<string, string | null>();
    for (const attrName of PRESERVED_DATA_ATTRS) {
        initialDataAttrs.set(attrName, element.getAttribute(attrName));
    }
    const unregisterRuntimeClassSync = registerGlassRuntimeClassSync(element, syncRuntimeClasses);
    const unsubscribePressure = subscribeRenderPressure(() => {
        if (instantDrag !== shouldUseLiteGlass(effectiveOptions.engine) || (lite && activeEngine !== resolveGlassEngine(renderMode, hasSceneInput()))) applyEngine();
    });
    try {
        element.setAttribute("data-lg-surface", "");
        element.classList.add("lg-surface");
        media.darkColorSchemeQuery?.addEventListener?.("change", onColorSchemeChange);
        applyEngine();
    } catch (error) {
        // No instance will reach the caller to release partially acquired resources.
        try {
            destroy();
        } catch (cleanupError) {
            console.error("[LiquidGlass] Controller rollback failed", cleanupError);
        }
        throw error;
    }

    return {
        element,
        get engine() {
            return activeEngine;
        },
        update(newOptions) {
            if (destroyed) return;
            const changedKeys = Object.keys(newOptions);
            if (changedKeys.length === 0) return;
            if (activeEngine === "lite" && changedKeys.every(key => LITE_OPTICS_KEYS.has(key)) && shouldUseLiteGlass(renderMode)) {
                Object.assign(options, newOptions);
                if (effectiveOptions !== options) {
                    if (changedKeys.some(key => options[key as keyof LiquidGlassOptions] === undefined)) {
                        effectiveOptions = resolvePresetOptions(options);
                    } else {
                        Object.assign(effectiveOptions, newOptions);
                    }
                }
                if ("highlight" in newOptions) syncRimOpacity();
                if (changedKeys.every(key => key === "highlight" || key === "pixelRatio")) return;
                liteOpticsChanged = true;
                updateLiteSurface(element, liteConfig);
                return;
            }
            const prevPixelRatio = effectiveOptions.pixelRatio;
            options = { ...options, ...newOptions };
            effectiveOptions = resolvePresetOptions(options);
            const fastKeys = !hasInitializedEngine || shouldUseLiteGlass(effectiveOptions.engine) ? null
                : activeEngine === "webgl" ? (config.variant ? MATERIAL_UNIFORM_KEYS : UNIFORM_ONLY_OPTION_KEYS)
                : activeEngine === "wasm-svg" && config.variant ? MATERIAL_OPTICS_KEYS : null;
            if (
                fastKeys && changedKeys.every(key => fastKeys.has(key)) &&
                (activeEngine !== "wasm-svg" || canUseSvgGlass())
            ) {
                config = resolveGlassConfigFromEffective(effectiveOptions);
                const previousTheme = resolvedTheme;
                if (config.variant) {
                    if (effectiveOptions.theme !== "dark" && effectiveOptions.theme !== "light") syncThemeAttribute();
                    config.dark = resolvedTheme === "dark";
                }
                if (activeEngine === "wasm-svg") {
                    updateManagedOptics(element, config);
                    if ("highlight" in newOptions) syncRimOpacity();
                    return;
                }
                if ("saturation" in newOptions || previousTheme !== resolvedTheme) {
                    webglCoreFilter = config.variant && effectiveOptions.coreFilter === undefined
                        ? materialFallback(config, !!config.dark)
                        : formatGlassCoreFilter(config.coreFilter, config.saturation);
                }
                if ("highlight" in newOptions) syncRimOpacity();
                if ("lightTilt" in newOptions) {
                    if (effectiveOptions.lightTilt !== "pointer" && effectiveOptions.lightTilt !== "gyro") {
                        const staticTilt = extractStaticLightTilt(effectiveOptions.lightTilt);
                        baseLightTiltHorizontal = staticTilt.horizontal;
                        baseLightTiltVertical = staticTilt.vertical;
                    }
                    syncEffectiveLightTilt();
                    syncAmbientLightTiltSubscription();
                }
                scheduleWebglRender();
                return;
            }
            const prevRadius = config.radius;
            const prevPill = config.pill;
            const prevCornerStyle = config.cornerStyle;
            if ("lightTilt" in newOptions || "preset" in newOptions) {
                if (
                    effectiveOptions.lightTilt !== "pointer" &&
                    effectiveOptions.lightTilt !== "gyro"
                ) {
                    const staticTilt = extractStaticLightTilt(effectiveOptions.lightTilt);
                    baseLightTiltHorizontal = staticTilt.horizontal;
                    baseLightTiltVertical = staticTilt.vertical;
                }
                syncEffectiveLightTilt();
                syncAmbientLightTiltSubscription();
            }
            if ("sceneCanvas" in newOptions) {
                const nextCanvas = newOptions.sceneCanvas ?? null;
                if (nextCanvas !== externalSceneCanvas || nextCanvas !== null) {
                    externalSceneCanvas = nextCanvas;
                    sceneUploadPending = true;
                }
            }
            if ("sceneElement" in newOptions) {
                const nextSource = newOptions.sceneElement ?? null;
                if (nextSource !== sceneEl) {
                    capturedSceneCanvas = null;
                    sceneUploadPending = true;
                }
                sceneEl = nextSource;
            }
            applyEngine();
            if (
                ("pixelRatio" in newOptions && effectiveOptions.pixelRatio !== prevPixelRatio) ||
                config.radius !== prevRadius ||
                config.pill !== prevPill ||
                config.cornerStyle !== prevCornerStyle
            ) {
                localSceneCapture?.scheduleCapture();
            }
        },
        setLightTilt(horizontal: number, vertical: number) {
            if (destroyed) return;
            const nextH = Number.isFinite(horizontal) ? Math.max(-1, Math.min(1, horizontal)) : 0;
            const nextV = Number.isFinite(vertical) ? Math.max(-1, Math.min(1, vertical)) : 0;
            const hadAmbient = ambientLightMode !== null;
            if (nextH === baseLightTiltHorizontal && nextV === baseLightTiltVertical && !hadAmbient) return;
            baseLightTiltHorizontal = nextH;
            baseLightTiltVertical = nextV;
            options = { ...options, lightTilt: { horizontal: nextH, vertical: nextV } };
            effectiveOptions = resolvePresetOptions(options);
            syncAmbientLightTiltSubscription();
            syncEffectiveLightTilt();
            if (activeEngine === "webgl") {
                scheduleWebglRender();
            }
        },
        setDragOffset(offsetX: number, offsetY: number, animate = true) {
            if (destroyed) return;
            if (activeEngine === "lite") syncLiteDensity(element.ownerDocument);
            const dragMode = resolveDragMode();
            const safeX = Number.isFinite(offsetX) ? offsetX : 0;
            const safeY = Number.isFinite(offsetY) ? offsetY : 0;
            if (dragMode === null && (safeX !== 0 || safeY !== 0)) {
                return;
            }
            const bounds =
                dragMode === "free"
                    ? resolveFreeDragBounds()
                    : {
                          minX: -MAX_BUTTON_DRAG_PX,
                          maxX: MAX_BUTTON_DRAG_PX,
                          minY: -MAX_BUTTON_DRAG_PX,
                          maxY: MAX_BUTTON_DRAG_PX,
                      };
            const clampedX = clampToRange(safeX, bounds.minX, bounds.maxX);
            const clampedY = clampToRange(safeY, bounds.minY, bounds.maxY);
            freeDragRestX = clampedX;
            freeDragRestY = clampedY;
            if (springController) {
                springController.setDrag(clampedX, clampedY, !animate);
                if (!instantDrag && !animate) {
                    lastSpringDragX = clampedX;
                    lastSpringDragY = clampedY;
                    clearSpringCssVars(true);
                    syncCoalescenceState(0, true);
                    if (activeEngine === "webgl") {
                        scheduleWebglRender();
                    }
                }
            } else {
                lastSpringDragX = clampedX;
                lastSpringDragY = clampedY;
                clearSpringCssVars(true);
                liteScene?.schedule();
                syncCoalescenceState(0, true);
                if (activeEngine === "webgl") {
                    scheduleWebglRender();
                }
            }
            effectiveOptions.onDragChange?.(clampedX, clampedY, false);
        },
        refreshMotion(sceneChanged = false) {
            if (sceneChanged) liteScene?.refresh();
            else liteScene?.schedule();
            if (destroyed || activeEngine !== "webgl") return;
            sceneUploadPending ||= sceneChanged;
            notifyPeersOnRender = true;
            scheduleWebglRender();
        },
        refresh() {
            if (destroyed) return;
            if (options.injectStyles !== false) {
                ensureGlassStyles(element, { nonce: options.styleNonce });
            }
            cachedRadiusStr = null;
            const existingState = elementStateMap.get(element);
            syncThemeAttribute(true);
            if (instantDrag !== shouldUseLiteGlass(effectiveOptions.engine) ||
                (config.variant && config.dark !== (resolvedTheme === "dark"))) {
                applyEngine();
                localSceneCapture?.scheduleCapture();
                return;
            }
            if (existingState) existingState.cachedRadiusStr = null;
            const hasScene = hasSceneInput();
            const targetEngine = resolveGlassEngine(renderMode, hasScene);
            if (targetEngine !== activeEngine ||
                (liteScene && (liteScene.background !== liteBackground || liteScene.ownerDocument !== element.ownerDocument)) ||
                (autoDrag && activeEngine === "lite" && !useSharedDragLens(hasScene))) {
                if (targetEngine === "webgl" && activeEngine === "css" && isWebglSlotOnStandby(webglPoolEntry)) {
                    syncCoalescenceState(0, true);
                    applyCoalescenceVisuals();
                    return;
                }
                applyEngine();
                return;
            }
            if (activeEngine === "lite") {
                updateLiteSurface(element, liteConfig, true);
                liteScene?.refresh();
            } else if (activeEngine === "webgl") {
                syncViewportWindow();
                if (localSceneCapture) {
                    const nextBackdropKey = getSceneBackdropKey();
                    if (nextBackdropKey !== lastSceneBackdropKey) {
                        lastSceneBackdropKey = nextBackdropKey;
                        localSceneCapture.scheduleCapture();
                    }
                }
                notifyPeersOnRender = true;
                scheduleWebglRender();
            } else if (activeEngine === "wasm-svg") {
                registerManagedElement(element, config);
                syncCoalescenceState(0, true);
                applyCoalescenceVisuals();
            } else {
                mountCss();
            }
        },
        setSceneCanvas(canvas, nextSceneEl) {
            if (destroyed) return;
            externalSceneCanvas = canvas;
            sceneUploadPending = true;
            options.sceneCanvas = canvas;
            if (nextSceneEl !== undefined) {
                if (nextSceneEl !== sceneEl) {
                    capturedSceneCanvas = null;
                }
                sceneEl = nextSceneEl;
                options.sceneElement = nextSceneEl;
            }
            effectiveOptions = resolvePresetOptions(options);
            if (canvas) {
                unsubscribeCapture?.();
                unsubscribeCapture = null;
                localSceneCapture?.destroy();
                localSceneCapture = null;
                capturedSceneCanvas = null;
            }
            const hasScene = hasSceneInput();
            const targetEngine = resolveGlassEngine(renderMode, hasScene);
            if (targetEngine !== activeEngine || instantDrag !== shouldUseLiteGlass(effectiveOptions.engine) ||
                (autoDrag && useSharedDragLens(hasScene) !== lite)) {
                applyEngine();
                return;
            }
            if (activeEngine === "webgl" && webglRenderer) {
                if (!canvas) {
                    mountWebgl();
                } else {
                    observeExternalScene(canvas, sceneEl);
                    scheduleWebglRender();
                }
            } else if (!lite || activeEngine === "lite") {
                applyEngine();
            }
        },
        destroy,
    };

    function destroy() {
        if (destroyed) return;
        destroyed = true;
        teardownLite();
        unregisterRuntimeClassSync();
        unsubscribePressure();
        unsubWasmReady?.();
        unsubWasmReady = null;
        unsubscribeBattery?.();
        unsubscribeBattery = null;
        unsubAmbientLightTilt?.();
        unsubAmbientLightTilt = null;
        ambientLightMode = null;
        syncMediaListeners(false);
        media.darkColorSchemeQuery?.removeEventListener?.("change", onColorSchemeChange);
        detachInteractive();
        clearLightTiltCssVars();
        unobserveSharedElementResize?.();
        unobserveSharedElementResize = null;
        unregisterCoalescence?.();
        unregisterCoalescence = null;
        teardownWebgl();
        unregisterManagedElement(element);
        unregisterControllerOwnedElement(element);
        element.classList.remove("lg-on", "lg-hollow", "lg-interactive");
        if (!hadSurfaceClass) element.classList.remove("lg-surface");
        for (const [attrName, originalValue] of initialDataAttrs.entries()) {
            if (originalValue !== null) {
                element.setAttribute(attrName, originalValue);
            } else {
                element.removeAttribute(attrName);
            }
        }
        element.removeAttribute("data-lg-webgl-scene");
        element.removeAttribute("data-lg-coalescing");
        restorePaint();
        element.style.removeProperty("--lg-refraction-fade");
        element.style.removeProperty("--lg-bleed");
        element.style.removeProperty("--lg-interference");
        // Promotion may run another controller's onEngineChange synchronously.
        releaseWebglSlot(webglPoolEntry, true);
    }
}

export { isWasmReady };
