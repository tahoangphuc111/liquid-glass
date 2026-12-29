import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_GLASS_CONFIG } from "../src/core/config.js";
import { createLiquidGlass } from "../src/core/controller.js";
import {
    activeElements, destroyLiquidGlass, dirtyElements, elementStateMap, flushDirtyElements,
    getSvgBudgetStats, registerManagedElement, unregisterManagedElement,
} from "../src/core/engine.js";

const config = { ...DEFAULT_GLASS_CONFIG, axis: "x" as const };

function target(width: number, parent = document.body, height = 60) {
    const el = parent.appendChild(document.createElement("div"));
    Object.defineProperties(el, {
        offsetWidth: { configurable: true, value: width },
        offsetHeight: { value: height },
    });
    return el;
}

function pending(el: HTMLElement) {
    return elementStateMap.get(el)!.pendingFilter!.record;
}

async function finish(el: HTMLElement) {
    const record = pending(el);
    const ready = record.readyPromise;
    record.finishPreload!(true, false);
    await ready;
    return record;
}

describe("nested SVG ownership", () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.stubGlobal("__LG_FORCE_CHROMIUM__", true);
        vi.stubGlobal("devicePixelRatio", 1);
        vi.stubGlobal("IntersectionObserver", undefined);
        let id = 0;
        vi.stubGlobal("URL", class extends URL {
            static createObjectURL() { return "blob:nested-" + ++id; }
            static revokeObjectURL() {}
        });
    });

    afterEach(() => {
        destroyLiquidGlass();
        document.body.replaceChildren();
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });

    it("restores a previously active child when only the parent is unregistered", async () => {
        const parent = target(240);
        const child = target(120, parent);
        registerManagedElement(parent, config);
        registerManagedElement(child, config);
        const inner = await finish(child);
        await finish(parent);
        expect(inner.refCount).toBe(0);
        expect(child.classList.contains("lg-on")).toBe(false);

        unregisterManagedElement(parent);
        await vi.advanceTimersByTimeAsync(32);
        expect(child.style.getPropertyValue("--lg-filter")).toContain(inner.filterId);
        expect(inner.refCount).toBe(1);
        expect(getSvgBudgetStats().reservedPixels).toBe(120 * 60);
    });

    it("retries a late child decode when the parent shrinks, then blocks it again on growth", async () => {
        const parent = target(240);
        const child = target(120, parent);
        registerManagedElement(parent, config);
        registerManagedElement(child, config);
        await finish(parent);
        const inner = await finish(child);
        expect(elementStateMap.get(child)?.rejectionReason).toBe("nested");

        Object.defineProperty(parent, "offsetWidth", { value: 5 });
        dirtyElements.add(parent);
        await flushDirtyElements();
        await vi.advanceTimersByTimeAsync(32);
        expect(parent.classList.contains("lg-on")).toBe(false);
        expect(inner.refCount).toBe(1);
        expect(activeElements.has(child)).toBe(true);

        Object.defineProperty(parent, "offsetWidth", { value: 240 });
        registerManagedElement(parent, config);
        expect(activeElements.has(parent)).toBe(true);
        expect(inner.refCount).toBe(0);
        expect(getSvgBudgetStats().reservedPixels).toBe(240 * 60);
    });

    it("recovers a child registered under a painting parent when the parent leaves the viewport", async () => {
        let emit!: IntersectionObserverCallback;
        vi.stubGlobal("IntersectionObserver", class {
            constructor(callback: IntersectionObserverCallback) { emit = callback; }
            observe() {}
            unobserve() {}
            disconnect() {}
        });
        const parent = target(240);
        const child = target(120, parent);
        const visibility = (isIntersecting: boolean) => emit(
            [{ target: parent, isIntersecting } as unknown as IntersectionObserverEntry], {} as IntersectionObserver,
        );
        registerManagedElement(parent, { ...config, alwaysOn: false });
        visibility(true);
        await vi.advanceTimersByTimeAsync(32);
        await finish(parent);
        registerManagedElement(child, config);
        expect(elementStateMap.get(child)?.rejectionReason).toBe("nested");
        visibility(false);
        await vi.advanceTimersByTimeAsync(32);
        expect(elementStateMap.get(child)?.pendingFilter).toBeTruthy();
        await finish(child);
        expect(child.classList.contains("lg-on")).toBe(true);
        visibility(true);
        await vi.advanceTimersByTimeAsync(32);
        expect(child.classList.contains("lg-on")).toBe(false);
        expect(parent.classList.contains("lg-on")).toBe(true);
    });

    it("blocks an already decoded child when its pending parent is evicted to CSS", async () => {
        const parent = target(1100, document.body, 1000);
        const child = target(120, parent);
        registerManagedElement(parent, { ...config, alwaysOn: false });
        registerManagedElement(child, config);
        const inner = await finish(child);
        expect(inner.refCount).toBe(1);
        registerManagedElement(target(1500, document.body, 1000), config);
        registerManagedElement(target(1490, document.body, 1000), config);
        expect(elementStateMap.get(parent)?.rejectionReason).toBe("budget_evicted");
        expect(parent.classList.contains("lg-on")).toBe(true);
        expect(child.classList.contains("lg-on")).toBe(false);
        expect(inner.refCount).toBe(0);
        unregisterManagedElement(parent);
        await vi.advanceTimersByTimeAsync(32);
        expect(inner.refCount).toBe(1);
    });

    it.each(["lost node", "unmount"])("recovers after an invalidated parent decode (%s)", async (cause) => {
        const parent = target(240);
        const child = target(120, parent);
        registerManagedElement(child, config);
        const inner = await finish(child);
        registerManagedElement(parent, config);
        expect(inner.refCount).toBe(0);
        const outer = pending(parent);
        const ready = outer.readyPromise;
        if (cause === "lost node") outer.node!.remove();
        else unregisterManagedElement(parent);
        outer.finishPreload!(true, false);
        await ready;
        await vi.advanceTimersByTimeAsync(32);
        expect(parent.classList.contains("lg-on")).toBe(false);
        expect(outer.refCount).toBe(0);
        expect(inner.refCount).toBe(1);
        expect(getSvgBudgetStats().reservedPixels).toBe(120 * 60);
    });

    it("keeps the child suppressed through a failed decode until the CSS parent leaves", async () => {
        const parent = target(240);
        const child = target(120, parent);
        registerManagedElement(parent, config);
        registerManagedElement(child, config);
        const inner = await finish(child);
        const outer = pending(parent);
        const ready = outer.readyPromise;
        outer.preloadImage!.dispatchEvent(new Event("error"));
        await ready;
        await vi.advanceTimersByTimeAsync(32);
        expect(elementStateMap.get(parent)?.rejectionReason).toBe("map_decode_failed");
        expect(inner.refCount).toBe(0);
        expect(getSvgBudgetStats().reservedPixels).toBe(0);
        unregisterManagedElement(parent);
        await vi.advanceTimersByTimeAsync(32);
        expect(inner.refCount).toBe(1);
        expect(child.classList.contains("lg-on")).toBe(true);
    });

    it("rechecks a replacement parent and never revives an unregistered child", async () => {
        const parent = target(240);
        const child = target(120, parent);
        registerManagedElement(parent, config);
        await finish(parent);
        registerManagedElement(child, config);
        unregisterManagedElement(parent);
        registerManagedElement(parent, config);
        await vi.advanceTimersByTimeAsync(32);
        expect(elementStateMap.get(child)?.rejectionReason).toBe("nested");
        expect(getSvgBudgetStats().reservedPixels).toBe(240 * 60);
        unregisterManagedElement(parent);
        unregisterManagedElement(child);
        await vi.advanceTimersByTimeAsync(32);
        expect(elementStateMap.has(child)).toBe(false);
        expect(getSvgBudgetStats().reservedPixels).toBe(0);
    });

    it("keeps a CSS controller blocking until destroy, even after switching away from SVG", async () => {
        const parent = target(240);
        const child = target(120, parent);
        const controller = createLiquidGlass(parent, { engine: "wasm-svg" });
        try {
            await finish(parent);
            registerManagedElement(child, config);
            controller.update({ engine: "css" });
            await vi.advanceTimersByTimeAsync(32);
            expect(elementStateMap.get(child)?.rejectionReason).toBe("nested");
            expect(getSvgBudgetStats().reservedPixels).toBe(0);
        } finally {
            controller.destroy();
        }
        await vi.advanceTimersByTimeAsync(32);
        expect(elementStateMap.get(child)?.pendingFilter).toBeTruthy();
        await finish(child);
        expect(child.classList.contains("lg-on")).toBe(true);
    });
});
