import { describe, expect, it } from "vitest";
import { computeRelativeLuminance, parseCssColorToRgba } from "../src/color/index.js";

describe("RGB numeric precision", () => {
    it("normalizes every integer channel identically to the corresponding hex byte", () => {
        for (let byte = 0; byte <= 255; byte++) {
            const hex = "#" + byte.toString(16).padStart(2, "0").repeat(3);
            const rgb = `rgb(${byte} ${byte} ${byte})`;
            expect(parseCssColorToRgba(rgb)).toEqual(parseCssColorToRgba(hex));
            expect(computeRelativeLuminance(rgb)).toBe(computeRelativeLuminance(hex));
        }
    });

    it("rounds the full decimal once, including long alpha tokens", () => {
        const expected = [1.14 / 255, 33 / 255, 0.5, 0.12345678901234568];
        expect(parseCssColorToRgba("rgba(1.14,33,127.5,.1234567890123456789)")).toEqual(expected);
        expect(parseCssColorToRgba("rgb(1.14 33 50% / .1234567890123456789)")).toEqual(expected);
        expect(parseCssColorToRgba("rgb(1.14,0,0)")).toEqual([1.14 / 255, 0, 0, 1]);
    });
});
