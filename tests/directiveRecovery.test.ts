import { afterEach, expect, it, vi } from "vitest";
import { createApp, h, nextTick, ref, withDirectives } from "vue";
import { liquidGlassPlugin, type GlassAlpine } from "../src/alpine/index.js";
import { glassSlider } from "../src/svelte/index.js";
import { vGlassSlider } from "../src/vue/directives.js";

afterEach(() => {
    vi.unstubAllGlobals();
    document.body.replaceChildren();
});

function range() {
    const input = document.body.appendChild(document.createElement("input"));
    input.type = "range";
    return input;
}

function alpineSlider(initial: unknown) {
    let handler!: Parameters<GlassAlpine["directive"]>[1];
    liquidGlassPlugin({ directive(name, fn) { if (name === "glass-slider") handler = fn; } });
    const input = range();
    let run!: () => void;
    let cleanup!: () => void;
    let value = initial;
    handler(input, { expression: "options" }, {
        evaluateLater: () => receive => receive(value),
        effect: fn => { run = fn; run(); },
        cleanup: fn => { cleanup = fn; },
    });
    return { input, cleanup, evaluate(next: unknown) { value = next; run(); } };
}

it("retries a failed Vue directive mount when its options change", async () => {
    const host = document.body.appendChild(document.createElement("div"));
    const fail = ref(true);
    const error = new Error("initial engine");
    const errors: unknown[] = [];
    const app = createApp({
        render: () => withDirectives(h("input", { type: "range" }), [[vGlassSlider, fail.value
            ? { engine: "css", onEngineChange() { throw error; } }
            : { engine: "css", orientation: "vertical" }]]),
    });
    app.config.errorHandler = err => { errors.push(err); };
    app.mount(host);
    try {
        const input = host.querySelector("input")!;
        expect(errors).toEqual([error]);
        expect(input.parentElement).toBe(host);
        fail.value = false;
        await nextTick();
        expect(host.querySelector(".lg-slider > input")).toBe(input);
        expect(input.getAttribute("aria-orientation")).toBe("vertical");
        expect(errors).toEqual([error]);
    } finally {
        app.unmount();
    }
    expect(host.childNodes).toHaveLength(0);
});

it("applies a reentrant Alpine disable even if the engine callback throws", () => {
    vi.stubGlobal("__LG_FORCE_CHROMIUM__", true);
    const { input, cleanup, evaluate } = alpineSlider({ engine: "css" });
    const error = new Error("engine change");
    try {
        expect(() => evaluate({
            engine: "lite",
            onEngineChange() {
                evaluate(false);
                throw error;
            },
        })).toThrow(error);
        expect(input.parentElement).toBe(document.body);
        expect(document.querySelector(".lg-slider")).toBeNull();
        evaluate({ engine: "css" });
        expect(document.querySelectorAll(".lg-slider")).toHaveLength(1);
    } finally {
        cleanup();
    }
    expect(input.parentElement).toBe(document.body);
});

it("applies the latest Svelte action value queued before an engine callback throws", () => {
    vi.stubGlobal("__LG_FORCE_CHROMIUM__", true);
    const input = range();
    const action = glassSlider(input, { engine: "css" });
    const error = new Error("engine change");
    try {
        expect(() => action.update({
            engine: "lite", orientation: "vertical",
            onEngineChange() {
                action.update({ engine: "css", lightTilt: { horizontal: 0.8, vertical: 0 } });
                throw error;
            },
        })).toThrow(error);
        const thumb = document.querySelector<HTMLElement>(".lg-slider-thumb")!;
        expect(thumb.dataset.lgEngine).toBe("css");
        expect(input.hasAttribute("aria-orientation")).toBe(false);
        expect(thumb.style.getPropertyValue("--lg-light-x")).toBe("0.800");
        action.update({ engine: "css", orientation: "vertical" });
        expect(input.getAttribute("aria-orientation")).toBe("vertical");
        expect(thumb.style.getPropertyValue("--lg-light-x")).not.toBe("0.800");
    } finally {
        action.destroy();
    }
});

it("stops a repeatedly failing Alpine mount after one recovery attempt", () => {
    const { input, cleanup, evaluate } = alpineSlider(false);
    const failures = [new Error("first mount"), new Error("second mount")];
    let calls = 0;
    const options = {
        engine: "css",
        onEngineChange() {
            const error = failures[calls++];
            if (!error) return; // Bound the reproducer even if the retry guard is missing.
            evaluate(options);
            throw error;
        },
    };
    try {
        let failure: unknown;
        try {
            evaluate(options);
        } catch (error) {
            failure = error;
        }
        expect(calls).toBe(2);
        expect(failure).toBeInstanceOf(AggregateError);
        expect((failure as AggregateError).errors).toEqual(failures);
        expect(input.parentElement).toBe(document.body);
        evaluate({ engine: "css" });
        expect(document.querySelectorAll(".lg-slider")).toHaveLength(1);
    } finally {
        cleanup();
    }
    expect(input.parentElement).toBe(document.body);
});
