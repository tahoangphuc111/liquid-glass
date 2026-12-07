import {
    forwardRef,
    useCallback,
    useEffect,
    useLayoutEffect,
    useRef,
    type ComponentPropsWithoutRef,
    type ElementType,
    type ForwardedRef,
    type ReactElement,
    type ReactNode,
} from "react";
import { resyncGlassRuntimeClasses } from "../core/runtimeClasses.js";
import type { LiquidGlassOptions } from "../core/types.js";
import { useLiquidGlass } from "./useLiquidGlass.js";

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

export type LiquidGlassProps<T extends ElementType = "div"> = LiquidGlassOptions & {
    as?: T;
    children?: ReactNode;
    className?: string;
} & Omit<ComponentPropsWithoutRef<T>, keyof LiquidGlassOptions | "as" | "children">;

type LiquidGlassPolymorphicComponent = <T extends ElementType = "div">(
    props: LiquidGlassProps<T> & { ref?: ForwardedRef<HTMLElement> },
) => ReactElement | null;

const LiquidGlassImpl = forwardRef<HTMLElement, LiquidGlassProps<ElementType>>(
    function LiquidGlass(
        {
            as,
            children,
            className,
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
            ...restProps
        },
        ref,
    ) {
        const elRef = useRef<HTMLElement | null>(null);
        const setMergedRef = useCallback(
            (node: HTMLElement | null) => {
                elRef.current = node;
                if (typeof ref === "function") {
                    const cleanup: unknown = ref(node);
                    if (node !== null && typeof cleanup === "function") {
                        const cleanupCallback = cleanup as () => void;
                        return () => {
                            elRef.current = null;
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

        useLiquidGlass(elRef, {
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

        useIsomorphicLayoutEffect(() => {
            resyncGlassRuntimeClasses(elRef.current);
        }, [className, as]);

        const Component = (as ?? "div") as ElementType;
        const classes = className ? `lg-surface ${className}` : "lg-surface";

        return (
            <Component ref={setMergedRef} className={classes} {...restProps}>
                {children}
            </Component>
        );
    },
);

export const LiquidGlass = LiquidGlassImpl as LiquidGlassPolymorphicComponent;
