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
    let disposed = false;
    let instance: LiquidGlassSliderInstance | null = null;
    let prevMergedOptions: LiquidGlassSliderOptions | null = null;
    let previousInput: string | undefined;
    let wrapperTail: ChildNode | null = null;

    const releaseSlider = () => {
        const previous = instance;
        instance = null;
        // Vue patches a component root inside its current DOM parent. When the
        // range was that root, its replacement (even a v-if comment) landed
        // after the slider chrome, inside the wrapper about to be removed.
        const wrapper = wrapperTail?.parentNode;
        if (wrapper?.parentNode && previous && !previous.element.parentNode) {
            while (wrapperTail?.nextSibling) {
                wrapper.parentNode.insertBefore(wrapperTail.nextSibling, wrapper);
            }
        }
        wrapperTail = null;
        previous?.destroy();
    };

    const syncValue = () => {
        if (instance) value.value = instance.value;
    };

    const handleChange = (nextValue: number, inputElement: HTMLInputElement) => {
        value.value = nextValue;
        const owner = instance;
        const currentOptions = toValue(options);
        currentOptions.onChange?.(nextValue, inputElement);
        if (resolveControlledSliderValue(currentOptions) !== undefined) {
            queueMicrotask(() => {
                if (!instance || instance !== owner) return;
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
                    syncValue();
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
            releaseSlider();
            prevMergedOptions = null;
            return;
        }

        const {
            modelValue,
            value: inputValue,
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

        const controlled = modelValue ?? inputValue;
        const controlledInput = controlled === undefined ? undefined : String(controlled);
        const valueChanged = previousInput !== controlledInput;
        previousInput = controlledInput;
        // Native range inputs clamp assignments. Read the resulting value from the controller.
        if (controlledInput !== undefined && element.value !== controlledInput) {
            element.value = controlledInput;
        }
        if (!instance || instance.element !== element) {
            releaseSlider();
            if (disposed) return;
            const created = createGlassSlider(element, mergedOptions);
            if (disposed) return created.destroy();
            instance = created;
            wrapperTail = element.previousSibling;
            prevMergedOptions = mergedOptions;
            engine.value = instance.engine;
            syncValue();
        } else {
            const patch = computeStructuralOptionPatch(prevMergedOptions, mergedOptions);
            // A source-only slider patch clears the previously supplied canvas.
            if ("sceneElement" in patch && mergedOptions.sceneCanvas) {
                patch.sceneCanvas = mergedOptions.sceneCanvas;
            }
            prevMergedOptions = mergedOptions;
            if (Object.keys(patch).length > 0) {
                instance.update(patch);
            }
            if (valueChanged) instance?.refresh();
            if (!instance) return;
            engine.value = instance.engine;
            syncValue();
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
        disposed = true;
        releaseSlider();
        prevMergedOptions = null;
    });

    const setValue = (nextValue: number, animate = true) => {
        if (!instance) return;
        instance.setValue(nextValue, animate);
        syncValue();
    };

    const refresh = () => {
        if (!instance) return;
        instance.refresh();
        syncValue();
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
