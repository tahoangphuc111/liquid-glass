import { sharedFilters } from "../src/core/filter.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_GLASS_CONFIG } from "../src/core/config.js";
import {
    activeElements, batchMeasureAndRebuild, destroyLiquidGlass, dirtyElements, elementStateMap, flushDirtyElements,
    getSvgBudgetStats, registerManagedElement, scheduleRebuildLiquidGlass, unregisterManagedElement,
} from "../src/core/engine.js";
import { resetWasmModuleForTesting } from "../src/core/wasm.js";

class ReactiveTarget extends HTMLElement {
    static observedAttributes = ["class"];
    onActivate?: () => void;
    onDeactivate?: () => void;

    attributeChangedCallback() {
        if (!this.classList.contains("lg-on")) {
            const callback = this.onDeactivate;
            this.onDeactivate = undefined;
            callback?.();
            return;
        }
        const callback = this.onActivate;
        this.onActivate = undefined;
        callback?.();
    }
}
customElements.define("reservation-target", ReactiveTarget);

// jsdom may defer style reactions until the next element access. Run a
// one-shot callback at the write boundary used by browser custom elements.
function reactToStyle(element: HTMLElement, key: string, callback: () => void, removing = false) {
    const style = element.style;
    if (removing) {
        const remove = style.removeProperty.bind(style);
        const spy = vi.spyOn(style, "removeProperty").mockImplementation(name => {
            const previous = remove(name);
            if (name === key) {
                spy.mockRestore();
                callback();
            }
            return previous;
        });
    } else {
        const set = style.setProperty.bind(style);
        const spy = vi.spyOn(style, "setProperty").mockImplementation((name, value, priority) => {
            set(name, value, priority);
            if (name === key) {
                spy.mockRestore();
                callback();
            }
        });
    }
}

function request(width: number, alwaysOn = true) {
    const el = document.body.appendChild(document.createElement("reservation-target") as ReactiveTarget);
    const size = { width };
    Object.defineProperties(el, {
        offsetWidth: { configurable: true, get: () => size.width },
        offsetHeight: { value: 1000 },
    });
    registerManagedElement(el, { ...DEFAULT_GLASS_CONFIG, axis: "x", alwaysOn });
    return { el, state: elementStateMap.get(el)!, size };
}

async function finish({ state }: ReturnType<typeof request>) {
    const record = state.pendingFilter!.record;
    const ready = record.readyPromise;
    record.finishPreload!(true, false);
    await ready;
    return record;
}

describe("SVG ownership across callbacks", () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.stubGlobal("__LG_FORCE_CHROMIUM__", true);
        vi.stubGlobal("navigator", { hardwareConcurrency: 8, deviceMemory: 8 });
        vi.stubGlobal("devicePixelRatio", 1);
        vi.stubGlobal("IntersectionObserver", undefined);
        let id = 0;
        vi.stubGlobal("URL", class extends URL {
            static createObjectURL() { return "blob:reservation-" + ++id; }
            static revokeObjectURL() {}
        });
    });

    afterEach(() => {
        destroyLiquidGlass();
        document.body.replaceChildren();
        resetWasmModuleForTesting();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });

    it("does not re-register a later target released while applying selector styles", () => {
        const first = request(100);
        const next = request(200);
        first.el.onDeactivate = () => unregisterManagedElement(next.el);
        batchMeasureAndRebuild([
            { element: first.el, config: { ...first.state.config, variant: "regular" } },
            { element: next.el, config: next.state.config },
        ]);
        expect(elementStateMap.has(next.el)).toBe(false);
        expect(getSvgBudgetStats().reservedPixels).toBe(100_000);
    });

    it("removes the old plain radius when moving to a material variant", async () => {
        const target = request(100);
        await finish(target);
        registerManagedElement(target.el, { ...target.state.config, variant: "regular", radius: 30 });
        expect(target.el.style.getPropertyValue("--lg-radius")).toBe("");
        expect(target.el.style.getPropertyValue("--_lg-radius")).toBe("30px");
    });

    it("defers a reentrant backdrop refresh to the next frame", async () => {
        const queue: FrameRequestCallback[] = [];
        vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => queue.push(fn));
        const target = request(100);
        const record = await finish(target);
        const config = target.state.config;
        const writes: string[] = [];
        const style = target.el.style;
        const write = style.setProperty.bind(style);
        vi.spyOn(style, "setProperty").mockImplementation((key, value, priority) => {
            write(key, value, priority);
            if (key === "--lg-filter" && value?.includes("contrast(1)")) {
                writes.push(value);
                if (writes.length === 1) {
                    unregisterManagedElement(target.el);
                    registerManagedElement(target.el, config);
                }
            }
        });
        const frame = () => queue.splice(0).forEach(fn => fn(0));
        frame();
        expect(writes).toHaveLength(1);
        frame();
        expect(writes).toHaveLength(2);
        frame();
        expect(target.el.style.getPropertyValue("--lg-filter")).toContain(record.filterId);
        expect(target.el.style.getPropertyValue("--lg-filter")).not.toContain("contrast(1)");
        expect(record.refCount).toBe(1);
    });

    it.each(["svg", "lite"])("honors release during the first %s surface mutation", mode => {
        const el = document.body.appendChild(new ReactiveTarget());
        if (mode === "lite") el.dataset.lgEngine = "lite";
        Object.defineProperties(el, { offsetWidth: { value: 200 }, offsetHeight: { value: 100 } });
        el.onDeactivate = () => unregisterManagedElement(el);
        registerManagedElement(el, { ...DEFAULT_GLASS_CONFIG, variant: "regular" });
        expect(elementStateMap.has(el)).toBe(false);
        expect(el.classList.contains("lg-surface")).toBe(false);
        expect(el.dataset.lgVariant).toBeUndefined();
        expect(el.hasAttribute("data-lg-lite")).toBe(false);
        expect(el.style.cssText).toBe("");
        expect(getSvgBudgetStats().reservedPixels).toBe(0);
    });

    it("keeps a new registration even if the failing owner used the same config object", async () => {
        const target = request(100);
        const record = await finish(target);
        const config = target.state.config;
        const el = document.body.appendChild(new ReactiveTarget());
        Object.defineProperties(el, { offsetWidth: { value: 100 }, offsetHeight: { value: 1000 } });
        reactToStyle(el, "--lg-filter", () => {
            unregisterManagedElement(el);
            registerManagedElement(el, config);
            throw new Error("old paint failed");
        });
        expect(() => registerManagedElement(el, config)).toThrow("old paint failed");
        expect(elementStateMap.get(el)?.sharedKey).toBe(record.key);
        expect(record.refCount).toBe(2);
        expect(getSvgBudgetStats().reservedPixels).toBe(200_000);
    });

    it("leaves the new filter intact when a too-small fallback triggers a new registration", async () => {
        const target = request(100);
        const record = await finish(target);
        target.size.width = 5;
        target.el.onDeactivate = () => {
            target.size.width = 100;
            registerManagedElement(target.el, target.state.config);
        };
        registerManagedElement(target.el, target.state.config);
        expect(target.el.style.getPropertyValue("--lg-filter")).toContain(record.filterId);
        expect(activeElements.has(target.el)).toBe(true);
        expect(getSvgBudgetStats().reservedPixels).toBe(100_000);
    });

    it("rolls back a failed batch fallback before continuing", () => {
        const target = request(100);
        const good = request(200);
        target.size.width = 5;
        vi.spyOn(console, "warn").mockImplementation(() => {});
        vi.spyOn(target.el.classList, "remove").mockImplementationOnce(() => { throw new Error("fallback failed"); });
        batchMeasureAndRebuild([target, good].map(({ el, state }) => ({ element: el, config: state.config })));
        expect(elementStateMap.has(target.el)).toBe(false);
        expect(getSvgBudgetStats().reservedPixels).toBe(200_000);
    });

    it("unwinds a partially applied selector after a registration error", () => {
        const el = document.body.appendChild(new ReactiveTarget());
        vi.spyOn(el.style, "setProperty").mockImplementationOnce(() => { throw new Error("write failed"); });
        expect(() => registerManagedElement(el, { ...DEFAULT_GLASS_CONFIG, variant: "regular" })).toThrow("write failed");
        expect(el.classList.contains("lg-surface")).toBe(false);
        expect(el.hasAttribute("data-lg-variant")).toBe(false);
    });

    it("measures the new variant radius, including on manual updates", () => {
        const el = document.body.appendChild(new ReactiveTarget());
        Object.defineProperties(el, { offsetWidth: { value: 200 }, offsetHeight: { value: 100 } });
        const computed = window.getComputedStyle.bind(window);
        vi.spyOn(window, "getComputedStyle").mockImplementation(node => node === el
            ? { borderTopLeftRadius: el.style.getPropertyValue("--_lg-radius") || "7px" } as CSSStyleDeclaration
            : computed(node));
        const config = { ...DEFAULT_GLASS_CONFIG, variant: "regular" as const, pill: false };
        registerManagedElement(el, { ...config, radius: 11 });
        expect(elementStateMap.get(el)?.pendingFilter?.meta.radius).toBe(11);
        registerManagedElement(el, { ...config, radius: 25 });
        expect(elementStateMap.get(el)?.pendingFilter?.meta.radius).toBe(25);
    });

    it.each([false, true])("keeps distinct channel layouts across the SVG split threshold (larger first %s)", largerFirst => {
        const make = (chromaticAberration: number) => {
            const element = document.body.appendChild(document.createElement("div"));
            Object.defineProperties(element, { offsetWidth: { value: 200 }, offsetHeight: { value: 80 } });
            registerManagedElement(element, {
                ...DEFAULT_GLASS_CONFIG, scaleRatio: 10, maxScaleMultiplier: 5.5, chromaticAberration,
            });
            const state = elementStateMap.get(element)!;
            const record = state.pendingFilter?.record ?? sharedFilters.get(state.sharedKey!)!;
            return { record, channels: record.node!.querySelectorAll("feDisplacementMap").length };
        };
        // With a maximum scale of 77 these straddle the 0.4px split threshold.
        // Both effective chroma values previously rounded to 0.003 in the key.
        const [small, large] = largerFirst
            ? [make(0.0078), make(0.0061)].reverse()
            : [make(0.0061), make(0.0078)];
        expect(small.channels).toBe(1);
        expect(large.channels).toBe(3);
        expect(large.record.archetype).toBe(small.record.archetype);
        expect(make(0.0061).record).toBe(small.record);
    });

    it("releases a committing owner synchronously without losing a shared peer", async () => {
        const target = request(400, false);
        const peer = request(400);
        target.el.onActivate = () => unregisterManagedElement(target.el);
        const record = await finish(target);
        expect(elementStateMap.has(target.el)).toBe(false);
        expect(getSvgBudgetStats()).toMatchObject({ reservedPixels: 400_000, evictablePixels: 0 });
        expect(record.refCount).toBe(1);
        expect(activeElements.has(target.el)).toBe(false);
        expect(peer.state.sharedKey).toBe(record.key);
    });

    it("stops reclaiming once a fallback callback releases another reservation", () => {
        const pinned = request(1500);
        request(1500);
        const first = request(400, false);
        const second = request(600, false);
        first.el.onActivate = () => unregisterManagedElement(pinned.el);
        const admitted = request(900);
        expect(admitted.state.pendingFilter).toBeTruthy();
        expect(second.state.rejectionReason).toBeNull();
        expect(getSvgBudgetStats()).toMatchObject({ reservedPixels: 3_000_000, evictablePixels: 600_000 });
    });

    it("does not resurrect the requester released by an eviction callback", () => {
        request(1500);
        request(1500);
        const target = request(200);
        const victim = request(800, false);
        victim.el.onActivate = () => unregisterManagedElement(target.el);
        target.size.width = 900;
        registerManagedElement(target.el, { ...DEFAULT_GLASS_CONFIG, axis: "x" });
        expect(elementStateMap.has(target.el)).toBe(false);
        expect(getSvgBudgetStats().reservedPixels).toBe(3_000_000);
        expect(target.state.pendingFilter).toBeNull();
    });

    it("preserves a replacement registered from the old owner's teardown", async () => {
        const target = request(100);
        const record = await finish(target);
        target.el.onDeactivate = () => {
            registerManagedElement(target.el, { ...DEFAULT_GLASS_CONFIG, axis: "x" });
        };
        unregisterManagedElement(target.el);
        expect(elementStateMap.get(target.el)?.sharedKey).toBe(record.key);
        expect(target.el.style.getPropertyValue("--lg-filter")).toContain(record.filterId);
        expect(activeElements.has(target.el)).toBe(true);
        unregisterManagedElement(target.el);
        expect(getSvgBudgetStats().reservedPixels).toBe(0);
        expect(record.refCount).toBe(0);
    });

    it("stops a hollow commit after a style reaction releases the owner", async () => {
        const el = document.body.appendChild(new ReactiveTarget());
        Object.defineProperties(el, { offsetWidth: { value: 200 }, offsetHeight: { value: 100 } });
        registerManagedElement(el, { ...DEFAULT_GLASS_CONFIG, hollow: true });
        reactToStyle(el, "--lg-bezel", () => unregisterManagedElement(el));
        const record = elementStateMap.get(el)!.pendingFilter!.record;
        record.finishPreload!(true, false);
        await record.readyPromise;
        expect(elementStateMap.has(el)).toBe(false);
        expect(getSvgBudgetStats().reservedPixels).toBe(0);
        expect(el.style.cssText).toBe("");
    });

    it("preserves a replacement registered from a style removal during teardown", async () => {
        const target = request(100);
        const record = await finish(target);
        reactToStyle(target.el, "--lg-filter", () => {
            registerManagedElement(target.el, { ...DEFAULT_GLASS_CONFIG, axis: "x" });
        }, true);
        unregisterManagedElement(target.el);
        expect(elementStateMap.get(target.el)?.sharedKey).toBe(record.key);
        expect(target.el.style.getPropertyValue("--lg-filter")).toContain(record.filterId);
        expect(target.el.classList.contains("lg-on")).toBe(true);
        expect(target.el.style.getPropertyValue("--lg-radius")).toBe("18px");
        expect(getSvgBudgetStats().reservedPixels).toBe(100_000);
    });

    it("does not resurrect a target released by a radius change", async () => {
        const target = request(100);
        await finish(target);
        reactToStyle(target.el, "--lg-radius", () => unregisterManagedElement(target.el));
        registerManagedElement(target.el, { ...DEFAULT_GLASS_CONFIG, axis: "x", radius: 24 });
        expect(elementStateMap.has(target.el)).toBe(false);
        expect(getSvgBudgetStats().reservedPixels).toBe(0);
        expect(target.state.pendingFilter).toBeNull();
        expect(activeElements.has(target.el)).toBe(false);
    });

    it("rolls back a synchronous commit error without losing a warm peer", async () => {
        const target = request(100);
        const record = await finish(target);
        const el = document.body.appendChild(new ReactiveTarget());
        Object.defineProperties(el, { offsetWidth: { value: 100 }, offsetHeight: { value: 1000 } });
        vi.spyOn(el.style, "setProperty").mockImplementationOnce(() => { throw new Error("paint failed"); });
        expect(() => registerManagedElement(el, { ...DEFAULT_GLASS_CONFIG, axis: "x" })).toThrow("paint failed");
        expect(elementStateMap.has(el)).toBe(false);
        expect(activeElements.has(el)).toBe(false);
        expect(record.refCount).toBe(1);
        expect(getSvgBudgetStats().reservedPixels).toBe(100_000);
        expect(target.el.classList.contains("lg-on")).toBe(true);
    });

    it("skips a batch target removed or replaced during measurement", async () => {
        const first = request(100);
        const removed = request(100);
        const replaced = request(100);
        await finish(first);
        const original = first.el.offsetWidth;
        const next = { ...replaced.state.config, radius: 26 };
        vi.spyOn(first.el, "offsetWidth", "get").mockImplementationOnce(() => {
            unregisterManagedElement(removed.el);
            registerManagedElement(replaced.el, next);
            return original;
        });
        batchMeasureAndRebuild([first, removed, replaced].map(({el, state}) => ({ element: el, config: state.config })));
        expect(elementStateMap.has(removed.el)).toBe(false);
        expect(elementStateMap.get(replaced.el)?.config).toBe(next);
        expect(getSvgBudgetStats().reservedPixels).toBe(200_000);
    });

    it("isolates a failed batch measurement and resizes its healthy peer", async () => {
        const bad = request(100);
        const good = request(100);
        await finish(good);
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        vi.spyOn(bad.el, "offsetWidth", "get").mockImplementationOnce(() => { throw new Error("layout failed"); });
        good.size.width = 300;
        batchMeasureAndRebuild([bad, good].map(({el, state}) => ({ element: el, config: state.config })));
        expect(warn).toHaveBeenCalledOnce();
        expect(elementStateMap.has(bad.el)).toBe(false);
        expect(good.state.reservedArea).toBe(300_000);
        expect(getSvgBudgetStats().reservedPixels).toBe(300_000);
    });

    it("keeps a global shutdown final even when a custom element re-registers itself", async () => {
        const target = request(100);
        await finish(target);
        let calls = 0;
        target.el.onDeactivate = function again() {
            // Bound the reproduction even if the engine iterates its live Set.
            if (++calls < 4) target.el.onDeactivate = again;
            registerManagedElement(target.el, { ...DEFAULT_GLASS_CONFIG, axis: "x" });
        };
        const add = vi.spyOn(window, "addEventListener");
        destroyLiquidGlass();
        expect(calls).toBe(1);
        expect(add.mock.calls.filter(([type]) => type === "pageshow")).toHaveLength(0);
        expect(elementStateMap.has(target.el)).toBe(false);
        expect(getSvgBudgetStats().reservedPixels).toBe(0);
        const fresh = request(100);
        await finish(fresh);
        expect(activeElements.has(fresh.el)).toBe(true);
    });

    it("finishes scheduled resizes if the optional scheduler yield rejects", async () => {
        const targets = Array.from({ length: 5 }, () => request(100));
        await finish(targets[0]);
        targets[4].size.width = 300;
        for (const { el } of targets) dirtyElements.add(el);
        vi.stubGlobal("scheduler", { yield: async () => { throw new DOMException("Aborted", "AbortError"); } });
        await flushDirtyElements();
        expect(targets[4].state.reservedArea).toBe(300_000);
    });

    it("drains a second resize requested in the same turn", async () => {
        const target = request(100);
        await finish(target);
        target.size.width = 200;
        dirtyElements.add(target.el);
        const first = flushDirtyElements();
        target.size.width = 300;
        dirtyElements.add(target.el);
        await Promise.all([first, flushDirtyElements()]);
        expect(dirtyElements.size).toBe(0);
        expect(getSvgBudgetStats().reservedPixels).toBe(300_000);
    });

    it("discards a measured growth when the box returns to its committed size during a yield", async () => {
        const targets = Array.from({ length: 5 }, () => request(100));
        await finish(targets[0]);
        const last = targets[4];
        last.size.width = 500;
        for (const { el } of targets) dirtyElements.add(el);
        vi.stubGlobal("scheduler", { yield: async () => {
            last.size.width = 100;
            scheduleRebuildLiquidGlass([{
                target: last.el, borderBoxSize: [{ inlineSize: 100, blockSize: 1000 }],
            } as unknown as ResizeObserverEntry]);
        } });
        await flushDirtyElements();
        expect(getSvgBudgetStats().reservedPixels).toBe(500_000);
        expect(last.state.pendingFilter).toBeNull();
    });

    it("isolates a broken measurement and completes the remaining resizes", async () => {
        const bad = request(100);
        const good = request(100);
        await finish(good);
        vi.spyOn(console, "warn").mockImplementation(() => {});
        vi.spyOn(bad.el, "offsetWidth", "get").mockImplementation(() => { throw new Error("layout failed"); });
        good.size.width = 300;
        dirtyElements.add(bad.el);
        dirtyElements.add(good.el);
        await flushDirtyElements();
        expect(elementStateMap.has(bad.el)).toBe(false);
        expect(good.state.reservedArea).toBe(300_000);
        expect(dirtyElements.size).toBe(0);
    });
});
