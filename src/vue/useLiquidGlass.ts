import {
    onBeforeUnmount,
    onMounted,
    ref,
    toValue,
    watch,
    type MaybeRefOrGetter,
    type Ref,
} from "vue";
import { mergeGlassOptions } from "../core/config.js";
import { createLiquidGlass } from "../core/controller.js";
import type {
    GlassEngine,
    LiquidGlassInstance,
    LiquidGlassOptions,
} from "../core/types.js";
import {
    computeStructuralOptionPatch,
    resolveVueContextSceneTargets,
    snapshotGlassOptions,
    useLiquidGlassContext,
} from "./context.js";

export interface UseVueLiquidGlassResult {
    engine: Ref<GlassEngine>;
    refresh: () => void;
    setLightTilt: (horizontal: number, vertical: number) => void;
    setDragOffset: (offsetX: number, offsetY: number, animate?: boolean) => void;
}

export function useLiquidGlass(
    targetRef: Ref<HTMLElement | null>,
    options: MaybeRefOrGetter<LiquidGlassOptions> = {},
): UseVueLiquidGlassResult {
    const context = useLiquidGlassContext();
    const engine = ref<GlassEngine>("css");
    let disposed = false;
    let instance: LiquidGlassInstance | null = null;
    let prevMergedOptions: LiquidGlassOptions | null = null;

    const handleDragChange = (offsetX: number, offsetY: number, isDragging: boolean) => {
        const dragCallback =
            toValue(options).onDragChange ?? context?.defaults.value?.onDragChange;
        dragCallback?.(offsetX, offsetY, isDragging);
    };
    const handleEngineChange = (nextEngine: GlassEngine) => {
        engine.value = nextEngine;
        const engineCallback =
            toValue(options).onEngineChange ?? context?.defaults.value?.onEngineChange;
        engineCallback?.(nextEngine);
    };

    const syncInstance = () => {
        const element = targetRef.value;
        if (!element) {
            instance?.destroy();
            instance = null;
            prevMergedOptions = null;
            return;
        }

        const currentOptions = toValue(options);
        const defaultOptions = context?.defaults.value;
        const hasExplicitScene = Boolean(
            currentOptions.sceneElement ||
                currentOptions.sceneCanvas ||
                defaultOptions?.sceneElement ||
                defaultOptions?.sceneCanvas,
        );
        if (
            (currentOptions.engine ?? defaultOptions?.engine) === "webgl" &&
            !hasExplicitScene &&
            context &&
            !context.sceneCanvas.value
        ) {
            context.requestSceneCapture();
        }

        const { sceneElement, sceneCanvas } = resolveVueContextSceneTargets(
            currentOptions,
            context,
        );
        const mergedOptions: LiquidGlassOptions = snapshotGlassOptions({
            ...mergeGlassOptions(defaultOptions, currentOptions),
            sceneCanvas,
            sceneElement,
            onDragChange: handleDragChange,
            onEngineChange: handleEngineChange,
        });

        if (!instance || instance.element !== element) {
            instance?.destroy();
            instance = null;
            if (disposed) return;
            const created = createLiquidGlass(element, mergedOptions);
            // The initial engine callback may synchronously unmount this owner.
            if (disposed) return created.destroy();
            instance = created;
            prevMergedOptions = mergedOptions;
            engine.value = instance.engine;
        } else {
            const patch = computeStructuralOptionPatch(prevMergedOptions, mergedOptions);
            prevMergedOptions = mergedOptions;
            if (Object.keys(patch).length > 0) {
                instance.update(patch);
                if (!instance) return;
            }
            engine.value = instance.engine;
        }
    };

    onMounted(syncInstance);

    watch(
        [
            targetRef,
            () => toValue(options),
            () => context?.sceneCanvas.value,
            () => context?.sceneElement.value,
            () => context?.defaults.value,
        ],
        syncInstance,
        { deep: true, flush: "post" },
    );

    onBeforeUnmount(() => {
        disposed = true;
        instance?.destroy();
        instance = null;
        prevMergedOptions = null;
    });

    const refresh = () => {
        instance?.refresh();
    };

    const setLightTilt = (horizontal: number, vertical: number) => {
        instance?.setLightTilt?.(horizontal, vertical);
    };

    const setDragOffset = (offsetX: number, offsetY: number, animate = true) => {
        instance?.setDragOffset?.(offsetX, offsetY, animate);
    };

    return { engine, refresh, setLightTilt, setDragOffset };
}
