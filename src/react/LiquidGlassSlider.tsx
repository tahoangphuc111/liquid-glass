import {
    forwardRef,
    useCallback,
    useEffect,
    useRef,
    type InputHTMLAttributes,
} from "react";
import type { LiquidGlassSliderOptions } from "../core/types.js";
import { useGlassSlider } from "./useGlassSlider.js";

export type LiquidGlassSliderProps = LiquidGlassSliderOptions &
    Omit<InputHTMLAttributes<HTMLInputElement>, keyof LiquidGlassSliderOptions | "type"> & {
        onValueChange?: (value: number, input: HTMLInputElement) => void;
    };

export const LiquidGlassSlider = forwardRef<HTMLInputElement, LiquidGlassSliderProps>(
    function LiquidGlassSlider(
        {
            orientation,
            onChange,
            onValueChange,
            preset,
            theme,
            surface,
            engine,
            thickness,
            bezel,
            adaptiveRefraction,
            refractionDirection,
            refractionEdgeFade,
            maxRefractionPx,
            scaleRatio,
            maxScaleMultiplier,
            blur,
            ior,
            radius,
            cornerStyle,
            pill,
            hollow,
            alwaysOn,
            coreFilter,
            tintColor,
            tintOpacity,
            highlight,
            lightTilt,
            pixelRatio,
            sharpness,
            saturation,
            chromaticAberration,
            abbeNumber,
            interactive,
            draggable,
            dragBounds,
            onDragChange,
            coalesce,
            sceneElement,
            sceneCanvas,
            injectStyles,
            styleNonce,
            onEngineChange,
            value,
            disabled,
            min,
            max,
            step,
            className,
            style,
            ...restProps
        },
        ref,
    ) {
        const inputRef = useRef<HTMLInputElement | null>(null);
        const setMergedRef = useCallback(
            (node: HTMLInputElement | null) => {
                inputRef.current = node;
                if (typeof ref === "function") {
                    const cleanup: unknown = ref(node);
                    if (node !== null && typeof cleanup === "function") {
                        const cleanupCallback = cleanup as () => void;
                        return () => {
                            inputRef.current = null;
                            cleanupCallback();
                        };
                    }
                    return;
                }
                if (ref) {
                    ref.current = node;
                }
            },
            [ref],
        );

        const { refresh } = useGlassSlider(inputRef, {
            value,
            orientation,
            onChange: (nextVal, inputEl) => {
                onChange?.(nextVal, inputEl);
                onValueChange?.(nextVal, inputEl);
            },
            preset,
            theme,
            surface,
            engine,
            thickness,
            bezel,
            adaptiveRefraction,
            refractionDirection,
            refractionEdgeFade,
            maxRefractionPx,
            scaleRatio,
            maxScaleMultiplier,
            blur,
            ior,
            radius,
            cornerStyle,
            pill,
            hollow,
            alwaysOn,
            coreFilter,
            tintColor,
            tintOpacity,
            highlight,
            lightTilt,
            pixelRatio,
            sharpness,
            saturation,
            chromaticAberration,
            abbeNumber,
            interactive,
            draggable,
            dragBounds,
            onDragChange,
            coalesce,
            sceneElement,
            sceneCanvas,
            injectStyles,
            styleNonce,
            onEngineChange,
        });

        const didMountRef = useRef(false);
        useEffect(() => {
            if (!didMountRef.current) {
                didMountRef.current = true;
                return;
            }
            refresh();
        }, [value, min, max, step, disabled, refresh]);

        const hostStyle = style ? { display: "block", ...style } : { display: "contents" };
        const inputClassName = className ? `lg-slider-native ${className}` : "lg-slider-native";

        return (
            <span className="lg-slider-host" style={hostStyle}>
                <input
                    ref={setMergedRef}
                    type="range"
                    className={inputClassName}
                    value={value}
                    onChange={value !== undefined ? () => {} : undefined}
                    disabled={disabled}
                    min={min}
                    max={max}
                    step={step}
                    {...restProps}
                />
            </span>
        );
    },
);
