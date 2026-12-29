import { describe, expect, it } from "vitest";
import {
    computeRelativeLuminance,
    computeWcagContrastRatio,
    parseCssColorToRgb,
    parseCssColorToRgba,
    srgbChannelToLinear,
} from "../src/color/index.js";

describe("public CSS color parser", () => {
    it.each([
        "in unknown", "in srgb longer hue", "in hsl sideways hue",
        "in hwb shorter", "in oklch increasing hue extra",
    ])("rejects invalid color-mix methods (%s), including nested and cached failures", (method) => {
        const mix = `color-mix(${method}, red, blue)`;
        expect(parseCssColorToRgba(mix)).toBeNull();
        expect(parseCssColorToRgba(mix)).toBeNull();
        expect(parseCssColorToRgba(`color-mix(in srgb, white, ${mix})`)).toBeNull();
    });

    it.each(["hsl", "hwb"])("takes the increasing full turn for equal %s hues on the longer arc", (space) => {
        expect(parseCssColorToRgba(`color-mix(IN ${space} LONGER HUE, red 75%, red)`)).toEqual([0.5, 1, 0, 1]);
    });

    it("retains positive alpha below one millionth when unpremultiplying", () => {
        expect(parseCssColorToRgba("color-mix(in srgb, rgb(255 0 0 / 1e-6), transparent)"))
            .toEqual([1, 0, 0, 5e-7]);
        expect(parseCssColorToRgba("color-mix(in hsl, rgb(255 0 0 / 1e-6), rgb(0 0 255 / 1e-6))"))
            .toEqual([1, 0, 1, 1e-6]);
        expect(parseCssColorToRgba("color-mix(in srgb, transparent, transparent)")).toEqual([0, 0, 0, 0]);
    });

    it.each([
        "rgb(1., 0, 0)", "rgb(1. 0 0)", "hsl(1.deg 50% 50%)",
        "color-mix(in srgb, red 25.%, blue)", "color-mix(in srgb, 25.% red, blue)",
        "rgb(0, 50%, 0)", "rgba(none, 0, 0, 1)", "hsl(120, 100, 50)",
        "hwb(240, 0%, 0%)", "oklab(0.5, 0, 0)", "lab(50, 0, 0)",
    ])("rejects malformed or mixed legacy syntax in %s", (color) => {
        expect(parseCssColorToRgba(color)).toBeNull();
    });

    it("allows modern mixed channel units, none, signed decimals and exponents", () => {
        expect(parseCssColorToRgba("rgb(none +5e1% 255 / .5)")).toEqual([0, 0.5, 1, 0.5]);
        expect(parseCssColorToRgba("hsla(120, 100%, 50%, 20%)")).toEqual([0, 1, 0, 0.2]);
    });

    it("handles long numeric tokens consistently in both RGB syntaxes", () => {
        const digits = "9".repeat(320);
        expect(parseCssColorToRgba(`rgba(255,0,0,.${digits})`)).toEqual([1, 0, 0, 1]);
        expect(parseCssColorToRgba(`rgb(${digits},0,0)`)).toBeNull();
        expect(parseCssColorToRgba(`rgb(${digits} 0 0)`)).toBeNull();
        expect(parseCssColorToRgba(`rgb(${digits}x 0 0)`)).toBeNull();
    });

    it("isolates cached colors from caller mutations and repeated mixes", () => {
        const css = "rgb(17, 34, 51)";
        parseCssColorToRgba(css)![3] = 0;
        parseCssColorToRgb(css)[0] = 1;
        expect(parseCssColorToRgba(`color-mix(in srgb, ${css}, transparent)`))
            .toEqual([17 / 255, 34 / 255, 51 / 255, 0.5]);
    });
});

describe("WCAG calculations", () => {
    it("bounds each tuple channel before conversion, including extreme values", () => {
        expect(computeRelativeLuminance([2, -1, 0])).toBe(computeRelativeLuminance("red"));
        const extreme = [Number.MAX_VALUE, 0, 0] as const;
        expect(computeWcagContrastRatio(extreme, extreme)).toBe(1);
        expect(computeWcagContrastRatio([255, 255, 255], "black")).toBe(21);
        expect(computeRelativeLuminance([NaN, Infinity, -Infinity])).toBe(0);
    });

    it("matches the transfer curve for every byte and preserves fractional precision", () => {
        for (let byte = 0; byte <= 255; byte++) {
            for (const red of [byte / 255, byte / 255 + 0.00001]) {
                if (red <= 1) expect(computeRelativeLuminance([red, 0, 0])).toBe(0.2126 * srgbChannelToLinear(red));
            }
        }
    });
});
