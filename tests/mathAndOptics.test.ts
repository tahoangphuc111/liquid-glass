import { afterEach, describe, expect, it, vi } from "vitest";
import {
    GLASS_PRESETS,
    SCHOTT_BK7_SELLMEIER,
    SCHOTT_SF11_SELLMEIER,
    buildDuffyOpticalLut,
    buildOpticalLut,
    computeRelativeLuminance,
    computeWcagContrastRatio,
    evaluateBeerLambertTransmittance,
    evaluateBrewsterAngle,
    evaluateCauchyIndex,
    evaluateChromaticDispersion,
    evaluateCriticalAngle,
    evaluateDerjaguinEffectiveRadius,
    evaluateFresnelReflectance,
    evaluateOpticalProfile,
    evaluateRayleighDissipationRate,
    evaluateSellmeierIndex,
    evaluateSpectralRefraction,
    evaluateThinFilmInterference,
    evaluateYoungLaplacePressure,
    parseCssColorToRgb,
    parseCssColorToRgba,
    predictMomentumOffset,
    resolveChromaticAberration,
    resolveGlassConfig,
    resolveSurfaceId,
    solveRefractionRay,
} from "../src/index.js";
import {
    BEZEL_TAPER_START,
    OPTICAL_LUT_SIZE,
    WEBGL_OPTICAL_LUT_HEIGHT_SCALE,
    WEBGL_OPTICAL_LUT_UNIT_TAN_SCALE,
    buildSeparableGaussianKernel,
    buildWebglOpticalLut,
    evaluateBezelTaperMask,
    evaluateSvgSurfaceTerms,
    resetOpticalLutCacheForTesting,
    resolveGlassMedium,
    resolveSvgPeakDisplacement,
} from "../src/core/optics.js";
import { parseCssColorToRgbaReadonly } from "../src/core/cssColor.js";
import {
    buildSpringPropagator,
    createInteractiveSpring,
    evaluateSpringEnergy,
    getCachedSpringPropagator,
    stepSpring,
    stepSpringInPlace,
} from "../src/core/spring.js";
import { canAllocateOpticalTransfer, OpticalTransferCache, resolveTransferLayout } from "../src/core/opticalTransfer.js";
import type { GlassFrameParams } from "../src/core/webglRenderer.js";
import { getOpticalLutPeak, resolveRefractionBezel } from "../src/core/refractionBounds.js";
import * as telemetry from "../src/core/telemetry.js";

function decodeSignedLutWord(lut: Uint8Array, byteOffset: number): number {
    const encoded = (lut[byteOffset]! << 8) | lut[byteOffset + 1]!;
    return (encoded - 32767) / 32767;
}

describe("Optical physics, exact spring propagators, and CSS Color 4/5", () => {
    afterEach(() => {
        resetOpticalLutCacheForTesting();
        vi.restoreAllMocks();
    });

    it("matches per-pixel tint and absorption with precomputed medium coefficients", () => {
        for (const [tint, opacity, thickness] of [
            [[1, 1, 1], 0.12, 60],
            [[0.1, 0.1, 0.1], 0.24, 40],
            [[0.2, 0.55, 0.9], 0.48, 82],
            [[0, 0.8, 1], 1, 200],
            [[0.1, 0.5, 0.2], 0, 0],
        ] as const) {
            const [red, green, blue] = tint;
            const coefficients = resolveGlassMedium(red, green, blue, opacity, thickness);
            const a = Math.min(opacity, 0.85);
            const path = 0.75 + Math.min(thickness, 160) * 0.014;
            const weight = Math.min((Math.max(...tint) - Math.min(...tint)) * 1.1, 0.85);
            for (const [channel, tintValue] of tint.entries()) {
                for (const scene of [0, 0.13, 0.53, 1]) {
                    const frosted = scene * (1 - a) + tintValue * a;
                    const absorbed = scene * Math.exp(-a * path * (1 - tintValue));
                    const expected = frosted * (1 - weight) + absorbed * weight;
                    expect(scene * coefficients[channel]! + tintValue * coefficients[3]).toBeCloseTo(expected, 14);
                }
            }
        }
    });

    it("satisfies exact Fresnel equations, Brewster/TIR angles, 3D Snell refraction, and Fraunhofer Cauchy-Abbe identities", () => {
        const normalCrown = evaluateFresnelReflectance(1.0, 1.5);
        expect(normalCrown.reflectanceS).toBeCloseTo(0.04, 12);
        expect(normalCrown.reflectanceP).toBeCloseTo(0.04, 12);
        expect(normalCrown.reflectance).toBeCloseTo(0.04, 12);
        expect(normalCrown.transmittance).toBeCloseTo(0.96, 12);
        expect(normalCrown.totalInternalReflection).toBe(false);

        const brewster = evaluateBrewsterAngle(1.52);
        expect(brewster).toBeCloseTo(Math.atan(1.52), 12);
        const atBrewster = evaluateFresnelReflectance(Math.cos(brewster), 1.52);
        expect(atBrewster.reflectanceP).toBeLessThan(1e-12);
        expect(atBrewster.reflectanceS).toBeGreaterThan(0.1);
        expect(atBrewster.reflectance + atBrewster.transmittance).toBeCloseTo(1, 12);

        const critical = evaluateCriticalAngle(1.5);
        expect(critical).toBeCloseTo(Math.asin(1 / 1.5), 12);
        const beyondTir = evaluateFresnelReflectance(Math.cos(critical + 0.05), 1.5, true);
        expect(beyondTir.totalInternalReflection).toBe(true);
        expect(beyondTir.reflectance).toBe(1);
        expect(beyondTir.transmittance).toBe(0);

        const sin45 = Math.SQRT1_2;
        const refractedRay = solveRefractionRay([sin45, 0, -sin45], [0, 0, 1], 1.0, 1.5);
        expect(refractedRay.totalInternalReflection).toBe(false);
        expect(refractedRay.refracted).not.toBeNull();
        expect(refractedRay.refracted![0]).toBeCloseTo(sin45 / 1.5, 10);
        expect(Math.hypot(...refractedRay.refracted!)).toBeCloseTo(1, 10);
        expect(refractedRay.reflected[0]).toBeCloseTo(sin45, 10);
        expect(refractedRay.reflected[2]).toBeCloseTo(sin45, 10);
        expect(refractedRay.reflectance + refractedRay.transmittance).toBeCloseTo(1, 12);

        const grazing = solveRefractionRay([1, 0, 0], [0, 0, 1], 1.52, 1.52);
        expect(grazing.refracted).toEqual([1, 0, 0]);
        expect(grazing.reflectance).toBe(0);
        expect(grazing.transmittance).toBe(1);
        expect(grazing.totalInternalReflection).toBe(false);

        const tirRay = solveRefractionRay([0.9, 0, -Math.sqrt(1 - 0.81)], [0, 0, 1], 1.5, 1.0);
        expect(tirRay.totalInternalReflection).toBe(true);
        expect(tirRay.refracted).toBeNull();
        expect(tirRay.reflectance).toBe(1);
        expect(tirRay.transmittance).toBe(0);

        for (const [nD, abbe] of [
            [1.5168, 64.17],
            [1.62, 36.37],
            [2.417, 55.3],
        ] as const) {
            expect(evaluateCauchyIndex(587.5618, nD, abbe)).toBeCloseTo(nD, 10);
            const nF = evaluateCauchyIndex(486.1327, nD, abbe);
            const nC = evaluateCauchyIndex(656.2725, nD, abbe);
            expect((nD - 1) / (nF - nC)).toBeCloseTo(abbe, 8);
            expect(nC).toBeLessThan(nD);
            expect(nD).toBeLessThan(nF);
        }

        const spectral = evaluateSpectralRefraction(0.2, "convex_squircle", 1.62, 36);
        expect(spectral.redDisplacement).toBeLessThan(spectral.greenDisplacement);
        expect(spectral.greenDisplacement).toBeLessThan(spectral.blueDisplacement);

        const crown = evaluateChromaticDispersion(0.25, "convex_squircle", 1.52, 58.5);
        const flint = evaluateChromaticDispersion(0.25, "convex_squircle", 1.75, 28);
        expect(flint.lateralSpread).toBeGreaterThan(crown.lateralSpread);
        expect(flint.blueShift - flint.displacement).toBeCloseTo(0.64 * flint.lateralSpread, 5);
        expect(flint.displacement - flint.redShift).toBeCloseTo(0.36 * flint.lateralSpread, 5);

        const defaultChroma = resolveChromaticAberration(true);
        expect(defaultChroma).toBeGreaterThan(0.05);
        expect(defaultChroma).toBeLessThan(0.15);
        expect(resolveChromaticAberration(true, 28)).toBeGreaterThan(defaultChroma);
        expect(resolveChromaticAberration(false, 28)).toBe(0);

        expect(resolveSurfaceId("concave")).toBe(4);
        const cfg = resolveGlassConfig({ surface: "concave", cornerStyle: "squircle" });
        expect(cfg.id).toContain("concave");
        expect(cfg.id).toContain("_sq");
        const [concaveXy, concaveDisp] = evaluateOpticalProfile(0.25, "concave", 1.8);
        expect(concaveXy).toBeLessThan(0);
        expect(concaveDisp).toBeLessThan(0);
        expect(evaluateOpticalProfile(0.1, "lip", 1.8)[1]).toBeGreaterThan(0);
        expect(evaluateOpticalProfile(0.88, "lip", 1.8)[1]).toBeLessThan(0);

        const concaveLut = buildOpticalLut("concave", 1.8);
        expect(decodeSignedLutWord(concaveLut, 256 * 4)).toBeLessThan(0);
        expect(decodeSignedLutWord(concaveLut, 256 * 4 + 2)).toBeLessThan(0);
        expect(decodeSignedLutWord(concaveLut, 1023 * 4 + 2)).toBeCloseTo(0, 4);
        const linearLut = buildOpticalLut("linear", 1.52);
        const [linearXy, linearDisp] = evaluateOpticalProfile(256 / 1023, "linear", 1.52);
        expect(decodeSignedLutWord(linearLut, 256 * 4)).toBeCloseTo(linearXy, 3);
        expect(decodeSignedLutWord(linearLut, 256 * 4 + 2)).toBeCloseTo(linearDisp, 3);
        expect(buildOpticalLut("linear", 1.52)).toBe(linearLut);
        const rounded = buildOpticalLut("linear", 1.5204);
        resetOpticalLutCacheForTesting();
        expect(buildOpticalLut("linear", 1.5196)).toEqual(rounded);
        expect(buildOpticalLut(GLASS_PRESETS.water.surface!, GLASS_PRESETS.water.ior!).length).toBe(1024 * 4);
    });

    it("satisfies Cayley-Hamilton semigroup, Liouville determinant, Lyapunov decay, overdamped/critical continuity, and sl(2,R) stretch", () => {
        const regimes = [
            { stiffness: 520, gamma: 10 },
            { stiffness: 400, gamma: 20 },
            { stiffness: 400.0001, gamma: 20 },
            { stiffness: 399.9999, gamma: 20 },
            { stiffness: 120, gamma: 22 },
        ];

        for (const params of regimes) {
            const t1 = 0.037;
            const t2 = 0.083;
            const p1 = buildSpringPropagator(t1, params);
            const p2 = buildSpringPropagator(t2, params);
            const pSum = buildSpringPropagator(t1 + t2, params);

            expect(p2.c00 * p1.c00 + p2.c01 * p1.c10).toBeCloseTo(pSum.c00, 11);
            expect(p2.c00 * p1.c01 + p2.c01 * p1.c11).toBeCloseTo(pSum.c01, 11);
            expect(p2.c10 * p1.c00 + p2.c11 * p1.c10).toBeCloseTo(pSum.c10, 11);
            expect(p2.c10 * p1.c01 + p2.c11 * p1.c11).toBeCloseTo(pSum.c11, 11);
            expect(pSum.c00 * pSum.c11 - pSum.c01 * pSum.c10).toBeCloseTo(
                Math.exp(-2 * params.gamma * (t1 + t2)),
                11,
            );

            let x = 1.5;
            let v = -12.0;
            let prevEnergy = evaluateSpringEnergy(x, v, params.stiffness);
            for (let step = 0; step < 30; step++) {
                const next = stepSpring(x, v, 0, 0.016, params);
                x = next.value;
                v = next.velocity;
                const nextEnergy = evaluateSpringEnergy(x, v, params.stiffness);
                expect(nextEnergy).toBeLessThanOrEqual(prevEnergy + 1e-12);
                prevEnergy = nextEnergy;
            }
        }

        const r1 = -20 + Math.sqrt(300);
        const r2 = -20 - Math.sqrt(300);
        const t = 0.05;
        const expectedOver = (r2 * Math.exp(r1 * t) - r1 * Math.exp(r2 * t)) / (r2 - r1);
        expect(stepSpring(1, 0, 0, t, { stiffness: 100, gamma: 20, settleDisplacement: 1e-6, settleVelocity: 1e-6 }).value).toBeCloseTo(expectedOver, 6);

        const slightlyUnder = stepSpring(1, 0, 0, 0.016, { stiffness: 400.00001, gamma: 20 });
        const exactCritical = stepSpring(1, 0, 0, 0.016, { stiffness: 400, gamma: 20 });
        const slightlyOver = stepSpring(1, 0, 0, 0.016, { stiffness: 399.99999, gamma: 20 });
        expect(Math.abs(slightlyUnder.value - exactCritical.value)).toBeLessThan(1e-7);
        expect(Math.abs(slightlyOver.value - exactCritical.value)).toBeLessThan(1e-7);

        const passiveProp = buildSpringPropagator(0.5, { stiffness: -100, gamma: -5 });
        expect(passiveProp.c00).toBe(1);
        expect(passiveProp.c11).toBe(1);
        expect(predictMomentumOffset(120, 500, 5)).toBeCloseTo(220, 10);

        const rafQueue: FrameRequestCallback[] = [];
        vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation((cb) => {
            rafQueue.push(cb);
            return rafQueue.length;
        });
        let lastFrame: { stretchMatrix: readonly [number, number, number, number] } | null = null;
        let restCalls = 0;
        const spring = createInteractiveSpring(
            (frame) => {
                lastFrame = frame;
            },
            () => {
                restCalls++;
            },
        );
        spring.setDrag(8, -6, false);
        for (let tick = 1; tick <= 6; tick++) rafQueue.shift()?.(tick * 16);
        const [m11, m12, m21, m22] = lastFrame!.stretchMatrix;
        expect(m11 * m22 - m12 * m21).toBeCloseTo(1, 10);
        expect(restCalls).toBe(0);
        spring.destroy();

        const freeRafQueue: FrameRequestCallback[] = [];
        vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation((cb) => {
            freeRafQueue.push(cb);
            return freeRafQueue.length;
        });
        let freeRestCalls = 0;
        let lastFreeX = 0;
        const freeSpring = createInteractiveSpring(
            (frame) => {
                lastFreeX = frame.dragX;
            },
            () => {
                freeRestCalls++;
            },
        );
        freeSpring.setFreeDragMode?.(true);
        freeSpring.press();
        freeSpring.setDrag(18, -10, false);
        freeSpring.release(false);
        for (let tick = 1; tick <= 120 && freeRafQueue.length > 0; tick++) {
            freeRafQueue.shift()?.(tick * 16);
        }
        expect(lastFreeX).toBeCloseTo(18, 1);
        expect(freeRestCalls).toBe(1);
        freeSpring.destroy();

        const highIor = 2.4;
        const rimDepth = 0.01;
        const eps = 1e-4;
        const abbe = 58.5;
        const deltaN = (highIor - 1) / abbe;
        const dispPlus = evaluateOpticalProfile(rimDepth, "convex_circle", highIor + eps)[1];
        const dispMinus = evaluateOpticalProfile(rimDepth, "convex_circle", highIor - eps)[1];
        const numericSpread = ((dispPlus - dispMinus) / (2 * eps)) * deltaN;
        const dispersion = evaluateChromaticDispersion(rimDepth, "convex_circle", highIor, abbe);
        expect(dispersion.lateralSpread).toBeCloseTo(Math.min(0.25, Math.max(-0.25, numericSpread)), 4);
    });

    it("parses CSS Color 4/5 spaces, angles, strict hex, nested color-mix(), powerless hue, and WCAG contrast", () => {
        expect(parseCssColorToRgb("transparent")).toEqual([1, 1, 1]);
        expect(parseCssColorToRgba("transparent")).toEqual([0, 0, 0, 0]);
        expect(parseCssColorToRgba("#0f08")).toEqual([0, 1, 0, 0x88 / 255]);
        expect(parseCssColorToRgba("#1g2h3i")).toBeNull();
        expect(parseCssColorToRgba("#12z")).toBeNull();
        expect(parseCssColorToRgb("crimson")[0]).toBeCloseTo(220 / 255, 3);
        expect(parseCssColorToRgba("tomato")).not.toBeNull();

        const grad100 = parseCssColorToRgba("hsl(100grad 100% 50%)");
        const deg90 = parseCssColorToRgba("hsl(90deg 100% 50%)");
        expect(grad100![0]).toBeCloseTo(deg90![0], 5);
        expect(grad100![1]).toBeCloseTo(deg90![1], 5);

        const hwbGreen = parseCssColorToRgba("hwb(120deg 0% 0%)")!;
        expect(hwbGreen[1]).toBeCloseTo(1, 3);
        const hwbGray = parseCssColorToRgba("hwb(0 60% 60%)")!;
        expect(hwbGray[0]).toBeCloseTo(0.5, 3);

        expect(parseCssColorToRgb("oklab(0.62796 0.22486 0.12585)")[0]).toBeCloseTo(1, 2);
        expect(parseCssColorToRgb("oklch(86.64% 0.2948 142.5deg)")[1]).toBeGreaterThan(0.9);
        expect(parseCssColorToRgb("lab(53.23 80.11 67.22)")[0]).toBeGreaterThan(0.9);
        expect(parseCssColorToRgb("color(display-p3 0 0.8 0.2)")[1]).toBeGreaterThan(0.75);
        expect(parseCssColorToRgba("color(rec2020 0 1 0)")![1]).toBeGreaterThan(0.8);
        expect(parseCssColorToRgba("color(a98-rgb 0 1 0)")![1]).toBeCloseTo(1, 3);
        const proPhotoMid = parseCssColorToRgba("color(prophoto-rgb 0.5 0.5 0.5)")!;
        expect(proPhotoMid[0]).toBeCloseTo(0.5723, 3);
        expect(proPhotoMid[1]).toBeCloseTo(proPhotoMid[0], 4);
        expect(proPhotoMid[2]).toBeCloseTo(proPhotoMid[0], 4);
        expect(parseCssColorToRgba("rgba(12, 34, 56, .25)")).toEqual([12 / 255, 34 / 255, 56 / 255, 0.25]);
        expect(parseCssColorToRgba("#11223380")).toEqual([0x11 / 255, 0x22 / 255, 0x33 / 255, 0x80 / 255]);

        const deepMix = parseCssColorToRgba("color-mix(in srgb, color-mix(in srgb, red 50%, blue), white)")!;
        expect(deepMix[0]).toBeCloseTo(0.75, 3);
        expect(deepMix[1]).toBeCloseTo(0.5, 3);
        expect(deepMix[2]).toBeCloseTo(0.75, 3);

        expect(parseCssColorToRgba("color-mix(\n  in display-p3,\n  #ff0000 50%,\n  #0000ff 50%\n)")![0]).toBeGreaterThan(0.4);
        expect(parseCssColorToRgba("color-mix(in lab, #ffffff, #000000)")![0]).toBeGreaterThan(0.4);
        expect(parseCssColorToRgba("color-mix(in lch, #ff0000, #00ff00)")).not.toBeNull();
        expect(parseCssColorToRgba("color-mix(in hwb, #ff0000, #0000ff)")).not.toBeNull();
        expect(parseCssColorToRgba("color-mix(in xyz-d65, #ffffff, #000000)")).not.toBeNull();
        expect(parseCssColorToRgba("color-mix(in xyz-d50, #ffffff, #000000)")).not.toBeNull();

        const mixTransparentGreen = parseCssColorToRgba("color-mix(in oklch, transparent 50%, #00ff00 50%)")!;
        expect(mixTransparentGreen[1]).toBeGreaterThan(0.9);
        expect(mixTransparentGreen[3]).toBeCloseTo(0.5, 4);

        const mixLongerSame = parseCssColorToRgba("color-mix(in hsl longer hue, hsl(0deg 100% 50%), hsl(0deg 100% 50%))")!;
        expect(mixLongerSame[0]).toBeLessThan(0.05);
        expect(mixLongerSame[1]).toBeGreaterThan(0.95);
        expect(mixLongerSame[2]).toBeGreaterThan(0.95);

        expect(computeRelativeLuminance("#ffffff")).toBeCloseTo(1, 5);
        expect(computeRelativeLuminance("#000000")).toBeCloseTo(0, 5);
        expect(computeWcagContrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 5);

        const hotColor = "rgb(17, 134, 211)";
        expect(parseCssColorToRgba(hotColor)).toEqual([17 / 255, 134 / 255, 211 / 255, 1]);
        for (let i = 0; i < 280; i++) {
            parseCssColorToRgba(`rgb(${i % 256}, ${(i * 3) % 256}, ${(i * 7) % 256})`);
            if (i % 100 === 0) parseCssColorToRgba(hotColor);
        }
        expect(parseCssColorToRgba(hotColor)).toEqual([17 / 255, 134 / 255, 211 / 255, 1]);
    });

    it("satisfies extreme overdamped stability, Rayleigh dissipation, Airy thin-film theorems, and Young-Laplace capillary law", () => {
        const extremeOverdamped = { stiffness: 1, gamma: 1e5, settleDisplacement: 0, settleVelocity: 0 };
        const p1 = buildSpringPropagator(10, extremeOverdamped);
        const p2 = buildSpringPropagator(20, extremeOverdamped);
        const pSum = buildSpringPropagator(30, extremeOverdamped);
        const exactLambda = Math.sqrt(1e10 - 1);
        const exactSlowRate = -1 / (1e5 + exactLambda);
        const exactC00 = ((1e5 + exactLambda) / (2 * exactLambda)) * Math.exp(exactSlowRate * 10);
        expect(p1.c00).toBeCloseTo(exactC00, 14);
        expect(p1.c00).toBeLessThan(1);
        expect(p2.c00 * p1.c00 + p2.c01 * p1.c10).toBeCloseTo(pSum.c00, 14);
        expect(p1.c11).toBeLessThan(0);

        const springParams = { stiffness: 380, gamma: 6.75 };
        const x0 = 0.8;
        const v0 = -4.2;
        const epsDt = 1e-6;
        const stepFwd = stepSpring(x0, v0, 0, epsDt, springParams);
        const dEdtNumeric =
            (evaluateSpringEnergy(stepFwd.value, stepFwd.velocity, springParams.stiffness) -
                evaluateSpringEnergy(x0, v0, springParams.stiffness)) /
            epsDt;
        const rayleighRate = evaluateRayleighDissipationRate(
            0.5 * (v0 + stepFwd.velocity),
            springParams.gamma,
        );
        expect(rayleighRate).toBeLessThan(0);
        expect(dEdtNumeric).toBeCloseTo(rayleighRate, 4);

        const nSubstrate = 1.52;
        const nArFilm = Math.sqrt(1.0 * nSubstrate);
        const quarterWaveGreenNm = 546.074 / (4 * nArFilm);
        const arSample = evaluateThinFilmInterference(quarterWaveGreenNm, 1.0, nArFilm, nSubstrate, 1.0);
        expect(arSample.greenReflectance).toBeLessThan(1e-12);
        expect(arSample.redReflectance + arSample.transmittanceRgb[0]).toBeCloseTo(1, 12);
        expect(arSample.greenReflectance + arSample.transmittanceRgb[1]).toBeCloseTo(1, 12);
        expect(arSample.blueReflectance + arSample.transmittanceRgb[2]).toBeCloseTo(1, 12);

        const halfWaveGreenNm = 546.074 / (2 * 1.38);
        const absentee = evaluateThinFilmInterference(halfWaveGreenNm, 1.0, 1.38, nSubstrate, 1.0);
        const bareFresnel = evaluateFresnelReflectance(1.0, nSubstrate);
        expect(absentee.greenReflectance).toBeCloseTo(bareFresnel.reflectance, 12);

        expect(evaluateDerjaguinEffectiveRadius(12, 12)).toBeCloseTo(12, 12);
        expect(evaluateDerjaguinEffectiveRadius(12, 24)).toBeCloseTo(16, 12);
        expect(evaluateYoungLaplacePressure(0.01, 0.01, 0.0728)).toBeCloseTo(2 * 0.0728 / 0.01, 10);
        expect(evaluateYoungLaplacePressure(0.01, Infinity, 0.0728)).toBeCloseTo(0.0728 / 0.01, 10);
        expect(evaluateYoungLaplacePressure(0.02, -0.02, 0.0728)).toBeCloseTo(0, 12);

        const bk7Nd = evaluateSellmeierIndex(587.5618, SCHOTT_BK7_SELLMEIER);
        const bk7Nf = evaluateSellmeierIndex(486.1327, SCHOTT_BK7_SELLMEIER);
        const bk7Nc = evaluateSellmeierIndex(656.2725, SCHOTT_BK7_SELLMEIER);
        expect(bk7Nd).toBeCloseTo(1.5168, 4);
        expect((bk7Nd - 1) / (bk7Nf - bk7Nc)).toBeCloseTo(64.17, 1);

        const sf11Nd = evaluateSellmeierIndex(587.5618, SCHOTT_SF11_SELLMEIER);
        const sf11Nf = evaluateSellmeierIndex(486.1327, SCHOTT_SF11_SELLMEIER);
        const sf11Nc = evaluateSellmeierIndex(656.2725, SCHOTT_SF11_SELLMEIER);
        expect(sf11Nd).toBeCloseTo(1.7847, 4);
        expect((sf11Nd - 1) / (sf11Nf - sf11Nc)).toBeCloseTo(25.68, 2);

        const sigma: readonly [number, number, number] = [0.2, 0.05, 0.01];
        const tNormal = evaluateBeerLambertTransmittance(sigma, 2.0, 1.0, 1.52);
        const tOblique = evaluateBeerLambertTransmittance(sigma, 2.0, 0.5, 1.52);
        expect(tNormal[0]).toBeCloseTo(Math.exp(-0.4), 12);
        expect(tOblique[0]).toBeLessThan(tNormal[0]);
        const tHalf = evaluateBeerLambertTransmittance(sigma, 1.0, 0.5, 1.52);
        expect(tHalf[0] * tHalf[0]).toBeCloseTo(tOblique[0], 12);
        expect(tHalf[1] * tHalf[1]).toBeCloseTo(tOblique[1], 12);
        expect(tHalf[2] * tHalf[2]).toBeCloseTo(tOblique[2], 12);
    });

    it("parses extended CSS Color 4 named colors and maintains true LRU promotion", () => {
        const chartreuse = parseCssColorToRgba("#123456");
        expect(chartreuse).not.toBeNull();
        expect(parseCssColorToRgba("chartreuse")).toEqual([127 / 255, 1, 0, 1]);
        expect(parseCssColorToRgba("papayawhip")).toEqual([1, 239 / 255, 213 / 255, 1]);
        expect(parseCssColorToRgba("saddlebrown")).toEqual([139 / 255, 69 / 255, 19 / 255, 1]);
        expect(parseCssColorToRgba("mediumaquamarine")).toEqual([102 / 255, 205 / 255, 170 / 255, 1]);

        const hotRef = parseCssColorToRgbaReadonly("rgb(12, 34, 56)");
        for (let idx = 0; idx < 240; idx++) {
            parseCssColorToRgbaReadonly(`rgb(${idx}, ${(idx * 3) & 255}, 11)`);
        }
        expect(parseCssColorToRgbaReadonly("rgb(12, 34, 56)")).toBe(hotRef);
        for (let idx = 0; idx < 30; idx++) {
            parseCssColorToRgbaReadonly(`rgb(10, 20, ${idx})`);
        }
        expect(parseCssColorToRgbaReadonly("rgb(12, 34, 56)")).toBe(hotRef);
    });

    it.each([buildOpticalLut, buildDuffyOpticalLut, buildWebglOpticalLut])(
        "separates LUT sizes and surfaces even when packed numeric keys collide ($name)",
        (build) => {
            const small = build("lip", 1.521, 16);
            const large = build("lip", 1.52, 16384 + 16);
            expect(large.length).toBe(1025 * small.length);
            expect(build("lip", 1.521, 16)).toBe(small);
            const concave = build("concave", 1e15, 16);
            const linear = build("linear", 1e15, 16);
            expect(decodeSignedLutWord(concave, 0)).toBeLessThan(0);
            expect(decodeSignedLutWord(linear, 0)).toBeGreaterThan(0);
            expect(build("linear", 1.5, 65537).length).toBe(65537 * small.length / 16);
        },
    );

    it("uses the WebGL LUT's rounded IOR for peak travel regardless of cache history", () => {
        const peak = (ior: number) => resolveSvgPeakDisplacement("convex_circle", 24, 5, ior);
        let reference = 0;
        for (let i = 0; i < 512; i++) {
            const x = Math.min(0.999, Math.max(0.001, (i / 511) ** 2));
            const angle = Math.asin(1 - x);
            const bend = angle - Math.asin(Math.sin(angle) / 1.52);
            reference = Math.max(reference, (24 * Math.cos(angle) + 5) * Math.tan(bend) * evaluateBezelTaperMask(x));
        }
        for (const first of [1.5196, 1.5204, (2 ** 32 + 1520) / 1000]) {
            resetOpticalLutCacheForTesting();
            peak(first);
            expect(peak(1.52)).toBeCloseTo(reference, 5);
        }
    });

    it("preserves the slow mode when damping squared overflows and free drag when it underflows", () => {
        const p = buildSpringPropagator(2, { stiffness: 1e200, gamma: 1e200 });
        // The slow rate approaches -1/2 and the fast mode is negligible.
        expect(p.c00).toBeCloseTo(Math.exp(-1), 14);
        expect(p.c01 * 1e200).toBeCloseTo(Math.exp(-1) / 2, 14);
        expect(p.c10).toBeCloseTo(-Math.exp(-1) / 2, 14);
        expect(p.c11 * 1e200).toBeCloseTo(-Math.exp(-1) / 4, 14);
        for (const gamma of [1e-200, 1e308]) {
            const free = buildSpringPropagator(1 / gamma, { stiffness: 0, gamma });
            expect(free.c00).toBe(1);
            expect(free.c01 * gamma).toBeCloseTo((1 - Math.exp(-2)) / 2, 14);
            expect(free.c11).toBeCloseTo(Math.exp(-2), 14);
        }
    });

    it("keeps exact spring times distinct and preserves state at zero elapsed time", () => {
        const params = { stiffness: 1e24, gamma: 0 };
        getCachedSpringPropagator(0.016, params);
        const dt = 0.016 + 5e-13;
        expect(getCachedSpringPropagator(dt, params).c00).toBeCloseTo(Math.cos(1e12 * dt), 12);
        expect(stepSpring(1, 0, 1e18, 0, params).value).toBe(1);
        expect(stepSpring(1e-6, 0, 0, 0, params).value).toBe(1e-6);
        const state = new Float64Array([Infinity, 0]);
        stepSpringInPlace(state, 0, Infinity, buildSpringPropagator(0.016, params));
        expect(state[0]).toBe(0);
    });

    it("rejects fractional transfer dimensions and unearned replacement credit", () => {
        expect(canAllocateOpticalTransfer(64, 0.25, 4096)).toBe(false);
        expect(canAllocateOpticalTransfer(1024, 1024, 4096, 2 ** 30, 64)).toBe(false);
    });

    it("rebuilds transfer geometry only when the optical texture or its sampling size changes", () => {
        const drawArrays = vi.fn();
        const gl = new Proxy({
            drawArrays,
            getExtension: (name: string) => name === "EXT_color_buffer_float" ? {} : null,
            getParameter: () => 4096,
            FRAMEBUFFER_COMPLETE: 1,
            checkFramebufferStatus: () => 1,
        }, { get: (target, key) => Reflect.get(target, key) ?? (() => ({})) }) as unknown as WebGLRenderingContext;
        const cache = OpticalTransferCache.create(gl, "", "")!;
        const frame: GlassFrameParams = {
            width: 100, height: 80, radius: 18, bezel: 10, thickness: 12, scaleRatio: 1,
            ior: 1.52, blur: 0, surface: "linear", tintColor: [1, 1, 1], tintOpacity: 0, highlight: 1,
        };
        const layout = resolveTransferLayout(frame, 100, 80, 14);
        const render = (texture: WebGLTexture, size: number) =>
            cache.render(frame, 10, 1, 0, 0, layout, 1, texture, size, false, 0, 0, 1, 0, null);
        try {
            const texture = {};
            render(texture, 256);
            render(texture, 256);
            expect(drawArrays).toHaveBeenCalledTimes(3);
            render(texture, 512);
            expect(drawArrays).toHaveBeenCalledTimes(5);
            render({}, 512);
            expect(drawArrays).toHaveBeenCalledTimes(7);
        } finally {
            cache.dispose();
        }
    });

    it("improves outer-rim optical LUT interpolation accuracy via Duffy quadratic regularization", () => {
        const uniformLut = buildOpticalLut("convex_circle", 1.85, 256);
        const duffyLut = buildDuffyOpticalLut("convex_circle", 1.85, 256);
        expect(duffyLut.length).toBe(256 * 4);
        expect(buildDuffyOpticalLut("convex_circle", 1.85, 256)).toBe(duffyLut);

        const sampleLinear = (lut: Uint8Array, u: number) => {
            const fIdx = Math.min(254.9999, Math.max(0, u * 255));
            const i0 = Math.floor(fIdx);
            const frac = fIdx - i0;
            const n0 = decodeSignedLutWord(lut, i0 * 4);
            const n1 = decodeSignedLutWord(lut, (i0 + 1) * 4);
            const d0 = decodeSignedLutWord(lut, i0 * 4 + 2);
            const d1 = decodeSignedLutWord(lut, (i0 + 1) * 4 + 2);
            return [n0 + (n1 - n0) * frac, d0 + (d1 - d0) * frac] as const;
        };

        const testDepth = 0.002;
        const [exactXy, exactDisp] = evaluateOpticalProfile(testDepth, "convex_circle", 1.85);
        const [uniformXy, uniformDisp] = sampleLinear(uniformLut, testDepth);
        const [duffyXy, duffyDisp] = sampleLinear(duffyLut, Math.sqrt(testDepth));

        const uniformErr = Math.hypot(uniformXy - exactXy, uniformDisp - exactDisp);
        const duffyErr = Math.hypot(duffyXy - exactXy, duffyDisp - exactDisp);
        expect(duffyErr).toBeLessThan(0.0005);
        expect(duffyErr).toBeLessThan(uniformErr * 0.1);
    });

    it("solves maximum-entropy separable Gaussian kernels with exact second-moment variance across all sigma scales", () => {
        for (const sigma of [0.15, 0.35, 0.5, 0.75, 0.85, 1.0, 1.4, 1.65, 2.0, 2.55, 2.8, 3.2]) {
            const kernel = buildSeparableGaussianKernel(sigma);
            const pairs = [
                [kernel.offset1, kernel.weight1, 1],
                [kernel.offset2, kernel.weight2, 3],
                [kernel.offset3, kernel.weight3, 5],
                [kernel.offset4, kernel.weight4, 7],
            ] as const;
            let weightSum = kernel.centerWeight;
            let discreteVariance = 0;
            for (const [offset, weight, innerTap] of pairs) {
                if (weight <= 0) continue;
                weightSum += 2 * weight;
                const outerFrac = Math.min(1, Math.max(0, offset - innerTap));
                const outerTap = innerTap + 1;
                discreteVariance +=
                    2 * weight * ((1 - outerFrac) * innerTap * innerTap + outerFrac * outerTap * outerTap);
            }
            expect(weightSum).toBeCloseTo(1, 10);
            const targetVariance = sigma * sigma;
            expect(Math.abs(discreteVariance - targetVariance) / targetVariance).toBeLessThan(1e-6);
        }
    });

    it("packs 2-row Duffy WebGL optical LUTs matching analytical surface optics and 512-point peak parity", () => {
        const surfaces = ["convex_squircle", "convex_circle", "linear", "lip", "concave"] as const;
        for (const surface of surfaces) {
            const lut = buildWebglOpticalLut(surface, 1.85, OPTICAL_LUT_SIZE);
            expect(lut.length).toBe(OPTICAL_LUT_SIZE * 8);
            expect(buildWebglOpticalLut(surface, 1.85, OPTICAL_LUT_SIZE)).toBe(lut);

            const row1Offset = OPTICAL_LUT_SIZE * 4;
            for (const depth of [0.004, 0.05, 0.25, 0.65, 0.92]) {
                const fIdx = Math.sqrt(depth) * (OPTICAL_LUT_SIZE - 1);
                const i0 = Math.min(Math.floor(fIdx), OPTICAL_LUT_SIZE - 2);
                const frac = fIdx - i0;
                const lerpWord = (baseByte: number) => {
                    const v0 = decodeSignedLutWord(lut, baseByte);
                    const v1 = decodeSignedLutWord(lut, baseByte + 4);
                    return v0 + (v1 - v0) * frac;
                };
                const xyMag = lerpWord(i0 * 4);
                const unitTan = lerpWord(i0 * 4 + 2) * WEBGL_OPTICAL_LUT_UNIT_TAN_SCALE;
                const height = lerpWord(row1Offset + i0 * 4) * WEBGL_OPTICAL_LUT_HEIGHT_SCALE;
                const [exactXy] = evaluateOpticalProfile(depth, surface, 1.85);
                const exactTerms = evaluateSvgSurfaceTerms(depth, surface, 1.85);
                expect(Math.abs(xyMag - exactXy)).toBeLessThan(2e-4);
                expect(Math.abs(unitTan - exactTerms.unitTan)).toBeLessThan(2e-3);
                expect(Math.abs(height - exactTerms.height)).toBeLessThan(1e-3);
            }

            const peak = resolveSvgPeakDisplacement(surface, 24, 4, 2.15);
            let exact512Peak = 0;
            for (let step = 0; step < 512; step += 1) {
                const duffyS = step / 511;
                const terms = evaluateSvgSurfaceTerms(duffyS * duffyS, surface, 2.15);
                const disp = Math.abs((24 * terms.height + 4) * terms.unitTan);
                if (disp > exact512Peak) exact512Peak = disp;
            }
            expect(Math.abs(peak - exact512Peak) / exact512Peak).toBeLessThan(1e-5);
        }
    });

    it("caches scale-invariant peak envelopes accurately across varying bezel and edgeBlur scales", () => {
        const combinations = [
            ["convex_squircle", 8, 0],
            ["convex_squircle", 28, 3],
            ["convex_squircle", 16, 8],
            ["lip", 20, 5],
            ["concave", 14, 2],
        ] as const;
        for (const [surface, bezel, edgeBlur] of combinations) {
            const first = resolveSvgPeakDisplacement(surface, bezel, edgeBlur, 1.65);
            const second = resolveSvgPeakDisplacement(surface, bezel, edgeBlur, 1.65);
            expect(second).toBe(first);

            let refPeak = 0;
            for (let step = 0; step < 512; step += 1) {
                const duffyS = step / 511;
                const terms = evaluateSvgSurfaceTerms(duffyS * duffyS, surface, 1.65);
                const disp = Math.abs((bezel * terms.height + edgeBlur) * terms.unitTan);
                if (disp > refPeak) refPeak = disp;
            }
            expect(Math.abs(first - refPeak) / refPeak).toBeLessThan(1e-5);
        }
    });

    it("handles zero dt identity, huge-dt underdamped decay without NaN, reentrant spring callbacks, and burst-start telemetry", () => {
        const underdampedParams = { stiffness: 320, gamma: 10 };
        const zeroProp = buildSpringPropagator(0, underdampedParams);
        expect(zeroProp.c00).toBe(1);
        expect(zeroProp.c01).toBe(0);
        expect(zeroProp.c10).toBe(0);
        expect(zeroProp.c11).toBe(1);
        expect(getCachedSpringPropagator(0, underdampedParams)).toEqual(zeroProp);

        const hugeDtProp = buildSpringPropagator(1e200, underdampedParams);
        expect(hugeDtProp.c00).toBe(0);
        expect(hugeDtProp.c01).toBe(0);
        expect(hugeDtProp.c10).toBe(0);
        expect(hugeDtProp.c11).toBe(0);
        expect(Number.isFinite(hugeDtProp.c00)).toBe(true);

        const rafQueue: FrameRequestCallback[] = [];
        const rafSpy = vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation((cb) => {
            rafQueue.push(cb);
            return rafQueue.length;
        });
        vi.spyOn(globalThis, "cancelAnimationFrame").mockImplementation(() => {});

        let secondFrames = 0;
        const secondSpring = createInteractiveSpring(
            () => {
                secondFrames++;
            },
            () => {},
        );
        let firstFrames = 0;
        let restartCount = 0;
        const firstSpring = createInteractiveSpring(
            () => {
                firstFrames++;
                if (firstFrames === 1) {
                    secondSpring.press();
                }
            },
            () => {
                if (restartCount === 0) {
                    restartCount++;
                    firstSpring.press();
                }
            },
        );

        try {
            firstSpring.press();
            expect(rafSpy).toHaveBeenCalledTimes(1);

            rafQueue.shift()?.(16);
            expect(firstFrames).toBe(1);
            expect(secondFrames).toBe(0);
            expect(rafQueue).toHaveLength(1);

            rafQueue.shift()?.(32);
            expect(secondFrames).toBe(1);
            secondSpring.destroy();

            firstSpring.release(false);
            let now = 48;
            for (let step = 0; step < 240 && restartCount === 0 && rafQueue.length > 0; step++) {
                now += 16;
                rafQueue.shift()?.(now);
            }
            expect(restartCount).toBe(1);
            expect(rafQueue.length).toBeGreaterThan(0);
            const framesAtRestart = firstFrames;
            now += 16;
            rafQueue.shift()?.(now);
            expect(firstFrames).toBeGreaterThan(framesAtRestart);
        } finally {
            firstSpring.destroy();
            secondSpring.destroy();
        }

        telemetry.resetTelemetryForTesting();
        const burstQueue: FrameRequestCallback[] = [];
        vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation((cb) => {
            burstQueue.push(cb);
            return burstQueue.length;
        });
        const burstSpring = createInteractiveSpring(() => {}, () => {});
        try {
            let nowMs = 1000;
            for (let burstIndex = 0; burstIndex < 5; burstIndex++) {
                nowMs += 5000;
                burstSpring.press();
                burstSpring.release(false);
                for (let tick = 0; tick < 240 && burstQueue.length > 0; tick++) {
                    burstQueue.shift()?.(nowMs);
                    nowMs += 16;
                }
                expect(burstQueue).toHaveLength(0);
            }
            expect(telemetry.qualityTier).toBe(0);
        } finally {
            burstSpring.destroy();
            telemetry.resetTelemetryForTesting();
        }
    });

    it("strictly validates CSS color tokens, case-insensitive none, scientific notation, parens, and color-mix bounds", () => {
        expect(parseCssColorToRgba("rgb(NONE 255 0 / NONE)")).toEqual([0, 1, 0, 0]);
        expect(parseCssColorToRgba("hsl(1.2e2deg 1e2% 5e1%)")![1]).toBeCloseTo(1, 4);
        expect(parseCssColorToRgba("color-mix(in srgb, red 2.5e1%, blue 7.5e1%)")![0]).toBeCloseTo(0.25, 4);
        expect(parseCssColorToRgba("color-mix(in srgb, 2.5e1% red, 7.5e1% blue)")![0]).toBeCloseTo(0.25, 4);

        expect(parseCssColorToRgba("rgb(foo, 0, 0)")).toBeNull();
        expect(parseCssColorToRgba("rgb(255, 0, 0, bar)")).toBeNull();
        expect(parseCssColorToRgba("rgb(255 0 0 / nope)")).toBeNull();
        expect(parseCssColorToRgba("hsl(nope 100% 50%)")).toBeNull();
        expect(parseCssColorToRgba("rgb(255, 0, 0))")).toBeNull();
        expect(parseCssColorToRgba("rgb(255, 0, 0) + rgb(0, 0, 0)")).toBeNull();
        expect(parseCssColorToRgba("color-mix(in srgb, red), blue)")).toBeNull();
        expect(parseCssColorToRgba("color-mix(in srgb, red 120%, blue)")).toBeNull();
        expect(parseCssColorToRgba("color-mix(in srgb, red -10%, blue)")).toBeNull();
    });

    it("guards non-finite inputs in medium/bezel/surface optics and trailing bytes in getOpticalLutPeak", () => {
        const nanMedium = resolveGlassMedium(Number.NaN, 0.5, Number.POSITIVE_INFINITY, Number.NaN, Number.NaN);
        expect(nanMedium.every((component) => Number.isFinite(component))).toBe(true);
        const validAlphaNanColor = resolveGlassMedium(Number.NaN, 0.2, 0.8, 0.5, Number.NaN);
        expect(validAlphaNanColor.every((component) => Number.isFinite(component))).toBe(true);

        expect(resolveRefractionBezel(Number.NaN, 14)).toBe(1);
        expect(resolveRefractionBezel(100, Number.NaN)).toBe(1);

        const clampedNeg = evaluateOpticalProfile(-1.5, "convex_squircle", 1.5);
        const clampedOver = evaluateOpticalProfile(2.5, "convex_squircle", 1.5);
        const clampedNan = evaluateOpticalProfile(Number.NaN, "convex_squircle", 1.5);
        expect(Number.isFinite(clampedNeg[0]) && Number.isFinite(clampedNeg[1])).toBe(true);
        expect(Number.isFinite(clampedOver[0]) && Number.isFinite(clampedOver[1])).toBe(true);
        expect(Number.isFinite(clampedNan[0]) && Number.isFinite(clampedNan[1])).toBe(true);

        const neutralLut = new Uint8Array([127, 255, 127, 255, 0]);
        expect(getOpticalLutPeak(neutralLut)).toBe(0);
    });

    it("provides a C2-continuous quintic bezel taper mask with zero endpoint slopes", () => {
        expect(evaluateBezelTaperMask(0)).toBe(1);
        expect(evaluateBezelTaperMask(BEZEL_TAPER_START)).toBe(1);
        expect(evaluateBezelTaperMask(1)).toBe(0);

        const midpoint = (BEZEL_TAPER_START + 1) * 0.5;
        expect(evaluateBezelTaperMask(midpoint)).toBeCloseTo(0.5, 6);

        let previous = 1;
        for (let step = 1; step <= 20; step += 1) {
            const depth = BEZEL_TAPER_START + ((1 - BEZEL_TAPER_START) * step) / 20;
            const current = evaluateBezelTaperMask(depth);
            expect(current).toBeLessThanOrEqual(previous);
            previous = current;
        }
        const eps = 1e-4;
        const startSlope = (evaluateBezelTaperMask(BEZEL_TAPER_START + eps) - 1) / eps;
        const endSlope = (0 - evaluateBezelTaperMask(1 - eps)) / eps;
        expect(Math.abs(startSlope)).toBeLessThan(1e-4);
        expect(Math.abs(endSlope)).toBeLessThan(1e-4);
    });
});
