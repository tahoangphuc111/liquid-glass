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
import { createGlassSwitch } from "../core/switch.js";
import type {
    GlassEngine,
    LiquidGlassSwitchInstance,
    LiquidGlassSwitchOptions,
} from "../core/types.js";
import {
    computeStructuralOptionPatch,
    resolveVueContextSceneTargets,
    snapshotGlassOptions,
    useLiquidGlassContext,
} from "./context.js";

export interface UseVueGlassSwitchResult {
    engine: Ref<GlassEngine>;
    value: Ref<string>;
    activeIndex: Ref<number>;
    setValue: (value: string, animate?: boolean) => void;
    setActiveIndex: (index: number, animate?: boolean) => void;
    refresh: () => void;
    setLightTilt: (horizontal: number, vertical: number) => void;
}

export function useGlassSwitch(
    targetRef: Ref<HTMLElement | null>,
    options: MaybeRefOrGetter<LiquidGlassSwitchOptions> = {},
): UseVueGlassSwitchResult {
    const context = useLiquidGlassContext();
    const initialOptions = toValue(options);
    const engine = ref<GlassEngine>("css");
    const value = ref<string>(initialOptions.value ?? initialOptions.defaultValue ?? "");
    const activeIndex = ref<number>(0);
    let instance: LiquidGlassSwitchInstance | null = null;
    let boundGliderElement: HTMLElement | null | undefined = undefined;
    let prevMergedOptions: LiquidGlassSwitchOptions | null = null;

    const handleChange = (nextValue: string, nextIndex: number, itemElement: HTMLElement) => {
        value.value = nextValue;
        activeIndex.value = nextIndex;
        const currentOptions = toValue(options);
        currentOptions.onChange?.(nextValue, nextIndex, itemElement);
        if (currentOptions.value !== undefined) {
            queueMicrotask(() => {
                if (!instance) return;
                const latestControlled = toValue(options).value;
                if (latestControlled === undefined) return;
                if (instance.value !== latestControlled) {
                    instance.update({ value: latestControlled });
                    value.value = instance.value;
                    activeIndex.value = instance.activeIndex;
                }
            });
        }
    };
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
            boundGliderElement = undefined;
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
        const mainWantsWebgl = (currentOptions.engine ?? defaultOptions?.engine) === "webgl";
        const trackWantsWebgl =
            currentOptions.trackOptions?.engine === "webgl" &&
            !currentOptions.trackOptions?.sceneElement &&
            !currentOptions.trackOptions?.sceneCanvas;
        const gliderWantsWebgl =
            currentOptions.gliderOptions?.engine === "webgl" &&
            !currentOptions.gliderOptions?.sceneElement &&
            !currentOptions.gliderOptions?.sceneCanvas;
        if (
            (mainWantsWebgl || trackWantsWebgl || gliderWantsWebgl) &&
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
        const mergedOptions: LiquidGlassSwitchOptions = snapshotGlassOptions({
            ...mergeGlassOptions(defaultOptions, currentOptions),
            sceneCanvas,
            sceneElement,
            onChange: handleChange,
            onDragChange: handleDragChange,
            onEngineChange: handleEngineChange,
        });

        const nextGliderElement = mergedOptions.gliderElement ?? null;
        if (
            !instance ||
            instance.element !== element ||
            boundGliderElement !== nextGliderElement
        ) {
            instance?.destroy();
            instance = createGlassSwitch(element, mergedOptions);
            boundGliderElement = nextGliderElement;
            prevMergedOptions = mergedOptions;
            engine.value = instance.engine;
            value.value = instance.value;
            activeIndex.value = instance.activeIndex;
        } else {
            const patch = computeStructuralOptionPatch(prevMergedOptions, mergedOptions);
            prevMergedOptions = mergedOptions;
            if (Object.keys(patch).length > 0) {
                instance.update(patch);
            }
            engine.value = instance.engine;
            value.value = instance.value;
            activeIndex.value = instance.activeIndex;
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
        instance?.destroy();
        instance = null;
        boundGliderElement = undefined;
        prevMergedOptions = null;
    });

    const setValue = (nextValue: string, animate = true) => {
        if (!instance) {
            return;
        }
        instance.setValue(nextValue, animate);
        value.value = instance.value;
        activeIndex.value = instance.activeIndex;
    };

    const setActiveIndex = (nextIndex: number, animate = true) => {
        if (!instance) {
            return;
        }
        instance.setActiveIndex(nextIndex, animate);
        value.value = instance.value;
        activeIndex.value = instance.activeIndex;
    };

    const refresh = () => {
        if (!instance) return;
        instance.refresh();
        value.value = instance.value;
        activeIndex.value = instance.activeIndex;
    };

    const setLightTilt = (horizontal: number, vertical: number) => {
        instance?.setLightTilt?.(horizontal, vertical);
    };

    return {
        engine,
        value,
        activeIndex,
        setValue,
        setActiveIndex,
        refresh,
        setLightTilt,
    };
}
