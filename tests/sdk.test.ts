import { mount } from "@vue/test-utils";
import { createApp, defineComponent, h, nextTick, reactive, ref, withDirectives } from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";
import { liquidGlass, glassSlider, glassSwitch } from "../src/svelte/index.js";
import { liquidGlassPlugin, type GlassAlpine } from "../src/alpine/index.js";
import { vGlassSlider, vLiquidGlass, LiquidGlassPlugin } from "../src/vue/index.js";
import { getGlassDiagnostics, onQualityTierChange } from "../src/diagnostics/index.js";
import { applyQualityTier, resetTelemetryForTesting } from "../src/core/telemetry.js";
import { buildGlassCssStyle, resolveGlassConfig } from "../src/ssr/index.js";
import { buildSpringPropagator, stepSpringInPlace } from "../src/motion/index.js";
import { resolveCaptureDimensions } from "../src/capture/index.js";
import { destroyLiquidGlass } from "../src/index.js";

afterEach(() => {
    destroyLiquidGlass();
    resetTelemetryForTesting();
    document.body.replaceChildren();
    vi.useRealTimers();
    vi.restoreAllMocks();
});

const radius = (el: HTMLElement) => el.style.getPropertyValue("--lg-radius");

describe("framework bindings", () => {
    it("replaces action options, resets removed values and ignores updates after teardown", () => {
        const el = document.body.appendChild(document.createElement("div"));
        el.style.setProperty("--lg-radius", "13px");
        const options = { engine: "css" as const, radius: 8 };
        const action = liquidGlass(el, options);
        expect(radius(el)).toBe("8px");
        options.radius = 9;
        action.update(options);
        expect(radius(el)).toBe("9px");
        action.update({ engine: "css" });
        expect(radius(el)).toBe(""); // CSS supplies the radius when no override is present.
        action.destroy();
        action.destroy();
        action.update(options);
        expect(radius(el)).toBe("13px");
        expect(el.classList.contains("lg-surface")).toBe(false);
    });

    it("applies in-place layer edits and deletions without replacing a supplied glider", () => {
        const nav = document.body.appendChild(document.createElement("nav"));
        nav.innerHTML = "<button>A</button><button>B</button>";
        const glider = nav.appendChild(document.createElement("span"));
        const options = {
            engine: "css" as const,
            gliderElement: glider,
            lightTilt: { horizontal: 0.2, vertical: 0 },
            trackOptions: { blur: 2 as number | undefined },
            gliderOptions: { lightTilt: { horizontal: 0.4, vertical: 0 } },
        };
        const tabs = glassSwitch(nav, options);
        try {
            expect(nav.style.getPropertyValue("--lg-filter")).toContain("blur(7.0px)");
            expect(glider.style.getPropertyValue("--lg-light-x")).toBe("0.400");
            options.trackOptions.blur = 4;
            options.gliderOptions.lightTilt.horizontal = 0.8;
            tabs.update(options);
            expect(nav.style.getPropertyValue("--lg-filter")).toContain("blur(14.0px)");
            expect(glider.style.getPropertyValue("--lg-light-x")).toBe("0.800");
            delete options.trackOptions.blur;
            tabs.update(options);
            expect(nav.style.getPropertyValue("--lg-filter")).toBe("blur(0.0px)");
            tabs.update({ ...options, gliderOptions: undefined });
            expect(glider.style.getPropertyValue("--lg-light-x")).toBe("0.200");
            expect(nav.querySelector(".lg-switch-glider")).toBe(glider);
        } finally {
            tabs.destroy();
        }
        expect(glider.parentElement).toBe(nav);
        expect(glider.classList.contains("lg-switch-glider")).toBe(false);
    });

    it("stops using a detached bounds object after an equal replacement", () => {
        const el = document.body.appendChild(document.createElement("button"));
        const onDragChange = vi.fn();
        const bounds = { maxX: 100 };
        const options = { engine: "css" as const, pill: true, draggable: "free" as const, onDragChange };
        const action = liquidGlass(el, { ...options, dragBounds: bounds });
        try {
            action.update({ ...options, dragBounds: { ...bounds } });
            bounds.maxX = 10;
            el.dispatchEvent(new MouseEvent("pointerdown"));
            el.dispatchEvent(new MouseEvent("pointermove", { clientX: 80 }));
            expect(onDragChange).toHaveBeenLastCalledWith(80, 0, true);
        } finally {
            action.destroy();
        }
    });

    it("removes wrappers and restores control ownership", () => {
        vi.useFakeTimers();
        const input = document.body.appendChild(document.createElement("input"));
        input.type = "range";
        const nav = document.body.appendChild(document.createElement("nav"));
        nav.innerHTML = '<button data-value="a">A</button><button data-value="b">B</button>';
        const slider = glassSlider(input, { engine: "css" });
        const tabs = glassSwitch(nav, { engine: "css", value: "b" });
        expect(input.closest(".lg-slider")).toBeTruthy();
        expect(nav.querySelector('[aria-selected="true"]')?.textContent).toBe("B");
        tabs.update({ engine: "css", value: "a" });
        vi.advanceTimersByTime(1500);
        expect(nav.querySelector('[aria-selected="true"]')?.textContent).toBe("A");
        slider.destroy();
        tabs.destroy();
        expect(input.parentNode).toBe(document.body);
        expect(nav.querySelector(".lg-switch-glider")).toBeNull();
    });

    it("releases Alpine bindings when cleanup runs during the first mount", () => {
        type Handler = Parameters<GlassAlpine["directive"]>[1];
        const handlers = new Map<string, Handler>();
        liquidGlassPlugin({ directive: (name, handler) => handlers.set(name, handler) });
        const el = document.body.appendChild(document.createElement("div"));
        let cleanup!: () => void;
        const dispose = vi.fn(() => cleanup());
        handlers.get("glass")!(el, { expression: "options" }, {
            evaluateLater: () => receive => receive({ engine: "css", radius: 7, onEngineChange: dispose }),
            effect: run => run(),
            cleanup: fn => { cleanup = fn; },
        });
        expect(dispose).toHaveBeenCalledOnce();
        expect(el.hasAttribute("data-lg-surface")).toBe(false);
        expect(radius(el)).toBe("");
    });

    it("releases Vue bindings if the initial engine callback unmounts the app", async () => {
        const host = document.body.appendChild(document.createElement("section"));
        const show = ref(false);
        let mounted!: HTMLElement;
        const dispose = vi.fn(() => {
            mounted = host.firstElementChild as HTMLElement;
            app.unmount();
        });
        const app = createApp({
            render: () => show.value ? withDirectives(h("div"), [[vLiquidGlass, {
                engine: "css", radius: 7, onEngineChange: dispose,
            }]]) : null,
        });
        app.mount(host);
        show.value = true;
        await nextTick();
        expect(dispose).toHaveBeenCalledOnce();
        expect(mounted.isConnected).toBe(false);
        expect(mounted.hasAttribute("data-lg-surface")).toBe(false);
        expect(radius(mounted)).toBe("");
    });

    it("discards stale Alpine resolutions across value changes, false and cleanup", () => {
        type Handler = Parameters<GlassAlpine["directive"]>[1];
        const handlers = new Map<string, Handler>();
        liquidGlassPlugin({ directive: (name, handler) => handlers.set(name, handler) });
        expect([...handlers.keys()]).toEqual(["glass", "glass-switch", "glass-slider"]);
        const el = document.body.appendChild(document.createElement("div"));
        let run!: () => void;
        let cleanup!: () => void;
        const resolve: Array<(value: unknown) => void> = [];
        handlers.get("glass")!(el, { expression: "options" }, {
            evaluateLater: () => receive => resolve.push(receive),
            effect: fn => { run = fn; run(); },
            cleanup: fn => { cleanup = fn; },
        });
        run();
        resolve[1]!({ engine: "css", radius: 7 });
        resolve[0]!({ engine: "css", radius: 20 });
        expect(radius(el)).toBe("7px");
        run();
        resolve[2]!(false);
        expect(radius(el)).toBe("");
        run();
        resolve[3]!({ engine: "css", radius: 12 });
        expect(radius(el)).toBe("12px");
        run();
        cleanup();
        resolve[4]!({ engine: "css", radius: 21 });
        run(); // A queued effect may start after cleanup.
        expect(resolve).toHaveLength(5);
        expect(radius(el)).toBe("");
        expect(el.hasAttribute("data-lg-surface")).toBe(false);
    });

    it("tracks nested edits to a stable reactive Vue directive value", async () => {
        const options = reactive({ engine: "css" as const, lightTilt: { horizontal: 0.2, vertical: 0 } });
        const wrapper = mount(defineComponent({
            setup: () => () => withDirectives(h("input", { type: "range" }), [[vGlassSlider, options]]),
        }), { attachTo: document.body });
        try {
            const thumb = document.querySelector<HTMLElement>(".lg-slider-thumb")!;
            expect(thumb.style.getPropertyValue("--lg-light-x")).toBe("0.200");
            options.lightTilt.horizontal = 0.7;
            await nextTick();
            expect(thumb.style.getPropertyValue("--lg-light-x")).toBe("0.700");
        } finally {
            wrapper.unmount();
        }
    });

    it("does not attach a deferred Vue directive after its element unmounts", async () => {
        const show = ref(false);
        let el!: HTMLElement;
        const wrapper = mount(defineComponent({
            setup: () => () => show.value ? withDirectives(h("div", {
                onVnodeBeforeMount(vnode) {
                    el = vnode.el as HTMLElement;
                    show.value = false;
                },
            }), [[vLiquidGlass, { engine: "css", radius: 10 }]]) : null,
        }), { attachTo: document.body });
        show.value = true;
        await nextTick();
        expect(el.isConnected).toBe(false);
        expect(radius(el)).toBe("");
        wrapper.unmount();
    });

    it("installs Vue directives and restores the element on unmount", async () => {
        const size = ref(8);
        const wrapper = mount(defineComponent({
            setup: () => () => withDirectives(h("div"), [[vLiquidGlass, { engine: "css", radius: size.value }]]),
        }), { attachTo: document.body, global: { plugins: [LiquidGlassPlugin] } });
        const el = wrapper.element as HTMLElement;
        expect(radius(el)).toBe("8px");
        size.value = 17;
        await nextTick();
        expect(radius(el)).toBe("17px");
        wrapper.unmount();
        expect(radius(el)).toBe("");
    });
});

describe("specialized SDKs", () => {
    it("keeps diagnostic snapshots detached and cancels identical listeners independently", () => {
        const initial = getGlassDiagnostics();
        initial.glass.liveFilters = 999;
        initial.webgl.activeCount = 999;
        const listener = vi.fn();
        const unsubscribe = onQualityTierChange(listener);
        const other = onQualityTierChange(listener);
        applyQualityTier(1);
        unsubscribe();
        unsubscribe();
        applyQualityTier(2);
        other();
        applyQualityTier(0);
        expect(listener.mock.calls).toEqual([[1, 0], [1, 0], [2, 1]]);
        expect(getGlassDiagnostics().glass.liveFilters).toBe(0);
        expect(getGlassDiagnostics().webgl.activeCount).toBe(0);
    });

    it("delivers tier changes in order when a subscriber changes quality", () => {
        const calls: number[][] = [];
        onQualityTierChange(tier => { if (tier === 1) applyQualityTier(2); });
        onQualityTierChange((tier, previous) => calls.push([tier, previous]));
        applyQualityTier(1);
        expect(calls).toEqual([[1, 0], [2, 1]]);
    });

    it("keeps static styles consistent with config and leaves the DOM untouched", () => {
        const options = { preset: "crystal" as const, radius: 31, theme: "dark" as const };
        const before = document.head.innerHTML;
        expect(buildGlassCssStyle(options).borderRadius).toBe(resolveGlassConfig(options).radius + "px");
        expect(document.head.innerHTML).toBe(before);
    });

    it("rejects invalid spring pairs before writing adjacent values", () => {
        const prop = buildSpringPropagator(0.016, { stiffness: 30, gamma: 2 });
        const state = new Float64Array([1, 2, 3, 4, 5]);
        for (const slot of [-1, 0.5, 2, 3, NaN]) {
            expect(() => stepSpringInPlace(state, slot, 0, prop)).toThrow(RangeError);
        }
        expect([...state]).toEqual([1, 2, 3, 4, 5]);
    });

    it("rejects non-finite dimensions before allocating a capture", () => {
        for (const size of [Infinity, NaN, -1]) {
            expect(() => resolveCaptureDimensions(size, 2)).toThrow(RangeError);
            expect(() => resolveCaptureDimensions(2, size)).toThrow(RangeError);
        }
    });
});
