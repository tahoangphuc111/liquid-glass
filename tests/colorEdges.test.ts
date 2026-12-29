import { describe, expect, it } from "vitest";
import {
    computeRelativeLuminance,
    computeWcagContrastRatio,
    parseCssColorToRgba,
} from "../src/color/index.js";

describe("color-mix channel conversion", () => {
    it("mixes P3 primaries before clipping, even with cached standalone colors", () => {
        const red = "color(display-p3 1 0 0)";
        const green = "color(display-p3 0 1 0)";
        const mix = `color-mix(in display-p3, ${red}, ${green})`;
        expect(parseCssColorToRgba(red)).toEqual([1, 0, 0, 1]);
        const midpoint = parseCssColorToRgba(mix)!;
        expect(midpoint[0]).toBeCloseTo(0.5, 10);
        expect(midpoint[1]).toBeCloseTo(0.5, 10);
        expect(midpoint.slice(2)).toEqual([0, 1]);
        expect(parseCssColorToRgba(green)).toEqual([0, 1, 0, 1]);
        expect(computeRelativeLuminance(mix)).toBeCloseTo(computeRelativeLuminance("rgb(50% 50% 0%)"), 10);
        expect(computeWcagContrastRatio(mix, "black")).toBeCloseTo(4.9717474, 6);
    });

    it("keeps extended channels through nested mixes until the final sRGB result", () => {
        const inner = "color-mix(in srgb-linear, color(srgb-linear 1.5 0 0), red)";
        expect(parseCssColorToRgba(inner)![0]).toBeCloseTo(1, 10);
        const outer = `color-mix(in srgb-linear, ${inner}, black)`;
        expect(parseCssColorToRgba(outer)![0]).toBeCloseTo(parseCssColorToRgba("color(srgb-linear .625 0 0)")![0], 10);
    });

    it.each(["hsl", "hwb"])("interpolates %s hue independently of alpha", (space) => {
        expect(parseCssColorToRgba(`color-mix(in ${space}, rgb(255 0 0 / 0), blue)`)).toEqual([1, 0, 1, 0.5]);
        expect(parseCssColorToRgba(`color-mix(in ${space}, transparent, blue)`)).toEqual([0, 0, 1, 0.5]);
    });

    it.each(["lch", "oklch"])("keeps a chromatic %s hue as alpha reaches zero", (space) => {
        const mix = (alpha: number) => parseCssColorToRgba(`color-mix(in ${space}, rgb(255 0 0 / ${alpha}), blue)`)!;
        const atZero = mix(0);
        const nearZero = mix(1e-10);
        for (let i = 0; i < 4; i++) expect(atZero[i]).toBeCloseTo(nearZero[i], 7);
    });

    it("retains a tiny positive first weight when the second weight rounds to one", () => {
        expect(parseCssColorToRgba("color-mix(in srgb, red 1e-15%, transparent)")).toEqual([1, 0, 0, 1e-17]);
    });
});

it.each(["lab(120 70 -50)", "lch(120 70 180)"])("bounds lightness at 100 for %s", (color) => {
    expect(parseCssColorToRgba(color)).toEqual(parseCssColorToRgba(color.replace("120", "100")));
});
