import type { GlassEngine, GlassEngineMode } from "./types.js";
import { disconnectLoafTelemetry, initLoafTelemetry, isGlassDowngraded } from "./telemetry.js";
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

    nav
        .getBattery()
        .then((battery) => {
            if (batteryRequest !== request) return;
            activeBatteryManager = battery;
            const updateBattery = () => {
                const wasLow = isBatteryLow;
                isBatteryLow = battery.level <= 0.2 && !battery.charging;
                if (wasLow !== isBatteryLow) {
                    for (const listener of Array.from(batterySubscribers)) {
                        if (!batterySubscribers.has(listener)) continue;
                        try {
                            listener();
                        } catch {
                        }
                    }
                }
            };
            activeBatteryListener = updateBattery;
            battery.addEventListener("levelchange", updateBattery);
            battery.addEventListener("chargingchange", updateBattery);
            updateBattery();
        })
        .catch(() => {
            if (batteryRequest === request) batteryRequest = null;
        });
}

function detachUnusedBatteryListener(): void {
    if (listenersAttached || batterySubscribers.size > 0) return;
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
    batterySubscribers.add(listener);
    attachBatteryListener();
    return () => {
        batterySubscribers.delete(listener);
        detachUnusedBatteryListener();
    };
}

export function isConstrainedDevice(): boolean {
    if (typeof document !== "undefined" && document.documentElement.classList.contains("low-end-device")) {
        return true;
    }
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
    if (mode === "css") return "css";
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

export function attachGlobalListeners(): void {
    if (typeof window === "undefined" || listenersAttached) return;
    listenersAttached = true;

    window.addEventListener("focus", notifyUserActivity, { passive: true });
    window.addEventListener("blur", onBlur, { passive: true });
    window.addEventListener("resize", onResize, { passive: true });
    attachBatteryListener();

    if (typeof document !== "undefined" && !document.hidden) {
        initLoafTelemetry();
    }
}

export function detachGlobalListeners(): void {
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

    disconnectLoafTelemetry();
}

export function resetObserverForTesting(): void {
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
    sharedResizeObserver?.disconnect();
    sharedResizeObserver = null;
    sharedResizeObserverCtor = null;
    for (const element of observedResizeElements) {
        resizeHandlers.delete(element);
    }
    observedResizeElements.clear();
}

const resizeHandlers = new WeakMap<Element, Set<() => void>>();
const observedResizeElements = new Set<Element>();
let sharedResizeObserver: ResizeObserver | null = null;
let sharedResizeObserverCtor: typeof ResizeObserver | null = null;

export function observeSharedElementResize(
    targetElement: Element,
    onResize: () => void,
): () => void {
    if (typeof ResizeObserver !== "function") {
        return () => {};
    }
    if (!sharedResizeObserver || sharedResizeObserverCtor !== ResizeObserver) {
        sharedResizeObserver?.disconnect();
        sharedResizeObserverCtor = ResizeObserver;
        sharedResizeObserver = new ResizeObserver((entries) => {
            for (let index = 0; index < entries.length; index++) {
                const callbacks = resizeHandlers.get(entries[index]!.target);
                if (!callbacks || callbacks.size === 0) continue;
                if (callbacks.size === 1) {
                    for (const cb of callbacks) {
                        try {
                            cb();
                        } catch {
                        }
                    }
                } else {
                    for (const cb of Array.from(callbacks)) {
                        if (!callbacks.has(cb)) continue;
                        try {
                            cb();
                        } catch {
                        }
                    }
                }
            }
        });
        for (const existingElement of observedResizeElements) {
            sharedResizeObserver.observe(existingElement, { box: "border-box" });
        }
    }
    let callbacks = resizeHandlers.get(targetElement);
    if (!callbacks) {
        callbacks = new Set();
        resizeHandlers.set(targetElement, callbacks);
        observedResizeElements.add(targetElement);
        sharedResizeObserver.observe(targetElement, { box: "border-box" });
    }
    callbacks.add(onResize);

    let active = true;
    return () => {
        if (!active) return;
        active = false;
        const set = resizeHandlers.get(targetElement);
        if (set) {
            set.delete(onResize);
            if (set.size === 0) {
                resizeHandlers.delete(targetElement);
                observedResizeElements.delete(targetElement);
                sharedResizeObserver?.unobserve(targetElement);
                if (observedResizeElements.size === 0) {
                    sharedResizeObserver?.disconnect();
                    sharedResizeObserver = null;
                    sharedResizeObserverCtor = null;
                }
            }
        }
    };
}

const sharedWindowScrollListeners = new Set<(event: Event) => void>();
let sharedWindowScrollAttached = false;

function handleSharedWindowScroll(event: Event): void {
    if (sharedWindowScrollListeners.size === 1) {
        for (const listener of sharedWindowScrollListeners) listener(event);
        return;
    }
    for (const listener of Array.from(sharedWindowScrollListeners)) {
        if (sharedWindowScrollListeners.has(listener)) listener(event);
    }
}

export function subscribeSharedWindowScroll(listener: (event: Event) => void): () => void {
    sharedWindowScrollListeners.add(listener);
    if (!sharedWindowScrollAttached && typeof window !== "undefined") {
        sharedWindowScrollAttached = true;
        window.addEventListener("scroll", handleSharedWindowScroll, { capture: true, passive: true });
    }
    let active = true;
    return () => {
        if (!active) return;
        active = false;
        sharedWindowScrollListeners.delete(listener);
        if (sharedWindowScrollListeners.size === 0 && sharedWindowScrollAttached && typeof window !== "undefined") {
            sharedWindowScrollAttached = false;
            window.removeEventListener("scroll", handleSharedWindowScroll, true);
        }
    };
}
