import { mount } from "@vue/test-utils";
import { afterEach, expect, it, vi } from "vitest";
import { h, nextTick, ref } from "vue";
import * as liteScene from "../src/core/liteScene.js";
import {
    LiquidGlassProvider,
    LiquidGlassSlider,
    LiquidGlassSwitch,
    useGlassSlider,
    useGlassSwitch,
    useLiquidGlass,
} from "../src/vue/index.js";

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

it("keeps a slider's explicit canvas when the provider retargets its scene", async () => {
    vi.stubGlobal("__LG_FORCE_CHROMIUM__", false);
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({} as CanvasRenderingContext2D);
    const scenes = vi.spyOn(liteScene, "createLiteScene");
    const sceneRef = ref(document.createElement("div"));
    const canvas = document.createElement("canvas");
    const wrapper = mount({
        render: () => h(LiquidGlassProvider, { sceneRef, captureScene: "never" }, {
            default: () => h(LiquidGlassSlider, { engine: "lite", sceneCanvas: canvas }),
        }),
    }, { attachTo: document.body });
    try {
        await nextTick();
        sceneRef.value = document.createElement("div");
        await nextTick();
        expect(scenes.mock.lastCall?.[2]).toBe(sceneRef.value);
        expect(scenes.mock.lastCall?.[1]).toBe(canvas);
    } finally {
        wrapper.unmount();
    }
});

it("preserves an uncontrolled selection across a glider replacement", async () => {
    const first = document.createElement("span");
    const second = document.createElement("span");
    const wrapper = mount(LiquidGlassSwitch, {
        props: {
            engine: "css",
            defaultValue: "a",
            gliderElement: first,
            items: [{ label: "A", value: "a" }, { label: "B", value: "b" }],
        },
    });
    try {
        await wrapper.findAll("button")[1]!.trigger("click");
        await wrapper.setProps({ gliderElement: second });
        expect(first.hasAttribute("data-lg-surface")).toBe(false);
        expect(second.hasAttribute("data-lg-surface")).toBe(true);
        expect(wrapper.get('[aria-selected="true"]').text()).toBe("B");
    } finally {
        wrapper.unmount();
    }
});

it("does not apply a queued controlled rollback to a released input", async () => {
    const a = document.createElement("input");
    const b = document.createElement("input");
    a.type = b.type = "range";
    const input = ref(a);
    const wrapper = mount({
        setup() {
            useGlassSlider(input, {
                engine: "css", modelValue: 30,
                onChange: () => { input.value = b; },
            });
            return () => h("div");
        },
    });
    try {
        a.value = "70";
        a.dispatchEvent(new Event("input"));
        await nextTick();
        expect(a.value).toBe("70");
        expect(b.value).toBe("30");
        b.value = "60";
        b.dispatchEvent(new Event("input"));
        await Promise.resolve();
        expect(b.value).toBe("30");
    } finally {
        wrapper.unmount();
    }
});

it.each(["surface", "switch", "slider"])("releases a %s unmounted by its own engine callback", async kind => {
    const host = document.createElement("nav");
    const input = document.createElement("input");
    input.type = "range";
    const target = ref<HTMLElement | null>(null);
    const range = ref<HTMLInputElement | null>(null);
    const wrapper = mount({
        setup() {
            const options = { engine: "css" as const, onEngineChange: () => wrapper.unmount() };
            if (kind === "slider") useGlassSlider(range, options);
            else if (kind === "switch") useGlassSwitch(target, options);
            else useLiquidGlass(target, options);
            return () => h("div");
        },
    });
    target.value = host;
    range.value = input;
    await nextTick();
    expect(wrapper.exists()).toBe(false);
    expect(host.hasAttribute("data-lg-surface")).toBe(false);
    expect(input.classList.contains("lg-slider-native")).toBe(false);
});

it("keeps a replacement root range in the mounted tree", async () => {
    const key = ref(0);
    const wrapper = mount({
        setup() {
            const input = ref<HTMLInputElement | null>(null);
            useGlassSlider(input, { engine: "css" });
            return () => key.value < 0 ? null : h("input", { type: "range", key: key.value, ref: input });
        },
    }, { attachTo: document.body });
    try {
        const first = wrapper.element;
        key.value++;
        await nextTick();
        expect(wrapper.element).not.toBe(first);
        expect(wrapper.element.isConnected).toBe(true);
        expect(first.isConnected).toBe(false);
        key.value = -1;
        await nextTick();
        key.value = 2;
        await nextTick();
        expect(wrapper.element.isConnected).toBe(true);
        expect(wrapper.element.parentElement?.classList.contains("lg-slider")).toBe(true);
    } finally {
        wrapper.unmount();
    }
});

it.each(["slider", "switch value", "switch index"])("allows onChange to unmount during a %s setter", kind => {
    let select: () => void;
    const wrapper = mount({
        setup() {
            const options = { engine: "css" as const, onChange: () => wrapper.unmount() };
            if (kind === "slider") {
                const input = ref<HTMLInputElement | null>(null);
                const slider = useGlassSlider(input, options);
                select = () => slider.setValue(75, false);
                return () => h("div", [h("input", { type: "range", ref: input })]);
            }
            const nav = ref<HTMLElement | null>(null);
            const tabs = useGlassSwitch(nav, options);
            select = kind === "switch value"
                ? () => tabs.setValue("B", false)
                : () => tabs.setActiveIndex(1, false);
            return () => h("nav", { ref: nav }, [h("button", "A"), h("button", "B")]);
        },
    });
    expect(() => select()).not.toThrow();
    expect(wrapper.exists()).toBe(false);
});
