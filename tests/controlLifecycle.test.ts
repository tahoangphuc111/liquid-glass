import { afterEach, describe, expect, it, vi } from "vitest";
import { createLiquidGlass } from "../src/core/controller.js";
import * as renderBudget from "../src/core/renderBudget.js";
import { resetResizeForTesting } from "../src/core/resize.js";
import { resyncGlassRuntimeClasses } from "../src/core/runtimeClasses.js";
import { createGlassSlider } from "../src/core/slider.js";
import { createGlassSwitch } from "../src/core/switch.js";
import {
    getWebglPoolStats,
    resetWebglPoolForTesting,
    setMaxActiveWebglContextsForTesting,
} from "../src/core/webglPool.js";
import { GlassWebglRenderer } from "../src/core/webglRenderer.js";

function makeSwitch() {
    const nav = document.body.appendChild(document.createElement("nav"));
    nav.className = "author";
    nav.innerHTML = "<button>A</button><button>B</button>";
    return nav;
}

function makeRange() {
    const form = document.body.appendChild(document.createElement("form"));
    form.innerHTML = '<span></span><input type="range" class="author" value="20"><span></span>';
    return form.querySelector("input")!;
}

function trackResizes() {
    const observed = new Set<Element>();
    vi.stubGlobal("ResizeObserver", class {
        observe(element: Element) { observed.add(element); }
        unobserve(element: Element) { observed.delete(element); }
        disconnect() { observed.clear(); }
    });
    return observed;
}

function expectFailure(run: () => unknown, error: unknown) {
    try {
        run();
    } catch (caught) {
        expect(caught).toBe(error);
        return;
    }
    throw new Error("Expected operation to fail");
}

function expectReleased(element: HTMLElement) {
    resyncGlassRuntimeClasses(element);
    expect(element.className).toBe("author");
    expect(element.hasAttribute("data-lg-surface")).toBe(false);
    expect(element.hasAttribute("data-lg-engine")).toBe(false);
    expect(element.hasAttribute("aria-orientation")).toBe(false);
    expect(element.hasAttribute("role")).toBe(false);
    expect(element.querySelector(".lg-switch-track, .lg-switch-glider, [aria-selected], .active, canvas")).toBeNull();
}

describe("control lifecycle", () => {
    afterEach(() => {
        resetResizeForTesting();
        resetWebglPoolForTesting();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
        document.body.replaceChildren();
    });

    it("releases the switch track when the glider callback throws", () => {
        const nav = makeSwitch();
        const error = new Error("glider");
        const onEngineChange = vi.fn(() => { throw error; });
        const dispose = vi.fn();
        vi.spyOn(GlassWebglRenderer, "create").mockReturnValue({ dispose } as unknown as GlassWebglRenderer);
        expectFailure(() => createGlassSwitch(nav, {
            engine: "css", trackOptions: { engine: "webgl" }, orientation: "vertical", onEngineChange,
        }), error);
        expect(onEngineChange).toHaveBeenCalledExactlyOnceWith("css");
        expect(getWebglPoolStats()).toMatchObject({ activeCount: 0, standbyCount: 0 });
        expect(dispose).toHaveBeenCalledOnce();
        expectReleased(nav);
    });

    it("unwinds both controllers if item lookup fails after selector validation", () => {
        const nav = makeSwitch();
        const glider = nav.appendChild(document.createElement("span"));
        glider.className = "author";
        glider.style.width = "13px";
        const error = new DOMException("item lookup", "SyntaxError");
        vi.spyOn(nav, "querySelectorAll").mockImplementationOnce(() => { throw error; });
        const onEngineChange = vi.fn();
        expectFailure(() => createGlassSwitch(nav, {
            engine: "css", itemSelector: "button", gliderElement: glider, onEngineChange,
        }), error);
        expect(onEngineChange).toHaveBeenCalledOnce();
        expectReleased(nav);
        expectReleased(glider);
        expect(glider.parentElement).toBe(nav);
        expect(glider.style.width).toBe("13px");
    });

    it("removes switch listeners and resize subscriptions after interrupted observer setup", () => {
        const nav = makeSwitch();
        const observed = trackResizes();
        const onChange = vi.fn();
        const error = new Error("observe");
        const observe = MutationObserver.prototype.observe;
        vi.spyOn(MutationObserver.prototype, "observe").mockImplementation(function (this: MutationObserver, node, init) {
            if (node === nav && init?.childList) throw error;
            observe.call(this, node, init);
        });
        expectFailure(() => createGlassSwitch(nav, { engine: "css", onChange }), error);
        nav.querySelectorAll("button")[1]!.click();
        expect(onChange).not.toHaveBeenCalled();
        expect(observed.size).toBe(0);
        expectReleased(nav);
    });

    it("restores the author's active tab and selection when late setup fails", () => {
        const nav = makeSwitch();
        const [first, second] = nav.querySelectorAll("button");
        first!.setAttribute("aria-selected", "false");
        second!.setAttribute("aria-selected", "true");
        second!.classList.add("active");
        const error = new Error("listener");
        vi.spyOn(nav, "addEventListener").mockImplementationOnce(() => { throw error; });
        expectFailure(() => createGlassSwitch(nav, { engine: "css" }), error);
        expect(first!.getAttribute("aria-selected")).toBe("false");
        expect(second!.getAttribute("aria-selected")).toBe("true");
        expect(second!.classList.contains("active")).toBe(true);
    });

    it("does not repaint a switch destroyed inside an engine change", () => {
        const nav = makeSwitch();
        const sw = createGlassSwitch(nav, { engine: "css" });
        vi.spyOn(GlassWebglRenderer, "create").mockReturnValue({ dispose: vi.fn() } as unknown as GlassWebglRenderer);
        const onEngineChange = vi.fn(() => sw.destroy());
        sw.update({ gliderOptions: { engine: "webgl" }, onEngineChange });
        expect(onEngineChange).toHaveBeenCalledExactlyOnceWith("webgl");
        expectReleased(nav);
        expect(nav.hasAttribute("data-lg-switch-glass")).toBe(false);
    });

    it("restores the native input in place after a throwing thumb callback", () => {
        const input = makeRange();
        input.setAttribute("aria-orientation", "horizontal");
        const form = input.form!;
        const before = form.innerHTML;
        const error = new Error("thumb");
        expectFailure(() => createGlassSlider(input, {
            engine: "css", orientation: "vertical", onEngineChange() { throw error; },
        }), error);
        expect(form.innerHTML).toBe(before);
        expect(form.children[1]).toBe(input);
        const slider = createGlassSlider(input, { engine: "css" });
        slider.destroy();
        expect(form.innerHTML).toBe(before);
    });

    it("removes slider listeners, observer and thumb after interrupted reset binding", async () => {
        const input = makeRange();
        const form = input.form!;
        const observed = trackResizes();
        const error = new Error("reset");
        const onChange = vi.fn();
        const add = document.addEventListener;
        vi.spyOn(document, "addEventListener").mockImplementation((type, listener, options) => {
            if (type === "reset") throw error;
            add.call(document, type, listener, options);
        });
        expectFailure(() => createGlassSlider(input, { engine: "css", onChange }), error);
        input.value = "42";
        input.dispatchEvent(new Event("input"));
        input.disabled = true;
        await Promise.resolve();
        expect(onChange).not.toHaveBeenCalled();
        expect(observed.size).toBe(0);
        expect(form.children[1]).toBe(input);
        expectReleased(input);
    });

    it("leaves both controls inert after normal repeated destroy", () => {
        const nav = makeSwitch();
        const input = makeRange();
        const form = input.form!;
        const onChange = vi.fn();
        const sw = createGlassSwitch(nav, { engine: "css", onChange });
        const slider = createGlassSlider(input, { engine: "css", onChange });
        sw.setValue("B", false);
        slider.setValue(40, false);
        expect(onChange).toHaveBeenCalledTimes(2);
        for (const control of [sw, slider]) {
            control.destroy();
            control.destroy();
        }
        nav.querySelector("button")!.click();
        input.dispatchEvent(new Event("input"));
        expect(onChange).toHaveBeenCalledTimes(2);
        expect(form.children[1]).toBe(input);
        expectReleased(nav);
        expectReleased(input);
    });

    it.each(["switch", "slider"])("finishes %s destroy if a promoted WebGL peer throws", (kind) => {
        vi.spyOn(renderBudget, "useSmallMemoryBudget").mockReturnValue(false);
        setMaxActiveWebglContextsForTesting(1);
        vi.spyOn(GlassWebglRenderer, "create").mockImplementation(
            () => ({ dispose: vi.fn() }) as unknown as GlassWebglRenderer,
        );
        const error = new Error("peer");
        let promoted = false;
        const peer = createLiquidGlass(document.body.appendChild(document.createElement("div")), {
            engine: "webgl",
            onEngineChange(engine) {
                if (promoted && engine === "webgl") throw error;
            },
        });
        const nav = makeSwitch();
        const input = makeRange();
        const form = input.form!;
        try {
            const control = kind === "switch"
                ? createGlassSwitch(nav, { engine: "css", gliderOptions: { engine: "webgl" } })
                : createGlassSlider(input, { engine: "webgl" });
            expect(peer.engine).toBe("css");
            promoted = true;
            expectFailure(() => control.destroy(), error);
            control.destroy();
            expectReleased(nav);
            expectReleased(input);
            expect(form.children[1]).toBe(input);
        } finally {
            peer.destroy();
        }
    });
});

it("unwraps author replacements and siblings when a standalone slider is destroyed", () => {
    const input = makeRange();
    const parent = input.parentElement!;
    const before = input.previousSibling;
    const after = input.nextSibling;
    const slider = createGlassSlider(input, { engine: "css", injectStyles: false });
    const replacement = document.createElement("input");
    const marker = document.createComment("anchor");
    input.replaceWith(replacement, marker);
    slider.destroy();
    expect(Array.from(parent.childNodes)).toEqual([before, replacement, marker, after]);
});
