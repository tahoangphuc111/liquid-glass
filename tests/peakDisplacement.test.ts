import { expect, it } from "vitest";
import { evaluateSvgRawDisplacement, evaluateSvgSurfaceTerms, resolveSvgPeakDisplacement } from "../src/optics/index.js";
import { resetOpticalLutCacheForTesting } from "../src/core/optics.js";

it("keeps the displacement envelope close to an exhaustive 512-point Duffy scan", () => {
    for (const surface of ["linear", "convex_circle", "convex_squircle", "lip", "concave"] as const) {
        for (const ior of [1.01, 1.332, 1.49, 2.25, 5]) {
            const terms = Array.from({ length: 512 }, (_, i) => evaluateSvgSurfaceTerms((i / 511) ** 2, surface, ior));
            for (const bezel of [-2, 0, 1e-8, 8, 24, 72]) {
                for (const thickness of [-8, 0, 0.25, 2, 4, 8, 20, 64, 160]) {
                    let expected = 1e-4;
                    for (const { height, unitTan } of terms) {
                        expected = Math.max(expected, Math.abs((bezel * height + thickness) * unitTan));
                    }
                    const peak = resolveSvgPeakDisplacement(surface, bezel, thickness, ior);
                    expect(Math.abs(peak - expected) / expected).toBeLessThan(1e-5);
                }
            }
            const { height, unitTan } = terms[255]!;
            expect(evaluateSvgRawDisplacement((255 / 511) ** 2, surface, 12, 3, ior)).toBe((12 * height + 3) * unitTan);
        }
    }
});

it("does not reuse an unrelated peak when finite dimensions overflow the ratio", () => {
    resetOpticalLutCacheForTesting();
    const peak = (thickness: number) => resolveSvgPeakDisplacement("linear", 0.01, thickness, 1.49);
    peak(1);
    const actual = peak(1e307);
    expect(actual).toBeGreaterThan(1e306);
    expect(Number.isFinite(actual)).toBe(true);
    resetOpticalLutCacheForTesting();
    expect(peak(1e307)).toBe(actual);
});
