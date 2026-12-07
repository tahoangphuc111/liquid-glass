import {
    useCallback,
    useEffect,
    useLayoutEffect,
    useRef,
    useState,
    type RefObject,
} from "react";

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;
import {
    mergeGlassOptions,
    serializeLightTiltKey,
} from "../core/config.js";
import { createGlassSlider } from "../core/slider.js";
import type {
    GlassEngine,
    LiquidGlassSliderInstance,
    LiquidGlassSliderOptions,
} from "../core/types.js";
import {
    computeStructuralOptionPatch,
    resolveContextSceneTargets,
    serializeDragBoundsKey,
    useLiquidGlassContext,
} from "./context.js";

export interface UseGlassSliderResult {
    engine: GlassEngine;
    value: number;
    setValue: (value: number, animate?: boolean) => void;
    refresh: () => void;
    setLightTilt: (horizontal: number, vertical: number) => void;
}

export function useGlassSlider(
    inputRef: RefObject<HTMLInputElement | null>,
    options: LiquidGlassSliderOptions & { value?: number | string | readonly string[] } = {},
): UseGlassSliderResult {
    const context = useLiquidGlassContext();
    const instanceRef = useRef<LiquidGlassSliderInstance | null>(null);
    const prevMergedOptionsRef = useRef<LiquidGlassSliderOptions | null>(null);
    const [engine, setEngine] = useState<GlassEngine>("css");
    const [value, setValueState] = useState<number>(0);

    const { value: controlledValue, ...sliderOptions } = options;
    const controlledValueRef = useRef(controlledValue);
    controlledValueRef.current = controlledValue;

    const { sceneElement, sceneCanvas } = resolveContextSceneTargets(sliderOptions, context);
    const onChangeRef = useRef(sliderOptions.onChange);
    onChangeRef.current = sliderOptions.onChange;
    const onEngineChangeRef = useRef(sliderOptions.onEngineChange);
    onEngineChangeRef.current = sliderOptions.onEngineChange;
    const defaultOnEngineChangeRef = useRef(context?.defaults?.onEngineChange);
    defaultOnEngineChangeRef.current = context?.defaults?.onEngineChange;
    const onDragChangeRef = useRef(sliderOptions.onDragChange);
    onDragChangeRef.current = sliderOptions.onDragChange;
    const defaultOnDragChangeRef = useRef(context?.defaults?.onDragChange);
    defaultOnDragChangeRef.current = context?.defaults?.onDragChange;

    const handleChange = useCallback((nextValue: number, inputElement: HTMLInputElement) => {
        setValueState(nextValue);
        onChangeRef.current?.(nextValue, inputElement);
        if (controlledValueRef.current !== undefined) {
            queueMicrotask(() => {
                const currentInstance = instanceRef.current;
                const latestControlled = controlledValueRef.current;
                if (!currentInstance || latestControlled === undefined) return;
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
                    currentInstance.refresh();
                    setValueState(currentInstance.value);
                }
            });
        }
    }, []);
    const handleDragChange = useCallback(
        (offsetX: number, offsetY: number, isDragging: boolean) => {
            const dragCallback = onDragChangeRef.current ?? defaultOnDragChangeRef.current;
            dragCallback?.(offsetX, offsetY, isDragging);
        },
        [],
    );
    const handleEngineChange = useCallback((nextEngine: GlassEngine) => {
        setEngine(nextEngine);
        const engineCallback = onEngineChangeRef.current ?? defaultOnEngineChangeRef.current;
        engineCallback?.(nextEngine);
    }, []);

    const latestMergedOptionsRef = useRef<LiquidGlassSliderOptions>({});
    latestMergedOptionsRef.current = {
        ...mergeGlassOptions(context?.defaults, sliderOptions),
        sceneCanvas,
        sceneElement,
        onChange: handleChange,
        onDragChange: handleDragChange,
        onEngineChange: handleEngineChange,
    };

    const syncTargetElement = useCallback(() => {
        const element = inputRef.current;
        if (!element) {
            instanceRef.current?.destroy();
            instanceRef.current = null;
            prevMergedOptionsRef.current = null;
            return;
        }
        const mergedOptions = latestMergedOptionsRef.current;
        if (!instanceRef.current || instanceRef.current.element !== element) {
            instanceRef.current?.destroy();
            const instance = createGlassSlider(element, mergedOptions);
            instanceRef.current = instance;
            prevMergedOptionsRef.current = mergedOptions;
            setEngine(instance.engine);
            setValueState(instance.value);
        } else {
            const patch = computeStructuralOptionPatch(prevMergedOptionsRef.current, mergedOptions);
            prevMergedOptionsRef.current = mergedOptions;
            if (Object.keys(patch).length > 0) {
                instanceRef.current.update(patch);
            }
            setEngine(instanceRef.current.engine);
            setValueState(instanceRef.current.value);
        }
    }, [inputRef]);

    useEffect(() => {
        const hasExplicitScene = Boolean(
            sliderOptions.sceneElement ||
                sliderOptions.sceneCanvas ||
                context?.defaults?.sceneElement ||
                context?.defaults?.sceneCanvas,
        );
        if (
            (sliderOptions.engine ?? context?.defaults?.engine) === "webgl" &&
            !hasExplicitScene &&
            context &&
            !context.sceneCanvas
        ) {
            context.requestSceneCapture();
        }
    }, [sliderOptions.engine, sliderOptions.sceneElement, sliderOptions.sceneCanvas, context]);

    const tiltKey = serializeLightTiltKey(sliderOptions.lightTilt);
    const dragBoundsKey = serializeDragBoundsKey(sliderOptions.dragBounds);

    useEffect(() => {
        syncTargetElement();
    }, [
        syncTargetElement,
        context?.defaults,
        sliderOptions.orientation,
        sliderOptions.preset,
        sliderOptions.theme,
        sliderOptions.surface,
        sliderOptions.engine,
        sliderOptions.thickness,
        sliderOptions.bezel,
        sliderOptions.adaptiveRefraction,
        sliderOptions.refractionDirection,
        sliderOptions.refractionEdgeFade,
        sliderOptions.maxRefractionPx,
        sliderOptions.scaleRatio,
        sliderOptions.maxScaleMultiplier,
        sliderOptions.blur,
        sliderOptions.ior,
        sliderOptions.radius,
        sliderOptions.cornerStyle,
        sliderOptions.pill,
        sliderOptions.hollow,
        sliderOptions.alwaysOn,
        sliderOptions.coreFilter,
        sliderOptions.tintColor,
        sliderOptions.tintOpacity,
        sliderOptions.highlight,
        tiltKey,
        sliderOptions.pixelRatio,
        sliderOptions.sharpness,
        sliderOptions.saturation,
        sliderOptions.chromaticAberration,
        sliderOptions.abbeNumber,
        sliderOptions.interactive,
        sliderOptions.draggable,
        dragBoundsKey,
        sliderOptions.coalesce,
        sliderOptions.injectStyles,
        sliderOptions.styleNonce,
        sceneCanvas,
        sceneElement,
    ]);

    useEffect(() => {
        const currentEl = inputRef.current;
        const boundEl = instanceRef.current?.element ?? null;
        if (currentEl !== boundEl) {
            syncTargetElement();
        }
    });

    useIsomorphicLayoutEffect(() => {
        return () => {
            instanceRef.current?.destroy();
            instanceRef.current = null;
            prevMergedOptionsRef.current = null;
        };
    }, []);

    const setValue = useCallback((nextValue: number, animate = true) => {
        const instance = instanceRef.current;
        if (!instance) return;
        instance.setValue(nextValue, animate);
        setValueState(instance.value);
    }, []);

    const refresh = useCallback(() => {
        const instance = instanceRef.current;
        if (!instance) return;
        instance.refresh();
        setValueState(instance.value);
    }, []);

    const setLightTilt = useCallback((horizontal: number, vertical: number) => {
        instanceRef.current?.setLightTilt?.(horizontal, vertical);
    }, []);

    return {
        engine,
        value,
        setValue,
        refresh,
        setLightTilt,
    };
}
