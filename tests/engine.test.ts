import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_GLASS_CONFIG } from "../src/core/config.js";
import {
    destroyLiquidGlass, dirtyElements, elementStateMap, initLiquidGlass,
    rebuildAllLiquidGlassFilters, registerManagedElement, scheduleRebuildLiquidGlass,
    unregisterManagedElement, getSvgBudgetStats,
} from "../src/core/engine.js";
import { sharedFilters, type SharedFilterRecord } from "../src/core/filter.js";
import { resetWasmModuleForTesting } from "../src/core/wasm.js";

describe("batch selector lifecycle", () => {
    beforeEach(() => {
        vi.stubGlobal("__LG_FORCE_CHROMIUM__", true);
        vi.stubGlobal("navigator", { hardwareConcurrency: 8, deviceMemory: 8 });
    });

    afterEach(() => {
        destroyLiquidGlass();
        document.body.replaceChildren();
        resetWasmModuleForTesting();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it("queries each exact selector once and resolves only the winning config per element", () => {
        const selector = 'section > :is(button, a)[data-label="a,b"]';
        document.body.innerHTML = '<section>' +
            '<button data-label="a,b" data-lg-engine="css"></button>'.repeat(40) +
            '<a data-lg-engine="css"></a></section>';
        const targets = Array.from(document.body.querySelectorAll<HTMLElement>("button, a"));
        const reads = targets.map(target => vi.spyOn(target, "attributes", "get"));
        const queries = vi.spyOn(document, "querySelectorAll");
        const configs = Array.from({ length: 24 }, (_, i) => ({
            ...DEFAULT_GLASS_CONFIG, selector: i === 12 ? "button, a" : selector, radius: i + 1,
        }));
        rebuildAllLiquidGlassFilters(configs);
        expect({
            queries: queries.mock.calls.length,
            attributeReads: reads.reduce((sum, spy) => sum + spy.mock.calls.length, 0),
        }).toEqual({ queries: 2, attributeReads: 41 });
        expect(targets[0].style.getPropertyValue("--_lg-radius")).toBe("24px");
        expect(targets[40].style.getPropertyValue("--_lg-radius")).toBe("13px");
    });

    it("restores the host radius and preserves subsequent rim edits when releasing a selector", () => {
        const el = document.body.appendChild(document.createElement("section"));
        el.dataset.lgEngine = "css";
        el.style.setProperty("--_lg-radius", "21px", "important");
        el.style.setProperty("--_lg-rim-opacity", "0.1");
        const config = { ...DEFAULT_GLASS_CONFIG, selector: "section", radius: 12, highlight: 0.65 };
        initLiquidGlass([config]);
        expect(el.style.getPropertyValue("--_lg-radius")).toBe("12px");
        initLiquidGlass([{ ...config, radius: 26, highlight: 0.5 }]);
        expect(el.style.getPropertyValue("--_lg-radius")).toBe("26px");
        expect(el.style.getPropertyValue("--_lg-rim-opacity")).toBe("0.5");
        el.style.setProperty("--_lg-rim-opacity", "0.8");
        destroyLiquidGlass();
        expect(el.style.getPropertyValue("--_lg-rim-opacity")).toBe("0.8");
        expect(el.style.getPropertyValue("--_lg-radius")).toBe("21px");
    });

    it("does not re-enter the batch when WASM becomes ready synchronously", () => {
        const target = document.body.appendChild(document.createElement("div"));
        target.className = "cold";
        const queries = vi.spyOn(document, "querySelectorAll");
        const measure = vi.spyOn(target, "getBoundingClientRect");
        initLiquidGlass([{ ...DEFAULT_GLASS_CONFIG, selector: ".cold" }]);
        expect({
            queries: queries.mock.calls.filter(([selector]) => selector === ".cold").length,
            measures: measure.mock.calls.length,
        }).toEqual({ queries: 1, measures: 1 });
        expect(elementStateMap.has(target)).toBe(true);
    });

    it("retries a manual target when synchronous WASM compilation is unavailable", async () => {
        const wasm = WebAssembly;
        const instantiate = vi.fn((bytes: BufferSource) => wasm.instantiate(bytes));
        vi.stubGlobal("WebAssembly", {
            Module: class { constructor() { throw new Error("async only"); } },
            instantiate,
        });
        const target = document.body.appendChild(document.createElement("div"));
        registerManagedElement(target, DEFAULT_GLASS_CONFIG);
        expect(elementStateMap.has(target)).toBe(false);
        await instantiate.mock.results[0].value;
        expect(elementStateMap.has(target)).toBe(true);
    });

    it("does not rescan the document for each manual registration", () => {
        initLiquidGlass([{ ...DEFAULT_GLASS_CONFIG, selector: ".batch" }]);
        const queries = vi.spyOn(document, "querySelectorAll");
        for (let i = 0; i < 20; i++) {
            registerManagedElement(document.body.appendChild(document.createElement("div")), DEFAULT_GLASS_CONFIG);
        }
        expect(queries.mock.calls.filter(([selector]) => selector === ".batch")).toHaveLength(0);
    });

    it("reconciles nested additions, removals and changed options on explicit reinitialization", () => {
        const configs = [{ ...DEFAULT_GLASS_CONFIG, selector: ".list > div > button" }];
        document.body.innerHTML = '<section class="list"><div><button data-lg-engine="css"></button></div></section>';
        const list = document.body.firstElementChild!;
        const previous = list.querySelector("button")!;
        initLiquidGlass(configs);
        expect(previous.hasAttribute("data-lg-lite")).toBe(true);
        list.innerHTML = '<div><button data-lg-engine="css"></button></div>';
        configs[0].radius = 37;
        initLiquidGlass(configs);
        expect(previous.hasAttribute("data-lg-lite")).toBe(false);
        expect(list.querySelector("button")!.style.getPropertyValue("--_lg-radius")).toBe("37px");
    });

    it("uses current selectors after parsing and cancels pending initialization on destroy", () => {
        vi.spyOn(document, "readyState", "get").mockReturnValue("loading");
        initLiquidGlass([{ ...DEFAULT_GLASS_CONFIG, selector: ".first" }]);
        initLiquidGlass([{ ...DEFAULT_GLASS_CONFIG, selector: ".second" }]);
        document.body.innerHTML = '<div><i class="first" data-lg-engine="css"></i><i class="second" data-lg-engine="css"></i></div>';
        document.dispatchEvent(new Event("DOMContentLoaded"));
        expect(document.querySelector(".first")!.hasAttribute("data-lg-lite")).toBe(false);
        expect(document.querySelector(".second")!.hasAttribute("data-lg-lite")).toBe(true);
        destroyLiquidGlass();
        initLiquidGlass();
        destroyLiquidGlass();
        const queries = vi.spyOn(document, "querySelectorAll");
        document.dispatchEvent(new Event("DOMContentLoaded"));
        expect(queries).not.toHaveBeenCalled();
    });

    it("drops a detached manual registration when resize cleanup releases its state", () => {
        const parent = document.body.appendChild(document.createElement("section"));
        const target = parent.appendChild(document.createElement("div"));
        registerManagedElement(target, DEFAULT_GLASS_CONFIG);
        expect(elementStateMap.has(target)).toBe(true);
        dirtyElements.add(target);
        parent.remove();
        scheduleRebuildLiquidGlass([{ target } as unknown as ResizeObserverEntry]);
        expect(elementStateMap.has(target)).toBe(false);
        expect(dirtyElements.has(target)).toBe(false);
        document.body.append(parent);
        rebuildAllLiquidGlassFilters([]);
        expect(elementStateMap.has(target)).toBe(false);
    });

    it("does not disable an active child when an undersized matching parent is added", async () => {
        vi.stubGlobal("URL", class extends URL {
            static createObjectURL() { return "blob:batch-child"; }
            static revokeObjectURL() {}
        });
        const parent = document.body.appendChild(document.createElement("section"));
        const child = parent.appendChild(document.createElement("button"));
        Object.defineProperties(child, { offsetWidth: { value: 120 }, offsetHeight: { value: 40 } });
        const config = { ...DEFAULT_GLASS_CONFIG, selector: "button" };
        initLiquidGlass([config]);
        const record = elementStateMap.get(child)!.pendingFilter!.record;
        record.finishPreload!(true, false);
        await record.readyPromise;
        expect(child.classList.contains("lg-on")).toBe(true);
        rebuildAllLiquidGlassFilters([config, { ...config, selector: "section" }]);
        expect(elementStateMap.get(parent)?.rejectionReason).toBe("too_small");
        expect(child.classList.contains("lg-on")).toBe(true);
        expect(record.refCount).toBe(1);
    });

    describe("SVG device area while maps load", () => {
        beforeEach(() => {
            vi.useFakeTimers();
            vi.stubGlobal("devicePixelRatio", 1);
            vi.stubGlobal("IntersectionObserver", undefined);
            let id = 0;
            vi.stubGlobal("URL", class extends URL {
                static createObjectURL() { return "blob:area-" + ++id; }
                static revokeObjectURL() {}
            });
            vi.spyOn(console, "warn").mockImplementation(() => {});
        });

        afterEach(() => { vi.useRealTimers(); });

        // Each width unit costs 1,000 device pixels. Single-row maps keep the fixture small.
        function request(width: number, alwaysOn = true, el = document.body.appendChild(document.createElement("div"))) {
            Object.defineProperties(el, {
                offsetWidth: { configurable: true, value: width },
                offsetHeight: { configurable: true, value: 1000 },
            });
            registerManagedElement(el, { ...DEFAULT_GLASS_CONFIG, axis: "x", alwaysOn });
            return { el, state: elementStateMap.get(el)! };
        }

        async function finish(record: SharedFilterRecord) {
            const ready = record.readyPromise;
            record.finishPreload!(true, false);
            await ready;
        }

        it("reports detached pixel counts including pending decodes and clears released reservations", async () => {
            const first = request(1000, false);
            const required = request(1200);
            const stats = getSvgBudgetStats();
            expect(stats).toEqual({
                reservedPixels: 2_200_000, evictablePixels: 1_000_000,
                maxPixels: 4_000_000, maxElementPixels: 1_500_000,
            });
            stats.reservedPixels = -1;
            await finish(first.state.pendingFilter!.record);
            expect(getSvgBudgetStats().reservedPixels).toBe(2_200_000);
            unregisterManagedElement(required.el);
            expect(getSvgBudgetStats().reservedPixels).toBe(1_000_000);
            unregisterManagedElement(first.el);
            expect(getSvgBudgetStats()).toMatchObject({ reservedPixels: 0, evictablePixels: 0 });
        });

        it("rejects impossible requests without visiting every optional surface", () => {
            request(1500);
            request(1500);
            const optional = Array.from({ length: 50 }, () => request(20, false));
            let reads = 0;
            for (const { state } of optional) {
                const config = state.config;
                Object.defineProperty(state, "config", {
                    configurable: true,
                    get() { ++reads; return config; },
                    set(next) { Object.defineProperty(state, "config", { value: next, writable: true }); },
                });
            }
            for (let i = 0; i < 20; i++) expect(request(1100).state.rejectionReason).toBe("over_total_budget");
            expect(reads).toBe(0);
        });

        it("moves pending reservations between priority classes without double counting", () => {
            request(1500);
            request(1500);
            const optional = request(1000, false);
            request(1000, true, optional.el);
            expect(request(500).state.rejectionReason).toBe("over_total_budget");
            request(1000, false, optional.el);
            expect(request(500).state.pendingFilter).toBeTruthy();
            expect(optional.state.rejectionReason).toBe("budget_evicted");
        });

        it("charges each pending owner in request order and skips work past the cap", async () => {
            const a = request(1500);
            const b = request(1500);
            const c = request(1000);
            const overflow = Array.from({ length: 16 }, (_, i) => request(100 + i));
            expect(sharedFilters.size).toBe(2);
            await finish(c.state.pendingFilter!.record);
            await finish(a.state.pendingFilter!.record);
            expect([a, b, c].map(({ state }) => state.deviceArea)).toEqual([1_500_000, 1_500_000, 1_000_000]);
            expect(overflow.every(({ state }) => state.rejectionReason === "over_total_budget")).toBe(true);
        });

        it("gives alwaysOn priority even when an evicted preload finishes first", async () => {
            const a = request(1500);
            request(1500);
            await finish(a.state.pendingFilter!.record);
            const optional = request(1000, false);
            const stale = optional.state.pendingFilter!.record;
            const pinned = request(900);
            await finish(stale);
            await finish(pinned.state.pendingFilter!.record);
            expect(pinned.state.deviceArea).toBe(900_000);
            expect(optional.state.rejectionReason).toBe("budget_evicted");
            expect(stale.refCount).toBe(0);
        });

        it("does not evict an active filter when even reclaiming it cannot admit alwaysOn", async () => {
            const a = request(1500);
            request(1500);
            await finish(a.state.pendingFilter!.record);
            const optional = request(400, false);
            await finish(optional.state.pendingFilter!.record);
            expect(request(1100).state.rejectionReason).toBe("over_total_budget");
            expect(optional.state.deviceArea).toBe(400_000);
        });

        it("replaces only the growth reservation and holds the old area until a shrink commits", async () => {
            const a = request(1500);
            request(1500);
            await finish(a.state.pendingFilter!.record);
            const { el, state } = request(400);
            await finish(state.pendingFilter!.record);
            request(1000, true, el);
            const stale = state.pendingFilter!.record;
            request(700, true, el);
            await finish(stale);
            const other = request(300);
            await finish(other.state.pendingFilter!.record);
            expect(request(100).state.rejectionReason).toBe("over_total_budget");
            await finish(state.pendingFilter!.record);
            expect(state.deviceArea).toBe(700_000);
            request(200, true, el);
            const blocked = request(500);
            expect(blocked.state.rejectionReason).toBe("over_total_budget");
            await finish(state.pendingFilter!.record);
            request(500, true, blocked.el);
            await finish(blocked.state.pendingFilter!.record);
            expect(blocked.state.deviceArea).toBe(500_000);
        });

        it("updates the reservation when DPR changes without replacing the pending map", async () => {
            const a = request(1500);
            request(1500);
            const { el, state } = request(250);
            const pending = state.pendingFilter!;
            vi.stubGlobal("devicePixelRatio", 2);
            request(250, true, el);
            expect(state.pendingFilter).toBe(pending);
            expect(request(100).state.rejectionReason).toBe("over_total_budget");
            await finish(pending.record);
            await finish(a.state.pendingFilter!.record);
            expect(state.deviceArea).toBe(1_000_000);
        });

        it("releases both the committed area and pending growth after a decode failure", async () => {
            const a = request(1500);
            request(1500);
            await finish(a.state.pendingFilter!.record);
            const { el, state } = request(400);
            await finish(state.pendingFilter!.record);
            request(900, true, el);
            const record = state.pendingFilter!.record;
            const ready = record.readyPromise;
            record.preloadImage!.dispatchEvent(new Event("error"));
            await ready;
            expect(state.rejectionReason).toBe("map_decode_failed");
            expect(record.refCount).toBe(0);
            const replacement = request(1000);
            await finish(replacement.state.pendingFilter!.record);
            expect(replacement.state.deviceArea).toBe(1_000_000);
        });

        it("returns capacity on cancellation and a disconnected filter node", async () => {
            const a = request(1500);
            request(1500);
            const cancelled = request(1000);
            const stale = cancelled.state.pendingFilter!.record;
            unregisterManagedElement(cancelled.el);
            const invalid = request(900);
            const record = invalid.state.pendingFilter!.record;
            record.node!.remove();
            await finish(record);
            await finish(stale);
            await finish(a.state.pendingFilter!.record);
            expect(record.refCount).toBe(0);
            expect(request(1000).state.deviceArea).toBe(1_000_000);
            expect(request(100).state.rejectionReason).toBe("over_total_budget");
        });
    });
});
