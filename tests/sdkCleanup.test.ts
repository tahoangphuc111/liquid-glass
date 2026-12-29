import { afterEach, expect, it, vi } from "vitest";
import { createApp, h, nextTick, ref, withDirectives } from "vue";
import { liquidGlassPlugin, type GlassAlpine } from "../src/alpine/index.js";
import { glassSlider } from "../src/svelte/index.js";
import { vGlassSlider } from "../src/vue/directives.js";

afterEach(() => {
    vi.unstubAllGlobals();
    document.body.replaceChildren();
});

it("finishes an Alpine switch remount before a synchronous disable and re-enable", () => {
    let handler!: Parameters<GlassAlpine["directive"]>[1];
    liquidGlassPlugin({ directive(name, fn) { if (name === "glass-switch") handler = fn; } });
    const nav = document.body.appendChild(document.createElement("nav"));
    nav.innerHTML = "<button>A</button><button>B</button><span></span>";
    const glider = nav.querySelector("span")!;
    let run!: () => void;
    let cleanup!: () => void;
    let value: unknown = { engine: "css" };
    handler(nav, { expression: "options" }, {
        evaluateLater: () => receive => receive(value),
        effect: fn => { run = fn; run(); },
        cleanup: fn => { cleanup = fn; },
    });
    try {
        value = {
            engine: "css", gliderElement: glider,
            onEngineChange() {
                value = false;
                run();
                value = { engine: "css", value: "B" };
                run();
            },
        };
        run();
        expect(nav.querySelectorAll(".lg-switch-track")).toHaveLength(1);
        expect(nav.querySelectorAll(".lg-switch-glider")).toHaveLength(1);
        expect(nav.querySelector('[aria-selected="true"]')?.textContent).toBe("B");
    } finally {
        cleanup();
    }
    expect(nav.hasAttribute("data-lg-surface")).toBe(false);
    expect(glider.className).toBe("");
});

it("keeps Vue directive root replacements connected after releasing the old slider", async () => {
    const host = document.body.appendChild(document.createElement("div"));
    const key = ref(0);
    const app = createApp({
        render: () => key.value < 0 ? null : withDirectives(
            h("input", { type: "range", key: key.value }), [[vGlassSlider, { engine: "css" }]],
        ),
    });
    app.mount(host);
    try {
        const first = host.querySelector("input")!;
        key.value++;
        await nextTick();
        expect(first.classList.contains("lg-slider-native")).toBe(false);
        expect(host.querySelectorAll(".lg-slider > input")).toHaveLength(1);
        key.value = -1;
        await nextTick();
        expect(host.querySelector(".lg-slider")).toBeNull();
        key.value = 2;
        await nextTick();
        expect(host.querySelectorAll(".lg-slider > input")).toHaveLength(1);
    } finally {
        app.unmount();
    }
    expect(host.childNodes).toHaveLength(0);
});

it("resets partial slider changes after an engine callback throws during update", () => {
    vi.stubGlobal("__LG_FORCE_CHROMIUM__", true);
    const input = document.body.appendChild(document.createElement("input"));
    input.type = "range";
    const action = glassSlider(input, { engine: "css" });
    try {
        expect(() => action.update({
            engine: "lite", orientation: "vertical", onEngineChange() { throw new Error("engine"); },
        })).toThrow("engine");
        action.update({ engine: "css" });
        expect(input.getAttribute("aria-orientation")).toBeNull();
        expect(document.querySelector(".lg-slider-thumb")?.getAttribute("data-lg-engine")).toBe("css");
    } finally {
        action.destroy();
    }
});
