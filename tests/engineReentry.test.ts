import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLiquidGlass, type LiquidGlassInstance } from "../src/index.js";
import { elementStateMap } from "../src/core/engine.js";
import * as budget from "../src/core/renderBudget.js";
import { getWebglPoolStats, resetWebglPoolForTesting, setMaxActiveWebglContextsForTesting } from "../src/core/webglPool.js";
import { GlassWebglRenderer } from "../src/core/webglRenderer.js";

describe("engine changes during another controller's pool callback", () => {
    const controllers: LiquidGlassInstance[] = [];
    const create = (options: Parameters<typeof createLiquidGlass>[1]) => {
        const controller = createLiquidGlass(document.body.appendChild(document.createElement("button")), options);
        controllers.push(controller);
        return controller;
    };
    beforeEach(() => {
        vi.stubGlobal("__LG_FORCE_CHROMIUM__", true);
        vi.spyOn(budget, "useSmallMemoryBudget").mockReturnValue(false);
        setMaxActiveWebglContextsForTesting(1);
        vi.spyOn(GlassWebglRenderer, "create").mockImplementation(
            () => ({ dispose: vi.fn() }) as unknown as GlassWebglRenderer,
        );
    });
    afterEach(() => {
        for (const glass of controllers.splice(0).reverse()) glass.destroy();
        resetWebglPoolForTesting();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
        document.body.replaceChildren();
    });

    it.each(["css", "lite", "wasm-svg", "webgl"] as const)("honors a nested %s request during eviction", engine => {
        const changes: string[] = [];
        const incoming = create({ engine: "css", onEngineChange: next => changes.push(next) });
        let redirect = true;
        const peer = create({ engine: "webgl", onEngineChange(next) {
            if (next === "css" && redirect) {
                redirect = false;
                incoming.update({ engine });
            }
        } });
        incoming.update({ engine: "webgl" });
        expect(incoming.engine).toBe(engine);
        expect(incoming.element.dataset.lgEngine).toBe(engine);
        expect(changes).toEqual(engine === "css" ? ["css"] : ["css", engine]);
        expect(incoming.element.querySelectorAll(".lg-webgl-canvas")).toHaveLength(engine === "webgl" ? 1 : 0);
        expect(elementStateMap.has(incoming.element)).toBe(engine === "wasm-svg");
        expect(peer.engine).toBe(engine === "webgl" ? "css" : "webgl");
        expect(getWebglPoolStats()).toMatchObject({ activeCount: 1, standbyCount: engine === "webgl" ? 1 : 0 });
        incoming.destroy();
        expect(peer.engine).toBe("webgl");
    });

    it.each(["css", "lite", "wasm-svg"] as const)("keeps a reacquired slot when the old request was %s", engine => {
        let redirect: LiquidGlassInstance | undefined;
        const peer = create({ engine: "webgl", onEngineChange(next) {
            if (next === "webgl" && redirect) {
                const owner = redirect;
                redirect = undefined;
                owner.update({ engine: "webgl" });
            }
        } });
        const owner = create({ engine: "webgl" });
        redirect = owner;
        owner.update({ engine });
        expect(owner.engine).toBe("webgl");
        expect(owner.element.querySelectorAll(".lg-webgl-canvas")).toHaveLength(1);
        expect(elementStateMap.has(owner.element)).toBe(false);
        expect(getWebglPoolStats()).toMatchObject({ activeCount: 1, standbyCount: 1 });
        owner.destroy();
        expect(peer.engine).toBe("webgl");
    });

    it("keeps the engine and interaction chosen in the drag cancellation callback", () => {
        const owner = create({ engine: "css", pill: true, draggable: "free", onDragChange(_x, _y, dragging) {
            if (!dragging) owner.update({ engine: "webgl", interactive: true });
        } });
        owner.element.dispatchEvent(new MouseEvent("pointerdown"));
        owner.update({ engine: "wasm-svg", interactive: false });
        expect(owner.engine).toBe("webgl");
        expect(owner.element.classList.contains("lg-interactive")).toBe(true);
        expect(elementStateMap.has(owner.element)).toBe(false);
        expect(getWebglPoolStats().activeCount).toBe(1);
    });

    it("leaves a usable fallback when an eviction callback fails after SVG teardown", () => {
        let fail = true;
        const peer = create({ engine: "webgl", onEngineChange(next) {
            if (next === "css" && fail) throw new Error("eviction");
        } });
        const owner = create({ engine: "wasm-svg" });
        expect(elementStateMap.has(owner.element)).toBe(true);
        expect(() => owner.update({ engine: "webgl" })).toThrow("eviction");
        expect(peer.engine).toBe("webgl");
        expect(owner.engine).toBe("css");
        expect(owner.element.style.getPropertyValue("--lg-filter")).toBeTruthy();
        expect(elementStateMap.has(owner.element)).toBe(false);
        expect(getWebglPoolStats()).toMatchObject({ activeCount: 1, standbyCount: 0 });
        fail = false;
        owner.refresh();
        expect(owner.engine).toBe("webgl");
        expect(owner.element.querySelectorAll(".lg-webgl-canvas")).toHaveLength(1);
    });

    it("finishes switching away from WebGL before surfacing a promotion callback failure", () => {
        let restoring = false;
        const peer = create({ engine: "webgl", onEngineChange(next) {
            if (restoring && next === "webgl") throw new Error("promotion");
        } });
        const owner = create({ engine: "webgl" });
        restoring = true;
        expect(() => owner.update({ engine: "css" })).toThrow("promotion");
        expect(peer.engine).toBe("webgl");
        expect(owner.engine).toBe("css");
        expect(owner.element.dataset.lgEngine).toBe("css");
        expect(owner.element.querySelector("canvas")).toBeNull();
        expect(getWebglPoolStats()).toMatchObject({ activeCount: 1, standbyCount: 0 });
    });
});
