import {
    forwardRef,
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
import type { LiquidGlassSwitchOptions } from "../core/types.js";
import { useGlassHostRef } from "./useGlassHostRef.js";
import { useGlassSwitch } from "./useGlassSwitch.js";

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

export interface LiquidGlassSwitchItem {
    value: string;
    label: ReactNode;
    icon?: ReactNode;
    href?: string;
    disabled?: boolean;
    ariaLabel?: string;
}

export type LiquidGlassSwitchProps<ElementTag extends ElementType = "nav"> =
    LiquidGlassSwitchOptions & {
        as?: ElementTag;
        items?: readonly LiquidGlassSwitchItem[];
        children?: ReactNode;
        className?: string;
    } & Omit<
            ComponentPropsWithoutRef<ElementTag>,
            keyof LiquidGlassSwitchOptions | "as" | "children" | "onChange"
        >;

type LiquidGlassSwitchPolymorphicComponent = <ElementTag extends ElementType = "nav">(
    props: LiquidGlassSwitchProps<ElementTag> & { ref?: ForwardedRef<HTMLElement> },
) => ReactElement | null;

const LiquidGlassSwitchImpl = forwardRef<
    HTMLElement,
    LiquidGlassSwitchProps<"nav">
>(function LiquidGlassSwitch(
    {
        as,
        items,
        children,
        className,
        value,
        defaultValue,
        orientation,
        itemSelector,
        gliderElement,
        trackOptions,
        gliderOptions,
        onChange,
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
    const [containerRef, setMergedRef] = useGlassHostRef(ref, !!as && typeof as !== "string");

    const { refresh } = useGlassSwitch(containerRef, {
        value,
        defaultValue,
        orientation,
        itemSelector,
        gliderElement,
        trackOptions,
        gliderOptions,
        onChange,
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

    const itemsStructureKey = items
        ? items
              .map(
                  (item) =>
                      `${item.value}|${item.disabled ? 1 : 0}|${item.href ?? ""}`,
              )
              .join("\0")
        : null;
    const prevItemsStructureKeyRef = useRef<string | null>(itemsStructureKey);
    useEffect(() => {
        if (prevItemsStructureKeyRef.current === itemsStructureKey) {
            return;
        }
        prevItemsStructureKeyRef.current = itemsStructureKey;
        refresh();
    }, [itemsStructureKey, refresh]);

    useIsomorphicLayoutEffect(() => {
        resyncGlassRuntimeClasses(containerRef.current);
    }, [className, as]);

    const Component = (as ?? "nav") as ElementType;
    const classes = className ? `lg-switch ${className}` : "lg-switch";

    return (
        <Component ref={setMergedRef} className={classes} {...restProps}>
            {items
                ? items.map((item: LiquidGlassSwitchItem) =>
                      item.href ? (
                          <a
                              key={item.value}
                              href={item.disabled ? undefined : item.href}
                              className="lg-switch-item"
                              data-switch-value={item.value}
                              role="tab"
                              aria-disabled={item.disabled ? "true" : undefined}
                              tabIndex={item.disabled ? -1 : undefined}
                              aria-label={item.ariaLabel}
                          >
                              {item.icon}
                              <span>{item.label}</span>
                          </a>
                      ) : (
                          <button
                              key={item.value}
                              type="button"
                              className="lg-switch-item"
                              data-switch-value={item.value}
                              role="tab"
                              disabled={item.disabled}
                              aria-disabled={item.disabled ? "true" : undefined}
                              tabIndex={item.disabled ? -1 : undefined}
                              aria-label={item.ariaLabel}
                          >
                              {item.icon}
                              <span>{item.label}</span>
                          </button>
                      ),
                  )
                : children}
        </Component>
    );
});

export const LiquidGlassSwitch =
    LiquidGlassSwitchImpl as LiquidGlassSwitchPolymorphicComponent;
