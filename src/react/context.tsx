import {
    createContext,
    useCallback,
    useContext,
    useEffect,
    useMemo,
    useRef,
    useState,
    type ReactNode,
    type RefObject,
} from "react";
import {
    computeMergedOptionPatch,
    resolveSceneCaptureSharpness,
    serializeLightTiltKey,
} from "../core/config.js";
import { subscribeRenderPressure } from "../core/telemetry.js";
import { canUseSvgGlass, canUseWebglRefraction, getMediaQueries, shouldUseLiteGlass, subscribeBatteryChanges } from "../core/observer.js";
import { acquireSharedSceneCapture } from "../core/sceneCapture.js";
import type {
    GlassLightTiltMode,
    LiquidGlassOptions,
    LiquidGlassSwitchLayerOptions,
    SceneCaptureController,
} from "../core/types.js";
import { isWasmReady, onWasmReady } from "../core/wasm.js";
import { useIsomorphicLayoutEffect } from "./useCommittedRef.js";

export interface LiquidGlassContextValue {
    sceneCanvas: HTMLCanvasElement | null;
    sceneElement: HTMLElement | null;
    defaults: Partial<LiquidGlassOptions>;
    requestSceneCapture: () => void;
    refreshCapture: () => void;
}

const LiquidGlassContext = createContext<LiquidGlassContextValue | null>(null);

export interface LiquidGlassProviderProps {
    children: ReactNode;
    sceneRef?: RefObject<HTMLElement | null>;
    captureScene?: "auto" | "always" | "never";
    defaults?: Partial<LiquidGlassOptions>;
    className?: string;
}

const EMPTY_DEFAULTS: Partial<LiquidGlassOptions> = {};

const objectIdentityMap = new WeakMap<object, number>();
let nextObjectIdentityId = 1;

function getObjectIdentityId(target: object): number {
    let identityId = objectIdentityMap.get(target);
    if (identityId === undefined) {
        identityId = nextObjectIdentityId;
        nextObjectIdentityId += 1;
        objectIdentityMap.set(target, identityId);
    }
    return identityId;
}

export function isPlainDragBoundsObject(
    bounds: LiquidGlassOptions["dragBounds"],
): bounds is {
    readonly minX?: number;
    readonly maxX?: number;
    readonly minY?: number;
    readonly maxY?: number;
} {
    return typeof bounds === "object" && bounds !== null && !("nodeType" in bounds);
}

export function areDragBoundsEqual(
    previous: LiquidGlassOptions["dragBounds"],
    next: LiquidGlassOptions["dragBounds"],
): boolean {
    if (Object.is(previous, next)) return true;
    if (!isPlainDragBoundsObject(previous) || !isPlainDragBoundsObject(next)) {
        return false;
    }
    return (
        Object.is(previous.minX, next.minX) &&
        Object.is(previous.maxX, next.maxX) &&
        Object.is(previous.minY, next.minY) &&
        Object.is(previous.maxY, next.maxY)
    );
}

export function serializeDragBoundsKey(
    bounds: LiquidGlassOptions["dragBounds"],
): string | HTMLElement | undefined {
    if (!bounds || typeof bounds === "string") return bounds;
    if ("nodeType" in bounds) return bounds;
    return `${bounds.minX ?? ""}|${bounds.maxX ?? ""}|${bounds.minY ?? ""}|${bounds.maxY ?? ""}`;
}

export function serializeSwitchLayerOptionsKey(
    layerOptions: LiquidGlassSwitchLayerOptions | undefined,
): string {
    if (!layerOptions || typeof layerOptions !== "object") {
        return "";
    }
    const record = layerOptions as Record<string, unknown>;
    const sortedKeys = Object.keys(record).sort();
    const segments: string[] = [];
    for (const key of sortedKeys) {
        const entry = record[key];
        if (entry === undefined) continue;
        if (key === "lightTilt") {
            segments.push(`${key}=${serializeLightTiltKey(entry as GlassLightTiltMode)}`);
        } else if (entry !== null && typeof entry === "object") {
            segments.push(`${key}=#obj:${getObjectIdentityId(entry)}`);
        } else {
            segments.push(`${key}=${typeof entry}:${String(entry)}`);
        }
    }
    return segments.join("|");
}

function areSwitchLayerOptionsEqual(
    previous: LiquidGlassSwitchLayerOptions | undefined,
    next: LiquidGlassSwitchLayerOptions | undefined,
): boolean {
    if (Object.is(previous, next)) return true;
    if (!previous || !next || typeof previous !== "object" || typeof next !== "object") {
        return false;
    }
    const prevRecord = previous as Record<string, unknown>;
    const nextRecord = next as Record<string, unknown>;
    const allKeys = new Set([...Object.keys(prevRecord), ...Object.keys(nextRecord)]);
    for (const key of allKeys) {
        const prevEntry = prevRecord[key];
        const nextEntry = nextRecord[key];
        if (key === "lightTilt") {
            if (
                serializeLightTiltKey(prevEntry as GlassLightTiltMode | undefined) !==
                serializeLightTiltKey(nextEntry as GlassLightTiltMode | undefined)
            ) {
                return false;
            }
            continue;
        }
        if (!Object.is(prevEntry, nextEntry)) {
            return false;
        }
    }
    return true;
}

export function computeStructuralOptionPatch<T extends LiquidGlassOptions>(
    prevOptions: T | null,
    nextOptions: T,
): T {
    const patch = computeMergedOptionPatch(prevOptions, nextOptions);
    if (!prevOptions) return patch;
    const prevRecord = prevOptions as Record<string, unknown>;
    const nextRecord = nextOptions as Record<string, unknown>;
    const patchRecord = patch as Record<string, unknown>;

    if (
        "dragBounds" in patchRecord &&
        areDragBoundsEqual(
            prevRecord.dragBounds as LiquidGlassOptions["dragBounds"],
            nextRecord.dragBounds as LiquidGlassOptions["dragBounds"],
        )
    ) {
        delete patchRecord.dragBounds;
    }
    if (
        "trackOptions" in patchRecord &&
        areSwitchLayerOptionsEqual(
            prevRecord.trackOptions as LiquidGlassSwitchLayerOptions | undefined,
            nextRecord.trackOptions as LiquidGlassSwitchLayerOptions | undefined,
        )
    ) {
        delete patchRecord.trackOptions;
    }
    if (
        "gliderOptions" in patchRecord &&
        areSwitchLayerOptionsEqual(
            prevRecord.gliderOptions as LiquidGlassSwitchLayerOptions | undefined,
            nextRecord.gliderOptions as LiquidGlassSwitchLayerOptions | undefined,
        )
    ) {
        delete patchRecord.gliderOptions;
    }
    return patch;
}

export function resolveContextSceneTargets(
    options: Pick<LiquidGlassOptions, "sceneElement" | "sceneCanvas">,
    context: LiquidGlassContextValue | null,
): { sceneElement: HTMLElement | null; sceneCanvas: HTMLCanvasElement | null } {
    const defaultSceneElement = context?.defaults?.sceneElement ?? null;
    const defaultSceneCanvas = context?.defaults?.sceneCanvas ?? null;
    const sceneElement =
        options.sceneElement ?? defaultSceneElement ?? context?.sceneElement ?? null;
    const hasChildExplicitSceneElement = Boolean(
        options.sceneElement && options.sceneElement !== defaultSceneElement,
    );
    const explicitSceneElement = options.sceneElement ?? defaultSceneElement ?? null;
    const hasExplicitSceneElement = Boolean(
        explicitSceneElement && explicitSceneElement !== context?.sceneElement,
    );
    const sceneCanvas =
        options.sceneCanvas ??
        (hasChildExplicitSceneElement ? null : defaultSceneCanvas) ??
        (hasExplicitSceneElement ? null : context?.sceneCanvas ?? null);
    return { sceneElement, sceneCanvas };
}

function shallowDefaultsEqual(
    prev: Partial<LiquidGlassOptions>,
    next: Partial<LiquidGlassOptions>,
): boolean {
    if (prev === next) return true;
    const prevKeys = Object.keys(prev) as Array<keyof LiquidGlassOptions>;
    const nextKeys = Object.keys(next) as Array<keyof LiquidGlassOptions>;
    if (prevKeys.length !== nextKeys.length) return false;
    for (const key of prevKeys) {
        if (!Object.prototype.hasOwnProperty.call(next, key)) return false;
        const prevValue = prev[key];
        const nextValue = next[key];
        if (Object.is(prevValue, nextValue)) continue;
        if (
            key === "lightTilt" &&
            prevValue &&
            nextValue &&
            typeof prevValue === "object" &&
            typeof nextValue === "object"
        ) {
            const prevTilt = prevValue as { horizontal?: number; vertical?: number };
            const nextTilt = nextValue as { horizontal?: number; vertical?: number };
            if (
                Object.is(prevTilt.horizontal, nextTilt.horizontal) &&
                Object.is(prevTilt.vertical, nextTilt.vertical)
            ) {
                continue;
            }
        }
        if (
            key === "dragBounds" &&
            areDragBoundsEqual(
                prevValue as LiquidGlassOptions["dragBounds"],
                nextValue as LiquidGlassOptions["dragBounds"],
            )
        ) {
            continue;
        }
        return false;
    }
    return true;
}

export function LiquidGlassProvider({
    children,
    sceneRef,
    captureScene = "auto",
    defaults = EMPTY_DEFAULTS,
    className,
}: LiquidGlassProviderProps) {
    const wrapperRef = useRef<HTMLDivElement | null>(null);
    const controllerRef = useRef<SceneCaptureController | null>(null);
    const captureTargetRef = useRef<HTMLElement | null>(null);
    const defaultsRef = useRef(defaults);
    const stableDefaults = shallowDefaultsEqual(defaultsRef.current, defaults)
        ? defaultsRef.current
        : defaults;
    useIsomorphicLayoutEffect(() => {
        defaultsRef.current = stableDefaults;
    }, [stableDefaults]);
    const [sceneCanvas, setSceneCanvas] = useState<HTMLCanvasElement | null>(null);
    const [sceneElement, setSceneElement] = useState<HTMLElement | null>(null);
    const [forcedCapture, setForcedCapture] = useState(false);

    const shouldCaptureNow = useCallback(() => {
        if (captureScene === "never" || shouldUseLiteGlass(stableDefaults.engine)) return false;
        if (captureScene === "always") return true;
        return canUseWebglRefraction() && (forcedCapture || !canUseSvgGlass());
    }, [captureScene, forcedCapture, stableDefaults.engine]);

    const syncCapture = useCallback(() => {
        const target = sceneRef?.current ?? wrapperRef.current;
        captureTargetRef.current = target;
        if (!target || !shouldCaptureNow()) {
            controllerRef.current?.destroy();
            controllerRef.current = null;
            setSceneCanvas(null);
            setSceneElement(target ?? null);
            return;
        }

        if (controllerRef.current && controllerRef.current.source === target) {
            setSceneElement(target);
            controllerRef.current.scheduleCapture();
            return;
        }

        controllerRef.current?.destroy();
        setSceneCanvas(null);
        const controller = acquireSharedSceneCapture(target, () => {
            const sharpness = resolveSceneCaptureSharpness(defaultsRef.current);
            return {
                pixelRatio: defaultsRef.current.pixelRatio,
                radius: defaultsRef.current.pill ? 9999 : defaultsRef.current.radius,
                ...(sharpness > 0 ? { sharpness } : {}),
            };
        });
        controllerRef.current = controller;
        setSceneElement(target);
        controller.subscribe((canvas, sourceEl) => {
            setSceneCanvas(canvas);
            setSceneElement(sourceEl);
        });
    }, [sceneRef, shouldCaptureNow]);

    useEffect(() => {
        syncCapture();

        const {
            reducedMotionQuery,
            mobileOrTouchQuery,
            reducedTransparencyQuery,
            highContrastQuery,
            forcedColorsQuery,
        } = getMediaQueries();
        reducedMotionQuery?.addEventListener?.("change", syncCapture);
        mobileOrTouchQuery?.addEventListener?.("change", syncCapture);
        reducedTransparencyQuery?.addEventListener?.("change", syncCapture);
        highContrastQuery?.addEventListener?.("change", syncCapture);
        forcedColorsQuery?.addEventListener?.("change", syncCapture);
        const unsubscribePressure = subscribeRenderPressure(syncCapture);
        const unsubWasm = isWasmReady() ? null : onWasmReady(syncCapture);
        const unsubscribeBattery = captureScene === "auto" ? subscribeBatteryChanges(syncCapture) : null;

        return () => {
            unsubscribePressure();
            unsubWasm?.();
            unsubscribeBattery?.();
            reducedMotionQuery?.removeEventListener?.("change", syncCapture);
            mobileOrTouchQuery?.removeEventListener?.("change", syncCapture);
            reducedTransparencyQuery?.removeEventListener?.("change", syncCapture);
            highContrastQuery?.removeEventListener?.("change", syncCapture);
            forcedColorsQuery?.removeEventListener?.("change", syncCapture);
        };
    }, [captureScene, syncCapture]);

    useEffect(() => {
        if ((sceneRef?.current ?? wrapperRef.current) !== captureTargetRef.current) syncCapture();
    });

    // A descendant can swap a keyed scene without re-rendering the provider.
    // Watch only the scene's direct siblings, never the captured subtree.
    useEffect(() => {
        const parent = sceneRef?.current?.parentNode;
        if (!parent || typeof MutationObserver === "undefined") return;
        const observer = new MutationObserver(() => {
            if (sceneRef?.current !== captureTargetRef.current) syncCapture();
        });
        observer.observe(parent, { childList: true });
        return () => observer.disconnect();
    }, [sceneRef, sceneElement, syncCapture]);

    useEffect(() => {
        controllerRef.current?.scheduleCapture();
    }, [
        stableDefaults.pixelRatio,
        stableDefaults.radius,
        stableDefaults.pill,
        stableDefaults.sharpness,
        stableDefaults.blur,
        stableDefaults.preset,
    ]);

    useEffect(() => {
        return () => {
            controllerRef.current?.destroy();
            controllerRef.current = null;
        };
    }, []);

    const requestSceneCapture = useCallback(() => {
        if (captureScene === "auto") {
            setForcedCapture(true);
        }
    }, [captureScene]);

    // A consumer can reassign a ref without moving either DOM node. Keep
    // the public callback stable and bind it to the last committed provider.
    const refreshRef = useRef<(() => void) | null>(null);
    useIsomorphicLayoutEffect(() => {
        refreshRef.current = syncCapture;
        return () => { refreshRef.current = null; };
    }, [syncCapture]);
    const refreshCapture = useCallback(() => {
        refreshRef.current?.();
    }, []);

    const contextValue = useMemo<LiquidGlassContextValue>(
        () => ({
            sceneCanvas,
            sceneElement,
            defaults: stableDefaults,
            requestSceneCapture,
            refreshCapture,
        }),
        [sceneCanvas, sceneElement, stableDefaults, requestSceneCapture, refreshCapture],
    );

    return (
        <LiquidGlassContext.Provider value={contextValue}>
            {sceneRef ? (
                children
            ) : (
                <div ref={wrapperRef} className={className} style={{ position: "relative" }}>
                    {children}
                </div>
            )}
        </LiquidGlassContext.Provider>
    );
}

export function useLiquidGlassContext(): LiquidGlassContextValue | null {
    return useContext(LiquidGlassContext);
}
