import { afterEach, describe, expect, it, vi } from "vitest";
import {
    registerLiquidGlassElement,
    type LiquidGlassCustomElement,
} from "../src/core/customElement.js";
import { createGlassSlider } from "../src/core/slider.js";

function createMockWebglContext(): RenderingContext {
    return {
        VERTEX_SHADER: 0x8b31,
        FRAGMENT_SHADER: 0x8b30,
        COMPILE_STATUS: 0x8b81,
        LINK_STATUS: 0x8b82,
        ARRAY_BUFFER: 0x8892,
        STATIC_DRAW: 0x88e4,
        FLOAT: 0x1406,
        TEXTURE0: 0x84c0,
        TEXTURE1: 0x84c1,
        TEXTURE_2D: 0x0de1,
        RGBA: 0x1908,
        UNSIGNED_BYTE: 0x1401,
        TEXTURE_WRAP_S: 0x2802,
        TEXTURE_WRAP_T: 0x2803,
        TEXTURE_MIN_FILTER: 0x2801,
        TEXTURE_MAG_FILTER: 0x2800,
        CLAMP_TO_EDGE: 0x812f,
        LINEAR: 0x2601,
        MAX_VIEWPORT_DIMS: 0x0d3a,
        MAX_TEXTURE_SIZE: 0x0d33,
        UNPACK_FLIP_Y_WEBGL: 0x9240,
        UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9241,
        getParameter: () => 4096,
        getExtension: () => null,
        createShader: () => ({}),
        shaderSource: () => {},
        compileShader: () => {},
        getShaderParameter: () => true,
        deleteShader: () => {},
        createProgram: () => ({}),
        attachShader: () => {},
        bindAttribLocation: () => {},
        linkProgram: () => {},
        getProgramParameter: () => true,
        deleteProgram: () => {},
        useProgram: () => {},
        createBuffer: () => ({}),
        bindBuffer: () => {},
        bufferData: () => {},
        deleteBuffer: () => {},
        getAttribLocation: () => 0,
        enableVertexAttribArray: () => {},
        vertexAttribPointer: () => {},
        getUniformLocation: () => ({}),
        activeTexture: () => {},
        createTexture: () => ({}),
        bindTexture: () => {},
        pixelStorei: () => {},
        texParameteri: () => {},
        texImage2D: () => {},
        deleteTexture: () => {},
        uniform1i: () => {},
        uniform1f: () => {},
        uniform2f: () => {},
        uniform4f: () => {},
        viewport: () => {},
        drawArrays: () => {},
    } as unknown as RenderingContext;
}

describe("Glass slider regressions (createGlassSlider)", () => {
    afterEach(() => {
        vi.restoreAllMocks();
        vi.useRealTimers();
        document.body.innerHTML = "";
    });

    it("ignores empty and whitespace-only min, max, and value strings", () => {
        const inputWithWhitespaceMax = document.createElement("input");
        inputWithWhitespaceMax.type = "range";
        Object.defineProperty(inputWithWhitespaceMax, "min", { get: () => "10", configurable: true });
        Object.defineProperty(inputWithWhitespaceMax, "max", { get: () => "   ", configurable: true });
        Object.defineProperty(inputWithWhitespaceMax, "value", { get: () => "   ", configurable: true });
        document.body.appendChild(inputWithWhitespaceMax);

        const sliderWhitespace = createGlassSlider(inputWithWhitespaceMax, { engine: "css" });
        const wrapperWhitespace = inputWithWhitespaceMax.closest<HTMLElement>(".lg-slider")!;
        expect(sliderWhitespace.value).toBe(10);
        expect(wrapperWhitespace.style.getPropertyValue("--lg-slider-progress")).toBe("0.0000");
        sliderWhitespace.destroy();

        const inputWithWhitespaceMin = document.createElement("input");
        inputWithWhitespaceMin.type = "range";
        Object.defineProperty(inputWithWhitespaceMin, "min", { get: () => "  ", configurable: true });
        Object.defineProperty(inputWithWhitespaceMin, "max", { get: () => "200", configurable: true });
        Object.defineProperty(inputWithWhitespaceMin, "value", { get: () => "50", configurable: true });
        document.body.appendChild(inputWithWhitespaceMin);

        const sliderMinFallback = createGlassSlider(inputWithWhitespaceMin, { engine: "css" });
        const wrapperMinFallback = inputWithWhitespaceMin.closest<HTMLElement>(".lg-slider")!;
        expect(sliderMinFallback.value).toBe(50);
        expect(wrapperMinFallback.style.getPropertyValue("--lg-slider-progress")).toBe("0.2500");
        sliderMinFallback.destroy();

        const inputWithEmptyValue = document.createElement("input");
        inputWithEmptyValue.type = "range";
        Object.defineProperty(inputWithEmptyValue, "min", { get: () => "25", configurable: true });
        Object.defineProperty(inputWithEmptyValue, "max", { get: () => "75", configurable: true });
        Object.defineProperty(inputWithEmptyValue, "value", { get: () => "", configurable: true });
        document.body.appendChild(inputWithEmptyValue);

        const sliderEmptyValue = createGlassSlider(inputWithEmptyValue, { engine: "css" });
        expect(sliderEmptyValue.value).toBe(25);
        sliderEmptyValue.destroy();
    });

    it("handles form.reset() inside Shadow DOM and removes reset listener from original target after adoption", async () => {
        const shadowHost = document.createElement("div");
        document.body.appendChild(shadowHost);
        const shadowRoot = shadowHost.attachShadow({ mode: "open" });

        const shadowForm = document.createElement("form");
        const shadowInput = document.createElement("input");
        shadowInput.type = "range";
        shadowInput.min = "0";
        shadowInput.max = "100";
        shadowInput.defaultValue = "20";
        shadowInput.value = "20";
        shadowForm.appendChild(shadowInput);
        shadowRoot.appendChild(shadowForm);

        const shadowRemoveSpy = vi.spyOn(shadowRoot, "removeEventListener");
        const shadowSlider = createGlassSlider(shadowInput, { engine: "css" });
        const shadowWrapper = shadowInput.closest<HTMLElement>(".lg-slider")!;

        shadowSlider.setValue(80, false);
        expect(shadowWrapper.style.getPropertyValue("--lg-slider-progress")).toBe("0.8000");

        shadowForm.reset();
        await Promise.resolve();
        expect(shadowWrapper.style.getPropertyValue("--lg-slider-progress")).toBe("0.2000");

        shadowSlider.destroy();
        expect(shadowRemoveSpy).toHaveBeenCalledWith("reset", expect.any(Function), true);

        const lightInput = document.createElement("input");
        lightInput.type = "range";
        document.body.appendChild(lightInput);
        const origDocRemoveSpy = vi.spyOn(document, "removeEventListener");
        const lightSlider = createGlassSlider(lightInput, { engine: "css" });
        const lightWrapper = lightInput.closest<HTMLElement>(".lg-slider")!;

        const iframe = document.createElement("iframe");
        document.body.appendChild(iframe);
        const iframeDoc = iframe.contentDocument!;
        iframeDoc.adoptNode(lightWrapper);
        iframeDoc.body.appendChild(lightWrapper);
        expect(lightInput.ownerDocument).toBe(iframeDoc);

        lightSlider.destroy();
        expect(origDocRemoveSpy).toHaveBeenCalledWith("reset", expect.any(Function), true);
        iframe.remove();
    });

    it("keeps native range input working without starting gestures when interactive is false", () => {
        const input = document.createElement("input");
        input.type = "range";
        document.body.append(input);
        const onChange = vi.fn();
        const slider = createGlassSlider(input, { engine: "css", interactive: false, onChange });
        const add = vi.spyOn(window, "addEventListener");
        input.dispatchEvent(new MouseEvent("pointerdown"));
        expect(input.parentElement!.classList.contains("is-active")).toBe(false);
        expect(add.mock.calls.some(([type]) => type === "pointermove")).toBe(false);
        input.value = "60";
        input.dispatchEvent(new Event("input"));
        expect(onChange).toHaveBeenCalledWith(60, input);
        slider.destroy();
    });

    it("keeps a detached iframe range in its original document through destroy", () => {
        const frame = document.createElement("iframe");
        document.body.append(frame);
        const doc = frame.contentDocument!;
        const input = doc.createElement("input");
        input.type = "range";
        const slider = createGlassSlider(input, { engine: "css" });
        expect(input.ownerDocument === doc).toBe(true);
        slider.destroy();
        expect(input.parentNode).toBeNull();
        expect(input.ownerDocument === doc).toBe(true);
        frame.remove();
    });

    it("only invokes onChange from setValue() when the numeric value actually changes", () => {
        const input = document.createElement("input");
        input.type = "range";
        input.min = "0";
        input.max = "100";
        input.value = "50";
        document.body.appendChild(input);

        const onChange = vi.fn();
        const slider = createGlassSlider(input, { engine: "css", onChange });

        slider.setValue(50, false);
        expect(onChange).not.toHaveBeenCalled();

        slider.setValue(100, false);
        expect(onChange).toHaveBeenCalledTimes(1);
        expect(onChange).toHaveBeenLastCalledWith(100, input);

        slider.setValue(150, false);
        expect(onChange).toHaveBeenCalledTimes(1);

        slider.destroy();
    });

    it("resets lastBounceEdge on update({ interactive: false }) mid-bounce and refreshes WebGL motion", () => {
        vi.useFakeTimers();
        const win = window as unknown as { __LG_FORCE_CHROMIUM__?: boolean };
        win.__LG_FORCE_CHROMIUM__ = false;
        const getContextSpy = vi
            .spyOn(HTMLCanvasElement.prototype, "getContext")
            .mockImplementation((type: string) =>
                type === "webgl2" || type === "webgl" ? createMockWebglContext() : null,
            );

        try {
            const input = document.createElement("input");
            input.type = "range";
            input.min = "0";
            input.max = "100";
            input.value = "100";
            document.body.appendChild(input);

            const sceneCanvas = document.createElement("canvas");
            sceneCanvas.width = 200;
            sceneCanvas.height = 80;
            const slider = createGlassSlider(input, {
                engine: "webgl",
                sceneCanvas,
            });
            const wrapper = input.closest<HTMLElement>(".lg-slider")!;
            vi.spyOn(wrapper, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 200, 34));
            const readBounceX = () =>
                Number.parseFloat(wrapper.style.getPropertyValue("--lg-slider-bounce-x"));

            input.dispatchEvent(new MouseEvent("pointerdown", { clientX: 190 }));
            window.dispatchEvent(new MouseEvent("pointermove", { clientX: 215 }));
            vi.advanceTimersByTime(48);
            expect(readBounceX()).toBeGreaterThan(0);

            slider.update({ interactive: false });
            expect(readBounceX()).toBe(0);

            slider.update({ interactive: true });
            input.dispatchEvent(new MouseEvent("pointerdown", { clientX: 190 }));
            window.dispatchEvent(new MouseEvent("pointermove", { clientX: 215 }));
            vi.advanceTimersByTime(48);
            expect(readBounceX()).toBeGreaterThan(0);

            window.dispatchEvent(new MouseEvent("pointerup"));
            slider.destroy();
        } finally {
            getContextSpy.mockRestore();
            delete win.__LG_FORCE_CHROMIUM__;
        }
    });

    it("snaps sub-0.0005 progress deltas when idle, guards duplicate pointerdown, and uses iframe drag window", () => {
        const fineInput = document.createElement("input");
        fineInput.type = "range";
        fineInput.min = "0";
        fineInput.max = "10000";
        fineInput.step = "1";
        fineInput.value = "0";
        document.body.appendChild(fineInput);

        const fineSlider = createGlassSlider(fineInput, { engine: "css" });
        const fineWrapper = fineInput.closest<HTMLElement>(".lg-slider")!;
        expect(fineWrapper.style.getPropertyValue("--lg-slider-visual-progress")).toBe("0.0000");

        fineInput.value = "3";
        fineInput.dispatchEvent(new Event("input", { bubbles: true }));
        expect(fineWrapper.style.getPropertyValue("--lg-slider-progress")).toBe("0.0003");
        expect(fineWrapper.style.getPropertyValue("--lg-slider-visual-progress")).toBe("0.0003");

        const addWindowSpy = vi.spyOn(window, "addEventListener");
        fineInput.dispatchEvent(new Event("pointerdown", { bubbles: true }));
        fineInput.dispatchEvent(new Event("pointerdown", { bubbles: true }));
        const pointerMoveRegistrations = addWindowSpy.mock.calls.filter(
            ([eventType]) => eventType === "pointermove",
        );
        expect(pointerMoveRegistrations).toHaveLength(1);
        window.dispatchEvent(new Event("pointerup"));
        fineSlider.destroy();

        const iframe = document.createElement("iframe");
        document.body.appendChild(iframe);
        const iframeDoc = iframe.contentDocument!;
        const iframeWin = iframe.contentWindow!;
        const addIframeSpy = vi.spyOn(iframeWin, "addEventListener");
        const removeIframeSpy = vi.spyOn(iframeWin, "removeEventListener");

        const iframeInput = iframeDoc.createElement("input");
        iframeInput.type = "range";
        iframeInput.min = "0";
        iframeInput.max = "100";
        iframeInput.value = "50";
        iframeDoc.body.appendChild(iframeInput);

        const iframeSlider = createGlassSlider(iframeInput, { engine: "css" });
        iframeInput.dispatchEvent(new Event("pointerdown", { bubbles: true }));
        expect(addIframeSpy).toHaveBeenCalledWith("pointermove", expect.any(Function), { passive: true });
        iframeWin.dispatchEvent(new Event("pointerup"));
        expect(removeIframeSpy).toHaveBeenCalledWith("pointermove", expect.any(Function));

        iframeSlider.destroy();
        iframe.remove();
    });
});

describe("LiquidGlass custom element regressions (registerLiquidGlassElement)", () => {
    afterEach(() => {
        vi.restoreAllMocks();
        document.body.innerHTML = "";
    });

    it("rejects invalid and HTML reserved custom element tag names without throwing", () => {
        const invalidNames = [
            "",
            "liquidglass",
            "-liquid-glass",
            "1liquid-glass",
            "Liquid-Glass",
            "liquid-glass!",
            "liquid glass",
            "annotation-xml",
            "color-profile",
            "font-face",
            "font-face-src",
            "font-face-uri",
            "font-face-format",
            "font-face-name",
            "missing-glyph",
        ];

        for (const invalidName of invalidNames) {
            expect(registerLiquidGlassElement(invalidName)).toBe(false);
        }
    });

    it("does not force inline display on liquid-glass and cleans up alias inline display on disconnect", () => {
        expect(registerLiquidGlassElement("liquid-glass")).toBe(true);
        const standardEl = document.createElement("liquid-glass") as LiquidGlassCustomElement;
        standardEl.setAttribute("engine", "css");
        standardEl.className = "flex";
        standardEl.hidden = true;
        document.body.appendChild(standardEl);
        expect(standardEl.style.display).toBe("");
        standardEl.remove();

        expect(registerLiquidGlassElement("custom-glass-alias")).toBe(true);
        const origGetComputedStyle = window.getComputedStyle.bind(window);
        vi.spyOn(window, "getComputedStyle").mockImplementation((target, pseudo) => {
            const style = origGetComputedStyle(target, pseudo);
            if (target.tagName === "CUSTOM-GLASS-ALIAS") {
                return new Proxy(style, {
                    get(styleTarget, propertyKey, receiver) {
                        if (propertyKey === "display") {
                            return target.classList.contains("is-flex") ? "flex" : "inline";
                        }
                        const propertyValue = Reflect.get(styleTarget, propertyKey, receiver);
                        return typeof propertyValue === "function"
                            ? propertyValue.bind(styleTarget)
                            : propertyValue;
                    },
                });
            }
            return style;
        });

        const inlineAlias = document.createElement("custom-glass-alias") as LiquidGlassCustomElement;
        inlineAlias.setAttribute("engine", "css");
        document.body.appendChild(inlineAlias);
        expect(inlineAlias.style.display).toBe("block");
        inlineAlias.remove();
        expect(inlineAlias.style.display).toBe("");

        const hiddenAlias = document.createElement("custom-glass-alias") as LiquidGlassCustomElement;
        hiddenAlias.setAttribute("engine", "css");
        hiddenAlias.hidden = true;
        document.body.appendChild(hiddenAlias);
        expect(hiddenAlias.style.display).toBe("");
        hiddenAlias.remove();

        const styledAlias = document.createElement("custom-glass-alias") as LiquidGlassCustomElement;
        styledAlias.setAttribute("engine", "css");
        styledAlias.classList.add("is-flex");
        document.body.appendChild(styledAlias);
        expect(styledAlias.style.display).toBe("");
        styledAlias.remove();
    });

    it("honors initial author data-lg-* runtime attributes on mount and across DOM moves", () => {
        expect(registerLiquidGlassElement("liquid-glass-author-attrs")).toBe(true);
        const element = document.createElement("liquid-glass-author-attrs") as LiquidGlassCustomElement;
        element.setAttribute("role", "button");
        element.setAttribute("data-lg-engine", "css");
        element.setAttribute("data-lg-theme", "dark");
        element.setAttribute("data-lg-pill", "true");
        element.setAttribute("data-lg-corner-style", "squircle");
        element.setAttribute("data-lg-draggable", "free");
        element.setAttribute("data-lg-surface", "lip");

        const firstContainer = document.createElement("div");
        const secondContainer = document.createElement("div");
        document.body.append(firstContainer, secondContainer);

        firstContainer.appendChild(element);
        expect(element.glassInstance).not.toBeNull();
        expect(element.glassInstance!.engine).toBe("css");
        expect(element.getAttribute("data-lg-theme")).toBe("dark");
        expect(element.getAttribute("data-lg-pill")).toBe("true");
        expect(element.getAttribute("data-lg-corner-style")).toBe("squircle");
        expect(element.getAttribute("data-lg-draggable")).toBe("free");

        secondContainer.appendChild(element);
        expect(element.getAttribute("data-lg-theme")).toBe("dark");
        expect(element.getAttribute("data-lg-pill")).toBe("true");
        expect(element.getAttribute("data-lg-corner-style")).toBe("squircle");
        expect(element.getAttribute("data-lg-draggable")).toBe("free");

        element.setAttribute("corner-style", "circular");
        expect(element.getAttribute("data-lg-corner-style")).toBeNull();

        element.removeAttribute("corner-style");
        expect(element.getAttribute("data-lg-corner-style")).toBe("squircle");

        element.remove();
    });

    it("forgets author attributes removed while disconnected", () => {
        registerLiquidGlassElement("glass-remount-test");
        const element = document.createElement("glass-remount-test");
        element.setAttribute("engine", "css");
        element.setAttribute("data-lg-pill", "true");
        document.body.append(element);
        element.remove();
        element.removeAttribute("data-lg-pill");
        document.body.append(element);
        expect(element.hasAttribute("data-lg-pill")).toBe(false);
        element.remove();
    });

    it("does not leave a stale destroyed glassInstance if createLiquidGlass throws during mount", () => {
        expect(registerLiquidGlassElement("liquid-glass-throw-test")).toBe(true);
        const element = document.createElement("liquid-glass-throw-test") as LiquidGlassCustomElement & {
            connectedCallback(): void;
        };
        element.setAttribute("engine", "css");
        document.body.appendChild(element);
        expect(element.glassInstance).not.toBeNull();

        const origSetAttribute = element.setAttribute.bind(element);
        vi.spyOn(element, "setAttribute").mockImplementation((name: string, value: string) => {
            if (name === "data-lg-surface") {
                throw new Error("simulated mount failure");
            }
            origSetAttribute(name, value);
        });

        expect(() => element.connectedCallback()).toThrow("simulated mount failure");
        expect(element.glassInstance).toBeNull();

        element.remove();
        expect(element.glassInstance).toBeNull();
    });
});
