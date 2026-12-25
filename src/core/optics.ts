import {
    CHROMATIC_BLUE_SHIFT_RATIO,
    CHROMATIC_RED_SHIFT_RATIO,
    DEFAULT_ABBE_NUMBER,
    MAX_ABBE_NUMBER,
    MIN_ABBE_NUMBER,
} from "./config.js";
import type { GlassSurface } from "./types.js";

export const OPTICAL_LUT_SIZE = 1024;
export const WEBGL_OPTICAL_LUT_UNIT_TAN_SCALE = 4;
export const WEBGL_OPTICAL_LUT_HEIGHT_SCALE = 2;

export type GlassMediumCoefficients = readonly [number, number, number, number];

export function resolveGlassMedium(
    red: number,
    green: number,
    blue: number,
    opacity: number,
    thickness: number,
): GlassMediumCoefficients {
    const safeRed = Number.isFinite(red) ? Math.min(1, Math.max(0, red)) : 1;
    const safeGreen = Number.isFinite(green) ? Math.min(1, Math.max(0, green)) : 1;
    const safeBlue = Number.isFinite(blue) ? Math.min(1, Math.max(0, blue)) : 1;
    const safeOpacity = Number.isFinite(opacity) ? opacity : 0;
    const safeThickness = Number.isFinite(thickness) ? thickness : 0;
    const alpha = Math.min(0.85, Math.max(0, safeOpacity));
    if (alpha === 0) return [1, 1, 1, 0];
    const chroma = Math.max(safeRed, safeGreen, safeBlue) - Math.min(safeRed, safeGreen, safeBlue);
    const absorptionWeight = Math.min(0.85, chroma * 1.1);
    const frostedGain = (1 - alpha) * (1 - absorptionWeight);
    const tintWeight = alpha * (1 - absorptionWeight);
    if (absorptionWeight === 0) return [frostedGain, frostedGain, frostedGain, tintWeight];

    const opticalDepth = -alpha * (0.75 + Math.min(160, Math.max(0, safeThickness)) * 0.014);
    return [
        frostedGain + absorptionWeight * Math.exp(opticalDepth * (1 - safeRed)),
        frostedGain + absorptionWeight * Math.exp(opticalDepth * (1 - safeGreen)),
        frostedGain + absorptionWeight * Math.exp(opticalDepth * (1 - safeBlue)),
        tintWeight,
    ];
}

interface SurfaceGeometryBasis {
    readonly height: Float32Array;
    readonly sinI: Float32Array;
    readonly cosI: Float32Array;
    readonly taperMask: Float32Array;
    readonly meniscusTilt: Float32Array;
    readonly normalHi: Uint8Array;
    readonly normalLo: Uint8Array;
}

function surfaceToIndex(surface: GlassSurface): number {
    if (surface === "convex_squircle") return 0;
    if (surface === "convex_circle") return 1;
    if (surface === "linear") return 2;
    if (surface === "lip") return 3;
    return 4;
}

const opticalLutCache = new Map<number, Uint8Array>();
const webglOpticalLutCache = new Map<number, Uint8Array>();
const surfaceBasisCache = new Map<number, SurfaceGeometryBasis>();
let lastLutSurface: GlassSurface | "" = "";
let lastLutIorRounded = -1;
let lastLutSize = 0;
let lastLutData: Uint8Array | null = null;
let lastDuffyLutSurface: GlassSurface | "" = "";
let lastDuffyLutIorRounded = -1;
let lastDuffyLutSize = 0;
let lastDuffyLutData: Uint8Array | null = null;
let lastWebglLutSurface: GlassSurface | "" = "";
let lastWebglLutIorRounded = -1;
let lastWebglLutSize = 0;
let lastWebglLutData: Uint8Array | null = null;

export const BEZEL_TAPER_START = 0.72;

export function evaluateBezelTaperMask(depth: number): number {
    const fade = Math.min(1, Math.max(0, (depth - BEZEL_TAPER_START) / (1 - BEZEL_TAPER_START)));
    return 1 - fade * fade * fade * (fade * (6 * fade - 15) + 10);
}

function evaluateSurfaceGeometrySample(
    depth: number,
    surface: GlassSurface,
): { height: number; sinI: number; cosI: number; taperMask: number; tilt: number; xy: number } {
    const clampedDepth = Number.isFinite(depth) ? Math.min(1, Math.max(0, depth)) : 0;
    const x = Math.min(0.999, Math.max(0.001, clampedDepth));
    const u = 1 - x;
    const u2 = u * u;
    const oneMinusU2 = Math.max(1e-6, x * (2 - x));
    let height: number;
    let slope: number;
    if (surface === "convex_circle") {
        height = Math.sqrt(oneMinusU2);
        slope = u / height;
    } else if (surface === "linear") {
        height = x;
        slope = 1;
    } else if (surface === "lip") {
        height = Math.max(0, x * (1.2 + x * (1.8 - 2 * x)));
        slope = 1.2 + x * (3.6 - 6 * x);
    } else if (surface === "concave") {
        const convexHeight = Math.sqrt(oneMinusU2);
        height = Math.max(0, 1 - convexHeight);
        slope = -(u / convexHeight);
    } else {
        const oneMinusU4 = Math.max(1e-6, oneMinusU2 * (1 + u2));
        const circleHeight = Math.sqrt(oneMinusU2);
        const squircleRoot = Math.sqrt(oneMinusU4);
        const squircleHeight = Math.sqrt(squircleRoot);
        height = 0.30 * circleHeight + 0.70 * squircleHeight;
        slope = u * (0.30 / circleHeight + (0.70 * u2) / (squircleRoot * squircleHeight));
    }
    const taperMask = evaluateBezelTaperMask(clampedDepth);
    const denom = 1 + clampedDepth * (0.725 + 0.21 * clampedDepth);
    const tilt = taperMask / (denom * denom);

    const invNorm = 1 / Math.sqrt(1 + slope * slope);
    const sinI = slope * invNorm;
    const cosI = invNorm;
    const xy = Math.min(0.98, Math.max(-0.98, tilt * sinI));
    return { height, sinI, cosI, taperMask, tilt, xy };
}

function evaluateSurfaceSample(
    depth: number,
    surface: GlassSurface,
): { sinI: number; cosI: number; tilt: number; xy: number } {
    return evaluateSurfaceGeometrySample(depth, surface);
}

function encodeSignedUnit16(value: number): number {
    const clamped = Math.min(1, Math.max(-1, value));
    return Math.min(65534, Math.max(0, Math.round(32767 + clamped * 32767)));
}

const FRAUNHOFER_C_NM = 656.2725;
const FRAUNHOFER_D_NM = 587.5618;
const FRAUNHOFER_E_NM = 546.074;
const FRAUNHOFER_F_NM = 486.1327;
const SRGB_BLUE_NM = 460.0;
const INV_LAMBDA_C_SQ = 1 / (FRAUNHOFER_C_NM * FRAUNHOFER_C_NM);
const INV_LAMBDA_D_SQ = 1 / (FRAUNHOFER_D_NM * FRAUNHOFER_D_NM);
const INV_LAMBDA_F_SQ = 1 / (FRAUNHOFER_F_NM * FRAUNHOFER_F_NM);
const CAUCHY_INV_DELTA = 1 / (INV_LAMBDA_F_SQ - INV_LAMBDA_C_SQ);

export interface ThinFilmInterferenceSample {
    readonly redReflectance: number;
    readonly greenReflectance: number;
    readonly blueReflectance: number;
    readonly opticalPathDifferenceNm: number;
    readonly transmittanceRgb: readonly [number, number, number];
}

function evalAiryPolarizedReflectance(r01: number, r12: number, cosPhase: number): number {
    const r01Sq = r01 * r01;
    const r12Sq = r12 * r12;
    const cross = 2 * r01 * r12 * cosPhase;
    const denom = 1 + r01Sq * r12Sq + cross;
    if (denom <= 1e-12) return 1;
    return Math.min(1, Math.max(0, (r01Sq + r12Sq + cross) / denom));
}

export function evaluateThinFilmInterference(
    filmThicknessNm: number,
    cosIncidence: number,
    filmIor: number,
    substrateIor: number,
    ambientIor = 1.0,
): ThinFilmInterferenceSample {
    const dNm = Number.isFinite(filmThicknessNm) ? Math.max(0, filmThicknessNm) : 0;
    const n0 = Number.isFinite(ambientIor) ? Math.max(1.0, ambientIor) : 1.0;
    const n1 = Number.isFinite(filmIor) ? Math.max(1.0, filmIor) : 1.38;
    const n2 = Number.isFinite(substrateIor) ? Math.max(1.0, substrateIor) : 1.52;
    const cos0 = Number.isFinite(cosIncidence) ? Math.min(1, Math.max(0, Math.abs(cosIncidence))) : 1;
    const sin0Sq = Math.max(0, 1 - cos0 * cos0);

    const sin1Sq = (n0 / n1) * (n0 / n1) * sin0Sq;
    if (sin1Sq >= 1) {
        return {
            redReflectance: 1,
            greenReflectance: 1,
            blueReflectance: 1,
            opticalPathDifferenceNm: 0,
            transmittanceRgb: [0, 0, 0],
        };
    }
    const cos1 = Math.sqrt(Math.max(0, 1 - sin1Sq));
    const opdNm = 2 * n1 * dNm * cos1;

    const sin2Sq = (n0 / n2) * (n0 / n2) * sin0Sq;
    if (sin2Sq >= 1) {
        return {
            redReflectance: 1,
            greenReflectance: 1,
            blueReflectance: 1,
            opticalPathDifferenceNm: opdNm,
            transmittanceRgb: [0, 0, 0],
        };
    }
    const cos2 = Math.sqrt(Math.max(0, 1 - sin2Sq));

    const rs01 = (n0 * cos0 - n1 * cos1) / Math.max(1e-12, n0 * cos0 + n1 * cos1);
    const rp01 = (n1 * cos0 - n0 * cos1) / Math.max(1e-12, n1 * cos0 + n0 * cos1);
    const rs12 = (n1 * cos1 - n2 * cos2) / Math.max(1e-12, n1 * cos1 + n2 * cos2);
    const rp12 = (n2 * cos1 - n1 * cos2) / Math.max(1e-12, n2 * cos1 + n1 * cos2);

    const evalChannel = (wavelengthNm: number): number => {
        const phase = (2 * Math.PI * opdNm) / wavelengthNm;
        const cosPhase = Math.cos(phase);
        const rS = evalAiryPolarizedReflectance(rs01, rs12, cosPhase);
        const rP = evalAiryPolarizedReflectance(rp01, rp12, cosPhase);
        return 0.5 * (rS + rP);
    };

    const redReflectance = evalChannel(FRAUNHOFER_C_NM);
    const greenReflectance = evalChannel(FRAUNHOFER_E_NM);
    const blueReflectance = evalChannel(SRGB_BLUE_NM);
    return {
        redReflectance,
        greenReflectance,
        blueReflectance,
        opticalPathDifferenceNm: opdNm,
        transmittanceRgb: [1 - redReflectance, 1 - greenReflectance, 1 - blueReflectance],
    };
}

export function evaluateDerjaguinEffectiveRadius(radiusA: number, radiusB: number): number {
    if (!Number.isFinite(radiusA) || !Number.isFinite(radiusB) || radiusA <= 0 || radiusB <= 0) {
        return 0;
    }
    return (2 * radiusA * radiusB) / (radiusA + radiusB);
}

export function evaluateYoungLaplacePressure(
    principalRadius1: number,
    principalRadius2: number,
    surfaceTension = 0.0728,
): number {
    if (!Number.isFinite(surfaceTension) || surfaceTension < 0) return 0;
    const invR1 =
        Number.isNaN(principalRadius1) || principalRadius1 === 0
            ? 0
            : Number.isFinite(principalRadius1)
              ? 1 / principalRadius1
              : 0;
    const invR2 =
        Number.isNaN(principalRadius2) || principalRadius2 === 0
            ? 0
            : Number.isFinite(principalRadius2)
              ? 1 / principalRadius2
              : 0;
    return surfaceTension * (invR1 + invR2);
}

export interface FresnelReflectanceSample {
    readonly reflectanceS: number;
    readonly reflectanceP: number;
    readonly reflectance: number;
    readonly transmittance: number;
    readonly totalInternalReflection: boolean;
}

export interface SpectralRefractionSample {
    readonly redDisplacement: number;
    readonly greenDisplacement: number;
    readonly blueDisplacement: number;
    readonly reflectance: number;
    readonly normalXy: number;
}

export function evaluateFresnelReflectance(
    cosIncidence: number,
    ior: number,
    internal = false,
): FresnelReflectanceSample {
    const safeIor = Number.isFinite(ior) ? Math.max(1.0001, ior) : 1.49;
    const cosI = Number.isFinite(cosIncidence) ? Math.min(1, Math.max(0, Math.abs(cosIncidence))) : 1;
    const n1 = internal ? safeIor : 1;
    const n2 = internal ? 1 : safeIor;
    const sinISq = Math.max(0, 1 - cosI * cosI);
    const eta = n1 / n2;
    const sinTSq = eta * eta * sinISq;

    if (sinTSq >= 1) {
        return {
            reflectanceS: 1,
            reflectanceP: 1,
            reflectance: 1,
            transmittance: 0,
            totalInternalReflection: true,
        };
    }

    const cosT = Math.sqrt(Math.max(0, 1 - sinTSq));
    const rsNum = n1 * cosI - n2 * cosT;
    const rsDen = n1 * cosI + n2 * cosT;
    const rpNum = n1 * cosT - n2 * cosI;
    const rpDen = n1 * cosT + n2 * cosI;
    const reflectanceS = rsDen > 0 ? (rsNum / rsDen) * (rsNum / rsDen) : 1;
    const reflectanceP = rpDen > 0 ? (rpNum / rpDen) * (rpNum / rpDen) : 1;
    const reflectance = 0.5 * (reflectanceS + reflectanceP);

    return {
        reflectanceS,
        reflectanceP,
        reflectance,
        transmittance: Math.max(0, 1 - reflectance),
        totalInternalReflection: false,
    };
}

export function evaluateBrewsterAngle(ior: number): number {
    const safeIor = Number.isFinite(ior) ? Math.max(1.0001, ior) : 1.49;
    return Math.atan(safeIor);
}

export function evaluateCriticalAngle(ior: number): number {
    const safeIor = Number.isFinite(ior) ? Math.max(1.0001, ior) : 1.49;
    return Math.asin(1 / safeIor);
}

export interface SellmeierCoefficients {
    readonly b1: number;
    readonly b2: number;
    readonly b3: number;
    readonly c1: number;
    readonly c2: number;
    readonly c3: number;
}

export const SCHOTT_BK7_SELLMEIER: SellmeierCoefficients = Object.freeze({
    b1: 1.03961212,
    b2: 0.231792344,
    b3: 1.01046945,
    c1: 0.00600069867,
    c2: 0.0200179144,
    c3: 103.560653,
});

export const SCHOTT_SF11_SELLMEIER: SellmeierCoefficients = Object.freeze({
    b1: 1.73759695,
    b2: 0.313747346,
    b3: 1.89878101,
    c1: 0.013188707,
    c2: 0.0623068142,
    c3: 155.23629,
});

export function evaluateSellmeierIndex(
    wavelengthNm: number,
    coefficients: SellmeierCoefficients = SCHOTT_BK7_SELLMEIER,
): number {
    const safeLambdaUm =
        (Number.isFinite(wavelengthNm) ? Math.min(2500, Math.max(200, wavelengthNm)) : FRAUNHOFER_D_NM) *
        0.001;
    const lambdaSq = safeLambdaUm * safeLambdaUm;
    const d1 = lambdaSq - coefficients.c1;
    const d2 = lambdaSq - coefficients.c2;
    const d3 = lambdaSq - coefficients.c3;
    const term1 = Math.abs(d1) < 1e-9 ? 0 : (coefficients.b1 * lambdaSq) / d1;
    const term2 = Math.abs(d2) < 1e-9 ? 0 : (coefficients.b2 * lambdaSq) / d2;
    const term3 = Math.abs(d3) < 1e-9 ? 0 : (coefficients.b3 * lambdaSq) / d3;
    return Math.sqrt(Math.max(1.0002, 1 + term1 + term2 + term3));
}

export function evaluateBeerLambertTransmittance(
    absorptionRgb: readonly [number, number, number],
    thickness: number,
    cosIncidence = 1.0,
    ior = 1.52,
): readonly [number, number, number] {
    const safeThickness = Number.isFinite(thickness) ? Math.max(0, thickness) : 0;
    if (safeThickness === 0) return [1, 1, 1];
    const safeIor = Number.isFinite(ior) ? Math.max(1.0001, ior) : 1.52;
    const cosI = Number.isFinite(cosIncidence) ? Math.min(1, Math.max(0, Math.abs(cosIncidence))) : 1;
    const sinTSq = Math.max(0, 1 - cosI * cosI) / (safeIor * safeIor);
    const cosT = Math.sqrt(Math.max(1e-6, 1 - sinTSq));
    const opticalPathLength = safeThickness / cosT;
    const sigmaR = Number.isFinite(absorptionRgb[0]) ? Math.max(0, absorptionRgb[0]) : 0;
    const sigmaG = Number.isFinite(absorptionRgb[1]) ? Math.max(0, absorptionRgb[1]) : 0;
    const sigmaB = Number.isFinite(absorptionRgb[2]) ? Math.max(0, absorptionRgb[2]) : 0;
    return [
        Math.exp(-sigmaR * opticalPathLength),
        Math.exp(-sigmaG * opticalPathLength),
        Math.exp(-sigmaB * opticalPathLength),
    ];
}

export function evaluateCauchyIndex(
    wavelengthNm: number,
    ior: number,
    abbeNumber = DEFAULT_ABBE_NUMBER,
): number {
    const safeIor = Number.isFinite(ior) ? Math.max(1.0001, ior) : 1.49;
    const safeAbbe = Number.isFinite(abbeNumber)
        ? Math.min(MAX_ABBE_NUMBER, Math.max(MIN_ABBE_NUMBER, abbeNumber))
        : DEFAULT_ABBE_NUMBER;
    const safeWavelength = Number.isFinite(wavelengthNm) ? Math.min(2000, Math.max(200, wavelengthNm)) : FRAUNHOFER_D_NM;
    const cauchyB = ((safeIor - 1) / safeAbbe) * CAUCHY_INV_DELTA;
    const cauchyA = safeIor - cauchyB * INV_LAMBDA_D_SQ;
    return Math.max(1.0001, cauchyA + cauchyB / (safeWavelength * safeWavelength));
}

function evaluateRefractedDisplacement(
    sinI: number,
    cosI: number,
    scaledTilt: number,
    ior: number,
): number {
    const eta = 1 / Math.max(1.01, ior);
    const sinT = Math.min(0.999, Math.max(-0.999, eta * sinI));
    const cosT = Math.sqrt(Math.max(1e-6, 1 - sinT * sinT));
    const sinDelta = sinI * cosT - cosI * sinT;
    const cosDelta = Math.max(0.55, cosI * cosT + sinI * sinT);
    return Math.min(1, Math.max(-1, scaledTilt * (sinDelta / cosDelta)));
}

export interface VectorRefractionResult {
    readonly refracted: readonly [number, number, number] | null;
    readonly reflected: readonly [number, number, number];
    readonly reflectance: number;
    readonly transmittance: number;
    readonly totalInternalReflection: boolean;
}

export function solveRefractionRay(
    incident: readonly [number, number, number],
    normal: readonly [number, number, number],
    iorFrom: number,
    iorTo: number,
): VectorRefractionResult {
    const iLen = Math.hypot(incident[0], incident[1], incident[2]) || 1;
    const ix = incident[0] / iLen;
    const iy = incident[1] / iLen;
    const iz = incident[2] / iLen;

    const nLen = Math.hypot(normal[0], normal[1], normal[2]) || 1;
    let nx = normal[0] / nLen;
    let ny = normal[1] / nLen;
    let nz = normal[2] / nLen;

    let cosI = -(ix * nx + iy * ny + iz * nz);
    if (cosI < 0) {
        nx = -nx;
        ny = -ny;
        nz = -nz;
        cosI = -cosI;
    }
    cosI = Math.min(1, Math.max(0, cosI));

    const rx = ix + 2 * cosI * nx;
    const ry = iy + 2 * cosI * ny;
    const rz = iz + 2 * cosI * nz;
    const rLen = Math.hypot(rx, ry, rz) || 1;
    const reflected: readonly [number, number, number] = [rx / rLen, ry / rLen, rz / rLen];

    const n1 = Number.isFinite(iorFrom) ? Math.max(1.0, iorFrom) : 1.0;
    const n2 = Number.isFinite(iorTo) ? Math.max(1.0, iorTo) : 1.5;
    if (n1 === n2) {
        return {
            refracted: [ix, iy, iz],
            reflected,
            reflectance: 0,
            transmittance: 1,
            totalInternalReflection: false,
        };
    }
    const eta = n1 / n2;
    const sinTSq = eta * eta * Math.max(0, 1 - cosI * cosI);

    if (sinTSq >= 1) {
        return {
            refracted: null,
            reflected,
            reflectance: 1,
            transmittance: 0,
            totalInternalReflection: true,
        };
    }

    const cosT = Math.sqrt(Math.max(0, 1 - sinTSq));
    const k = eta * cosI - cosT;
    const tx = eta * ix + k * nx;
    const ty = eta * iy + k * ny;
    const tz = eta * iz + k * nz;
    const tLen = Math.hypot(tx, ty, tz) || 1;

    const rsNum = n1 * cosI - n2 * cosT;
    const rsDen = n1 * cosI + n2 * cosT;
    const rpNum = n1 * cosT - n2 * cosI;
    const rpDen = n1 * cosT + n2 * cosI;
    const rs = rsDen > 0 ? (rsNum / rsDen) * (rsNum / rsDen) : 1;
    const rp = rpDen > 0 ? (rpNum / rpDen) * (rpNum / rpDen) : 1;
    const reflectance = 0.5 * (rs + rp);

    return {
        refracted: [tx / tLen, ty / tLen, tz / tLen],
        reflected,
        reflectance,
        transmittance: Math.max(0, 1 - reflectance),
        totalInternalReflection: false,
    };
}

export function evaluateSpectralRefraction(
    depth: number,
    surface: GlassSurface,
    ior: number,
    abbeNumber = DEFAULT_ABBE_NUMBER,
): SpectralRefractionSample {
    const { sinI, cosI, tilt, xy } = evaluateSurfaceSample(depth, surface);
    const safeIor = Number.isFinite(ior) ? Math.max(1.01, ior) : 1.49;
    const scaledTilt = tilt * 0.52;
    const nRed = evaluateCauchyIndex(FRAUNHOFER_C_NM, safeIor, abbeNumber);
    const nBlue = evaluateCauchyIndex(FRAUNHOFER_F_NM, safeIor, abbeNumber);

    return {
        redDisplacement: evaluateRefractedDisplacement(sinI, cosI, scaledTilt, nRed),
        greenDisplacement: evaluateRefractedDisplacement(sinI, cosI, scaledTilt, safeIor),
        blueDisplacement: evaluateRefractedDisplacement(sinI, cosI, scaledTilt, nBlue),
        reflectance: evaluateFresnelReflectance(cosI, safeIor, false).reflectance,
        normalXy: xy,
    };
}

function getSurfaceGeometryBasis(
    surface: GlassSurface,
    size: number,
    duffy = false,
): SurfaceGeometryBasis {
    const surfaceIndex = surfaceToIndex(surface);
    const basisKey = ((size * 2 + (duffy ? 1 : 0)) * 8) + surfaceIndex;
    const existing = surfaceBasisCache.get(basisKey);
    if (existing) {
        return existing;
    }
    const height = new Float32Array(size);
    const sinI = new Float32Array(size);
    const cosI = new Float32Array(size);
    const taperMask = new Float32Array(size);
    const meniscusTilt = new Float32Array(size);
    const normalHi = new Uint8Array(size);
    const normalLo = new Uint8Array(size);
    const invSpan = 1 / (size - 1);
    for (let index = 0; index < size; index++) {
        const coord = index * invSpan;
        const depth = duffy ? coord * coord : coord;
        const sample = evaluateSurfaceGeometrySample(depth, surface);
        height[index] = sample.height;
        sinI[index] = sample.sinI;
        cosI[index] = sample.cosI;
        taperMask[index] = sample.taperMask;
        meniscusTilt[index] = sample.tilt;
        const normal = encodeSignedUnit16(sample.xy);
        normalHi[index] = normal >>> 8;
        normalLo[index] = normal & 255;
    }
    const basis: SurfaceGeometryBasis = {
        height,
        sinI,
        cosI,
        taperMask,
        meniscusTilt,
        normalHi,
        normalLo,
    };
    if (surfaceBasisCache.size >= 24) {
        surfaceBasisCache.delete(surfaceBasisCache.keys().next().value!);
    }
    surfaceBasisCache.set(basisKey, basis);
    return basis;
}

export interface ChromaticDispersionSample {
    displacement: number;
    lateralSpread: number;
    redShift: number;
    blueShift: number;
}

export function evaluateOpticalProfile(depth: number, surface: GlassSurface, ior: number): [number, number] {
    const { sinI, cosI, tilt, xy } = evaluateSurfaceSample(depth, surface);
    const safeIor = Number.isFinite(ior) ? Math.max(1.01, ior) : 1.49;
    return [xy, evaluateRefractedDisplacement(sinI, cosI, tilt * 0.52, safeIor)];
}

export function evaluateChromaticDispersion(
    depth: number,
    surface: GlassSurface,
    ior: number,
    abbeNumber = DEFAULT_ABBE_NUMBER,
): ChromaticDispersionSample {
    const { sinI, cosI, tilt } = evaluateSurfaceSample(depth, surface);
    const safeIor = Number.isFinite(ior) ? Math.max(1.01, ior) : 1.49;
    const safeAbbe = Number.isFinite(abbeNumber)
        ? Math.min(MAX_ABBE_NUMBER, Math.max(MIN_ABBE_NUMBER, abbeNumber))
        : DEFAULT_ABBE_NUMBER;
    const eta = 1 / safeIor;
    const sinT = Math.min(0.999, Math.max(-0.999, eta * sinI));
    const cosT = Math.sqrt(Math.max(1e-6, 1 - sinT * sinT));
    const sinDelta = sinI * cosT - cosI * sinT;
    const rawCosDelta = cosI * cosT + sinI * sinT;
    const cosDelta = Math.max(0.55, rawCosDelta);
    const scaledTilt = tilt * 0.52;
    const displacement = Math.min(1, Math.max(-1, scaledTilt * (sinDelta / cosDelta)));

    const deltaIor = (safeIor - 1) / safeAbbe;
    const dDisplacementDn =
        rawCosDelta >= 0.55
            ? (scaledTilt * sinT) / (safeIor * cosT * cosDelta * cosDelta)
            : (scaledTilt * rawCosDelta * sinT) / (safeIor * cosT * 0.55);
    const lateralSpread = Math.min(0.25, Math.max(-0.25, dDisplacementDn * deltaIor));

    return {
        displacement,
        lateralSpread,
        redShift: Math.min(1, Math.max(-1, displacement - CHROMATIC_RED_SHIFT_RATIO * 0.5 * lateralSpread)),
        blueShift: Math.min(1, Math.max(-1, displacement + CHROMATIC_BLUE_SHIFT_RATIO * 0.5 * lateralSpread)),
    };
}

function buildOpticalLutInternal(
    surface: GlassSurface,
    ior: number,
    size: number,
    duffy: boolean,
): Uint8Array {
    if (!Number.isInteger(size) || size < 2) {
        throw new RangeError("Optical LUT size must be an integer of at least 2");
    }
    const safeIor = Number.isFinite(ior) ? Math.max(1.01, ior) : 1.49;
    const roundedIor = Math.round(safeIor * 1000);
    if (duffy) {
        if (
            lastDuffyLutData !== null &&
            surface === lastDuffyLutSurface &&
            roundedIor === lastDuffyLutIorRounded &&
            size === lastDuffyLutSize
        ) {
            return lastDuffyLutData;
        }
    } else if (
        !duffy &&
        lastLutData !== null &&
        surface === lastLutSurface &&
        roundedIor === lastLutIorRounded &&
        size === lastLutSize
    ) {
        return lastLutData;
    }
    const surfaceIndex = surfaceToIndex(surface);
    const key = (((roundedIor * 16384 + size) * 2) + (duffy ? 1 : 0)) * 8 + surfaceIndex;
    const cached = opticalLutCache.get(key);
    if (cached) {
        if (duffy) {
            lastDuffyLutSurface = surface;
            lastDuffyLutIorRounded = roundedIor;
            lastDuffyLutSize = size;
            lastDuffyLutData = cached;
        } else {
            lastLutSurface = surface;
            lastLutIorRounded = roundedIor;
            lastLutSize = size;
            lastLutData = cached;
        }
        return cached;
    }
    const basis = getSurfaceGeometryBasis(surface, size, duffy);
    const { sinI: sinIArr, cosI: cosIArr, meniscusTilt: tiltArr, normalHi, normalLo } = basis;
    const eta = 1 / (roundedIor / 1000);
    const data = new Uint8Array(size * 4);
    if (surface === "linear") {
        const sI = sinIArr[0]!;
        const cI = cosIArr[0]!;
        const sinT = eta * sI;
        const cosT = Math.sqrt(1 - sinT * sinT);
        const sinDelta = sI * (cosT - eta * cI);
        const cosDelta = Math.max(0.55, cI * cosT + sI * sinT);
        const tanDelta = 0.52 * (sinDelta / cosDelta);
        for (let index = 0; index < size; index++) {
            const displacement = Math.min(1, Math.max(-1, tiltArr[index]! * tanDelta));
            const offset = encodeSignedUnit16(displacement);
            const baseIdx = index << 2;
            data[baseIdx] = normalHi[index]!;
            data[baseIdx + 1] = normalLo[index]!;
            data[baseIdx + 2] = offset >>> 8;
            data[baseIdx + 3] = offset & 255;
        }
    } else {
        for (let index = 0; index < size; index++) {
            const sI = sinIArr[index]!;
            const cI = cosIArr[index]!;
            const sinT = eta * sI;
            const cosT = Math.sqrt(1 - sinT * sinT);
            const sinDelta = sI * (cosT - eta * cI);
            const cosDelta = Math.max(0.55, cI * cosT + sI * sinT);
            const displacement = Math.min(1, Math.max(-1, (0.52 * tiltArr[index]!) * (sinDelta / cosDelta)));
            const offset = encodeSignedUnit16(displacement);
            const baseIdx = index << 2;
            data[baseIdx] = normalHi[index]!;
            data[baseIdx + 1] = normalLo[index]!;
            data[baseIdx + 2] = offset >>> 8;
            data[baseIdx + 3] = offset & 255;
        }
    }
    if (opticalLutCache.size >= 32) {
        opticalLutCache.delete(opticalLutCache.keys().next().value!);
    }
    opticalLutCache.set(key, data);
    if (duffy) {
        lastDuffyLutSurface = surface;
        lastDuffyLutIorRounded = roundedIor;
        lastDuffyLutSize = size;
        lastDuffyLutData = data;
    } else {
        lastLutSurface = surface;
        lastLutIorRounded = roundedIor;
        lastLutSize = size;
        lastLutData = data;
    }
    return data;
}

export function buildOpticalLut(surface: GlassSurface, ior: number, size = OPTICAL_LUT_SIZE): Uint8Array {
    return buildOpticalLutInternal(surface, ior, size, false);
}

export function buildDuffyOpticalLut(surface: GlassSurface, ior: number, size = OPTICAL_LUT_SIZE): Uint8Array {
    return buildOpticalLutInternal(surface, ior, size, true);
}

export function buildWebglOpticalLut(
    surface: GlassSurface,
    ior: number,
    size = OPTICAL_LUT_SIZE,
): Uint8Array {
    if (!Number.isInteger(size) || size < 2) {
        throw new RangeError("Optical LUT size must be an integer of at least 2");
    }
    const safeIor = Number.isFinite(ior) ? Math.max(1.01, ior) : 1.49;
    const roundedIor = Math.round(safeIor * 1000);
    if (
        lastWebglLutData !== null &&
        surface === lastWebglLutSurface &&
        roundedIor === lastWebglLutIorRounded &&
        size === lastWebglLutSize
    ) {
        return lastWebglLutData;
    }

    const surfaceIndex = surfaceToIndex(surface);
    const cacheKey = (roundedIor * 16384 + size) * 8 + surfaceIndex;
    const cached = webglOpticalLutCache.get(cacheKey);
    if (cached) {
        lastWebglLutSurface = surface;
        lastWebglLutIorRounded = roundedIor;
        lastWebglLutSize = size;
        lastWebglLutData = cached;
        return cached;
    }

    const basis = getSurfaceGeometryBasis(surface, size, true);
    const {
        height: heightArr,
        sinI: sinIArr,
        cosI: cosIArr,
        taperMask: taperArr,
        meniscusTilt: meniscusArr,
        normalHi,
        normalLo,
    } = basis;
    const eta = 1 / (roundedIor / 1000);
    const invUnitTanScale = 1 / WEBGL_OPTICAL_LUT_UNIT_TAN_SCALE;
    const invHeightScale = 1 / WEBGL_OPTICAL_LUT_HEIGHT_SCALE;
    const row1ByteOffset = size << 2;
    const data = new Uint8Array(size * 8);

    if (surface === "linear") {
        const sI = sinIArr[0]!;
        const cI = cosIArr[0]!;
        const sinT = Math.min(0.999, Math.max(-0.999, eta * sI));
        const cosT = Math.sqrt(Math.max(1e-6, 1 - sinT * sinT));
        const sinDelta = sI * cosT - cI * sinT;
        const cosDelta = Math.max(1e-4, cI * cosT + sI * sinT);
        const linearTanDelta = sinDelta / cosDelta;
        for (let index = 0; index < size; index += 1) {
            const unitTan = linearTanDelta * taperArr[index]!;
            const unitTanEncoded = encodeSignedUnit16(
                Math.min(1, Math.max(-1, unitTan * invUnitTanScale)),
            );
            const heightEncoded = encodeSignedUnit16(
                Math.min(1, Math.max(-1, heightArr[index]! * invHeightScale)),
            );
            const meniscusEncoded = encodeSignedUnit16(
                Math.min(1, Math.max(-1, meniscusArr[index]!)),
            );

            const row0Idx = index << 2;
            data[row0Idx] = normalHi[index]!;
            data[row0Idx + 1] = normalLo[index]!;
            data[row0Idx + 2] = unitTanEncoded >>> 8;
            data[row0Idx + 3] = unitTanEncoded & 255;

            const row1Idx = row1ByteOffset + row0Idx;
            data[row1Idx] = heightEncoded >>> 8;
            data[row1Idx + 1] = heightEncoded & 255;
            data[row1Idx + 2] = meniscusEncoded >>> 8;
            data[row1Idx + 3] = meniscusEncoded & 255;
        }
    } else {
        for (let index = 0; index < size; index += 1) {
            const sI = sinIArr[index]!;
            const cI = cosIArr[index]!;
            const sinT = Math.min(0.999, Math.max(-0.999, eta * sI));
            const cosT = Math.sqrt(Math.max(1e-6, 1 - sinT * sinT));
            const sinDelta = sI * cosT - cI * sinT;
            const cosDelta = Math.max(1e-4, cI * cosT + sI * sinT);
            const unitTan = (sinDelta / cosDelta) * taperArr[index]!;

            const unitTanEncoded = encodeSignedUnit16(
                Math.min(1, Math.max(-1, unitTan * invUnitTanScale)),
            );
            const heightEncoded = encodeSignedUnit16(
                Math.min(1, Math.max(-1, heightArr[index]! * invHeightScale)),
            );
            const meniscusEncoded = encodeSignedUnit16(
                Math.min(1, Math.max(-1, meniscusArr[index]!)),
            );

            const row0Idx = index << 2;
            data[row0Idx] = normalHi[index]!;
            data[row0Idx + 1] = normalLo[index]!;
            data[row0Idx + 2] = unitTanEncoded >>> 8;
            data[row0Idx + 3] = unitTanEncoded & 255;

            const row1Idx = row1ByteOffset + row0Idx;
            data[row1Idx] = heightEncoded >>> 8;
            data[row1Idx + 1] = heightEncoded & 255;
            data[row1Idx + 2] = meniscusEncoded >>> 8;
            data[row1Idx + 3] = meniscusEncoded & 255;
        }
    }

    if (webglOpticalLutCache.size >= 32) {
        webglOpticalLutCache.delete(webglOpticalLutCache.keys().next().value!);
    }
    webglOpticalLutCache.set(cacheKey, data);
    lastWebglLutSurface = surface;
    lastWebglLutIorRounded = roundedIor;
    lastWebglLutSize = size;
    lastWebglLutData = data;
    return data;
}

const DUFFY_BASIS_STEPS = 512;

interface SvgDisplacementBasis {
    readonly heightTan: Float32Array;
    readonly unitTan: Float32Array;
    readonly hullHeightTan: Float32Array;
    readonly hullUnitTan: Float32Array;
}

function extractPositiveQuadrantHull(
    xs: Float32Array,
    ys: Float32Array,
    sign: 1 | -1,
): number[] {
    const count = xs.length;
    const indices = new Array<number>(count);
    for (let index = 0; index < count; index += 1) {
        indices[index] = index;
    }
    indices.sort((leftIdx, rightIdx) => {
        const dx = sign * (xs[leftIdx]! - xs[rightIdx]!);
        if (dx !== 0) return dx;
        return sign * (ys[leftIdx]! - ys[rightIdx]!);
    });

    const upper: number[] = [];
    for (let cursor = 0; cursor < count; cursor += 1) {
        const pointIdx = indices[cursor]!;
        const px = sign * xs[pointIdx]!;
        const py = sign * ys[pointIdx]!;
        while (upper.length >= 2) {
            const prevIdx = upper[upper.length - 1]!;
            const prev2Idx = upper[upper.length - 2]!;
            const ax = sign * xs[prev2Idx]!;
            const ay = sign * ys[prev2Idx]!;
            const bx = sign * xs[prevIdx]!;
            const by = sign * ys[prevIdx]!;
            if ((bx - ax) * (py - ay) - (by - ay) * (px - ax) >= 0) {
                upper.pop();
            } else {
                break;
            }
        }
        upper.push(pointIdx);
    }

    let maxY = -Infinity;
    const pareto: number[] = [];
    for (let cursor = upper.length - 1; cursor >= 0; cursor -= 1) {
        const pointIdx = upper[cursor]!;
        const py = sign * ys[pointIdx]!;
        if (py > maxY) {
            maxY = py;
            pareto.push(pointIdx);
        }
    }
    return pareto;
}

const svgBasisCache = new Map<number, SvgDisplacementBasis>();

const SVG_PEAK_CACHE_SLOTS = 16;
const svgPeakCacheSurfaceIdx = new Int8Array(SVG_PEAK_CACHE_SLOTS).fill(-1);
const svgPeakCacheIorRounded = new Int32Array(SVG_PEAK_CACHE_SLOTS);
const svgPeakCacheScaleInvariant = new Uint8Array(SVG_PEAK_CACHE_SLOTS);
const svgPeakCacheBezel = new Float64Array(SVG_PEAK_CACHE_SLOTS);
const svgPeakCacheThickness = new Float64Array(SVG_PEAK_CACHE_SLOTS);
const svgPeakCacheRatio = new Float64Array(SVG_PEAK_CACHE_SLOTS);
const svgPeakCacheResult = new Float64Array(SVG_PEAK_CACHE_SLOTS);
let svgPeakCacheWriteCursor = 0;

export function evaluateSvgSurfaceTerms(
    depth: number,
    surface: GlassSurface,
    ior: number,
): { unitTan: number; height: number } {
    const clampedDepth = Math.min(0.999, Math.max(0.001, depth));
    const complement = 1 - clampedDepth;
    const oneMinusCompSq = Math.max(1e-6, clampedDepth * (2 - clampedDepth));

    let height: number;
    let slope: number;
    if (surface === "convex_circle") {
        height = Math.sqrt(oneMinusCompSq);
        slope = complement / height;
    } else if (surface === "linear") {
        height = clampedDepth;
        slope = 1;
    } else if (surface === "lip") {
        height = Math.max(0, clampedDepth * (1.2 + clampedDepth * (1.8 - 2 * clampedDepth)));
        slope = 1.2 + clampedDepth * (3.6 - 6 * clampedDepth);
    } else if (surface === "concave") {
        const convexHeight = Math.sqrt(oneMinusCompSq);
        height = Math.max(0, 1 - convexHeight);
        slope = -(complement / convexHeight);
    } else {
        const complementSq = complement * complement;
        const oneMinusCompQ4 = Math.max(1e-6, oneMinusCompSq * (1 + complementSq));
        const circleHeight = Math.sqrt(oneMinusCompSq);
        const squircleRoot = Math.sqrt(oneMinusCompQ4);
        const squircleHeight = Math.sqrt(squircleRoot);
        height = 0.30 * circleHeight + 0.70 * squircleHeight;
        slope = complement * (0.30 / circleHeight + (0.70 * complementSq) / (squircleRoot * squircleHeight));
    }

    const taperMask = evaluateBezelTaperMask(depth);
    const invNorm = 1 / Math.sqrt(1 + slope * slope);
    const sinI = slope * invNorm;
    const cosI = invNorm;
    const safeIor = Number.isFinite(ior) ? Math.max(1.01, ior) : 1.49;
    const eta = 1 / safeIor;
    const sinT = Math.min(0.999, Math.max(-0.999, eta * sinI));
    const cosT = Math.sqrt(Math.max(1e-6, 1 - sinT * sinT));
    const sinDelta = sinI * cosT - cosI * sinT;
    const cosDelta = Math.max(1e-4, cosI * cosT + sinI * sinT);
    return {
        unitTan: (sinDelta / cosDelta) * taperMask,
        height,
    };
}

export function evaluateSvgRawDisplacement(
    depth: number,
    surface: GlassSurface,
    bezel: number,
    thickness: number,
    ior: number,
): number {
    const terms = evaluateSvgSurfaceTerms(depth, surface, ior);
    return (bezel * terms.height + thickness) * terms.unitTan;
}

export function resolveSvgPeakDisplacement(
    surface: GlassSurface,
    bezel: number,
    thickness: number,
    ior: number,
): number {
    const safeIor = Number.isFinite(ior) ? Math.max(1.01, ior) : 1.49;
    const roundedIor = Math.round(safeIor * 1000);
    const surfaceIndex = surfaceToIndex(surface);
    const canScaleRatio = bezel > 1e-6;
    const ratio = canScaleRatio ? thickness / bezel : 0;

    for (let slot = 0; slot < SVG_PEAK_CACHE_SLOTS; slot += 1) {
        if (
            svgPeakCacheSurfaceIdx[slot] === surfaceIndex &&
            svgPeakCacheIorRounded[slot] === roundedIor
        ) {
            if (canScaleRatio && svgPeakCacheScaleInvariant[slot] === 1) {
                const cachedRatio = svgPeakCacheRatio[slot]!;
                if (
                    cachedRatio === ratio ||
                    Math.abs(ratio - cachedRatio) <= 1e-12 * Math.max(1, Math.abs(ratio))
                ) {
                    return Math.max(1e-4, bezel * svgPeakCacheResult[slot]!);
                }
            } else if (
                svgPeakCacheScaleInvariant[slot] === 0 &&
                svgPeakCacheBezel[slot] === bezel &&
                svgPeakCacheThickness[slot] === thickness
            ) {
                return svgPeakCacheResult[slot]!;
            }
        }
    }

    const cacheKey = roundedIor * 8 + surfaceIndex;
    let basis = svgBasisCache.get(cacheKey);
    if (!basis) {
        const geomBasis = getSurfaceGeometryBasis(surface, DUFFY_BASIS_STEPS, true);
        const { height: heightArr, sinI: sinIArr, cosI: cosIArr, taperMask: taperArr } = geomBasis;
        const heightTan = new Float32Array(DUFFY_BASIS_STEPS);
        const unitTan = new Float32Array(DUFFY_BASIS_STEPS);
        const eta = 1 / safeIor;
        for (let stepIndex = 0; stepIndex < DUFFY_BASIS_STEPS; stepIndex += 1) {
            const sI = sinIArr[stepIndex]!;
            const cI = cosIArr[stepIndex]!;
            const sinT = Math.min(0.999, Math.max(-0.999, eta * sI));
            const cosT = Math.sqrt(Math.max(1e-6, 1 - sinT * sinT));
            const sinDelta = sI * cosT - cI * sinT;
            const cosDelta = Math.max(1e-4, cI * cosT + sI * sinT);
            const uTan = (sinDelta / cosDelta) * taperArr[stepIndex]!;
            unitTan[stepIndex] = uTan;
            heightTan[stepIndex] = heightArr[stepIndex]! * uTan;
        }
        const posHull = extractPositiveQuadrantHull(unitTan, heightTan, 1);
        const negHull = extractPositiveQuadrantHull(unitTan, heightTan, -1);
        const hullCount = posHull.length + negHull.length;
        const hullHeightTan = new Float32Array(hullCount);
        const hullUnitTan = new Float32Array(hullCount);
        let writeIdx = 0;
        for (let idx = 0; idx < posHull.length; idx += 1) {
            const pointIdx = posHull[idx]!;
            hullHeightTan[writeIdx] = heightTan[pointIdx]!;
            hullUnitTan[writeIdx] = unitTan[pointIdx]!;
            writeIdx += 1;
        }
        for (let idx = 0; idx < negHull.length; idx += 1) {
            const pointIdx = negHull[idx]!;
            hullHeightTan[writeIdx] = heightTan[pointIdx]!;
            hullUnitTan[writeIdx] = unitTan[pointIdx]!;
            writeIdx += 1;
        }
        if (svgBasisCache.size >= 32) {
            svgBasisCache.delete(svgBasisCache.keys().next().value!);
        }
        basis = { heightTan, unitTan, hullHeightTan, hullUnitTan };
        svgBasisCache.set(cacheKey, basis);
    }

    let maxAbsDisplacement = 0;
    const scanHeightTan = bezel >= 0 && thickness >= 0 ? basis.hullHeightTan : basis.heightTan;
    const scanUnitTan = bezel >= 0 && thickness >= 0 ? basis.hullUnitTan : basis.unitTan;
    const scanLength = scanHeightTan.length;
    if (canScaleRatio) {
        for (let stepIndex = 0; stepIndex < scanLength; stepIndex += 1) {
            const unitDisp = scanHeightTan[stepIndex]! + ratio * scanUnitTan[stepIndex]!;
            const absUnitDisp = unitDisp < 0 ? -unitDisp : unitDisp;
            if (absUnitDisp > maxAbsDisplacement) {
                maxAbsDisplacement = absUnitDisp;
            }
        }
        const slot = svgPeakCacheWriteCursor;
        svgPeakCacheWriteCursor = (slot + 1) & (SVG_PEAK_CACHE_SLOTS - 1);
        svgPeakCacheSurfaceIdx[slot] = surfaceIndex;
        svgPeakCacheIorRounded[slot] = roundedIor;
        svgPeakCacheScaleInvariant[slot] = 1;
        svgPeakCacheRatio[slot] = ratio;
        svgPeakCacheResult[slot] = maxAbsDisplacement;
        return Math.max(1e-4, bezel * maxAbsDisplacement);
    }

    for (let stepIndex = 0; stepIndex < scanLength; stepIndex += 1) {
        const displacement = bezel * scanHeightTan[stepIndex]! + thickness * scanUnitTan[stepIndex]!;
        const absDisplacement = displacement < 0 ? -displacement : displacement;
        if (absDisplacement > maxAbsDisplacement) {
            maxAbsDisplacement = absDisplacement;
        }
    }
    const result = Math.max(1e-4, maxAbsDisplacement);
    const slot = svgPeakCacheWriteCursor;
    svgPeakCacheWriteCursor = (slot + 1) & (SVG_PEAK_CACHE_SLOTS - 1);
    svgPeakCacheSurfaceIdx[slot] = surfaceIndex;
    svgPeakCacheIorRounded[slot] = roundedIor;
    svgPeakCacheScaleInvariant[slot] = 0;
    svgPeakCacheBezel[slot] = bezel;
    svgPeakCacheThickness[slot] = thickness;
    svgPeakCacheResult[slot] = result;
    return result;
}

export interface SeparableGaussianKernel {
    readonly centerWeight: number;
    readonly offset1: number;
    readonly offset2: number;
    readonly offset3: number;
    readonly offset4: number;
    readonly weight1: number;
    readonly weight2: number;
    readonly weight3: number;
    readonly weight4: number;
    readonly tapCount: number;
}

const IDENTITY_GAUSSIAN_KERNEL: SeparableGaussianKernel = Object.freeze({
    centerWeight: 1,
    offset1: 0,
    offset2: 0,
    offset3: 0,
    offset4: 0,
    weight1: 0,
    weight2: 0,
    weight3: 0,
    weight4: 0,
    tapCount: 1,
});

const separableKernelCache = new Map<number, SeparableGaussianKernel>();
const MAX_SEPARABLE_KERNEL_CACHE = 128;

function solveMaxEntropyGaussianBeta(targetVariance: number, discreteRadius: number): number {
    const maxAchievableVariance = (discreteRadius * (discreteRadius + 1)) / 3;
    if (targetVariance >= maxAchievableVariance * (1 - 1e-9)) {
        return 0;
    }
    const evalMoments = (beta: number): { variance: number; derivative: number } => {
        let weightSum = 1;
        let secondMomentSum = 0;
        let fourthMomentSum = 0;
        for (let distance = 1; distance <= discreteRadius; distance += 1) {
            const distSq = distance * distance;
            const weight = Math.exp(-beta * distSq);
            weightSum += 2 * weight;
            secondMomentSum += 2 * weight * distSq;
            fourthMomentSum += 2 * weight * distSq * distSq;
        }
        const variance = secondMomentSum / weightSum;
        const fourthMoment = fourthMomentSum / weightSum;
        return {
            variance,
            derivative: -(fourthMoment - variance * variance),
        };
    };

    let betaLow = 0;
    let betaHigh = Math.max(1 / (2 * targetVariance), 1);
    while (evalMoments(betaHigh).variance > targetVariance && betaHigh < 1e6) {
        betaHigh *= 2;
    }

    let beta = Math.min(betaHigh, Math.max(betaLow, 1 / (2 * targetVariance)));
    const tolerance = 1e-12 * targetVariance;
    for (let iteration = 0; iteration < 16; iteration += 1) {
        const { variance, derivative } = evalMoments(beta);
        const residual = variance - targetVariance;
        if (Math.abs(residual) <= tolerance) {
            break;
        }
        if (residual > 0) {
            betaLow = beta;
        } else {
            betaHigh = beta;
        }
        const newtonStep =
            derivative < -1e-18 ? beta - residual / derivative : (betaLow + betaHigh) * 0.5;
        beta =
            newtonStep > betaLow && newtonStep < betaHigh
                ? newtonStep
                : (betaLow + betaHigh) * 0.5;
    }
    return beta;
}

export function buildSeparableGaussianKernel(sigmaTexels: number): SeparableGaussianKernel {
    if (!Number.isFinite(sigmaTexels) || sigmaTexels <= 0.05) {
        return IDENTITY_GAUSSIAN_KERNEL;
    }
    const quantizedKey = Math.round(sigmaTexels * 200);
    const cached = separableKernelCache.get(quantizedKey);
    if (cached) return cached;

    const effectiveSigma = quantizedKey / 200;
    const pairCount =
        effectiveSigma <= 0.85 ? 1 : effectiveSigma <= 1.65 ? 2 : effectiveSigma <= 2.55 ? 3 : 4;
    const discreteRadius = pairCount * 2;
    const optimalBeta = solveMaxEntropyGaussianBeta(effectiveSigma * effectiveSigma, discreteRadius);

    const rawWeights = new Float64Array(discreteRadius + 1);
    rawWeights[0] = 1;
    let weightSum = 1;
    for (let distance = 1; distance <= discreteRadius; distance += 1) {
        const rawWeight = Math.exp(-(distance * distance) * optimalBeta);
        rawWeights[distance] = rawWeight;
        weightSum += 2 * rawWeight;
    }
    const invWeightSum = 1 / weightSum;
    const centerWeight = rawWeights[0]! * invWeightSum;

    let offset1 = 0;
    let offset2 = 0;
    let offset3 = 0;
    let offset4 = 0;
    let weight1 = 0;
    let weight2 = 0;
    let weight3 = 0;
    let weight4 = 0;

    for (let pairIdx = 1; pairIdx <= pairCount; pairIdx += 1) {
        const innerTap = pairIdx * 2 - 1;
        const outerTap = pairIdx * 2;
        const innerWeight = rawWeights[innerTap]! * invWeightSum;
        const outerWeight = rawWeights[outerTap]! * invWeightSum;
        const combinedWeight = innerWeight + outerWeight;
        const combinedOffset =
            combinedWeight > 1e-7
                ? (innerWeight * innerTap + outerWeight * outerTap) / combinedWeight
                : innerTap;
        if (pairIdx === 1) {
            offset1 = combinedOffset;
            weight1 = combinedWeight;
        } else if (pairIdx === 2) {
            offset2 = combinedOffset;
            weight2 = combinedWeight;
        } else if (pairIdx === 3) {
            offset3 = combinedOffset;
            weight3 = combinedWeight;
        } else {
            offset4 = combinedOffset;
            weight4 = combinedWeight;
        }
    }

    const kernel: SeparableGaussianKernel = {
        centerWeight,
        offset1,
        offset2,
        offset3,
        offset4,
        weight1,
        weight2,
        weight3,
        weight4,
        tapCount: 1 + pairCount * 2,
    };
    if (separableKernelCache.size >= MAX_SEPARABLE_KERNEL_CACHE) {
        separableKernelCache.delete(separableKernelCache.keys().next().value!);
    }
    separableKernelCache.set(quantizedKey, kernel);
    return kernel;
}

export interface WebglBlurSamplingParams {
    shaderSigmaPx: number;
    blurOffset1X: number;
    blurOffset1Y: number;
    blurOffset2X: number;
    blurOffset2Y: number;
    clampNeeded: boolean;
}

export function resolveWebglBlurSamplingParams(
    targetBlurPx: number,
    preBlurVarianceSrcPxSq: number,
    frameWidth: number,
    frameHeight: number,
    relX: number,
    relY: number,
    relW: number,
    relH: number,
    sceneCanvasWidth: number,
    sceneCanvasHeight: number,
    out?: WebglBlurSamplingParams,
): WebglBlurSamplingParams {
    const target: WebglBlurSamplingParams = out ?? {
        shaderSigmaPx: 0,
        blurOffset1X: 0,
        blurOffset1Y: 0,
        blurOffset2X: 0,
        blurOffset2Y: 0,
        clampNeeded: false,
    };
    const safeBlurPx = targetBlurPx > 0 ? targetBlurPx : 0;
    let shaderSigmaPx = safeBlurPx;
    if (safeBlurPx > 0 && preBlurVarianceSrcPxSq > 0 && sceneCanvasWidth > 0 && sceneCanvasHeight > 0) {
        const invFrameWidth = 1 / Math.max(1, frameWidth);
        const invFrameHeight = 1 / Math.max(1, frameHeight);
        const texelsPerCssX = Math.abs(relW) * sceneCanvasWidth * invFrameWidth;
        const texelsPerCssY = Math.abs(relH) * sceneCanvasHeight * invFrameHeight;
        const texelScaleSq = Math.max(1e-6, texelsPerCssX * texelsPerCssY);
        const preBlurVarianceCssPxSq = preBlurVarianceSrcPxSq / texelScaleSq;
        const remainingVar = safeBlurPx * safeBlurPx - preBlurVarianceCssPxSq;
        shaderSigmaPx = remainingVar > 0 ? Math.sqrt(remainingVar) : 0;
    }

    if (shaderSigmaPx <= 0) {
        target.shaderSigmaPx = 0;
        target.blurOffset1X = 0;
        target.blurOffset1Y = 0;
        target.blurOffset2X = 0;
        target.blurOffset2Y = 0;
        target.clampNeeded =
            relX < 0.002 ||
            relX + relW > 0.998 ||
            relY < 0.002 ||
            relY + relH > 0.998;
        return target;
    }

    const blurUvX = (relW / Math.max(1, frameWidth)) * shaderSigmaPx;
    const blurUvY = (relH / Math.max(1, frameHeight)) * shaderSigmaPx;
    const blurOffset1X = blurUvX * 0.9299;
    const blurOffset1Y = blurUvY * 0.3676;
    const blurOffset2X = -blurUvX * 0.3676;
    const blurOffset2Y = blurUvY * 0.9299;

    const absB1X = blurOffset1X < 0 ? -blurOffset1X : blurOffset1X;
    const absB1Y = blurOffset1Y < 0 ? -blurOffset1Y : blurOffset1Y;
    const absB2X = blurOffset2X < 0 ? -blurOffset2X : blurOffset2X;
    const absB2Y = blurOffset2Y < 0 ? -blurOffset2Y : blurOffset2Y;
    const SQRT3 = 1.7320508075688772;
    const padX = Math.max(3.0 * absB1X, 3.0 * absB2X, SQRT3 * (absB1X + absB2X));
    const padY = Math.max(3.0 * absB1Y, 3.0 * absB2Y, SQRT3 * (absB1Y + absB2Y));

    target.shaderSigmaPx = shaderSigmaPx;
    target.blurOffset1X = blurOffset1X;
    target.blurOffset1Y = blurOffset1Y;
    target.blurOffset2X = blurOffset2X;
    target.blurOffset2Y = blurOffset2Y;
    target.clampNeeded =
        relX - padX < 0.002 ||
        relX + relW + padX > 0.998 ||
        relY - padY < 0.002 ||
        relY + relH + padY > 0.998;
    return target;
}

export function resetOpticalLutCacheForTesting(): void {
    opticalLutCache.clear();
    webglOpticalLutCache.clear();
    surfaceBasisCache.clear();
    svgBasisCache.clear();
    separableKernelCache.clear();
    svgPeakCacheSurfaceIdx.fill(-1);
    svgPeakCacheWriteCursor = 0;
    lastLutSurface = "";
    lastLutIorRounded = -1;
    lastLutSize = 0;
    lastLutData = null;
    lastDuffyLutSurface = "";
    lastDuffyLutIorRounded = -1;
    lastDuffyLutSize = 0;
    lastDuffyLutData = null;
    lastWebglLutSurface = "";
    lastWebglLutIorRounded = -1;
    lastWebglLutSize = 0;
    lastWebglLutData = null;
}
