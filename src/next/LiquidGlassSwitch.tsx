"use client";

import {
    forwardRef,
    useCallback,
    useEffect,
    useLayoutEffect,
    useRef,
    useSyncExternalStore,
    type ComponentPropsWithoutRef,
    type ElementType,
    type ForwardedRef,
    type ReactElement,
    type ReactNode,
} from "react";
import { resyncGlassRuntimeClasses } from "../core/runtimeClasses.js";
import type { LiquidGlassSwitchOptions } from "../core/types.js";
import type { LiquidGlassSwitchItem } from "../react/LiquidGlassSwitch.js";
import { useGlassSwitch } from "../react/useGlassSwitch.js";

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

export interface NextLiquidGlassSwitchItem extends LiquidGlassSwitchItem {
    exact?: boolean;
    prefetch?: boolean;
}

export type NextLiquidGlassSwitchProps<ElementTag extends ElementType = "nav"> =
    LiquidGlassSwitchOptions & {
        as?: ElementTag;
        items?: readonly NextLiquidGlassSwitchItem[];
        pathname?: string;
        linkComponent?: ElementType;
        prefetch?: boolean;
        children?: ReactNode;
        className?: string;
    } & Omit<
            ComponentPropsWithoutRef<ElementTag>,
            keyof LiquidGlassSwitchOptions | "as" | "children" | "onChange"
        >;

const NON_HTTP_ORIGIN = "__non_http__";
const INVALID_URL_ORIGIN = "__invalid__";

function getUrlBase(): string {
    return typeof window !== "undefined" && window.location?.href
        ? window.location.href
        : "http://localhost";
}

function extractUrlOrigin(rawUrl: string, routeOrigin?: string | null): string | null {
    const trimmed = rawUrl.trim();
    if (!/^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(trimmed) && !trimmed.startsWith("//")) {
        return null;
    }
    try {
        const parsed = new URL(trimmed, routeOrigin ?? getUrlBase());
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
            return NON_HTTP_ORIGIN;
        }
        return parsed.origin;
    } catch {
        return INVALID_URL_ORIGIN;
    }
}

function normalizePathname(rawPath: string, routeOrigin?: string | null): string {
    const trimmed = rawPath.trim();
    if (trimmed.startsWith("?") || trimmed.startsWith("#")) {
        return "";
    }
    let cleanPath = trimmed.split(/[?#]/, 1)[0] ?? "/";
    try {
        if (cleanPath.includes("://") || cleanPath.startsWith("//")) {
            cleanPath = new URL(cleanPath, routeOrigin ?? getUrlBase()).pathname;
        } else if (
            /[^\x21-\x7e]/.test(cleanPath) ||
            /(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/i.test(cleanPath)
        ) {
            // Resolve dot segments and encode spaces and Unicode without decoding escaped slashes.
            cleanPath = new URL(cleanPath, "http://localhost/").pathname;
        }
    } catch {
        return "";
    }
    const collapsed = cleanPath.replace(/\/{2,}/g, "/");
    const withLeadingSlash = collapsed.startsWith("/") ? collapsed : `/${collapsed}`;
    if (withLeadingSlash.length > 1 && withLeadingSlash.endsWith("/")) {
        return withLeadingSlash.replace(/\/+$/, "");
    }
    return withLeadingSlash || "/";
}

const historyListeners = new Set<() => void>();
const historyMethods = ["pushState", "replaceState"] as const;
type HistoryWrite = History[(typeof historyMethods)[number]];
// Routers can save a wrapper and later reinstall it, even across subscriptions.
const originalByWrapper = new WeakMap<HistoryWrite, HistoryWrite>();
let historyNotificationQueued = false;

function notifyHistoryListenersDeferred(): void {
    if (historyNotificationQueued || historyListeners.size === 0) return;
    historyNotificationQueued = true;
    const flush = () => {
        historyNotificationQueued = false;
        historyListeners.forEach((listener) => {
            try {
                listener();
            } catch {
            }
        });
    };
    if (typeof queueMicrotask === "function") {
        queueMicrotask(flush);
    } else {
        void Promise.resolve().then(flush);
    }
}

function subscribeToHistory(listener: () => void): () => void {
    const { history } = window;
    // A router may have replaced just one method since the previous subscription.
    for (const method of historyMethods) {
        const original = history[method];
        if (originalByWrapper.has(original)) continue;
        const wrapper: HistoryWrite = function (this: History, ...args) {
            const result = original.apply(this, args);
            notifyHistoryListenersDeferred();
            return result;
        };
        history[method] = wrapper;
        originalByWrapper.set(wrapper, original);
        // Existing subscribers may have missed navigation during the replacement.
        notifyHistoryListenersDeferred();
    }
    historyListeners.add(listener);
    window.addEventListener("popstate", listener);
    return () => {
        window.removeEventListener("popstate", listener);
        historyListeners.delete(listener);
        if (historyListeners.size > 0) return;
        for (const method of historyMethods) {
            const original = originalByWrapper.get(history[method]);
            if (original) history[method] = original;
        }
    };
}

function readPathname(): string {
    return typeof window === "undefined" ? "" : window.location.pathname;
}

const noPathname = () => null;
const pendingRouteRef = { current: null };
const skipHistory = () => () => {};

export function resolveSwitchValueForPathname(
    items: readonly NextLiquidGlassSwitchItem[],
    pathname: string,
): string | undefined {
    if (items.length === 0 || !pathname) {
        return undefined;
    }

    const pathnameOrigin = extractUrlOrigin(pathname);
    if (pathnameOrigin === NON_HTTP_ORIGIN || pathnameOrigin === INVALID_URL_ORIGIN) {
        return undefined;
    }

    const normalizedCurrent = normalizePathname(pathname);
    if (!normalizedCurrent) {
        return undefined;
    }

    const currentWindowOrigin =
        typeof window !== "undefined" &&
        window.location?.origin &&
        window.location.origin !== "null"
            ? window.location.origin
            : null;

    let bestPrefixValue: string | undefined;
    let bestPrefixLength = -1;

    for (const item of items) {
        if (!item.href) {
            continue;
        }
        const hrefOrigin = extractUrlOrigin(item.href, pathnameOrigin);
        if (hrefOrigin !== null) {
            if (hrefOrigin === NON_HTTP_ORIGIN || hrefOrigin === INVALID_URL_ORIGIN) {
                continue;
            }
            const allowedOrigin = pathnameOrigin ?? currentWindowOrigin;
            if (!allowedOrigin || hrefOrigin !== allowedOrigin) {
                continue;
            }
        }
        const normalizedHref = normalizePathname(item.href, pathnameOrigin);
        if (!normalizedHref) {
            continue;
        }
        if (normalizedHref === normalizedCurrent) {
            return item.value;
        }
        if (
            !item.exact &&
            normalizedHref !== "/" &&
            normalizedCurrent.startsWith(`${normalizedHref}/`) &&
            normalizedHref.length > bestPrefixLength
        ) {
            bestPrefixLength = normalizedHref.length;
            bestPrefixValue = item.value;
        }
    }

    return bestPrefixValue;
}

type NextLiquidGlassSwitchPolymorphicComponent = <ElementTag extends ElementType = "nav">(
    props: NextLiquidGlassSwitchProps<ElementTag> & { ref?: ForwardedRef<HTMLElement> },
) => ReactElement | null;

const NextLiquidGlassSwitchImpl = forwardRef<
    HTMLElement,
    NextLiquidGlassSwitchProps<"nav">
>(function LiquidGlassSwitch(
    {
        as,
        items,
        pathname,
        linkComponent,
        prefetch,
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
    const containerRef = useRef<HTMLElement | null>(null);
    const setMergedRef = useCallback(
        (node: HTMLElement | null) => {
            containerRef.current = node;
            if (typeof ref === "function") {
                const cleanup: unknown = ref(node);
                if (node !== null && typeof cleanup === "function") {
                    const cleanupCallback = cleanup as () => void;
                    return () => {
                        containerRef.current = null;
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

    const needsRouteSync =
        pathname === undefined &&
        value === undefined &&
        Boolean(items?.some((item) => Boolean(item.href)));

    const clientPathname = useSyncExternalStore<string | null>(
        needsRouteSync ? subscribeToHistory : skipHistory,
        needsRouteSync ? readPathname : noPathname,
        noPathname,
    );
    const activePathname = pathname ?? clientPathname;
    const matchedRouteValue =
        value === undefined && items && activePathname
            ? resolveSwitchValueForPathname(items, activePathname)
            : undefined;
    const resolvedValue = value ?? matchedRouteValue;

    // Wait for the first client snapshot so hydration doesn't animate from the default tab.
    const targetRef = needsRouteSync && clientPathname === null ? pendingRouteRef : containerRef;
    const { refresh } = useGlassSwitch(targetRef, {
        value: resolvedValue,
        defaultValue: defaultValue ?? items?.[0]?.value,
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
                ? items.map((item: NextLiquidGlassSwitchItem) => {
                      // A router Link requires a destination. Disabled tabs must be inert even before hydration.
                      const LinkTag = item.disabled ? "a" : linkComponent ?? "a";
                      const linkPrefetch = item.prefetch ?? prefetch;
                      return item.href ? (
                          <LinkTag
                              key={item.value}
                              href={item.disabled ? undefined : item.href}
                              className="lg-switch-item"
                              data-switch-value={item.value}
                              role="tab"
                              aria-disabled={item.disabled ? "true" : undefined}
                              tabIndex={item.disabled ? -1 : undefined}
                              aria-label={item.ariaLabel}
                              {...(typeof LinkTag !== "string" && linkPrefetch !== undefined
                                  ? { prefetch: linkPrefetch }
                                  : {})}
                          >
                              {item.icon}
                              <span>{item.label}</span>
                          </LinkTag>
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
                      );
                  })
                : children}
        </Component>
    );
});

export const LiquidGlassSwitch =
    NextLiquidGlassSwitchImpl as NextLiquidGlassSwitchPolymorphicComponent;
