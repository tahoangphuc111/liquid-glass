import { afterEach, describe, expect, it, vi } from "vitest";
import {
    buildGlassCssStyle, createLiquidGlass, destroyLiquidGlass, glassEffect,
    GLASS_PRESETS, initLiquidGlass, initWasmSimdModule, MAP_PRELOAD_TIMEOUT_MS,
    rebuildAllLiquidGlassFilters, resolveGlassConfig,
} from "../src/index.js";
import { resolveMaterialLens } from "../src/core/material.js";
import { elementStateMap, scheduleRebuildLiquidGlass } from "../src/core/engine.js";
import { sharedFilters } from "../src/core/filter.js";

function capsule() {
    const el = document.body.appendChild(document.createElement("div"));
    Object.defineProperties(el, { offsetWidth: { value: 312 }, offsetHeight: { value: 80 } });
    return el;
}

function svgEnv() {
    vi.useFakeTimers();
    vi.stubGlobal("__LG_FORCE_CHROMIUM__", true);
    initWasmSimdModule();
    let count = 0;
    vi.stubGlobal("URL", class extends URL {
        static createObjectURL() { return `blob:glass-${++count}`; }
        static revokeObjectURL() {}
    });
}

const settle = () => vi.advanceTimersByTimeAsync(MAP_PRELOAD_TIMEOUT_MS + 100);

describe("Regular and Clear glass", () => {
    afterEach(() => {
        destroyLiquidGlass();
        document.body.replaceChildren();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    it.each([["apple_liquid", "regular"], ["apple_clear", "clear"]] as const)(
        "accepts %s without duplicating %s in preset menus", (legacy, current) => {
            expect(GLASS_PRESETS[legacy]).toBe(GLASS_PRESETS[current]);
            expect(Object.keys(GLASS_PRESETS)).not.toContain(legacy);
            expect(resolveGlassConfig({ preset: legacy })).toEqual(resolveGlassConfig({ preset: current }));
        },
    );

    it("updates only the affected rays and keeps the filter until illumination is toggled", async () => {
        svgEnv();
        const el = capsule();
        const g = createLiquidGlass(el, { preset: "clear", engine: "wasm-svg" });
        await settle();
        const record = () => sharedFilters.get(elementStateMap.get(el)!.sharedKey!)!;
        const original = record();
        const graph = original.node!;
        const rays = Array.from(graph.querySelectorAll("feDisplacementMap"));
        const writes = rays.map(ray => vi.spyOn(ray, "setAttribute"));
        const reflection = graph.querySelector('[result="reflection"]')!;
        const initialGain = Number(reflection.getAttribute("k1"));
        g.update({ highlight: 0.475 });
        expect(record()).toBe(original);
        expect(Number(reflection.getAttribute("k1"))).toBeCloseTo(initialGain / 2);
        expect(writes.every(spy => !spy.mock.calls.length)).toBe(true);
        g.update({ chromaticAberration: 0.5 });
        expect(writes.map(spy => spy.mock.calls.length)).toEqual([1, 0, 1, 0]);
        expect(rays.map(ray => Number(ray.getAttribute("scale")))).toEqual([99, 104, 109, 104]);
        g.update({ thickness: 24 });
        expect(record().node).toBe(graph);
        expect(rays.map(ray => Number(ray.getAttribute("scale")))).toEqual([49.5, 52, 54.5, 52]);
        g.update({ highlight: 0 });
        await settle();
        expect(record().node).not.toBe(graph);
        expect(record().node!.querySelector('[result="illumination"]')).toBeNull();
        expect(record().archetype).toBe(original.archetype);
        g.update({ highlight: 0.7 });
        await settle();
        expect(record().node!.querySelector('[result="reflection"]')).not.toBeNull();
        expect(record().node!.querySelectorAll("feDisplacementMap")).toHaveLength(4);
        g.destroy();
    });

    it("reuses measured dimensions only until the next resize", async () => {
        svgEnv();
        vi.stubGlobal("ResizeObserver", class {
            observe() {}
            unobserve() {}
            disconnect() {}
        });
        const el = document.body.appendChild(document.createElement("div"));
        let width = 312;
        const readWidth = vi.fn(() => width);
        Object.defineProperties(el, { offsetWidth: { get: readWidth }, offsetHeight: { value: 80 } });
        const g = createLiquidGlass(el, { preset: "clear", engine: "wasm-svg", coalesce: false });
        await settle();
        readWidth.mockClear();
        g.update({ highlight: 0.8, chromaticAberration: 0.42 });
        expect(readWidth).not.toHaveBeenCalled();
        width = 256;
        scheduleRebuildLiquidGlass([{
            target: el, borderBoxSize: [{ inlineSize: width, blockSize: 80 }],
        } as unknown as ResizeObserverEntry]);
        g.update({ scaleRatio: 1.4 });
        expect(readWidth).toHaveBeenCalled();
        await settle();
        expect(elementStateMap.get(el)?.lastW).toBe(width);
        g.destroy();
    });

    it("isolates a shared reflection and reuses it when both gains match again", async () => {
        svgEnv();
        const a = capsule(), b = capsule();
        const options = { preset: "regular", engine: "wasm-svg" } as const;
        const first = createLiquidGlass(a, options);
        const second = createLiquidGlass(b, options);
        await settle();
        const record = (el: HTMLElement) => sharedFilters.get(elementStateMap.get(el)!.sharedKey!)!;
        const shared = record(b);
        const gain = () => shared.node!.querySelector('[result="reflection"]')!.getAttribute("k1");
        const originalGain = gain();
        expect(record(a)).toBe(shared);
        first.update({ highlight: 0.9 });
        await settle();
        expect(record(a)).not.toBe(shared);
        expect(record(a).archetype).toBe(shared.archetype);
        expect(record(b)).toBe(shared);
        expect(gain()).toBe(originalGain);
        first.update({ highlight: undefined });
        await settle();
        expect(record(a)).toBe(shared);
        expect(shared.refCount).toBe(2);
        first.destroy();
        second.destroy();
    });

    it("scales the two materials and limits even the outer spectral ray", () => {
        const regular = resolveGlassConfig({ preset: "regular" });
        const clear = resolveGlassConfig({ preset: "clear" });
        expect(resolveMaterialLens(regular, 80, 40, 0)).toEqual({ depth: 20, travel: 40, dispersion: 2.5 });
        expect(resolveMaterialLens(clear, 80, 40, 0)).toEqual({ depth: 20, travel: 52, dispersion: 3.5 });
        expect(resolveMaterialLens(regular, 40, 20, 0)).toEqual({ depth: 10, travel: 20, dispersion: 2.5 });
        expect(resolveMaterialLens(clear, 80, 40, 2).dispersion).toBe(3.5);
        const bounded = resolveMaterialLens({ ...clear, maxRefractionPx: 17 }, 80, 40, 0);
        expect(bounded.travel + bounded.dispersion / 2).toBeCloseTo(17);
        expect(resolveMaterialLens({ ...clear, scaleRatio: 0 }, 80, 40, 0).dispersion).toBe(0);
    });

    it.each(["regular", "clear"] as const)("keeps the RGB split on %s through pressure and explicit resets", async preset => {
        svgEnv();
        const el = capsule();
        const glass = glassEffect(el, { preset, engine: "wasm-svg", pill: true });
        const split = preset === "regular" ? 2.5 : 3.5;
        const scales = () => {
            const filter = sharedFilters.get(elementStateMap.get(el)!.sharedKey!)!.node!;
            const rays = filter.querySelectorAll('feDisplacementMap:not([result="haze"])');
            return new Set(Array.from(rays, ray => Number(ray.getAttribute("scale"))));
        };
        for (const tier of [0, 1, 2]) {
            expect(resolveMaterialLens(resolveGlassConfig({ preset }), 80, 40, tier).dispersion).toBe(split);
        }
        await settle();
        expect(scales().size).toBe(3);
        for (const value of [false, 0]) {
            glass.update({ chromaticAberration: value });
            await settle();
            expect(scales().size).toBe(1);
            glass.update({ chromaticAberration: undefined });
            await settle();
            expect(scales().size).toBe(3);
        }
        glass.destroy();
    });

    it("keeps custom optics compatible and supplies the theme-specific static fallback", () => {
        expect(resolveGlassConfig().variant).toBeUndefined();
        expect(resolveGlassConfig({ preset: "clear", cornerStyle: "squircle" }).variant).toBeUndefined();
        expect(resolveGlassConfig({ preset: "regular", hollow: true }).variant).toBeUndefined();
        expect(resolveGlassConfig({ preset: "regular", refractionDirection: "vertical" }).variant).toBeUndefined();
        const dark = buildGlassCssStyle({ preset: "regular", theme: "dark" });
        const light = buildGlassCssStyle({ preset: "regular", theme: "light" });
        expect(dark.backdropFilter).toContain("blur(12px)");
        expect(dark.backdropFilter).not.toBe(light.backdropFilter);
        expect(dark.backgroundImage).toContain("var(--lg-rim-top-color,");
        expect(dark.backgroundImage).toContain("var(--lg-rim-bottom-color,");
        expect(dark.boxShadow).toContain("0 -.5px");
        expect(buildGlassCssStyle({ preset: "clear" }).backdropFilter).toContain("blur(0.75px)");
    });

    it("keeps each custom rim independent while reusing the active optics", async () => {
        svgEnv();
        const el = capsule();
        el.style.setProperty("--lg-rim-top-color", "#daf");
        const g = glassEffect(el, { engine: "wasm-svg", css: { "--lg-rim-bottom-color": "#fac" } });
        await settle();
        const key = elementStateMap.get(el)!.sharedKey!;
        expect(el.style.getPropertyValue("--lg-rim-top-color")).toBe("#daf");
        expect(el.style.getPropertyValue("--lg-rim-bottom-color")).toBe("#fac");
        g.update({ css: { "--lg-rim-top-color": "#fff" } });
        expect(el.style.getPropertyValue("--lg-rim-bottom-color")).toBe("");
        expect(el.style.getPropertyValue("--lg-rim-top-color")).toBe("#fff");
        expect(elementStateMap.get(el)?.sharedKey).toBe(key);
        g.destroy();
        expect(el.style.getPropertyValue("--lg-rim-top-color")).toBe("#daf");
        expect(el.style.getPropertyValue("--lg-rim-bottom-color")).toBe("");
    });

    it("keeps author CSS, restores it across preset switches, and does not follow the pointer", () => {
        const el = capsule();
        el.style.setProperty("--lg-filter", "blur(4px)", "important");
        const priority = el.style.getPropertyPriority("--lg-filter");
        el.style.setProperty("--lg-radius", "22px");
        const instance = glassEffect(el, { engine: "css", interactive: true, lightTilt: "pointer" });
        expect(el.dataset.lgVariant).toBe("regular");
        expect(el.style.getPropertyValue("--_lg-filter")).toContain("blur(12px)");
        const angle = el.style.getPropertyValue("--lg-light-angle");
        window.dispatchEvent(new MouseEvent("pointermove", { clientX: 35, clientY: 100 }));
        expect(el.style.getPropertyValue("--lg-light-angle")).toBe(angle);
        instance.update({ preset: "frosted" });
        expect(el.dataset.lgVariant).toBeUndefined();
        expect(el.style.getPropertyValue("--_lg-filter")).toBe("");
        instance.update({ preset: "clear", theme: "dark" });
        expect(el.dataset.lgTheme).toBe("dark");
        expect(el.style.getPropertyValue("--lg-filter")).toBe("blur(4px)");
        expect(el.style.getPropertyPriority("--lg-filter")).toBe(priority);
        expect(el.style.getPropertyValue("--_lg-filter")).toContain("blur(0.75px)");
        instance.destroy();
        expect(el.style.getPropertyValue("--lg-radius")).toBe("22px");
        expect(el.dataset.lgVariant).toBeUndefined();
        expect(el.style.cssText).not.toContain("--_lg-");
    });

    it("keeps P3 coordinates independent and updates all rays including the blurred one", async () => {
        svgEnv();
        const el = capsule();
        const g = createLiquidGlass(el, { preset: "clear", engine: "wasm-svg", pill: true });
        await settle();
        expect(g.engine).toBe("wasm-svg");
        const graph = () => sharedFilters.get(elementStateMap.get(el)!.sharedKey!)!.node!;
        const original = graph();
        const maps = [...original.querySelectorAll("feImage")];
        expect(maps.map(m => m.getAttribute("result"))).toEqual(["xMap", "yMap", "illumination"]);
        expect(new Set(maps.map(m => m.getAttribute("href"))).size).toBe(1);
        const rays = () => [...graph().querySelectorAll("feDisplacementMap")];
        expect(original.querySelector('[result="rimHue"]')?.getAttribute("in")).toBe("diffuse");
        expect(original.querySelector('[result="reflection"]')?.getAttribute("in2")).toBe("illumination");
        expect(original.querySelectorAll('[result="detail"]')).toHaveLength(1);
        expect(original.querySelector('[result="detail"]')?.getAttribute("in")).toBe("displaced");
        expect(rays().length).toBe(4);
        for (const ray of rays()) {
            expect(ray.getAttribute("xChannelSelector")).toBe("A");
            expect(ray.getAttribute("yChannelSelector")).toBe("G");
        }
        const scales = () => rays().map(ray => Number(ray.getAttribute("scale")));
        expect(scales()).toEqual([100.5, 104, 107.5, 104]);
        g.update({ scaleRatio: 1.175 });
        expect(graph()).toBe(original);
        expect(scales()).toEqual([50.25, 52, 53.75, 52]);
        g.update({ chromaticAberration: 0 });
        await settle();
        expect(scales()).toEqual([52, 52]);
        expect(graph().querySelector('[result="detail"]')?.getAttribute("in")).toBe("SourceGraphic");
        g.destroy();
        expect(elementStateMap.has(el)).toBe(false);
    });

    it("shares a map while isolating themes and edits to a shared filter", async () => {
        svgEnv();
        const opts = { preset: "regular", engine: "wasm-svg", theme: "light" } as const;
        const a = capsule(), b = capsule();
        const first = createLiquidGlass(a, opts);
        const second = createLiquidGlass(b, opts);
        await settle();
        const filter = (el: HTMLElement) => sharedFilters.get(elementStateMap.get(el)!.sharedKey!)!;
        const original = filter(a);
        expect(filter(b)).toBe(original);
        first.update({ scaleRatio: 1 });
        await settle();
        expect(filter(a)).not.toBe(original);
        expect(filter(b)).toBe(original);
        first.update({ theme: "dark", scaleRatio: 2.35 });
        await settle();
        expect(filter(a).archetype).toBe(original.archetype);
        expect(filter(a).node!.querySelector('[result="curve"]')).not.toBeNull();
        expect(filter(b).node!.querySelector('[result="curve"]')).toBeNull();
        first.destroy();
        second.destroy();
        expect(original.refCount).toBe(0);
    });

    it("honours declarative presets on selector targets and cleans up owned state", async () => {
        svgEnv();
        const el = capsule();
        el.setAttribute("data-liquid-glass", "");
        el.dataset.lgPreset = "clear";
        el.dataset.lgTheme = "dark";
        el.dataset.lgCapsule = "original";
        el.style.setProperty("--lg-radius", "23px");
        initLiquidGlass();
        await settle();
        expect(el.dataset.lgVariant).toBe("clear");
        expect(el.style.getPropertyValue("--_lg-filter")).toContain("url(");
        el.dataset.lgPreset = "regular";
        rebuildAllLiquidGlassFilters();
        await settle();
        expect(elementStateMap.get(el)?.config.dark).toBe(true);
        expect(el.dataset.lgVariant).toBe("regular");
        el.removeAttribute("data-liquid-glass");
        rebuildAllLiquidGlassFilters();
        await settle();
        expect(elementStateMap.has(el)).toBe(false);
        expect(el.dataset.lgCapsule).toBe("original");
        expect(el.style.getPropertyValue("--lg-radius")).toBe("23px");
        destroyLiquidGlass();
        expect(el.dataset.lgTheme).toBe("dark");
        expect(el.dataset.lgVariant).toBeUndefined();
        expect(el.classList.contains("lg-surface")).toBe(false);
        expect(el.style.getPropertyValue("--_lg-filter")).toBe("");
    });

    it("returns to CSS when the browser rejects a shared displacement image", async () => {
        svgEnv();
        vi.stubGlobal("Image", class {
            decode() { return Promise.reject(new Error("map refused")); }
            removeAttribute() {}
        });
        const a = capsule(), b = capsule();
        const first = createLiquidGlass(a, { preset: "clear", engine: "wasm-svg" });
        const second = createLiquidGlass(b, { preset: "regular", engine: "wasm-svg" });
        second.update({ preset: "clear", theme: "dark" });
        await settle();
        for (const el of [a, b]) {
            expect(el.style.getPropertyValue("--_lg-filter")).toContain("blur(0.75px)");
            expect(el.hasAttribute("data-lg-refracting")).toBe(false);
            expect(elementStateMap.get(el)?.sharedKey).toBeNull();
        }
        first.destroy();
        second.destroy();
    });

    it("does not compute reflected colour with highlight disabled", async () => {
        svgEnv();
        const el = capsule();
        const g = createLiquidGlass(el, { preset: "clear", engine: "wasm-svg", highlight: 0 });
        await settle();
        const graph = sharedFilters.get(elementStateMap.get(el)!.sharedKey!)!.node!;
        expect(graph.querySelector('[result="reflection"]')).toBeNull();
        expect(graph.querySelector('[result="illumination"]')).toBeNull();
        expect(el.hasAttribute("data-lg-refracting")).toBe(true);
        g.update({ engine: "css" });
        expect(el.hasAttribute("data-lg-refracting")).toBe(false);
        g.destroy();
    });
});
