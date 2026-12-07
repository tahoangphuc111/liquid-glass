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
import { createGlassSlider } from "../core/slider.js";
import type {
    GlassEngine,
    LiquidGlassSliderInstance,
    LiquidGlassSliderOptions,
} from "../core/types.js";
import {
    computeStructuralOptionPatch,
    resolveVueContextSceneTargets,
    snapshotGlassOptions,
    useLiquidGlassContext,
} from "./context.js";

export interface UseVueGlassSliderResult {
    engine: Ref<GlassEngine>;
    value: Ref<number>;
    setValue: (value: number, animate?: boolean) => void;
    refresh: () => void;
    setLightTilt: (horizontal: number, vertical: number) => void;
}

type VueGlassSliderInputOptions = LiquidGlassSliderOptions & {
    modelValue?: number | string;
    value?: number | string;
};

function resolveControlledSliderValue(
    options: VueGlassSliderInputOptions,
): number | string | undefined {
    return options.modelValue ?? options.value;
}

export function useGlassSlider(
    inputRef: Ref<HTMLInputElement | null>,
    options: MaybeRefOrGetter<VueGlassSliderInputOptions> = {},
): UseVueGlassSliderResult {
    const context = useLiquidGlassContext();
    const engine = ref<GlassEngine>("css");
    const value = ref<number>(0);
    let instance: LiquidGlassSliderInstance | null = null;
    let prevMergedOptions: LiquidGlassSliderOptions | null = null;

    const handleChange = (nextValue: number, inputElement: HTMLInputElement) => {
        value.value = nextValue;
        const currentOptions = toValue(options);
        currentOptions.onChange?.(nextValue, inputElement);
        if (resolveControlledSliderValue(currentOptions) !== undefined) {
            queueMicrotask(() => {
                if (!instance) return;
                const latestControlled = resolveControlledSliderValue(toValue(options));
                if (latestControlled === undefined) return;
                const expectedValue = String(latestControlled);
                const numericControlled =
                    expectedValue.trim() !== "" ? Number(expectedValue) : Number.NaN;
                const inputChanged = inputElement.value !== expectedValue;
                const valueDesynced =
                    inputChanged ||
                    (Number.isFinite(numericControlled) && numericControlled !== nextValue);
                if (valueDesynced) {
                    if (inputChanged) {
                        inputElement.value = expectedValue;
                    }
                    instance.refresh();
                    value.value = instance.value;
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
        const element = inputRef.value;
        if (!element) {
            instance?.destroy();
            instance = null;
            prevMergedOptions = null;
            return;
        }

        const {
            modelValue: _ignoredModelValue,
            value: _ignoredValue,
            ...currentOptions
        } = toValue(options);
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
        const mergedOptions: LiquidGlassSliderOptions = snapshotGlassOptions({
            ...mergeGlassOptions(defaultOptions, currentOptions),
            sceneCanvas,
            sceneElement,
            onChange: handleChange,
            onDragChange: handleDragChange,
            onEngineChange: handleEngineChange,
        });

        if (!instance || instance.element !== element) {
            instance?.destroy();
            instance = createGlassSlider(element, mergedOptions);
            prevMergedOptions = mergedOptions;
            engine.value = instance.engine;
            value.value = instance.value;
        } else {
            const patch = computeStructuralOptionPatch(prevMergedOptions, mergedOptions);
            prevMergedOptions = mergedOptions;
            if (Object.keys(patch).length > 0) {
                instance.update(patch);
            }
            engine.value = instance.engine;
            value.value = instance.value;
        }
    };

    onMounted(syncInstance);

    watch(
        [
            inputRef,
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
        prevMergedOptions = null;
    });

    const setValue = (nextValue: number, animate = true) => {
        if (!instance) return;
        instance.setValue(nextValue, animate);
        value.value = instance.value;
    };

    const refresh = () => {
        if (!instance) return;
        instance.refresh();
        value.value = instance.value;
    };

    const setLightTilt = (horizontal: number, vertical: number) => {
        instance?.setLightTilt?.(horizontal, vertical);
    };

    return {
        engine,
        value,
        setValue,
        refresh,
        setLightTilt,
    };
}
