import { afterEach, describe, expect, it, vi } from "vitest";
import {
    computeMergedOptionPatch,
    parseElementGlassAttributes,
    resolveGlassConfig,
} from "../src/core/config.js";
import { destroyLiquidGlass, elementStateMap, initLiquidGlass } from "../src/core/engine.js";
import type { LiquidGlassOptions } from "../src/core/types.js";

describe("declarative option changes", () => {
    it("keeps pixel lengths, finite decimal values and equivalent tilt pairs across readers", () => {
        const el = document.createElement("div");
        el.dataset.lgRadius = " 12px ";
        el.dataset.lgMaxRefractionPx = "0px";
        el.dataset.lgSaturation = "1e309";
        el.dataset.lgLightTilt = ".25,-5e-1";
        const previous = parseElementGlassAttributes(el)!;
        expect(previous).toStrictEqual({
            radius: 12, maxRefractionPx: 0, lightTilt: { horizontal: 0.25, vertical: -0.5 },
        });
        el.dataset.lgLightTilt = "0.25, -0.50";
        const next = parseElementGlassAttributes({ getAttribute: name => el.getAttribute(name) })!;
        expect(computeMergedOptionPatch(previous, next)).toStrictEqual({});
    });

    it("resets malformed numeric overrides in both attribute readers", () => {
        const el = document.createElement("div");
        const reader = { getAttribute: (name: string) => el.getAttribute(name) };
        el.dataset.lgPreset = "clear";
        el.dataset.lgBlur = " 1.5e+1 ";
        el.dataset.lgChromaticAberration = "0";
        el.dataset.lgLightTilt = ".5, -0.25";
        const previous = parseElementGlassAttributes(el)!;
        expect(previous).toStrictEqual({
            preset: "clear", blur: 15, chromaticAberration: 0,
            lightTilt: { horizontal: 0.5, vertical: -0.25 },
        });
        expect(parseElementGlassAttributes(reader)).toStrictEqual(previous);

        el.dataset.lgBlur = "1e-";
        el.dataset.lgChromaticAberration = "0.2.5";
        el.dataset.lgLightTilt = "0.5,-0.25,1";
        for (const source of [el, reader]) {
            const next = parseElementGlassAttributes(source)!;
            expect(next).toStrictEqual({ preset: "clear" });
            const patch = computeMergedOptionPatch(previous, next);
            expect(patch).toStrictEqual({
                blur: undefined, chromaticAberration: undefined, lightTilt: undefined,
            });
            expect(resolveGlassConfig({ ...previous, ...patch })).toEqual(resolveGlassConfig(next));
        }
    });
});

describe("batch configuration on repeated initialization", () => {
    afterEach(() => {
        destroyLiquidGlass();
        document.body.replaceChildren();
        vi.unstubAllGlobals();
    });

    function target() {
        vi.stubGlobal("__LG_FORCE_CHROMIUM__", true);
        vi.stubGlobal("navigator", { hardwareConcurrency: 8, deviceMemory: 8 });
        const el = document.body.appendChild(document.createElement("div"));
        el.setAttribute("data-liquid-glass", "");
        return el;
    }

    it("restores the current preset after invalidating and removing overrides", () => {
        const el = target();
        el.dataset.lgPreset = "regular";
        el.dataset.lgBlur = "0";
        initLiquidGlass();
        expect(elementStateMap.get(el)?.config.blur).toBe(0);
        el.dataset.lgPreset = "clear";
        el.dataset.lgBlur = "0oops";
        initLiquidGlass();
        expect(elementStateMap.get(el)?.config.blur).toBe(0.75);
        delete el.dataset.lgBlur;
        el.dataset.lgPreset = "apple_liquid";
        initLiquidGlass();
        expect(elementStateMap.get(el)?.config.blur).toBe(12);
    });

    it("matches implicit Abbe dispersion but honors an explicit opt-out", () => {
        const el = target();
        el.dataset.lgAbbeNumber = "28";
        initLiquidGlass();
        const actual = () => elementStateMap.get(el)!.config.chromaticAberration;
        expect(actual()).toBe(resolveGlassConfig({ abbeNumber: 28 }).chromaticAberration);
        el.dataset.lgChromaticAberration = "false";
        initLiquidGlass();
        expect(actual()).toBe(false);
        delete el.dataset.lgChromaticAberration;
        initLiquidGlass([resolveGlassConfig({ chromaticAberration: false })]);
        expect(actual()).toBe(false);
        el.dataset.lgChromaticAberration = "0.3";
        initLiquidGlass();
        expect(actual()).toBe(0.3);
    });

    it("preserves a batch color matrix while changing unrelated attributes", () => {
        const el = target();
        const colorMatrix = "1 0 0 0 0 0 1 0 0 0 0 0 1 0 0 0 0 0 1 0";
        initLiquidGlass([{ ...resolveGlassConfig({}), colorMatrix }]);
        expect(elementStateMap.get(el)?.config.colorMatrix).toBe(colorMatrix);
        el.dataset.lgRadius = "12px";
        initLiquidGlass();
        expect(elementStateMap.get(el)?.config).toMatchObject({ radius: 12, colorMatrix });
    });

    it("does not reintroduce a base Abbe number when a supplied value normalizes to undefined", () => {
        const el = target();
        const base: LiquidGlassOptions = { preset: "clear", abbeNumber: 28 };
        const configs = [resolveGlassConfig(base)];
        for (const abbeNumber of [42, 0, -1, 65, undefined]) {
            if (abbeNumber === undefined) delete el.dataset.lgAbbeNumber;
            else el.dataset.lgAbbeNumber = String(abbeNumber);
            initLiquidGlass(configs);
            const direct = resolveGlassConfig(abbeNumber === undefined ? base : { ...base, abbeNumber });
            const actual = elementStateMap.get(el)!.config;
            expect(actual.abbeNumber).toBe(direct.abbeNumber);
            expect(actual.chromaticAberration).toBe(direct.chromaticAberration);
        }
    });
});
