import { afterEach, describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import { defineComponent, h, nextTick, onMounted, reactive, ref } from "vue";
import {
    LiquidGlass,
    LiquidGlassPlugin,
    LiquidGlassProvider,
    LiquidGlassSlider,
    LiquidGlassSwitch,
    requestDeviceTiltPermission,
    useGlassSlider,
    useGlassSwitch,
    useLiquidGlass,
    type GlassRefractionDirection,
    type GlassSwitchOrientation,
    type LiquidGlassInstance,
    type LiquidGlassSwitchLayerOptions,
} from "../src/vue/index.js";
import { GlassWebglRenderer, destroyLiquidGlass } from "../src/index.js";
import * as coreObserver from "../src/core/observer.js";
import { registerGlassRuntimeClassSync } from "../src/core/runtimeClasses.js";
import * as sceneCapture from "../src/core/sceneCapture.js";

function setForcedChromium(value: boolean | undefined): void {
    const win = window as unknown as { __LG_FORCE_CHROMIUM__?: boolean };
    if (value === undefined) {
        delete win.__LG_FORCE_CHROMIUM__;
    } else {
        win.__LG_FORCE_CHROMIUM__ = value;
    }
}

describe("Vue 3 bindings", () => {
    afterEach(() => {
        destroyLiquidGlass();
        setForcedChromium(undefined);
        vi.restoreAllMocks();
    });

    it("skips and releases provider captures when switching to Lite", async () => {
        const destroy = vi.fn();
        const capture = vi.spyOn(sceneCapture, "acquireSharedSceneCapture").mockImplementation(source => ({
            source, canvas: null, subscribe: () => () => {}, scheduleCapture: vi.fn(), destroy,
        }));
        const provider = mount(LiquidGlassProvider, {
            props: { captureScene: "always", defaults: { engine: "lite" } },
            slots: { default: () => h("span", "Scene") },
        });
        try {
            expect(capture).not.toHaveBeenCalled();
            await provider.setProps({ defaults: { engine: "webgl" } });
            expect(capture).toHaveBeenCalledTimes(1);
            await provider.setProps({ defaults: { engine: "lite" } });
            expect(destroy).toHaveBeenCalledTimes(1);
        } finally {
            provider.unmount();
        }
        expect(destroy).toHaveBeenCalledTimes(1);
    });

    it("captures the Vue provider wrapper when switching away from an external scene", async () => {
        const external = document.body.appendChild(document.createElement("section"));
        const acquireCapture = vi.spyOn(sceneCapture, "acquireSharedSceneCapture").mockImplementation((source) => ({
            source,
            canvas: null,
            subscribe: () => () => {},
            scheduleCapture: () => {},
            destroy: () => {},
        }));
        const provider = mount(LiquidGlassProvider, {
            props: { sceneElement: external, captureScene: "always" },
            slots: { default: () => h("span", { class: "provider-child" }) },
        });
        try {
            expect(acquireCapture.mock.calls[0]?.[0]).toBe(external);
            await provider.setProps({ sceneElement: null });
            expect(acquireCapture.mock.calls[1]?.[0]).toBe(provider.find(".provider-child").element.parentElement);
        } finally {
            provider.unmount();
            external.remove();
        }
    });

    it("renders LiquidGlass inside LiquidGlassProvider", () => {
        setForcedChromium(true);

        const wrapper = mount({
            components: { LiquidGlassProvider, LiquidGlass },
            render() {
                return h(
                    LiquidGlassProvider,
                    { defaults: { blur: 1.5 } },
                    {
                        default: () => [
                            h("div", { class: "bg" }, "Scene"),
                            h(
                                LiquidGlass,
                                { as: "section", pill: true, class: "glass-box" },
                                { default: () => "Glass" },
                            ),
                        ],
                    },
                );
            },
        });

        const box = wrapper.findComponent(LiquidGlass);
        expect(box.exists()).toBe(true);
        expect(box.element.tagName).toBe("SECTION");
        expect(box.classes()).toContain("lg-surface");
        expect(box.classes()).toContain("glass-box");
        expect(box.attributes("data-lg-pill")).toBe("true");
        expect(box.attributes("data-lg-engine")).toBe("wasm-svg");

        wrapper.unmount();
    });

    it("installs components via LiquidGlassPlugin", () => {
        const Host = defineComponent({
            template: `<LiquidGlass>Hello</LiquidGlass>`,
        });

        const wrapper = mount(Host, {
            global: {
                plugins: [LiquidGlassPlugin],
            },
        });

        expect(wrapper.find(".lg-surface").exists()).toBe(true);
        wrapper.unmount();
    });

    it("renders LiquidGlassSwitch with v-model support via LiquidGlassPlugin", async () => {
        const Host = defineComponent({
            components: { LiquidGlassSwitch },
            data() {
                return {
                    selected: "home",
                    items: [
                        { value: "home", label: "Home" },
                        { value: "library", label: "Library" },
                    ],
                };
            },
            template: `<LiquidGlassSwitch v-model="selected" engine="css" :items="items" />`,
        });

        const wrapper = mount(Host, {
            global: {
                plugins: [LiquidGlassPlugin],
            },
        });

        expect(wrapper.find(".lg-switch").exists()).toBe(true);
        expect(wrapper.find(".lg-switch-glider").exists()).toBe(true);

        const tabs = wrapper.findAll('[role="tab"]');
        expect(tabs).toHaveLength(2);
        await tabs[1]!.trigger("click");
        expect(wrapper.vm.selected).toBe("library");
        wrapper.unmount();
    });

    it("preserves LiquidGlassProvider defaults when component props are omitted", () => {
        setForcedChromium(false);

        const wrapper = mount({
            components: { LiquidGlassProvider, LiquidGlass },
            render() {
                return h(
                    LiquidGlassProvider,
                    {
                        captureScene: "never",
                        defaults: { engine: "css", blur: 4, tintColor: "rgb(1, 2, 3)" },
                    },
                    {
                        default: () => h(LiquidGlass, null, { default: () => "Glass" }),
                    },
                );
            },
        });

        const el = wrapper.find(".lg-surface").element as HTMLElement;
        expect(el.getAttribute("data-lg-engine")).toBe("css");
        expect(el.style.getPropertyValue("--lg-filter")).toBe("blur(14.0px) saturate(180%)");
        expect(el.style.getPropertyValue("--lg-tint")).toBe("rgb(1, 2, 3)");
        wrapper.unmount();
    });

    it("forwards switch options, clears removed props, and supports Vue LiquidGlassSlider with safe conditional unmount", async () => {
        setForcedChromium(true);
        const customGlider = document.createElement("span");
        const switchWrapper = mount({
            components: { LiquidGlassSwitch },
            render() {
                return h(LiquidGlassSwitch, {
                    orientation: "vertical",
                    cornerStyle: "squircle",
                    gliderElement: customGlider,
                    items: [
                        { value: "alpha", label: "Alpha", icon: h("svg", { "data-testid": "vue-icon" }) },
                        { value: "beta", label: "Beta" },
                    ],
                });
            },
        });
        expect(switchWrapper.attributes("data-lg-switch-orientation")).toBe("vertical");
        expect(switchWrapper.attributes("data-lg-corner-style")).toBe("squircle");
        expect(customGlider.classList.contains("lg-switch-glider")).toBe(true);
        expect(switchWrapper.find("[data-testid='vue-icon']").exists()).toBe(true);
        switchWrapper.unmount();

        const Comp = defineComponent({
            setup() {
                const tint = ref<string | undefined>("rgb(12, 34, 56)");
                const sliderVal = ref(35);
                const showSlider = ref(true);
                return { tint, sliderVal, showSlider };
            },
            render() {
                return h("div", [
                    h(
                        LiquidGlass,
                        { "data-test": "vue-glass", engine: "css", tintColor: this.tint } as Record<string, unknown>,
                        () => "Card",
                    ),
                    this.showSlider
                        ? h(LiquidGlassSlider, {
                              modelValue: this.sliderVal,
                              "onUpdate:modelValue": (val: number) => {
                                  this.sliderVal = val;
                              },
                              engine: "css",
                              orientation: "vertical",
                              min: 0,
                              max: 100,
                          })
                        : null,
                    h("span", "sibling"),
                ]);
            },
        });

        const wrapper = mount(Comp, { global: { plugins: [LiquidGlassPlugin] } });
        const cardEl = wrapper.find("[data-test='vue-glass']").element as HTMLElement;
        expect(cardEl.style.getPropertyValue("--lg-tint")).toBe("rgb(12, 34, 56)");

        wrapper.vm.tint = undefined;
        await nextTick();
        expect(cardEl.style.getPropertyValue("--lg-tint")).toBe("");

        expect(wrapper.find(".lg-slider").attributes("data-lg-slider-orientation")).toBe("vertical");
        const rangeEl = wrapper.find("input[type='range']").element as HTMLInputElement;
        rangeEl.value = "82";
        rangeEl.dispatchEvent(new Event("input", { bubbles: true }));
        await nextTick();
        expect(wrapper.vm.sliderVal).toBe(82);

        wrapper.vm.showSlider = false;
        await expect(nextTick()).resolves.toBeUndefined();
        wrapper.unmount();
    });

    it("forwards onDragChange through useLiquidGlass and avoids redundant updates on unchanged options", async () => {
        const dragEvents: Array<{ offsetX: number; offsetY: number; isDragging: boolean }> = [];
        const DragComp = defineComponent({
            setup() {
                const targetRef = ref<HTMLElement | null>(null);
                const blurRadius = ref(12);
                useLiquidGlass(targetRef, () => ({
                    engine: "css",
                    pill: true,
                    draggable: "free",
                    blur: blurRadius.value,
                    onDragChange: (offsetX, offsetY, isDragging) => {
                        dragEvents.push({ offsetX, offsetY, isDragging });
                    },
                }));
                return () => h("button", { ref: targetRef, "data-test": "drag-glass" }, "Draggable");
            },
        });

        const wrapper = mount(DragComp);
        const dragEl = wrapper.find("[data-test='drag-glass']").element as HTMLElement;
        dragEl.getBoundingClientRect = () => new DOMRect(0, 0, 120, 48);

        dragEl.dispatchEvent(new MouseEvent("pointerdown", { clientX: 20, clientY: 20, bubbles: true }));
        dragEl.dispatchEvent(new MouseEvent("pointermove", { clientX: 45, clientY: 35, bubbles: true }));
        dragEl.dispatchEvent(new MouseEvent("pointerup", { clientX: 45, clientY: 35, bubbles: true }));

        expect(dragEvents.length).toBeGreaterThanOrEqual(2);
        expect(dragEvents[0]?.isDragging).toBe(true);
        expect(dragEvents[dragEvents.length - 1]?.isDragging).toBe(false);
        wrapper.unmount();
    });

    it("forwards sharpness in Vue LiquidGlassProvider scene capture and reschedules when sharpness or blur changes", async () => {
        const scheduleCapture = vi.fn();
        let qualityGetter: (() => unknown) | undefined;
        vi.spyOn(sceneCapture, "acquireSharedSceneCapture").mockImplementation((sourceEl, getQuality) => {
            qualityGetter = getQuality;
            return {
                canvas: document.createElement("canvas"),
                source: sourceEl,
                subscribe: () => () => {},
                scheduleCapture,
                setActive: vi.fn(),
                destroy: vi.fn(),
            };
        });

        const Host = defineComponent({
            setup() {
                const blur = ref(0);
                const sharpness = ref<number | undefined>(undefined);
                return { blur, sharpness };
            },
            render() {
                return h(
                    LiquidGlassProvider,
                    {
                        captureScene: "always",
                        defaults: {
                            blur: this.blur,
                            sharpness: this.sharpness,
                        },
                    },
                    {
                        default: () => h("span", "Scene"),
                    },
                );
            },
        });

        const wrapper = mount(Host);
        expect(qualityGetter?.()).toMatchObject({ sharpness: 0.65 });

        scheduleCapture.mockClear();
        wrapper.vm.sharpness = 1;
        await nextTick();
        expect(scheduleCapture).toHaveBeenCalledTimes(1);
        expect(qualityGetter?.()).toMatchObject({ sharpness: 1 });

        scheduleCapture.mockClear();
        wrapper.vm.blur = 8;
        wrapper.vm.sharpness = undefined;
        await nextTick();
        expect(scheduleCapture).toHaveBeenCalledTimes(1);
        expect(qualityGetter?.()).not.toHaveProperty("sharpness");

        wrapper.unmount();
    });

    it("resyncs runtime classes on dynamic :class changes in Vue LiquidGlass and LiquidGlassSwitch", async () => {
        const Host = defineComponent({
            setup() {
                const extraClass = ref("state-a");
                return { extraClass };
            },
            render() {
                return h("div", [
                    h(LiquidGlass, { engine: "css", class: this.extraClass, "data-test": "dyn-glass" }, () => "Glass"),
                    h(LiquidGlassSwitch, {
                        engine: "css",
                        class: this.extraClass,
                        "data-test": "dyn-switch",
                        items: [
                            { value: "one", label: "One" },
                            { value: "two", label: "Two" },
                        ],
                    }),
                ]);
            },
        });

        const wrapper = mount(Host);
        const glassEl = wrapper.find("[data-test='dyn-glass']").element as HTMLElement;
        const switchEl = wrapper.find("[data-test='dyn-switch']").element as HTMLElement;
        const unregGlass = registerGlassRuntimeClassSync(glassEl, () => glassEl.classList.add("lg-on"));
        const unregSwitch = registerGlassRuntimeClassSync(switchEl, () => switchEl.classList.add("lg-on"));
        glassEl.classList.add("lg-on");
        switchEl.classList.add("lg-on");

        wrapper.vm.extraClass = "state-b";
        await nextTick();
        expect(glassEl.classList.contains("state-b")).toBe(true);
        expect(glassEl.classList.contains("lg-on")).toBe(true);
        expect(switchEl.classList.contains("state-b")).toBe(true);
        expect(switchEl.classList.contains("lg-on")).toBe(true);

        unregGlass();
        unregSwitch();
        wrapper.unmount();
    });

    it("preserves uncontrolled Vue LiquidGlassSlider value across prop updates, forwards attrs to input, routes style to host, and handles dragBounds prop", async () => {
        const focusSpy = vi.fn();
        const Host = defineComponent({
            setup() {
                const blur = ref(2);
                const extraClass = ref("slider-a");
                return { blur, extraClass, focusSpy };
            },
            render() {
                return h(LiquidGlassSlider, {
                    engine: "css",
                    blur: this.blur,
                    min: 0,
                    max: 100,
                    dragBounds: "parent",
                    id: "vol-slider",
                    name: "volume",
                    dir: "rtl",
                    "aria-label": "Volume",
                    "data-testid": "vue-slider-input",
                    class: this.extraClass,
                    style: { width: "260px", "--lg-slider-fill-bg": "lime" },
                    onFocus: this.focusSpy,
                });
            },
        });

        const wrapper = mount(Host);
        const inputEl = wrapper.find("input[type='range']").element as HTMLInputElement;
        const hostEl = wrapper.find(".lg-slider-host").element as HTMLElement;

        expect(inputEl.id).toBe("vol-slider");
        expect(inputEl.name).toBe("volume");
        expect(inputEl.getAttribute("aria-label")).toBe("Volume");
        expect(inputEl.getAttribute("data-testid")).toBe("vue-slider-input");
        expect(inputEl.getAttribute("dir")).toBe("rtl");
        expect(inputEl.hasAttribute("drag-bounds")).toBe(false);
        expect(inputEl.hasAttribute("dragbounds")).toBe(false);
        expect(inputEl.classList.contains("lg-slider-native")).toBe(true);
        expect(inputEl.classList.contains("slider-a")).toBe(true);
        expect(hostEl.style.display).toBe("block");
        expect(hostEl.style.width).toBe("260px");
        expect(hostEl.style.getPropertyValue("--lg-slider-fill-bg")).toBe("lime");

        inputEl.dispatchEvent(new FocusEvent("focus"));
        expect(focusSpy).toHaveBeenCalledTimes(1);

        inputEl.value = "78";
        inputEl.dispatchEvent(new Event("input", { bubbles: true }));
        expect(inputEl.value).toBe("78");

        wrapper.vm.blur = 8;
        wrapper.vm.extraClass = "slider-b";
        await nextTick();
        expect(inputEl.value).toBe("78");
        expect(inputEl.classList.contains("lg-slider-native")).toBe(true);
        expect(inputEl.classList.contains("slider-b")).toBe(true);
        wrapper.unmount();
    });

    it("removes the destination from disabled switch links until re-enabled", async () => {
        const items = (disabled: boolean) => [
            { value: "a", label: "A" }, { value: "b", label: "B", href: "/b", disabled },
        ];
        const wrapper = mount(LiquidGlassSwitch, { props: { engine: "css", items: items(true) } });
        try {
            expect(wrapper.get("a").attributes("href")).toBeUndefined();
            expect(wrapper.get("a").attributes("aria-disabled")).toBe("true");
            await wrapper.setProps({ items: items(false) });
            expect(wrapper.get("a").attributes("href")).toBe("/b");
        } finally {
            wrapper.unmount();
        }
    });

    it("restores the v-model selection when a disabled item becomes available again", async () => {
        vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
        const items = (disabled: boolean) => [
            { value: "a", label: "A" }, { value: "b", label: "B", disabled },
        ];
        const wrapper = mount(LiquidGlassSwitch, {
            props: { engine: "lite", modelValue: "b", items: items(false) },
        });
        const selected = () => wrapper.get('[aria-selected="true"]').text();
        expect(selected()).toBe("B");
        await wrapper.setProps({ items: items(true) });
        expect(selected()).toBe("A");
        await wrapper.setProps({ items: items(false) });
        expect(selected()).toBe("B");
        expect(wrapper.emitted("update:modelValue")).toBeUndefined();
        wrapper.unmount();
    });

    it("syncs useGlassSlider with its modelValue option without a separate input binding", async () => {
        const amount = ref(20);
        const onChange = vi.fn();
        const wrapper = mount(defineComponent({
            setup() {
                const input = ref<HTMLInputElement | null>(null);
                const slider = useGlassSlider(input, () => ({
                    engine: "css", modelValue: amount.value, onChange,
                }));
                return () => h("div", [
                    h("input", { ref: input, type: "range" }),
                    h("output", slider.value.value),
                ]);
            },
        }));
        await nextTick();
        expect(wrapper.get("output").text()).toBe("20");
        amount.value = 75;
        await nextTick();
        expect(wrapper.get("output").text()).toBe("75");
        const track = wrapper.get(".lg-slider").element as HTMLElement;
        expect(track.style.getPropertyValue("--lg-slider-progress")).toBe("0.7500");
        expect(onChange).not.toHaveBeenCalled();
        wrapper.unmount();
    });

    it("reconciles controlled Vue slider and switch when parent rejects updates, and syncs refresh() and slot children updates", async () => {
        const sliderChanges: number[] = [];
        const switchChanges: string[] = [];

        const Host = defineComponent({
            setup() {
                const sliderInputRef = ref<HTMLInputElement | null>(null);
                const directSlider = useGlassSlider(sliderInputRef, { engine: "css" });
                const slotTabs = ref(["one", "two"]);
                const activeSlotTab = ref("one");
                return { sliderInputRef, directSlider, slotTabs, activeSlotTab };
            },
            render() {
                return h("div", [
                    h(LiquidGlassSlider, {
                        engine: "css",
                        modelValue: 40,
                        min: 0,
                        max: 100,
                        onChange: (nextVal: number) => sliderChanges.push(nextVal),
                    }),
                    h(LiquidGlassSwitch, {
                        engine: "css",
                        modelValue: "home",
                        dragBounds: "parent",
                        "data-test": "controlled-vue-switch",
                        items: [
                            { value: "home", label: "Home" },
                            { value: "about", label: "About" },
                        ],
                        onChange: (nextVal: string) => switchChanges.push(nextVal),
                    }),
                    h("input", {
                        ref: "sliderInputRef",
                        type: "range",
                        min: 0,
                        max: 100,
                        value: 15,
                        "data-test": "direct-vue-slider",
                    }),
                    h(
                        LiquidGlassSwitch,
                        {
                            engine: "css",
                            modelValue: this.activeSlotTab,
                            "onUpdate:modelValue": (nextVal: string) => {
                                this.activeSlotTab = nextVal;
                            },
                            "data-test": "slot-vue-switch",
                        },
                        {
                            default: () =>
                                this.slotTabs.map((tab) =>
                                    h(
                                        "button",
                                        {
                                            key: tab,
                                            type: "button",
                                            class: "lg-switch-item",
                                            "data-switch-value": tab,
                                            role: "tab",
                                        },
                                        tab,
                                    ),
                                ),
                        },
                    ),
                ]);
            },
        });

        const wrapper = mount(Host);
        const controlledRange = wrapper.find(".lg-slider-host input[type='range']").element as HTMLInputElement;
        const sliderEl = controlledRange.closest(".lg-slider") as HTMLElement;
        controlledRange.value = "90";
        controlledRange.dispatchEvent(new Event("input", { bubbles: true }));
        await Promise.resolve();
        await nextTick();
        expect(sliderChanges).toEqual([90]);
        expect(controlledRange.value).toBe("40");
        expect(sliderEl.style.getPropertyValue("--lg-slider-progress")).toBe("0.4000");

        const controlledSwitch = wrapper.find("[data-test='controlled-vue-switch']");
        expect(controlledSwitch.attributes("drag-bounds")).toBeUndefined();
        const tabs = controlledSwitch.findAll("[role='tab']");
        await tabs[1]!.trigger("click");
        await Promise.resolve();
        await nextTick();
        expect(switchChanges).toEqual(["about"]);
        expect(tabs[0]!.classes()).toContain("active");
        expect(tabs[1]!.classes()).not.toContain("active");

        const directInput = wrapper.find("[data-test='direct-vue-slider']").element as HTMLInputElement;
        directInput.value = "73";
        wrapper.vm.directSlider.refresh();
        expect(wrapper.vm.directSlider.value.value).toBe(73);

        wrapper.vm.slotTabs = ["one", "two", "three"];
        wrapper.vm.activeSlotTab = "three";
        await nextTick();
        const slotTabs = wrapper.find("[data-test='slot-vue-switch']").findAll("[role='tab']");
        expect(slotTabs).toHaveLength(3);
        await slotTabs[2]!.trigger("click");
        expect(wrapper.vm.activeSlotTab).toBe("three");
        await slotTabs[0]!.trigger("click");
        expect(wrapper.vm.activeSlotTab).toBe("one");
        await slotTabs[2]!.trigger("click");
        expect(wrapper.vm.activeSlotTab).toBe("three");
        wrapper.unmount();
    });

    it("detects in-place reactive mutations of lightTilt, trackOptions, gliderOptions, and recreates switch on gliderElement change", async () => {
        const gliderA = document.createElement("span");
        const gliderB = document.createElement("span");

        const Host = defineComponent({
            setup() {
                const glassRef = ref<HTMLElement | null>(null);
                const switchRef = ref<HTMLElement | null>(null);
                const glassOptions = reactive({
                    engine: "css" as const,
                    lightTilt: { horizontal: 0.1, vertical: 0 },
                });
                const switchOptions = reactive({
                    engine: "css" as const,
                    defaultValue: "a",
                    gliderElement: gliderA as HTMLElement | null,
                    trackOptions: { blur: 2, lightTilt: { horizontal: 0.1, vertical: 0 } },
                    gliderOptions: { highlight: 0.3 },
                });
                useLiquidGlass(glassRef, glassOptions);
                useGlassSwitch(switchRef, switchOptions);
                return { glassRef, switchRef, glassOptions, switchOptions };
            },
            render() {
                return h("div", [
                    h("div", { ref: "glassRef", "data-test": "reactive-glass" }, "Glass"),
                    h("nav", { ref: "switchRef", class: "lg-switch", "data-test": "reactive-switch" }, [
                        h("button", { type: "button", class: "lg-switch-item", "data-switch-value": "a" }, "A"),
                        h("button", { type: "button", class: "lg-switch-item", "data-switch-value": "b" }, "B"),
                    ]),
                ]);
            },
        });

        const wrapper = mount(Host);
        const glassEl = wrapper.find("[data-test='reactive-glass']").element as HTMLElement;
        const switchEl = wrapper.find("[data-test='reactive-switch']").element as HTMLElement;
        const initialAngle = glassEl.style.getPropertyValue("--lg-light-angle");

        wrapper.vm.glassOptions.lightTilt.horizontal = 0.85;
        await nextTick();
        expect(glassEl.style.getPropertyValue("--lg-light-angle")).not.toBe(initialAngle);

        wrapper.vm.switchOptions.trackOptions.blur = 10;
        await nextTick();
        expect(switchEl.style.getPropertyValue("--lg-filter")).toContain("35.0px");

        expect(gliderA.classList.contains("lg-switch-glider")).toBe(true);
        wrapper.vm.switchOptions.gliderElement = gliderB;
        await nextTick();
        expect(gliderB.classList.contains("lg-switch-glider")).toBe(true);
        wrapper.unmount();
    });

    it("supports Vue LiquidGlassProvider sceneRef without remounting subtree, gates battery subscription & scene capture, and forwards provider defaults", async () => {
        const batterySpy = vi.spyOn(coreObserver, "subscribeBatteryChanges");
        const acquireSpy = vi.spyOn(sceneCapture, "acquireSharedSceneCapture").mockImplementation((source) => ({
            source,
            canvas: null,
            subscribe: () => () => {},
            scheduleCapture: vi.fn(),
            setActive: vi.fn(),
            destroy: vi.fn(),
        }));
        vi.spyOn(coreObserver, "canUseWebglRefraction").mockReturnValue(true);

        const mountSpy = vi.fn();
        const Child = defineComponent({
            setup() {
                onMounted(mountSpy);
                return () => h("span", { "data-test": "stable-child" }, "Child");
            },
        });

        const sceneRef = ref<HTMLElement | null>(null);
        const externalEl = document.body.appendChild(document.createElement("section"));

        const provider = mount(LiquidGlassProvider, {
            props: { sceneRef, captureScene: "always" },
            slots: { default: () => h(Child) },
        });
        expect(batterySpy).not.toHaveBeenCalled();
        const initialChildNode = provider.find("[data-test='stable-child']").element;
        expect(mountSpy).toHaveBeenCalledTimes(1);

        sceneRef.value = externalEl;
        await nextTick();
        expect(provider.find("[data-test='stable-child']").element).toBe(initialChildNode);
        expect(mountSpy).toHaveBeenCalledTimes(1);
        expect(acquireSpy).toHaveBeenCalledTimes(1);
        expect(acquireSpy.mock.calls[0]?.[0]).toBe(externalEl);
        provider.unmount();
        externalEl.remove();

        batterySpy.mockClear();
        const autoBatteryProvider = mount(LiquidGlassProvider, {
            props: { captureScene: "auto" },
            slots: { default: () => h("span", "Plain child") },
        });
        expect(batterySpy).toHaveBeenCalledTimes(1);
        autoBatteryProvider.unmount();

        acquireSpy.mockClear();
        const defaultEngineSpy = vi.fn();
        const defaultSceneEl = document.body.appendChild(document.createElement("div"));
        vi.spyOn(defaultSceneEl, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 320, 180));
        const defaultCanvas = document.createElement("canvas");
        defaultCanvas.width = 64;
        defaultCanvas.height = 64;
        const setSceneCanvasSpy = vi.fn();
        vi.spyOn(GlassWebglRenderer, "create").mockReturnValue({
            hasSceneTexture: true,
            render: vi.fn(),
            setSceneCanvas: setSceneCanvasSpy,
            dispose: vi.fn(),
        } as unknown as GlassWebglRenderer);
        setForcedChromium(true);

        const rafQueue: FrameRequestCallback[] = [];
        vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
            rafQueue.push(cb);
            return rafQueue.length;
        });
        vi.stubGlobal("cancelAnimationFrame", vi.fn());

        try {
            const defaultsHost = mount(
                {
                    render() {
                        return h(
                            LiquidGlassProvider,
                            {
                                captureScene: "auto",
                                defaults: {
                                    onEngineChange: defaultEngineSpy,
                                    sceneElement: defaultSceneEl,
                                    sceneCanvas: defaultCanvas,
                                },
                            },
                            {
                                default: () =>
                                    h(
                                        LiquidGlass,
                                        { engine: "webgl", "data-test": "vue-webgl-defaults" },
                                        () => "Glass",
                                    ),
                            },
                        );
                    },
                },
                { attachTo: document.body },
            );
            const defaultsEl = defaultsHost.find("[data-test='vue-webgl-defaults']").element as HTMLElement;
            vi.spyOn(defaultsEl, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 120, 48));
            while (rafQueue.length > 0) rafQueue.shift()!(16);

            expect(acquireSpy).not.toHaveBeenCalled();
            expect(setSceneCanvasSpy).toHaveBeenCalledWith(defaultCanvas);
            expect(defaultEngineSpy).toHaveBeenCalledWith("webgl");
            defaultsHost.unmount();

            acquireSpy.mockClear();
            const layerWebglHost = mount({
                render() {
                    return h(
                        LiquidGlassProvider,
                        { captureScene: "auto", class: "vue-layer-webgl-provider" },
                        {
                            default: () =>
                                h(LiquidGlassSwitch, {
                                    engine: "css",
                                    trackOptions: { engine: "webgl" },
                                    items: [
                                        { value: "a", label: "A" },
                                        { value: "b", label: "B" },
                                    ],
                                }),
                        },
                    );
                },
            });
            await nextTick();
            const vueProviderWrapper = layerWebglHost.find(".vue-layer-webgl-provider").element;
            expect(
                acquireSpy.mock.calls.some(([sourceEl]) => sourceEl === vueProviderWrapper),
            ).toBe(true);
            layerWebglHost.unmount();
        } finally {
            defaultSceneEl.remove();
            vi.unstubAllGlobals();
        }

        const direction: GlassRefractionDirection = "vertical";
        const switchOrientation: GlassSwitchOrientation = "horizontal";
        const layerOpts: LiquidGlassSwitchLayerOptions = { blur: 6 };
        const instanceRef: LiquidGlassInstance | null = null;
        expect(direction).toBe("vertical");
        expect(switchOrientation).toBe("horizontal");
        expect(layerOpts.blur).toBe(6);
        expect(instanceRef).toBeNull();
        expect(typeof requestDeviceTiltPermission).toBe("function");
    });
});
