import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import {
    STYLE_ELEMENT_ATTRIBUTE,
    STYLE_ELEMENT_VALUE,
    createGlassSlider,
    glassEffect,
    type GlassEffectInstance,
    type GlassEffectSliderInstance,
    type GlassEffectSwitchInstance,
} from "../src/index.js";
import { resetGlassStylesForTesting } from "../src/core/styles.js";

describe("glassEffect helper and HTMLElement prototype method", () => {
    beforeEach(() => {
        document.body.innerHTML = `
            <div id="card" class="glass-item" style="width: 220px; height: 80px;">card</div>
            <button id="pill" class="glass-item" style="width: 140px; height: 44px;">pill</button>
        `;
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("supports element.glassEffect() with idempotent updates and clean destroy", () => {
        const card = document.getElementById("card") as HTMLElement;
        const first = card.glassEffect({ engine: "css", blur: 0.8 });

        expect(card.classList.contains("lg-surface")).toBe(true);
        expect(card.classList.contains("lg-on")).toBe(true);
        expect(first.engine).toBe("css");

        const second = card.glassEffect({ blur: 1.2, pill: true });
        expect(second).toBe(first);
        expect(card.dataset.lgPill).toBe("true");

        first.destroy();
        expect(card.classList.contains("lg-on")).toBe(false);

        const remounted = card.glassEffect({ engine: "css" });
        first.destroy();
        expect(card.glassEffect({ blur: 3 })).toBe(remounted);
        remounted.destroy();
    });

    it("supports selector group calls via glassEffect(selector, options)", () => {
        const group = glassEffect(".glass-item", { engine: "css", radius: 20 });
        expect(group.instances).toHaveLength(2);

        group.update({ pill: true });
        expect(document.getElementById("card")?.dataset.lgPill).toBe("true");
        expect(document.getElementById("pill")?.dataset.lgPill).toBe("true");

        group.destroy();
        expect(document.getElementById("card")?.classList.contains("lg-on")).toBe(false);
    });

    it("upgrades input[type=range] into a liquid glass slider and restores on destroy", () => {
        document.body.innerHTML = `<div id="wrap"><input id="vol" type="range" min="0" max="100" value="25" /></div>`;
        const input = document.getElementById("vol") as HTMLInputElement;
        const slider = input.glassEffect({ engine: "css" });

        const wrapper = input.closest(".lg-slider") as HTMLElement | null;
        const thumb = wrapper?.querySelector(".lg-slider-thumb") as HTMLElement | null;

        expect(wrapper).not.toBeNull();
        expect(wrapper?.style.getPropertyValue("--lg-slider-progress")).toBe("0.2500");
        expect(thumb?.classList.contains("lg-surface")).toBe(true);
        expect(thumb?.dataset.lgPill).toBe("true");
        expect(thumb?.style.getPropertyValue("--lg-filter")).toContain("blur(0.0px)");

        input.value = "75";
        input.dispatchEvent(new Event("input"));
        expect(wrapper?.style.getPropertyValue("--lg-slider-progress")).toBe("0.7500");

        slider.destroy();
        expect(document.querySelector(".lg-slider")).toBeNull();
        expect(document.getElementById("wrap")?.contains(input)).toBe(true);
    });

    it("follows form reset and native attributes and leaves the input where the wrapper was", async () => {
        const form = document.body.appendChild(document.createElement("form"));
        const input = form.appendChild(document.createElement("input"));
        input.type = "range";
        input.defaultValue = "25";
        input.setAttribute("aria-orientation", "horizontal");
        const slider = createGlassSlider(input, { engine: "css", orientation: "vertical" });
        const wrapper = input.parentElement!;
        const sibling = document.createElement("span");
        wrapper.after(sibling);
        try {
            slider.setValue(75, false);
            expect(wrapper.style.getPropertyValue("--lg-slider-progress")).toBe("0.7500");
            form.reset();
            await Promise.resolve();
            expect(wrapper.style.getPropertyValue("--lg-slider-progress")).toBe("0.2500");

            input.dir = "rtl";
            input.disabled = true;
            await Promise.resolve();
            expect(wrapper.dir).toBe("rtl");
            expect(wrapper.classList.contains("is-disabled")).toBe(true);
        } finally {
            slider.destroy();
        }
        expect(input.nextElementSibling).toBe(sibling);
        expect(input.getAttribute("aria-orientation")).toBe("horizontal");
    });

    it("animates slider visual progress and press spring on click instead of snapping", () => {
        const rafQueue: FrameRequestCallback[] = [];
        vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
            rafQueue.push(cb);
            return rafQueue.length;
        });
        vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});

        document.body.innerHTML = `<div id="wrap"><input id="vol" type="range" min="0" max="100" value="20" /></div>`;
        const input = document.getElementById("vol") as HTMLInputElement;
        const slider = input.glassEffect({ engine: "css" });

        const wrapper = input.closest(".lg-slider") as HTMLElement;
        const thumb = wrapper.querySelector(".lg-slider-thumb") as HTMLElement;

        expect(wrapper.style.getPropertyValue("--lg-slider-visual-progress")).toBe("0.2000");

        input.dispatchEvent(new Event("pointerdown", { bubbles: true }));
        input.value = "80";
        input.dispatchEvent(new Event("input", { bubbles: true }));
        window.dispatchEvent(new Event("pointerup"));

        expect(wrapper.style.getPropertyValue("--lg-slider-progress")).toBe("0.8000");
        expect(wrapper.style.getPropertyValue("--lg-slider-visual-progress")).toBe("0.2000");
        expect(rafQueue.length).toBeGreaterThan(0);

        let now = 16;
        const seenVisual: number[] = [];
        const seenScaleX: number[] = [];
        for (let frame = 0; frame < 60 && rafQueue.length > 0; frame++) {
            rafQueue.shift()!(now);
            now += 16;
            seenVisual.push(Number(wrapper.style.getPropertyValue("--lg-slider-visual-progress")));
            seenScaleX.push(Number(wrapper.style.getPropertyValue("--lg-slider-bounce-scale-x")));
        }

        expect(seenVisual[0]).toBeGreaterThan(0.2);
        expect(seenVisual[0]).toBeLessThan(0.8);
        expect(seenVisual.at(-1)).toBeCloseTo(0.8, 3);

        expect(Math.max(...seenScaleX)).toBeGreaterThan(1.015);
        expect(Math.min(...seenScaleX)).toBeLessThan(1.0);
        expect(seenScaleX.at(-1)).toBeCloseTo(1, 3);
        expect(thumb.style.getPropertyValue("--lg-press-glow")).toBe("");

        slider.destroy();
    });

    it("reserves slider overshoot for a drag past the track and clears it on an immediate update", () => {
        vi.useFakeTimers();
        const input = document.createElement("input");
        input.type = "range";
        input.value = "90";
        document.body.append(input);
        const slider = createGlassSlider(input, { engine: "css" });
        const wrapper = input.closest<HTMLElement>(".lg-slider")!;
        vi.spyOn(wrapper, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 200, 34));
        const bounceX = () => Number.parseFloat(wrapper.style.getPropertyValue("--lg-slider-bounce-x"));

        try {
            slider.setValue(100);
            vi.advanceTimersByTime(400);
            expect(wrapper.style.getPropertyValue("--lg-slider-visual-progress")).toBe("1.0000");
            expect(bounceX()).toBe(0);

            input.dispatchEvent(new MouseEvent("pointerdown", { clientX: 190 }));
            window.dispatchEvent(new MouseEvent("pointermove", { clientX: 215 }));
            vi.advanceTimersByTime(48);
            expect(bounceX()).toBeGreaterThan(0);

            slider.setValue(0, false);
            expect(wrapper.style.getPropertyValue("--lg-slider-visual-progress")).toBe("0.0000");
            expect(bounceX()).toBe(0);
            vi.advanceTimersByTime(400);
            expect(bounceX()).toBe(0);
        } finally {
            slider.destroy();
            vi.useRealTimers();
        }
    });

    it("snaps slider progress immediately when prefers-reduced-motion is enabled", () => {
        const origMatchMedia = window.matchMedia;
        let reduceMotion = true;
        window.matchMedia = vi.fn().mockImplementation((query: string) => ({
            get matches() {
                return reduceMotion && query === "(prefers-reduced-motion: reduce)";
            },
            media: query,
            onchange: null,
            addListener: vi.fn(),
            removeListener: vi.fn(),
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
            dispatchEvent: vi.fn(),
        })) as unknown as typeof window.matchMedia;

        try {
            document.body.innerHTML = `<div id="wrap"><input id="vol" type="range" min="0" max="100" value="10" /></div>`;
            const input = document.getElementById("vol") as HTMLInputElement;
            const slider = input.glassEffect({ engine: "css" });
            const wrapper = input.closest(".lg-slider") as HTMLElement;

            input.value = "90";
            input.dispatchEvent(new Event("input", { bubbles: true }));

            expect(wrapper.style.getPropertyValue("--lg-slider-progress")).toBe("0.9000");
            expect(wrapper.style.getPropertyValue("--lg-slider-visual-progress")).toBe("0.9000");

            slider.destroy();
        } finally {
            reduceMotion = false;
            window.matchMedia = origMatchMedia;
        }
    });

    it("upgrades switch containers via element.glassEffect() and cleans up on destroy", () => {
        document.body.innerHTML = `
            <nav id="nav-bar" class="lg-switch">
                <button type="button" class="lg-switch-item" data-switch-value="home"><span>Home</span></button>
                <button type="button" class="lg-switch-item" data-switch-value="search"><span>Search</span></button>
            </nav>
        `;
        const nav = document.getElementById("nav-bar") as HTMLElement;
        const instance = nav.glassEffect({
            engine: "css",
            defaultValue: "search",
        });

        const glider = nav.querySelector(".lg-switch-glider");
        const items = nav.querySelectorAll<HTMLElement>(".lg-switch-item");
        expect(glider).not.toBeNull();
        expect(items[1]!.classList.contains("active")).toBe(true);
        expect(items[1]!.style.getPropertyValue("--lg-switch-coverage")).toBe("1.000");

        expect(instance.value).toBe("search");
        expect(instance.activeIndex).toBe(1);
        instance.setValue("home", false);
        expect(instance.value).toBe("home");
        expect(instance.activeIndex).toBe(0);
        instance.setActiveIndex(1, false);
        expect(instance.value).toBe("search");
        expect(instance.activeIndex).toBe(1);

        instance.destroy();
        expect(nav.querySelector(".lg-switch-glider")).toBeNull();
    });

    it("detects switch container via defaultValue option even without .lg-switch class", () => {
        document.body.innerHTML = `
            <nav id="plain-nav">
                <button type="button" data-switch-value="one">One</button>
                <button type="button" data-switch-value="two">Two</button>
            </nav>
        `;
        const plainNav = document.getElementById("plain-nav") as HTMLElement;
        const instance = plainNav.glassEffect({
            engine: "css",
            defaultValue: "two",
        });

        expect(plainNav.classList.contains("lg-switch")).toBe(true);
        expect(plainNav.querySelector(".lg-switch-glider")).not.toBeNull();
        expect(instance.value).toBe("two");
        expect(instance.activeIndex).toBe(1);

        instance.destroy();
    });

    it("creates a slider from range input and isolates primary pointer from secondary touches", () => {
        const input = document.createElement("input");
        input.type = "range";
        input.min = "0";
        input.max = "100";
        input.value = "50";
        document.body.appendChild(input);

        const instance = glassEffect(input, { engine: "css" });
        const wrapper = input.parentElement as HTMLElement;
        expect(wrapper.classList.contains("lg-slider")).toBe(true);

        const pDown1 = new MouseEvent("pointerdown", { bubbles: true, clientX: 50 });
        Object.defineProperty(pDown1, "pointerId", { value: 1 });
        Object.defineProperty(pDown1, "pointerType", { value: "touch" });
        input.dispatchEvent(pDown1);
        expect(wrapper.classList.contains("is-active")).toBe(true);

        const pDown2 = new MouseEvent("pointerdown", { bubbles: true, clientX: 90 });
        Object.defineProperty(pDown2, "pointerId", { value: 2 });
        Object.defineProperty(pDown2, "pointerType", { value: "touch" });
        input.dispatchEvent(pDown2);

        const pUp2 = new MouseEvent("pointerup", { bubbles: true, clientX: 90 });
        Object.defineProperty(pUp2, "pointerId", { value: 2 });
        Object.defineProperty(pUp2, "pointerType", { value: "touch" });
        window.dispatchEvent(pUp2);
        expect(wrapper.classList.contains("is-active")).toBe(true);

        const pUp1 = new MouseEvent("pointerup", { bubbles: true, clientX: 50 });
        Object.defineProperty(pUp1, "pointerId", { value: 1 });
        Object.defineProperty(pUp1, "pointerType", { value: "touch" });
        window.dispatchEvent(pUp1);
        expect(wrapper.classList.contains("is-active")).toBe(false);

        instance.destroy();
        expect(document.querySelector(".lg-slider")).toBeNull();
    });

    it("returns pure LiquidGlassInstance for regular elements without pseudo switch properties", () => {
        const button = document.createElement("button");
        document.body.appendChild(button);

        const instance = glassEffect(button, { engine: "css" });
        expect("setValue" in instance).toBe(false);
        expect("activeIndex" in instance).toBe(false);

        instance.destroy();
    });

    it("resets slider active drag state when window receives blur event", () => {
        const input = document.createElement("input");
        input.type = "range";
        document.body.appendChild(input);

        const instance = glassEffect(input, { engine: "css" });
        const wrapper = input.parentElement as HTMLElement;

        const pDown = new MouseEvent("pointerdown", { bubbles: true, clientX: 20 });
        Object.defineProperty(pDown, "pointerId", { value: 5 });
        input.dispatchEvent(pDown);
        expect(wrapper.classList.contains("is-active")).toBe(true);

        window.dispatchEvent(new Event("blur"));
        expect(wrapper.classList.contains("is-active")).toBe(false);

        instance.destroy();
    });

    it("safely unparents input when wrapper is already disconnected on destroy", () => {
        const input = document.createElement("input");
        input.type = "range";
        document.body.appendChild(input);

        const instance = glassEffect(input, { engine: "css" });
        const wrapper = input.parentElement as HTMLElement;
        expect(wrapper.classList.contains("lg-slider")).toBe(true);

        wrapper.remove();
        expect(wrapper.parentNode).toBeNull();
        expect(input.parentElement).toBe(wrapper);

        instance.destroy();
        expect(input.parentElement).toBeNull();
    });

    it("tracks pointermove on window during active drag and guards against NaN progress", () => {
        const input = document.createElement("input");
        input.type = "range";
        input.min = "0";
        input.max = "100";
        input.value = "invalid";
        document.body.appendChild(input);

        const instance = glassEffect(input, { engine: "css" });
        const wrapper = input.parentElement as HTMLElement;

        const progressVal = wrapper.style.getPropertyValue("--lg-slider-progress");
        expect(progressVal).not.toBe("NaN");

        const pDown = new MouseEvent("pointerdown", { bubbles: true, clientX: 50 });
        Object.defineProperty(pDown, "pointerId", { value: 11 });
        Object.defineProperty(pDown, "pointerType", { value: "touch" });
        input.dispatchEvent(pDown);
        expect(wrapper.classList.contains("is-active")).toBe(true);

        const pMove = new MouseEvent("pointermove", { bubbles: true, clientX: 200 });
        Object.defineProperty(pMove, "pointerId", { value: 11 });
        window.dispatchEvent(pMove);
        expect(wrapper.classList.contains("is-active")).toBe(true);

        window.dispatchEvent(new Event("blur"));
        expect(wrapper.classList.contains("is-active")).toBe(false);

        instance.destroy();
    });

    it("supports vertical slider orientation, disabled guard, duplicate onChange suppression, preset blur preservation, and ancestor sceneElement", () => {
        const disabledRange = document.createElement("input");
        disabledRange.type = "range";
        disabledRange.disabled = true;
        document.body.appendChild(disabledRange);
        const disabledSlider = createGlassSlider(disabledRange, { engine: "css" });
        const disabledWrap = disabledRange.parentElement!;
        expect(disabledWrap.classList.contains("is-disabled")).toBe(true);
        disabledRange.dispatchEvent(new Event("pointerdown", { bubbles: true }));
        expect(disabledWrap.classList.contains("is-active")).toBe(false);
        disabledSlider.destroy();

        const sceneHost = document.createElement("div");
        const range = document.createElement("input");
        range.type = "range";
        range.min = "0";
        range.max = "100";
        range.value = "30";
        sceneHost.appendChild(range);
        document.body.appendChild(sceneHost);

        const changes: number[] = [];
        const slider = createGlassSlider(range, {
            engine: "css",
            preset: "frosted",
            orientation: "vertical",
            sceneElement: sceneHost,
            onChange: (val) => changes.push(val),
        });
        const wrap = range.closest(".lg-slider") as HTMLElement;
        expect(wrap.getAttribute("data-lg-slider-orientation")).toBe("vertical");
        expect(range.getAttribute("aria-orientation")).toBe("vertical");

        range.value = "65";
        range.dispatchEvent(new Event("input", { bubbles: true }));
        range.dispatchEvent(new Event("change", { bubbles: true }));
        expect(changes).toEqual([65]);

        const thumb = wrap.querySelector<HTMLElement>(".lg-slider-thumb")!;
        slider.update({ highlight: 0.6 });
        expect(thumb.style.getPropertyValue("--lg-filter")).not.toBe("blur(0.0px)");

        slider.setValue(80, false);
        expect(slider.value).toBe(80);
        expect(wrap.style.getPropertyValue("--lg-slider-progress")).toBe("0.8000");
        slider.refresh();
        slider.destroy();
        slider.setValue(10, false);
        expect(slider.value).toBe(80);
    });

    it("attaches slider window pointer drag listeners lazily only while pressed", () => {
        const addWindowSpy = vi.spyOn(window, "addEventListener");
        const removeWindowSpy = vi.spyOn(window, "removeEventListener");

        const range = document.createElement("input");
        range.type = "range";
        range.min = "0";
        range.max = "100";
        range.value = "50";
        document.body.appendChild(range);

        const slider = createGlassSlider(range, { engine: "css" });
        const addedWhileIdle = addWindowSpy.mock.calls.filter(([type]) => type === "pointermove");
        expect(addedWhileIdle).toHaveLength(0);

        range.dispatchEvent(new Event("pointerdown", { bubbles: true }));
        const addedOnPress = addWindowSpy.mock.calls.filter(([type]) => type === "pointermove");
        expect(addedOnPress).toHaveLength(1);

        window.dispatchEvent(new Event("pointerup"));
        const removedOnRelease = removeWindowSpy.mock.calls.filter(([type]) => type === "pointermove");
        expect(removedOnRelease).toHaveLength(1);

        range.dispatchEvent(new Event("pointerdown", { bubbles: true }));
        const wrap = range.closest<HTMLElement>(".lg-slider")!;
        expect(wrap.classList.contains("is-active")).toBe(true);
        slider.update({ interactive: false });
        expect(wrap.classList.contains("is-active")).toBe(false);
        const removedOnDisable = removeWindowSpy.mock.calls.filter(([type]) => type === "pointermove");
        expect(removedOnDisable).toHaveLength(2);

        slider.destroy();
    });

    it("restores pre-existing aria-orientation on switch destroy", () => {
        document.body.innerHTML = `
            <nav id="nav-aria" class="lg-switch" aria-orientation="vertical">
                <button type="button" class="lg-switch-item" data-switch-value="a">A</button>
                <button type="button" class="lg-switch-item" data-switch-value="b">B</button>
            </nav>
        `;
        const nav = document.getElementById("nav-aria") as HTMLElement;
        const instance = nav.glassEffect({ engine: "css", defaultValue: "a" });
        expect(nav.getAttribute("aria-orientation")).toBe("horizontal");
        instance.destroy();
        expect(nav.getAttribute("aria-orientation")).toBe("vertical");
    });

    it("ignores non-HTMLElement nodes when given a mixed iterable", () => {
        const div = document.createElement("div");
        const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
        document.body.append(div, svg);

        const group = glassEffect([div, svg as unknown as HTMLElement], { engine: "css" });
        expect(group.instances).toHaveLength(1);
        expect(group.instances[0]!.element).toBe(div);
        group.destroy();
    });

    it("applies inline css objects, declaration strings, and className in glassEffect and restores cleanly on update and destroy", () => {
        const card = document.getElementById("card") as HTMLElement;
        card.style.padding = "4px";
        card.classList.add("pre-existing");

        const inst = card.glassEffect({
            engine: "css",
            css: {
                padding: 16,
                opacity: 0.92,
                backgroundColor: "rgba(10, 20, 30, 0.3)",
                "--lg-focus-color": "#38bdf8",
            },
            className: ["glass-card-ui", "pre-existing"],
        });

        expect(card.style.padding).toBe("16px");
        expect(card.style.opacity).toBe("0.92");
        expect(card.style.getPropertyValue("--lg-focus-color")).toBe("#38bdf8");
        expect(card.classList.contains("glass-card-ui")).toBe(true);
        expect(card.classList.contains("pre-existing")).toBe(true);

        inst.update({
            css: "color: rgb(255, 255, 255) !important; --lg-rim-width: 1.5px; background-image: url('data:image/svg+xml;utf8,<svg></svg>');",
            className: "updated-glass-class",
        });

        expect(card.style.padding).toBe("4px");
        expect(card.style.opacity).toBe("");
        expect(card.style.getPropertyValue("--lg-focus-color")).toBe("");
        expect(card.style.color).toBe("rgb(255, 255, 255)");
        expect(card.style.getPropertyPriority("color")).toBe("important");
        expect(card.style.getPropertyValue("--lg-rim-width")).toBe("1.5px");
        expect(card.style.backgroundImage).toContain("data:image/svg+xml;utf8");
        expect(card.classList.contains("glass-card-ui")).toBe(false);
        expect(card.classList.contains("updated-glass-class")).toBe(true);
        expect(card.classList.contains("pre-existing")).toBe(true);

        inst.destroy();
        expect(card.style.padding).toBe("4px");
        expect(card.style.color).toBe("");
        expect(card.style.getPropertyValue("--lg-rim-width")).toBe("");
        expect(card.style.backgroundImage).toBe("");
        expect(card.classList.contains("updated-glass-class")).toBe(false);
        expect(card.classList.contains("pre-existing")).toBe(true);
    });

    it("applies slider css and className to the visible .lg-slider wrapper", () => {
        const range = document.createElement("input");
        range.type = "range";
        range.value = "40";
        document.body.appendChild(range);

        const slider = range.glassEffect({
            engine: "css",
            css: {
                width: 240,
                "--lg-slider-fill-bg": "#38bdf8",
            },
            className: "custom-glass-slider",
        });

        const wrapper = range.closest(".lg-slider") as HTMLElement;
        expect(wrapper.style.width).toBe("240px");
        expect(wrapper.style.getPropertyValue("--lg-slider-fill-bg")).toBe("#38bdf8");
        expect(wrapper.classList.contains("custom-glass-slider")).toBe(true);

        slider.destroy();
        expect(document.querySelector(".lg-slider")).toBeNull();
        expect(range.classList.contains("custom-glass-slider")).toBe(false);
    });

    it("supports zero-argument declarative glassEffect(), ShadowRoot scoping, and null safety", () => {
        document.body.innerHTML = `
            <div id="decl-card" data-liquid-glass data-lg-engine="css">Card</div>
            <button id="decl-btn" data-glass-effect data-lg-engine="css">Button</button>
            <input id="decl-range" type="range" data-lg-slider data-lg-engine="css" value="50" />
            <nav id="decl-switch" data-lg-switch data-lg-engine="css">
                <button class="lg-switch-item" data-switch-value="one">One</button>
                <button class="lg-switch-item" data-switch-value="two">Two</button>
            </nav>
        `;

        const autoGroup = glassEffect();
        expect(autoGroup.instances).toHaveLength(4);
        expect(document.getElementById("decl-card")?.classList.contains("lg-on")).toBe(true);
        expect(document.getElementById("decl-btn")?.classList.contains("lg-interactive")).toBe(true);
        expect(document.getElementById("decl-range")?.closest(".lg-slider")).not.toBeNull();
        expect(document.getElementById("decl-switch")?.querySelector(".lg-switch-glider")).not.toBeNull();
        autoGroup.destroy();

        const host = document.body.appendChild(document.createElement("div"));
        const shadowRoot = host.attachShadow({ mode: "open" });
        shadowRoot.innerHTML = `<div class="scoped-glass">Inside Shadow</div>`;

        const scopedGroup = glassEffect(".scoped-glass", { root: shadowRoot, engine: "css" });
        expect(scopedGroup.instances).toHaveLength(1);
        expect(shadowRoot.querySelector(".scoped-glass")?.classList.contains("lg-on")).toBe(true);
        scopedGroup.destroy();

        const missingGroup = glassEffect(document.querySelector<HTMLElement>("#does-not-exist"));
        expect("instances" in missingGroup && missingGroup.instances).toEqual([]);
        expect(() => {
            missingGroup.update({ blur: 4 });
            missingGroup.refresh();
            missingGroup.destroy();
        }).not.toThrow();
    });

    it("observes dynamically added and removed elements when observe: true is set", async () => {
        document.body.innerHTML = `<div id="stage"></div>`;
        const stage = document.getElementById("stage")!;

        const group = glassEffect(".live-glass", {
            engine: "css",
            observe: true,
            blur: 2,
        });
        expect(group.instances).toHaveLength(0);

        group.update({ blur: 6, pill: true });

        const dynamicCard = document.createElement("div");
        dynamicCard.className = "live-glass";
        stage.appendChild(dynamicCard);

        const nestedWrap = document.createElement("section");
        const dynamicRange = document.createElement("input");
        dynamicRange.type = "range";
        dynamicRange.className = "live-glass";
        nestedWrap.appendChild(dynamicRange);
        stage.appendChild(nestedWrap);

        await Promise.resolve();
        await Promise.resolve();

        expect(group.instances).toHaveLength(2);
        expect(dynamicCard.classList.contains("lg-on")).toBe(true);
        expect(dynamicCard.dataset.lgPill).toBe("true");
        expect(dynamicRange.closest(".lg-slider")).not.toBeNull();

        dynamicCard.remove();
        await Promise.resolve();
        await Promise.resolve();

        expect(group.instances).toHaveLength(1);
        expect(dynamicCard.classList.contains("lg-on")).toBe(false);
        expect(dynamicRange.closest(".lg-slider")).not.toBeNull();

        group.destroy();
        expect(group.instances).toHaveLength(0);
        expect(stage.querySelector(".lg-slider")).toBeNull();
    });

    it("infers interactive spring behavior for semantic interactive tags and ARIA roles", () => {
        document.body.innerHTML = `
            <details><summary id="sum">Toggle</summary></details>
            <div id="role-switch" role="switch" tabindex="0">Mode</div>
            <input id="submit-btn" type="submit" value="Send" />
        `;

        const summaryInst = glassEffect(document.getElementById("sum")!, { engine: "css" });
        const roleInst = glassEffect(document.getElementById("role-switch")!, { engine: "css" });
        const submitInst = glassEffect(document.getElementById("submit-btn")!, { engine: "css" });

        expect(document.getElementById("sum")?.classList.contains("lg-interactive")).toBe(true);
        expect(document.getElementById("role-switch")?.classList.contains("lg-interactive")).toBe(true);
        expect(document.getElementById("submit-btn")?.classList.contains("lg-interactive")).toBe(true);

        summaryInst.destroy();
        roleInst.destroy();
        submitInst.destroy();
    });

    it("infers exact TypeScript overloads for element, slider, and switch calls and forwards refreshMotion", () => {
        const card = document.getElementById("card") as HTMLDivElement;
        const cardByMethod = card.glassEffect({ engine: "css", blur: 4 });
        expectTypeOf(cardByMethod).toEqualTypeOf<GlassEffectInstance>();
        expect(typeof cardByMethod.refreshMotion).toBe("function");
        expect(() => cardByMethod.refreshMotion?.(true)).not.toThrow();

        const cardByFn = glassEffect(card, { engine: "css", blur: 4 });
        expectTypeOf(cardByFn).toEqualTypeOf<GlassEffectInstance>();
        cardByMethod.destroy();

        const input = document.createElement("input");
        input.type = "range";
        document.body.appendChild(input);
        const sliderByMethod = input.glassEffect({ engine: "css", blur: 2 });
        expectTypeOf(sliderByMethod).toEqualTypeOf<GlassEffectSliderInstance>();
        const sliderByFn = glassEffect(input, { engine: "css", blur: 2 });
        expectTypeOf(sliderByFn).toEqualTypeOf<GlassEffectSliderInstance>();
        sliderByMethod.destroy();

        const nav = document.createElement("nav");
        nav.innerHTML = `<button class="lg-switch-item" data-switch-value="a">A</button>`;
        document.body.appendChild(nav);
        const switchByMethod = nav.glassEffect({ engine: "css", value: "a" });
        expectTypeOf(switchByMethod).toEqualTypeOf<GlassEffectSwitchInstance>();
        const switchByFn = glassEffect(nav, { engine: "css", value: "a" });
        expectTypeOf(switchByFn).toEqualTypeOf<GlassEffectSwitchInstance>();
        switchByMethod.destroy();
    });

    it("applies style overrides after controller updates, restores pre-existing shorthand longhands, and destroys in safe order", () => {
        const card = document.getElementById("card") as HTMLElement;
        card.style.paddingTop = "8px";
        card.style.paddingLeft = "12px";

        const inst = card.glassEffect({
            engine: "css",
            blur: 2,
            css: {
                padding: "20px",
                "--lg-filter": "blur(24px)",
            },
        });

        expect(card.style.getPropertyValue("--lg-filter")).toBe("blur(24px)");
        expect(card.style.paddingTop).toBe("20px");

        inst.update({ blur: 6 });
        expect(card.style.getPropertyValue("--lg-filter")).toBe("blur(24px)");

        inst.refresh();
        expect(card.style.getPropertyValue("--lg-filter")).toBe("blur(24px)");

        inst.update({ css: null });
        expect(card.style.getPropertyValue("--lg-filter")).toContain("blur(21.0px)");
        expect(card.style.paddingTop).toBe("8px");
        expect(card.style.paddingLeft).toBe("12px");
        expect(card.style.paddingRight).toBe("");
        expect(card.style.paddingBottom).toBe("");

        inst.update({ css: { padding: "24px", "--lg-filter": "blur(30px)" } });
        expect(card.style.getPropertyValue("--lg-filter")).toBe("blur(30px)");

        inst.destroy();
        expect(card.style.getPropertyValue("--lg-filter")).toBe("");
        expect(card.style.paddingTop).toBe("8px");
        expect(card.style.paddingLeft).toBe("12px");
        expect(card.style.paddingRight).toBe("");
        expect(card.style.paddingBottom).toBe("");
    });

    it("guards destroyed wrapped instances and iterable groups and clears group instances on destroy", () => {
        const card = document.getElementById("card") as HTMLElement;
        const pill = document.getElementById("pill") as HTMLElement;
        const group = glassEffect([card, pill], { engine: "css" });
        const [cardInst] = group.instances;
        expect(group.instances).toHaveLength(2);

        group.destroy();
        expect(group.instances).toHaveLength(0);

        group.update({ pill: true, css: { opacity: 0.5 } });
        group.refresh();
        group.setLightTilt(0.5, 0.5);
        cardInst!.update({ pill: true, css: { opacity: 0.5 } });
        cardInst!.refresh();
        cardInst!.setLightTilt?.(0.5, 0.5);

        expect(card.hasAttribute("data-lg-pill")).toBe(false);
        expect(card.style.opacity).toBe("");
        expect(card.style.getPropertyValue("--lg-light-x")).toBe("");
    });

    it("does not override explicit radius with inferred pill, excludes .lg-slider from selectors, and detects cross-realm range inputs", () => {
        const card = document.getElementById("card") as HTMLElement;
        card.style.borderRadius = "9999px";
        vi.spyOn(card, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 100, 40));

        const explicitRadiusInst = card.glassEffect({ engine: "css", radius: 12 });
        expect(card.hasAttribute("data-lg-pill")).toBe(false);
        expect(card.style.getPropertyValue("--lg-radius")).toBe("12px");
        explicitRadiusInst.destroy();

        const range = document.createElement("input");
        range.type = "range";
        document.body.appendChild(range);
        const slider = createGlassSlider(range, { engine: "css" });
        const sliderGroup = glassEffect(".lg-slider", { engine: "css" });
        expect(sliderGroup.instances).toHaveLength(0);
        sliderGroup.destroy();
        slider.destroy();

        const foreignDoc = document.implementation.createHTMLDocument("foreign");
        const foreignRange = foreignDoc.createElement("input");
        foreignRange.type = "range";
        foreignDoc.body.appendChild(foreignRange);
        const foreignSlider = glassEffect(foreignRange, { engine: "css", injectStyles: false });
        expect(foreignRange.closest(".lg-slider")).not.toBeNull();
        foreignSlider.destroy();
    });

    it("honors initial injectStyles: false on idempotent re-calls", () => {
        resetGlassStylesForTesting();
        const styleSelector = `style[${STYLE_ELEMENT_ATTRIBUTE}="${STYLE_ELEMENT_VALUE}"]`;
        const card = document.getElementById("card") as HTMLElement;

        const first = card.glassEffect({ engine: "css", injectStyles: false });
        expect(document.head.querySelector(styleSelector)).toBeNull();

        const second = card.glassEffect({ blur: 6 });
        expect(second).toBe(first);
        expect(document.head.querySelector(styleSelector)).toBeNull();

        first.destroy();
        resetGlassStylesForTesting();
    });

    it("propagates setLightTilt/setSceneCanvas to newly observed selector elements and cleans up on mid-commit destroy", async () => {
        document.body.innerHTML = `<div id="host"><div class="obs-card">one</div></div>`;
        const host = document.getElementById("host")!;

        const group = glassEffect(".obs-card", { engine: "css", observe: true });
        group.setLightTilt(0.6, -0.2);
        const externalCanvas = document.createElement("canvas");
        group.setSceneCanvas(externalCanvas);

        const second = document.createElement("div");
        second.className = "obs-card";
        host.appendChild(second);
        await Promise.resolve();
        await Promise.resolve();

        expect(group.instances).toHaveLength(2);
        expect(second.style.getPropertyValue("--lg-light-x")).toBe("0.600");
        group.destroy();

        document.body.innerHTML = `<div id="abort-stage"></div>`;
        const abortStage = document.getElementById("abort-stage")!;
        const abortGroup = glassEffect(".abort-card", {
            engine: "css",
            observe: true,
            onEngineChange: () => {
                abortGroup.destroy();
            },
        });
        const abortA = document.createElement("div");
        abortA.className = "abort-card";
        const abortB = document.createElement("div");
        abortB.className = "abort-card";
        abortStage.append(abortA, abortB);
        await Promise.resolve();
        await Promise.resolve();

        expect(abortGroup.instances).toHaveLength(0);
        expect(abortA.classList.contains("lg-on")).toBe(false);
        expect(abortB.classList.contains("lg-on")).toBe(false);
    });

    it("tracks membership in the observed root, even for a detached root or connected moves", async () => {
        const root = document.createElement("section");
        const card = root.appendChild(document.createElement("div"));
        card.className = "scoped";
        const group = glassEffect(".scoped", { root, observe: true, engine: "css" });
        const original = group.instances[0];
        const other = root.appendChild(document.createElement("div"));
        other.appendChild(card);
        await Promise.resolve();
        await Promise.resolve();
        expect(group.instances).toEqual([original]);
        document.body.appendChild(root);
        document.body.appendChild(card);
        await Promise.resolve();
        await Promise.resolve();
        expect(group.instances).toEqual([]);
        expect(card.hasAttribute("data-lg-surface")).toBe(false);
        group.destroy();
    });

    it("skips transient nodes and preserves array identity and order after bulk removal", async () => {
        const root = document.body.appendChild(document.createElement("section"));
        const onEngineChange = vi.fn();
        const group = glassEffect(".tracked", { root, observe: true, engine: "css", onEngineChange });
        const instances = group.instances;
        const cards = Array.from({ length: 50 }, () => {
            const card = root.appendChild(document.createElement("article"));
            card.className = "tracked";
            return card;
        });
        cards[49]!.remove();
        await Promise.resolve();
        await Promise.resolve();
        expect(onEngineChange).toHaveBeenCalledTimes(49);
        for (const [i, card] of cards.entries()) if (i % 2 === 0) card.remove();
        await Promise.resolve();
        await Promise.resolve();
        expect(group.instances).toBe(instances);
        expect(instances.map(i => i.element)).toEqual(cards.filter((_, i) => i < 49 && i % 2 === 1));
        group.destroy();
    });

    it("updates case-sensitive custom properties without enumerating unrelated declarations", () => {
        const card = document.createElement("div");
        card.style.setProperty("--Accent", "red");
        const glass = glassEffect(card, { engine: "css", css: { "--Accent": "blue", "--accent": "green" } });
        const item = vi.spyOn(card.style, "item");
        const write = vi.spyOn(card.style, "setProperty");
        glass.update({ css: { "--Accent": "blue", "--accent": "orange" } });
        expect(item).not.toHaveBeenCalled();
        expect(write).toHaveBeenCalledOnce();
        expect(card.style.getPropertyValue("--Accent")).toBe("blue");
        expect(card.style.getPropertyValue("--accent")).toBe("orange");
        glass.update({ css: null });
        expect(card.style.getPropertyValue("--Accent")).toBe("red");
        expect(card.style.getPropertyValue("--accent")).toBe("");
        glass.destroy();
    });
    it("does not query every overlapping subtree in one insertion batch", async () => {
        const root = document.body.appendChild(document.createElement("section"));
        const group = glassEffect(".deep", { root, observe: true, engine: "css" });
        const scans = vi.spyOn(Element.prototype, "querySelectorAll");
        let parent: HTMLElement = root;
        for (let i = 0; i < 128; ++i) parent = parent.appendChild(document.createElement("div"));
        parent.className = "deep";
        await Promise.resolve();
        expect(group.instances.map(entry => entry.element)).toEqual([parent]);
        expect(scans.mock.calls.filter(([selector]) => selector === ".deep")).toHaveLength(1);
        group.destroy();
    });

    it("keeps :scope relative to the observed root when child trees are inserted", async () => {
        const root = document.body.appendChild(document.createElement("section"));
        const group = glassEffect(":scope > .deep", { root, observe: true, engine: "css" });
        const card = root.appendChild(document.createElement("div"));
        card.className = "deep";
        card.innerHTML = '<div class="deep"></div>';
        await Promise.resolve();
        expect(group.instances.map(entry => entry.element)).toEqual([card]);
        group.destroy();
    });

    it.each(["selector", "iterable"])("rolls back a partially mounted %s without destroying a reused instance", mode => {
        const cards = Array.from(document.querySelectorAll<HTMLElement>(".glass-item"));
        const existing = glassEffect(cards[0]!, { engine: "css" });
        const finalCard = document.body.appendChild(document.createElement("div"));
        finalCard.className = "glass-item";
        let created = 0;
        expect(() => glassEffect(mode === "selector" ? ".glass-item" : [...cards, finalCard], {
            engine: "css",
            onEngineChange() { if (++created === 2) throw new Error("failed to mount"); },
        })).toThrow("failed to mount");
        expect(glassEffect(cards[0]!)).toBe(existing);
        expect(cards[1]!.hasAttribute("data-lg-surface")).toBe(false);
        expect(finalCard.hasAttribute("data-lg-surface")).toBe(false);
        existing.destroy();
    });

    it("finishes group teardown when one controller reports an error", () => {
        const group = glassEffect(".glass-item", { engine: "css" });
        const [first, second] = group.instances;
        const dispose = first!.destroy.bind(first);
        vi.spyOn(first!, "destroy").mockImplementation(() => {
            dispose();
            throw new Error("release error");
        });
        expect(() => group.destroy()).toThrow("release error");
        expect(second!.element.classList.contains("lg-surface")).toBe(false);
        expect(group.instances).toHaveLength(0);
    });
});
