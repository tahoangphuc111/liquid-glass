import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import {
    mergeGlassOptions,
    serializeLightTiltKey,
} from "../core/config.js";
import { createGlassSwitch } from "../core/switch.js";
import type {
    GlassEngine,
    LiquidGlassSwitchInstance,
    LiquidGlassSwitchOptions,
} from "../core/types.js";
import {
    computeStructuralOptionPatch,
    resolveContextSceneTargets,
    serializeDragBoundsKey,
    serializeSwitchLayerOptionsKey,
    useLiquidGlassContext,
} from "./context.js";

export interface UseGlassSwitchResult {
    engine: GlassEngine;
    value: string;
    activeIndex: number;
    setValue: (value: string, animate?: boolean) => void;
    setActiveIndex: (index: number, animate?: boolean) => void;
    refresh: () => void;
    setLightTilt: (horizontal: number, vertical: number) => void;
}

export function useGlassSwitch(
    targetRef: RefObject<HTMLElement | null>,
    options: LiquidGlassSwitchOptions = {},
): UseGlassSwitchResult {
    const context = useLiquidGlassContext();
    const instanceRef = useRef<LiquidGlassSwitchInstance | null>(null);
    const boundGliderRef = useRef<HTMLElement | null | undefined>(undefined);
    const prevMergedOptionsRef = useRef<LiquidGlassSwitchOptions | null>(null);
    const [engine, setEngine] = useState<GlassEngine>("css");
    const [value, setValueState] = useState<string>(
        options.value ?? options.defaultValue ?? "",
    );
    const [activeIndex, setActiveIndexState] = useState<number>(0);

    const { sceneElement, sceneCanvas } = resolveContextSceneTargets(options, context);
    const controlledValueRef = useRef(options.value);
    controlledValueRef.current = options.value;
    const onChangeRef = useRef(options.onChange);
    onChangeRef.current = options.onChange;
    const onEngineChangeRef = useRef(options.onEngineChange);
    onEngineChangeRef.current = options.onEngineChange;
    const defaultOnEngineChangeRef = useRef(context?.defaults?.onEngineChange);
    defaultOnEngineChangeRef.current = context?.defaults?.onEngineChange;
    const onDragChangeRef = useRef(options.onDragChange);
    onDragChangeRef.current = options.onDragChange;
    const defaultOnDragChangeRef = useRef(context?.defaults?.onDragChange);
    defaultOnDragChangeRef.current = context?.defaults?.onDragChange;

    const handleChange = useCallback(
        (nextValue: string, nextIndex: number, itemElement: HTMLElement) => {
            setValueState(nextValue);
            setActiveIndexState(nextIndex);
            onChangeRef.current?.(nextValue, nextIndex, itemElement);
            if (controlledValueRef.current !== undefined) {
                queueMicrotask(() => {
                    const currentInstance = instanceRef.current;
                    const latestControlled = controlledValueRef.current;
                    if (!currentInstance || latestControlled === undefined) return;
                    if (currentInstance.value !== latestControlled) {
                        currentInstance.update({ value: latestControlled });
                        setValueState(currentInstance.value);
                        setActiveIndexState(currentInstance.activeIndex);
                    }
                });
            }
        },
        [],
    );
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

    const latestMergedOptionsRef = useRef<LiquidGlassSwitchOptions>({});
    latestMergedOptionsRef.current = {
        ...mergeGlassOptions(context?.defaults, options),
        sceneCanvas,
        sceneElement,
        onChange: handleChange,
        onDragChange: handleDragChange,
        onEngineChange: handleEngineChange,
    };

    const syncTargetElement = useCallback(() => {
        const element = targetRef.current;
        if (!element) {
            instanceRef.current?.destroy();
            instanceRef.current = null;
            boundGliderRef.current = undefined;
            prevMergedOptionsRef.current = null;
            return;
        }
        const mergedOptions = latestMergedOptionsRef.current;
        const nextGliderElement = mergedOptions.gliderElement ?? null;
        if (
            !instanceRef.current ||
            instanceRef.current.element !== element ||
            boundGliderRef.current !== nextGliderElement
        ) {
            instanceRef.current?.destroy();
            const instance = createGlassSwitch(element, mergedOptions);
            instanceRef.current = instance;
            boundGliderRef.current = nextGliderElement;
            prevMergedOptionsRef.current = mergedOptions;
            setEngine(instance.engine);
            setValueState(instance.value);
            setActiveIndexState(instance.activeIndex);
        } else {
            const patch = computeStructuralOptionPatch(prevMergedOptionsRef.current, mergedOptions);
            prevMergedOptionsRef.current = mergedOptions;
            if (Object.keys(patch).length > 0) {
                instanceRef.current.update(patch);
            }
            setEngine(instanceRef.current.engine);
            setValueState(instanceRef.current.value);
            setActiveIndexState(instanceRef.current.activeIndex);
        }
    }, [targetRef]);

    useEffect(() => {
        const hasExplicitScene = Boolean(
            options.sceneElement ||
                options.sceneCanvas ||
                context?.defaults?.sceneElement ||
                context?.defaults?.sceneCanvas,
        );
        const mainWantsWebgl = (options.engine ?? context?.defaults?.engine) === "webgl";
        const trackWantsWebgl =
            options.trackOptions?.engine === "webgl" &&
            !options.trackOptions?.sceneElement &&
            !options.trackOptions?.sceneCanvas;
        const gliderWantsWebgl =
            options.gliderOptions?.engine === "webgl" &&
            !options.gliderOptions?.sceneElement &&
            !options.gliderOptions?.sceneCanvas;
        if (
            (mainWantsWebgl || trackWantsWebgl || gliderWantsWebgl) &&
            !hasExplicitScene &&
            context &&
            !context.sceneCanvas
        ) {
            context.requestSceneCapture();
        }
    }, [
        options.engine,
        options.trackOptions?.engine,
        options.trackOptions?.sceneElement,
        options.trackOptions?.sceneCanvas,
        options.gliderOptions?.engine,
        options.gliderOptions?.sceneElement,
        options.gliderOptions?.sceneCanvas,
        options.sceneElement,
        options.sceneCanvas,
        context,
    ]);

    const tiltKey = serializeLightTiltKey(options.lightTilt);
    const dragBoundsKey = serializeDragBoundsKey(options.dragBounds);
    const trackOptionsKey = serializeSwitchLayerOptionsKey(options.trackOptions);
    const gliderOptionsKey = serializeSwitchLayerOptionsKey(options.gliderOptions);

    useEffect(() => {
        syncTargetElement();
    }, [
        syncTargetElement,
        context?.defaults,
        options.value,
        options.defaultValue,
        options.orientation,
        options.itemSelector,
        options.gliderElement,
        trackOptionsKey,
        gliderOptionsKey,
        options.preset,
        options.theme,
        options.surface,
        options.engine,
        options.thickness,
        options.bezel,
        options.adaptiveRefraction,
        options.refractionDirection,
        options.refractionEdgeFade,
        options.maxRefractionPx,
        options.scaleRatio,
        options.maxScaleMultiplier,
        options.blur,
        options.ior,
        options.radius,
        options.cornerStyle,
        options.pill,
        options.hollow,
        options.alwaysOn,
        options.coreFilter,
        options.tintColor,
        options.tintOpacity,
        options.highlight,
        tiltKey,
        options.pixelRatio,
        options.sharpness,
        options.saturation,
        options.chromaticAberration,
        options.abbeNumber,
        options.interactive,
        options.draggable,
        dragBoundsKey,
        options.coalesce,
        options.injectStyles,
        options.styleNonce,
        sceneCanvas,
        sceneElement,
    ]);

    useEffect(() => {
        const currentEl = targetRef.current;
        const boundEl = instanceRef.current?.element ?? null;
        if (currentEl !== boundEl) {
            syncTargetElement();
        }
    });

    useEffect(() => {
        return () => {
            instanceRef.current?.destroy();
            instanceRef.current = null;
            boundGliderRef.current = undefined;
            prevMergedOptionsRef.current = null;
        };
    }, []);

    const setValue = useCallback((nextValue: string, animate = true) => {
        const instance = instanceRef.current;
        if (!instance) {
            return;
        }
        instance.setValue(nextValue, animate);
        setValueState(instance.value);
        setActiveIndexState(instance.activeIndex);
    }, []);

    const setActiveIndex = useCallback((nextIndex: number, animate = true) => {
        const instance = instanceRef.current;
        if (!instance) {
            return;
        }
        instance.setActiveIndex(nextIndex, animate);
        setValueState(instance.value);
        setActiveIndexState(instance.activeIndex);
    }, []);

    const refresh = useCallback(() => {
        const instance = instanceRef.current;
        if (!instance) return;
        instance.refresh();
        setValueState(instance.value);
        setActiveIndexState(instance.activeIndex);
    }, []);

    const setLightTilt = useCallback((horizontal: number, vertical: number) => {
        instanceRef.current?.setLightTilt?.(horizontal, vertical);
    }, []);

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
