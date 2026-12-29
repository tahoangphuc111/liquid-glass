import { mount } from "@vue/test-utils";
import { h, nextTick, reactive, withDirectives } from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";
import { liquidGlassPlugin, type GlassAlpine } from "../src/alpine/index.js";
import * as liteScene from "../src/core/liteScene.js";
import { glassSlider, glassSwitch, type LiquidGlassSwitchOptions } from "../src/svelte/index.js";
import { vGlassSwitch } from "../src/vue/directives.js";

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
});

function range() {
    const input = document.body.appendChild(document.createElement("input"));
    input.type = "range";
    return input;
}

describe("full binding updates", () => {
    it("resets the outer slider update from an engine callback and accepts it again later", () => {
        vi.stubGlobal("__LG_FORCE_CHROMIUM__", true);
        const input = range();
        const action = glassSlider(input, { engine: "css" });
        const thumb = document.querySelector<HTMLElement>(".lg-slider-thumb")!;
        const outer = { engine: "lite" as const, orientation: "vertical" as const };
        try {
            action.update({ ...outer, onEngineChange() { action.update({ engine: "css" }); } });
            expect(thumb.dataset.lgEngine).toBe("css");
            expect(input.hasAttribute("aria-orientation")).toBe(false);
            action.update(outer);
            expect(thumb.dataset.lgEngine).toBe("lite");
            expect(input.getAttribute("aria-orientation")).toBe("vertical");
        } finally {
            action.destroy();
        }
    });

    it("keeps a nested switch update as the baseline for subsequent layer resets", () => {
        vi.stubGlobal("__LG_FORCE_CHROMIUM__", true);
        const nav = document.body.appendChild(document.createElement("nav"));
        nav.innerHTML = "<button>A</button><button>B</button>";
        const action = glassSwitch(nav, { engine: "css" });
        const glider = nav.querySelector<HTMLElement>(".lg-switch-glider")!;
        const tilt = { horizontal: 0.6, vertical: 0 };
        const next = { engine: "css" as const, trackOptions: { blur: 3 }, gliderOptions: { lightTilt: tilt } };
        try {
            action.update({
                engine: "css", gliderOptions: { engine: "lite" },
                onEngineChange() {
                    action.update(next);
                    tilt.horizontal = 0.9;
                },
            });
            expect(glider.style.getPropertyValue("--lg-light-x")).toBe("0.600");
            action.update({ engine: "css" });
            expect(nav.style.getPropertyValue("--lg-filter")).toBe("blur(0.0px)");
            expect(glider.dataset.lgEngine).toBe("css");
        } finally {
            action.destroy();
        }
    });

    it("retains a slider canvas when changing its source and forwards Lite scene replacements", () => {
        vi.stubGlobal("__LG_FORCE_CHROMIUM__", false);
        vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({} as CanvasRenderingContext2D);
        const scenes = vi.spyOn(liteScene, "createLiteScene");
        const input = range();
        const source = document.createElement("div");
        const canvas = document.createElement("canvas");
        const options = { engine: "lite" as const, sceneElement: source, sceneCanvas: canvas };
        const action = glassSlider(input, options);
        try {
            const replacement = document.createElement("div");
            action.update({ ...options, sceneElement: replacement });
            expect(scenes.mock.calls.at(-1)?.[2]).toBe(replacement);
            expect(scenes.mock.calls.at(-1)?.[1]).toBe(canvas);
            const other = document.createElement("canvas");
            action.update({ ...options, sceneCanvas: other });
            expect(scenes.mock.calls.at(-1)?.[1]).toBe(other);
            action.update({ engine: "lite", sceneElement: canvas });
            expect(scenes.mock.calls.at(-1)?.[1]).toBeNull();
            expect(scenes.mock.calls.at(-1)?.[2]).toBe(canvas);
        } finally {
            action.destroy();
        }
    });

    it("restores an unchanged controlled value after an unaccepted switch click", () => {
        vi.useFakeTimers();
        const nav = document.body.appendChild(document.createElement("nav"));
        nav.innerHTML = "<button>A</button><button>B</button>";
        const options = { engine: "css" as const, value: "A", onChange: vi.fn() };
        const action = glassSwitch(nav, options);
        try {
            nav.querySelectorAll("button")[1]!.click();
            vi.advanceTimersByTime(1500);
            expect(nav.querySelector('[aria-selected="true"]')?.textContent).toBe("B");
            action.update(options);
            vi.advanceTimersByTime(1500);
            expect(nav.querySelector('[aria-selected="true"]')?.textContent).toBe("A");
            expect(options.onChange).toHaveBeenCalledOnce();
        } finally {
            action.destroy();
        }
    });

    it("moves a Vue switch to a replacement glider and releases it on omission", async () => {
        vi.useFakeTimers();
        const first = document.createElement("span");
        const second = document.createElement("span");
        const options = reactive<LiquidGlassSwitchOptions>({
            engine: "css", gliderElement: first, gliderOptions: { blur: 2 },
        });
        const wrapper = mount({
            render: () => withDirectives(h("nav", [h("button", "A"), h("button", "B")]), [[vGlassSwitch, options]]),
        }, { attachTo: document.body });
        try {
            const nav = wrapper.element;
            nav.append(first, second);
            nav.querySelectorAll("button")[1]!.click();
            vi.advanceTimersByTime(1500);
            options.gliderElement = second;
            options.gliderOptions!.blur = 4;
            await nextTick();
            expect(nav.querySelector(".lg-switch-glider")).toBe(second);
            expect(nav.querySelector('[aria-selected="true"]')?.textContent).toBe("B");
            expect(first.hasAttribute("data-lg-surface")).toBe(false);
            expect(second.style.getPropertyValue("--lg-filter")).toContain("blur(14.0px)");
            delete options.gliderElement;
            await nextTick();
            expect(second.classList.contains("lg-switch-glider")).toBe(false);
            expect(nav.querySelectorAll(".lg-switch-glider")).toHaveLength(1);
        } finally {
            wrapper.unmount();
        }
    });

    it("keeps one connected Alpine slider when its mount callback evaluates new options", () => {
        type Handler = Parameters<GlassAlpine["directive"]>[1];
        const handlers = new Map<string, Handler>();
        liquidGlassPlugin({ directive: (name, handler) => handlers.set(name, handler) });
        const input = range();
        let run!: () => void;
        let cleanup!: () => void;
        let value: unknown = { engine: "css", onEngineChange() {
            value = { engine: "css", orientation: "vertical" };
            run();
        } };
        handlers.get("glass-slider")!(input, { expression: "options" }, {
            evaluateLater: () => receive => receive(value),
            effect: fn => { run = fn; run(); },
            cleanup: fn => { cleanup = fn; },
        });
        try {
            expect(input.isConnected).toBe(true);
            expect(document.querySelectorAll(".lg-slider")).toHaveLength(1);
            expect(input.getAttribute("aria-orientation")).toBe("vertical");
        } finally {
            cleanup();
        }
        expect(input.parentElement).toBe(document.body);
        expect(input.classList.contains("lg-slider-native")).toBe(false);
    });
});
