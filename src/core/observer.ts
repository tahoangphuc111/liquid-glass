import { notifySubscribers, shareElementObserver } from "./subscriptions.js";
import { resetResizeForTesting } from "./resize.js";
export { observeSharedElementResize } from "./resize.js";
export { shouldUseLiteGlass } from "./renderBudget.js";
import type { GlassEngine, GlassEngineMode } from "./types.js";
import { disconnectLoafTelemetry, initLoafTelemetry, isGlassDowngraded } from "./telemetry.js";
import { shouldUseLiteGlass } from "./renderBudget.js";
import { initWasmSimdModule, isWasmReady } from "./wasm.js";

interface NavigatorExtended extends Navigator {
    userAgentData?: {
        brands?: Array<{ brand: string; version: string }>;
    };
    getBattery?: () => Promise<{
        level: number;
        charging: boolean;
        addEventListener(type: string, listener: () => void): void;
    }>;
}

let cachedIsChromium: boolean | null = null;

export function checkIsChromium(): boolean {
    if (typeof window !== "undefined") {
        const testFlag = (window as unknown as { __LG_FORCE_CHROMIUM__?: boolean }).__LG_FORCE_CHROMIUM__;
        if (testFlag === true) return true;
        if (testFlag === false) return false;
    }
    if (cachedIsChromium !== null) return cachedIsChromium;
    if (typeof navigator === "undefined") return false;

    const nav = navigator as NavigatorExtended;
    if (Array.isArray(nav.userAgentData?.brands)) {
        cachedIsChromium = nav.userAgentData.brands.some((item) => item.brand === "Chromium");
        return cachedIsChromium;
    }
    cachedIsChromium = /Chrome\//.test(navigator.userAgent);
    return cachedIsChromium;
}

let reducedMotionQuery: MediaQueryList | null = null;
let mobileOrTouchQuery: MediaQueryList | null = null;
let reducedTransparencyQuery: MediaQueryList | null = null;
let highContrastQuery: MediaQueryList | null = null;
let forcedColorsQuery: MediaQueryList | null = null;
let darkColorSchemeQuery: MediaQueryList | null = null;

export function getMediaQueries() {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
        return {
            reducedMotionQuery: null,
            mobileOrTouchQuery: null,
            reducedTransparencyQuery: null,
            highContrastQuery: null,
            forcedColorsQuery: null,
            darkColorSchemeQuery: null,
        };
    }
    reducedMotionQuery ??= window.matchMedia("(prefers-reduced-motion: reduce)");
    mobileOrTouchQuery ??= window.matchMedia("(max-width: 768px), (pointer: coarse)");
    reducedTransparencyQuery ??= window.matchMedia("(prefers-reduced-transparency: reduce)");
    highContrastQuery ??= window.matchMedia("(prefers-contrast: more)");
    forcedColorsQuery ??= window.matchMedia("(forced-colors: active)");
    darkColorSchemeQuery ??= window.matchMedia("(prefers-color-scheme: dark)");

    return {
        reducedMotionQuery,
        mobileOrTouchQuery,
        reducedTransparencyQuery,
        highContrastQuery,
        forcedColorsQuery,
        darkColorSchemeQuery,
    };
}

let isBatteryLow = false;
let batteryRequest: symbol | null = null;
let activeBatteryManager: {
    addEventListener(type: string, listener: () => void): void;
    removeEventListener?(type: string, listener: () => void): void;
} | null = null;
let activeBatteryListener: (() => void) | null = null;
const batterySubscribers = new Set<() => void>();

function attachBatteryListener(): void {
    if (batteryRequest || typeof navigator === "undefined") return;
    const nav = navigator as NavigatorExtended;
    if (typeof nav.getBattery !== "function") return;
    const request = Symbol();
    batteryRequest = request;

    let pending;
    try {
        pending = nav.getBattery();
    } catch {
        batteryRequest = null;
        return;
    }
    pending
        .then((battery) => {
            if (batteryRequest !== request) return;
            activeBatteryManager = battery;
            const updateBattery = () => {
                if (batteryRequest !== request) return;
                const wasLow = isBatteryLow;
                isBatteryLow = battery.level <= 0.2 && !battery.charging;
                if (wasLow !== isBatteryLow) notifySubscribers(batterySubscribers, undefined);
            };
            activeBatteryListener = updateBattery;
            battery.addEventListener("levelchange", updateBattery);
            battery.addEventListener("chargingchange", updateBattery);
            updateBattery();
        })
        .catch(() => {
            if (batteryRequest === request) detachBatteryListener();
        });
}

function detachUnusedBatteryListener(): void {
    if (!listenersAttached && !batterySubscribers.size) detachBatteryListener();
}

function detachBatteryListener(): void {
    if (activeBatteryManager && activeBatteryListener) {
        activeBatteryManager.removeEventListener?.("levelchange", activeBatteryListener);
        activeBatteryManager.removeEventListener?.("chargingchange", activeBatteryListener);
        activeBatteryManager = null;
        activeBatteryListener = null;
    }
    batteryRequest = null;
    isBatteryLow = false;
}

export function subscribeBatteryChanges(listener: () => void): () => void {
    const subscription = () => listener();
    batterySubscribers.add(subscription);
    attachBatteryListener();
    return () => {
        batterySubscribers.delete(subscription);
        detachUnusedBatteryListener();
    };
}

export function isConstrainedDevice(): boolean {
    if (isGlassDowngraded || shouldUseLiteGlass()) return true;
    const {
        reducedTransparencyQuery: rt,
        highContrastQuery: hc,
        forcedColorsQuery: fc,
    } = getMediaQueries();
    return Boolean(rt?.matches) || Boolean(hc?.matches) || Boolean(fc?.matches) || isBatteryLow;
}

export function canUseSvgGlass(): boolean {
    if (typeof window === "undefined" || isGlassDowngraded || isConstrainedDevice() || !checkIsChromium()) return false;

    const { reducedMotionQuery: rm, mobileOrTouchQuery: mobile } = getMediaQueries();
    if (rm?.matches || mobile?.matches) return false;
    initWasmSimdModule();
    return isWasmReady();
}

export function canUseWebglRefraction(): boolean {
    if (typeof window === "undefined" || typeof document === "undefined") return false;
    return !isConstrainedDevice();
}

export function resolveGlassEngine(
    mode: GlassEngineMode = "auto",
    hasSceneSource = false,
): GlassEngine {
    if (mode === "css" || isGlassDowngraded) return "css";
    if (shouldUseLiteGlass(mode)) {
        const media = getMediaQueries();
        if (media.reducedTransparencyQuery?.matches || media.highContrastQuery?.matches || media.forcedColorsQuery?.matches) return "css";
        return checkIsChromium() || hasSceneSource ? "lite" : "css";
    }
    if (mode === "wasm-svg") {
        return canUseSvgGlass() ? "wasm-svg" : hasSceneSource && canUseWebglRefraction() ? "webgl" : "css";
    }
    if (mode === "webgl") {
        return canUseWebglRefraction() ? "webgl" : "css";
    }

    if (canUseSvgGlass()) return "wasm-svg";
    if (hasSceneSource && canUseWebglRefraction()) return "webgl";
    return "css";
}

export let isDocumentIdle = false;
let lastActivityTick = 0;
let listenersAttached = false;
const listenerOwners = new Set<"svg" | "webgl">();
let onDprResize: (() => void) | null = null;

export function setDprResizeCallback(callback: (() => void) | null): void {
    onDprResize = callback;
}

export function notifyUserActivity(): void {
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    if (now - lastActivityTick < 500 && !isDocumentIdle) return;
    lastActivityTick = now;

    if (isDocumentIdle) {
        isDocumentIdle = false;
        if (typeof document !== "undefined") {
            document.documentElement.classList.remove("lg-idle");
        }
        initLoafTelemetry();
    }
}

function onBlur(): void {
    if (!isDocumentIdle) {
        isDocumentIdle = true;
        if (typeof document !== "undefined") {
            document.documentElement.classList.add("lg-idle");
        }
        disconnectLoafTelemetry();
    }
}

function onResize(): void {
    notifyUserActivity();
    onDprResize?.();
}

export function attachGlobalListeners(owner: "svg" | "webgl" = "svg"): void {
    if (typeof window === "undefined" || listenerOwners.has(owner)) return;
    listenerOwners.add(owner);
    if (listenersAttached) return;
    listenersAttached = true;

    window.addEventListener("focus", notifyUserActivity, { passive: true });
    window.addEventListener("blur", onBlur, { passive: true });
    window.addEventListener("resize", onResize, { passive: true });
    attachBatteryListener();

    if (typeof document !== "undefined" && !document.hidden) {
        initLoafTelemetry();
    }
}

export function detachGlobalListeners(owner: "svg" | "webgl" = "svg"): void {
    listenerOwners.delete(owner);
    if (listenerOwners.size) return;
    if (typeof window === "undefined" || !listenersAttached) return;
    listenersAttached = false;

    window.removeEventListener("focus", notifyUserActivity);
    window.removeEventListener("blur", onBlur);
    window.removeEventListener("resize", onResize);

    isDocumentIdle = false;
    if (typeof document !== "undefined") {
        document.documentElement.classList.remove("lg-idle");
    }

    detachUnusedBatteryListener();

    disconnectLoafTelemetry(true);
}

export function resetObserverForTesting(): void {
    listenerOwners.clear();
    detachGlobalListeners();
    cachedIsChromium = null;
    reducedMotionQuery = null;
    mobileOrTouchQuery = null;
    reducedTransparencyQuery = null;
    highContrastQuery = null;
    forcedColorsQuery = null;
    darkColorSchemeQuery = null;
    isBatteryLow = false;
    onDprResize = null;
    isDocumentIdle = false;
    if (typeof document !== "undefined") {
        document.documentElement.classList.remove("lg-idle");
    }
    lastActivityTick = 0;
    visibility.reset();
    resetResizeForTesting();
}

interface ScrollGroup {
    listeners: Set<(event: Event) => void>;
    dispatch: (event: Event) => void;
}

const scrollGroups = new WeakMap<Window, ScrollGroup>();

export function subscribeSharedWindowScroll(
    listener: (event: Event) => void,
    view: Window | null = typeof window === "undefined" ? null : window,
): () => void {
    if (!view) return () => {};
    let group = scrollGroups.get(view);
    if (!group) {
        const listeners = new Set<(event: Event) => void>();
        const dispatch = (event: Event) => notifySubscribers(listeners, event);
        view.addEventListener("scroll", dispatch, { capture: true, passive: true });
        group = { listeners, dispatch };
        scrollGroups.set(view, group);
    }
    const subscription = (event: Event) => listener(event);
    group.listeners.add(subscription);
    return () => {
        if (!group.listeners.delete(subscription) || group.listeners.size) return;
        scrollGroups.delete(view);
        view.removeEventListener("scroll", group.dispatch, true);
    };
}

const visibility = shareElementObserver(
    (Ctor: typeof IntersectionObserver, callback: (entries: IntersectionObserverEntry[]) => void) =>
        new Ctor(callback, { rootMargin: "120px" }),
    (observer, target) => observer.observe(target),
    (entry) => entry.isIntersecting,
);

export function observeElementVisibility(
    targetElement: Element,
    onVisibilityChange: (isVisible: boolean) => void,
): () => void {
    if (typeof IntersectionObserver !== "function") return () => {};
    // A shared target gets no new initial intersection. Defer the replay
    // until the new controller has finished attaching its listeners.
    return visibility.subscribe(IntersectionObserver, targetElement, onVisibilityChange, "defer");
}
