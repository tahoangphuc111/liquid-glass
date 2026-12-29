import {
    defineComponent,
    h,
    inject,
    onBeforeUnmount,
    onMounted,
    provide,
    ref,
    shallowRef,
    toRaw,
    watch,
    type InjectionKey,
    type PropType,
    type Ref,
} from "vue";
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

export interface VueLiquidGlassContext {
    sceneCanvas: Ref<HTMLCanvasElement | null>;
    sceneElement: Ref<HTMLElement | null>;
    defaults: Ref<Partial<LiquidGlassOptions>>;
    requestSceneCapture: () => void;
    refreshCapture: () => void;
}

export const LIQUID_GLASS_INJECTION_KEY: InjectionKey<VueLiquidGlassContext> =
    Symbol("LiquidGlassContext");

export function useLiquidGlassContext(): VueLiquidGlassContext | null {
    return inject(LIQUID_GLASS_INJECTION_KEY, null);
}

function isPlainDragBoundsObject(
    bounds: LiquidGlassOptions["dragBounds"],
): bounds is {
    readonly minX?: number;
    readonly maxX?: number;
    readonly minY?: number;
    readonly maxY?: number;
} {
    return typeof bounds === "object" && bounds !== null && !("nodeType" in bounds);
}

function areDragBoundsEqual(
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

function snapshotLightTilt(
    lightTilt: LiquidGlassOptions["lightTilt"],
): LiquidGlassOptions["lightTilt"] {
    if (lightTilt && typeof lightTilt === "object") {
        return {
            horizontal: lightTilt.horizontal,
            vertical: lightTilt.vertical,
        };
    }
    return lightTilt;
}

function unwrapDomNode<T>(value: T): T {
    if (value && typeof value === "object") {
        return toRaw(value);
    }
    return value;
}

function snapshotSwitchLayerOptions(
    layerOptions: LiquidGlassSwitchLayerOptions | undefined,
): LiquidGlassSwitchLayerOptions | undefined {
    if (!layerOptions || typeof layerOptions !== "object") {
        return layerOptions;
    }
    const clone: LiquidGlassSwitchLayerOptions = { ...layerOptions };
    if (clone.lightTilt && typeof clone.lightTilt === "object") {
        clone.lightTilt = snapshotLightTilt(clone.lightTilt);
    }
    if (clone.sceneElement) {
        clone.sceneElement = unwrapDomNode(clone.sceneElement);
    }
    if (clone.sceneCanvas) {
        clone.sceneCanvas = unwrapDomNode(clone.sceneCanvas);
    }
    return clone;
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

export function snapshotGlassOptions<T extends LiquidGlassOptions>(options: T): T {
    const clone: Record<string, unknown> = { ...(options as Record<string, unknown>) };
    if (clone.lightTilt && typeof clone.lightTilt === "object") {
        clone.lightTilt = snapshotLightTilt(clone.lightTilt as LiquidGlassOptions["lightTilt"]);
    }
    if (isPlainDragBoundsObject(clone.dragBounds as LiquidGlassOptions["dragBounds"])) {
        clone.dragBounds = { ...(clone.dragBounds as Record<string, unknown>) };
    } else if (clone.dragBounds && typeof clone.dragBounds === "object") {
        clone.dragBounds = unwrapDomNode(clone.dragBounds);
    }
    if (clone.sceneElement && typeof clone.sceneElement === "object") {
        clone.sceneElement = unwrapDomNode(clone.sceneElement);
    }
    if (clone.sceneCanvas && typeof clone.sceneCanvas === "object") {
        clone.sceneCanvas = unwrapDomNode(clone.sceneCanvas);
    }
    if (clone.gliderElement && typeof clone.gliderElement === "object") {
        clone.gliderElement = unwrapDomNode(clone.gliderElement);
    }
    if (clone.trackOptions && typeof clone.trackOptions === "object") {
        clone.trackOptions = snapshotSwitchLayerOptions(
            clone.trackOptions as LiquidGlassSwitchLayerOptions,
        );
    }
    if (clone.gliderOptions && typeof clone.gliderOptions === "object") {
        clone.gliderOptions = snapshotSwitchLayerOptions(
            clone.gliderOptions as LiquidGlassSwitchLayerOptions,
        );
    }
    return clone as T;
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

export function resolveVueContextSceneTargets(
    options: Pick<LiquidGlassOptions, "sceneElement" | "sceneCanvas">,
    context: VueLiquidGlassContext | null,
): { sceneElement: HTMLElement | null; sceneCanvas: HTMLCanvasElement | null } {
    const defaults = context?.defaults.value;
    const optionSceneElement = unwrapDomNode(options.sceneElement ?? null);
    const optionSceneCanvas = unwrapDomNode(options.sceneCanvas ?? null);
    const defaultSceneElement = unwrapDomNode(defaults?.sceneElement ?? null);
    const defaultSceneCanvas = unwrapDomNode(defaults?.sceneCanvas ?? null);
    const contextSceneElement = unwrapDomNode(context?.sceneElement.value ?? null);
    const contextSceneCanvas = unwrapDomNode(context?.sceneCanvas.value ?? null);
    const sceneElement =
        optionSceneElement ?? defaultSceneElement ?? contextSceneElement ?? null;
    const hasChildExplicitSceneElement = Boolean(
        optionSceneElement && optionSceneElement !== defaultSceneElement,
    );
    const explicitSceneElement = optionSceneElement ?? defaultSceneElement ?? null;
    const hasExplicitSceneElement = Boolean(
        explicitSceneElement && explicitSceneElement !== contextSceneElement,
    );
    const sceneCanvas =
        optionSceneCanvas ??
        (hasChildExplicitSceneElement ? null : defaultSceneCanvas) ??
        (hasExplicitSceneElement ? null : contextSceneCanvas ?? null);
    return { sceneElement, sceneCanvas };
}

export const LiquidGlassProvider = defineComponent({
    name: "LiquidGlassProvider",
    props: {
        sceneRef: {
            type: Object as PropType<Ref<HTMLElement | null> | undefined>,
            default: undefined,
        },
        sceneElement: {
            type: Object as PropType<HTMLElement | null>,
            default: null,
        },
        captureScene: {
            type: String as PropType<"auto" | "always" | "never">,
            default: "auto",
        },
        defaults: {
            type: Object as PropType<Partial<LiquidGlassOptions>>,
            default: () => ({}),
        },
    },
    setup(props, { slots }) {
        const wrapperRef = ref<HTMLElement | null>(null);
        const sceneCanvas = shallowRef<HTMLCanvasElement | null>(null);
        const activeSceneEl = shallowRef<HTMLElement | null>(null);
        const defaultsRef = shallowRef<Partial<LiquidGlassOptions>>(props.defaults);
        const forcedCapture = ref(false);
        let controller: SceneCaptureController | null = null;

        watch(
            () => props.defaults,
            (nextDefaults) => {
                defaultsRef.value = nextDefaults;
            },
            { deep: true },
        );

        const shouldCaptureNow = () => {
            if (props.captureScene === "never" || shouldUseLiteGlass(defaultsRef.value.engine)) return false;
            if (props.captureScene === "always") return true;
            return canUseWebglRefraction() && (forcedCapture.value || !canUseSvgGlass());
        };

        const syncCapture = () => {
            const target = props.sceneRef?.value ?? props.sceneElement ?? wrapperRef.value;
            if (!target || !shouldCaptureNow()) {
                controller?.destroy();
                controller = null;
                sceneCanvas.value = null;
                activeSceneEl.value = target ?? null;
                return;
            }

            if (controller && controller.source === target) {
                activeSceneEl.value = target;
                controller.scheduleCapture();
                return;
            }

            controller?.destroy();
            sceneCanvas.value = null;
            controller = acquireSharedSceneCapture(target, () => {
                const sharpness = resolveSceneCaptureSharpness(defaultsRef.value);
                return {
                    pixelRatio: defaultsRef.value.pixelRatio,
                    radius: defaultsRef.value.pill ? 9999 : defaultsRef.value.radius,
                    ...(sharpness > 0 ? { sharpness } : {}),
                };
            });
            activeSceneEl.value = target;
            controller.subscribe((canvas, sourceEl) => {
                sceneCanvas.value = canvas;
                activeSceneEl.value = sourceEl;
            });
        };

        watch(
            [
                () => props.sceneRef?.value,
                () => props.sceneElement,
                () => props.captureScene,
                () => defaultsRef.value.engine,
                forcedCapture,
            ],
            syncCapture,
            { flush: "post" },
        );
        watch(
            [
                () => defaultsRef.value.pixelRatio,
                () => defaultsRef.value.radius,
                () => defaultsRef.value.pill,
                () => defaultsRef.value.sharpness,
                () => defaultsRef.value.blur,
                () => defaultsRef.value.preset,
            ],
            () => controller?.scheduleCapture(),
        );

        let unsubscribePressure: (() => void) | null = null;
        let unsubWasm: (() => void) | null = null;
        let unsubscribeBattery: (() => void) | null = null;
        let isMounted = false;

        const syncBatterySubscription = () => {
            unsubscribeBattery?.();
            unsubscribeBattery = null;
            if (isMounted && props.captureScene === "auto") {
                unsubscribeBattery = subscribeBatteryChanges(syncCapture);
            }
        };

        watch(() => props.captureScene, syncBatterySubscription);

        onMounted(() => {
            isMounted = true;
            unsubscribePressure = subscribeRenderPressure(syncCapture);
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
            if (!isWasmReady()) {
                unsubWasm = onWasmReady(syncCapture);
            }
            syncBatterySubscription();
        });

        onBeforeUnmount(() => {
            isMounted = false;
            unsubscribePressure?.();
            unsubWasm?.();
            unsubWasm = null;
            unsubscribeBattery?.();
            unsubscribeBattery = null;
            const {
                reducedMotionQuery,
                mobileOrTouchQuery,
                reducedTransparencyQuery,
                highContrastQuery,
                forcedColorsQuery,
            } = getMediaQueries();
            reducedMotionQuery?.removeEventListener?.("change", syncCapture);
            mobileOrTouchQuery?.removeEventListener?.("change", syncCapture);
            reducedTransparencyQuery?.removeEventListener?.("change", syncCapture);
            highContrastQuery?.removeEventListener?.("change", syncCapture);
            forcedColorsQuery?.removeEventListener?.("change", syncCapture);
            controller?.destroy();
            controller = null;
        });

        provide(LIQUID_GLASS_INJECTION_KEY, {
            sceneCanvas,
            sceneElement: activeSceneEl,
            defaults: defaultsRef,
            requestSceneCapture: () => {
                if (props.captureScene === "auto") {
                    forcedCapture.value = true;
                }
            },
            refreshCapture: () => {
                controller?.scheduleCapture();
            },
        });

        return () => {
            if (props.sceneRef || props.sceneElement) {
                return slots.default?.() ?? null;
            }
            return h(
                "div",
                {
                    ref: wrapperRef,
                    style: { position: "relative" },
                },
                slots.default?.(),
            );
        };
    },
});
