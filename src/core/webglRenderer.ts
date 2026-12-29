import { createMaterialUniforms, MATERIAL_FRAGMENT, MATERIAL_VERTEX } from "./materialShader.js";
import { resolveMaterialLens } from "./material.js";
import { automaticRoundedPixelRatio, readDevicePixelRatio, resizeCanvas, SMALL_FRAME_PIXELS, SMALL_SCENE_DIMENSION, useSmallMemoryBudget } from "./renderBudget.js";
import type { CoalescencePeer } from "./coalescence.js";
import type { GlassCornerStyle, GlassRefractionDirection, GlassSurface } from "./types.js";
import {
    CHROMATIC_BLUE_SHIFT_RATIO,
    CHROMATIC_RED_SHIFT_RATIO,
    resolveChromaticChannelScales,
    resolveCornerStyle,
    resolveEffectiveChromaticAberration,
    resolveGlassSaturation,
    resolveGlassSharpness,
    resolveSharpnessPixelRatio,
    resolveSurfaceId,
} from "./config.js";
import {
    BEZEL_TAPER_START,
    buildSeparableGaussianKernel,
    buildWebglOpticalLut,
    OPTICAL_LUT_SIZE,
    resolveGlassMedium,
    resolveSvgPeakDisplacement,
    resolveWebglBlurSamplingParams,
    WEBGL_OPTICAL_LUT_HEIGHT_SCALE,
    WEBGL_OPTICAL_LUT_UNIT_TAN_SCALE,
    type GlassMediumCoefficients,
    type WebglBlurSamplingParams,
} from "./optics.js";
import { getRefractionDirectionId, getRefractionSpan, resolveRefractionBezel, resolveRefractionEdgeFade, resolveRefractionTravel } from "./refractionBounds.js";
import { buildWebgl2Sources, canAllocateOpticalTransfer, OpticalTransferCache, resolveTransferLayout, type SharedGlProgramState, type TransferLayout } from "./opticalTransfer.js";
import { parseCssColorToRgb } from "./cssColor.js";
import { qualityTier } from "./telemetry.js";

export { parseCssColorToRgb };

export interface GlassFrameParams {
    variant?: "regular" | "clear";
    dark?: boolean;
    width: number;
    height: number;
    radius: number;
    cornerStyle?: GlassCornerStyle;
    bezel: number;
    adaptiveRefraction?: boolean;
    refractionDirection?: GlassRefractionDirection;
    refractionEdgeFade?: number;
    maxRefractionPx?: number;
    maxScaleMultiplier?: number;
    thickness: number;
    scaleRatio: number;
    ior: number;
    blur: number;
    hollow?: boolean;
    hollowBlur?: number;
    sharpness?: number;
    saturation?: number;
    surface: GlassSurface;
    tintColor: [number, number, number];
    tintOpacity: number;
    highlight: number;
    darkRimScale?: number;
    pixelRatio?: number;
    chromaticAberration?: boolean | number;
    abbeNumber?: number;
    lightTilt?: {
        readonly horizontal: number;
        readonly vertical: number;
    };
    sceneRect?: {
        relX: number;
        relY: number;
        relW: number;
        relH: number;
    };
    coalescePeers?: readonly CoalescencePeer[];
    bleedPx?: number;
}

const VERTEX_SHADER_SOURCE = `
attribute vec2 aPosition;
varying vec2 vUv;
uniform vec4 uCoalesceBleed;
#if !defined(LG_TRANSFER_BUILD) && !defined(LG_SAMPLE_NO_SCENE)
varying vec2 vSceneUv;
uniform vec4 uSceneRect;
#endif
void main() {
    vec2 canvasUv = aPosition * 0.5 + 0.5;
    vUv = canvasUv * (1.0 + uCoalesceBleed.xy) + uCoalesceBleed.zw;
#if !defined(LG_TRANSFER_BUILD) && !defined(LG_SAMPLE_NO_SCENE)
    vSceneUv = vec2(
        uSceneRect.x + vUv.x * uSceneRect.z,
        1.0 - (uSceneRect.y + (1.0 - vUv.y) * uSceneRect.w)
    );
#endif
    gl_Position = vec4(aPosition, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER_SOURCE = `precision highp float;

varying vec2 vUv;
#if !defined(LG_TRANSFER_BUILD) && !defined(LG_SAMPLE_NO_SCENE)
varying vec2 vSceneUv;
#endif
#if defined(LG_SAMPLE_BLUR) || defined(LG_INTERIOR_PASS) || defined(LG_SAMPLE_HOLLOW) || (!defined(LG_TRANSFER_BUILD) && !defined(LG_TRANSFER_SAMPLE))
uniform vec2 uBlurOffset1;
uniform vec2 uBlurOffset2;
#endif

uniform vec2 uSize;
uniform vec4 uGeom;
uniform vec4 uOptical;
uniform vec2 uRefraction;
uniform vec4 uTint;
uniform vec4 uMedium;
uniform float uSaturation;
uniform float uSharpness;
uniform vec4 uHighlight;
uniform vec4 uSceneRect;
uniform vec2 uUvPerCssPx;
uniform vec2 uBezelBlurUv;
uniform sampler2D uSceneTex;
uniform float uHasSceneTex;
uniform float uDpr;
uniform vec2 uPixelSize;
uniform sampler2D uOpticalLut;
uniform vec2 uLutScale;
uniform float uInteriorMargin;
uniform float uHollow;
uniform float uInteriorBlurScale;
uniform float uDirectBlurClamp;
uniform sampler2D uInteriorTex;
uniform float uUseInteriorTex;
uniform vec2 uLightTilt;
uniform vec4 uHalfPrimary;
uniform vec4 uHalfSecondary;
uniform float uSquircle;
uniform float uPeerCount;
uniform vec4 uPeerBounds[4];
uniform vec4 uPeerProps[4];

#if defined(LG_TRANSFER_BUILD) || defined(LG_TRANSFER_SAMPLE)
uniform vec4 uTransferLayout;
#endif
#ifdef LG_TRANSFER_BUILD
layout(location = 0) out vec4 transferGeometry;
layout(location = 1) out vec4 transferLighting;
#endif
#ifdef LG_TRANSFER_SAMPLE
uniform highp sampler2D uTransferGeometry;
uniform highp sampler2D uTransferLighting;
#endif

const vec3 HALF_PRIMARY = vec3(-0.199003, 0.479950, 0.854427);
const vec3 HALF_SECONDARY = vec3(0.214176, -0.464049, 0.859528);

const vec2 DECODE_LUT16 = vec2(65280.0 / 32767.0, 255.0 / 32767.0);
const float WEBGL_LUT_UNIT_TAN_SCALE = ${WEBGL_OPTICAL_LUT_UNIT_TAN_SCALE.toFixed(1)};
const float WEBGL_LUT_HEIGHT_SCALE = ${WEBGL_OPTICAL_LUT_HEIGHT_SCALE.toFixed(1)};

vec3 evalSquircleGeom(vec2 qPlus, float radius) {
    bool xMajor = qPlus.x >= qPlus.y;
    float major = xMajor ? qPlus.x : qPlus.y;
    float minor = xMajor ? qPlus.y : qPlus.x;
    float r = minor / major;
    float r2 = r * r;
    float r3 = r * r2;
    float r4 = r2 * r2;
    float m2 = sqrt(1.0 + r4);
    float m4 = sqrt(m2);
    float invG = inversesqrt(1.0 + r3 * r3);
    float sdCorner = (major * m4 - radius) * (m2 * m4 * invG);
    float minorNorm = r3 * invG;
    vec2 normalDir = xMajor ? vec2(invG, minorNorm) : vec2(minorNorm, invG);
    return vec3(sdCorner, normalDir);
}

float evalSquircleSd(vec2 qPlus, float radius) {
    float major = max(qPlus.x, qPlus.y);
    float minor = min(qPlus.x, qPlus.y);
    float r = minor / major;
    float r2 = r * r;
    float r3 = r * r2;
    float r4 = r2 * r2;
    float m2 = sqrt(1.0 + r4);
    float m4 = sqrt(m2);
    return (major * m4 - radius) * (m2 * m4 * inversesqrt(1.0 + r3 * r3));
}

float edgeCoverage(float sd, vec2 gradient) {
    vec2 projected = abs(gradient) * uPixelSize;
    float rawMajor = max(max(projected.x, projected.y), 1e-5);
    float rawMinor = min(projected.x, projected.y);
    float curveBlend = smoothstep(0.0, 0.35, rawMinor / rawMajor);
    float filterScale = mix(1.0, 1.48, curveBlend);
    float major = rawMajor * filterScale;
    float minor = rawMinor * filterScale;
    float absSd = abs(sd);
    float plateau = (major - minor) * 0.5;
    float coverage;
    if (absSd <= plateau) {
        coverage = 0.5 - sd / major;
    } else {
        float tail = max(0.0, (major + minor) * 0.5 - absSd);
        float triangleArea = tail * tail / (2.0 * major * max(minor, 1e-5));
        coverage = sd > 0.0 ? triangleArea : 1.0 - triangleArea;
    }
    float clampedCov = clamp(coverage, 0.0, 1.0);
    float softCov = clampedCov * clampedCov * (3.0 - 2.0 * clampedCov);
    return mix(clampedCov, softCov, 0.35 * curveBlend);
}

vec2 decodeLut16(vec4 texel) {
    return vec2(dot(texel.rg, DECODE_LUT16), dot(texel.ba, DECODE_LUT16)) - 1.0;
}

vec2 sampleOpticalLut16Row(float u0, float frac, float rowV) {
    vec4 t0 = texture2D(uOpticalLut, vec2(u0, rowV));
    vec4 t1 = texture2D(uOpticalLut, vec2(u0 + uLutScale.y, rowV));
    return mix(decodeLut16(t0), decodeLut16(t1), frac);
}

vec2 sampleOpticalLut16(float depthT) {
    float fIdx = sqrt(clamp(depthT, 0.0, 1.0)) * uLutScale.x;
    float i0 = min(floor(fIdx), uLutScale.x - 1.0);
    float frac = fIdx - i0;
    float u0 = (i0 + 0.5) * uLutScale.y;
    return sampleOpticalLut16Row(u0, frac, 0.25);
}

vec4 evalSvgSurfaceDisplacementTerms(float depthInBezel) {
    float fIdx = sqrt(clamp(depthInBezel, 0.0, 1.0)) * uLutScale.x;
    float i0 = min(floor(fIdx), uLutScale.x - 1.0);
    float frac = fIdx - i0;
    float u0 = (i0 + 0.5) * uLutScale.y;
    vec2 row0 = sampleOpticalLut16Row(u0, frac, 0.25);
    vec2 row1 = sampleOpticalLut16Row(u0, frac, 0.75);
    return vec4(
        row0.y * WEBGL_LUT_UNIT_TAN_SCALE,
        row1.x * WEBGL_LUT_HEIGHT_SCALE,
        row0.x,
        row1.y
    );
}

#if !defined(LG_TRANSFER_BUILD) && !defined(LG_TRANSFER_SAMPLE)
vec4 evalSvgSurfaceDisplacementTermsWithDeriv(
    float depthInBezel,
    out float dUnitTanDDepth,
    out float dHeightDDepth
) {
    float duffyS = sqrt(clamp(depthInBezel, 0.0, 1.0));
    float fIdx = duffyS * uLutScale.x;
    float i0 = min(floor(fIdx), uLutScale.x - 1.0);
    float frac = fIdx - i0;
    float u0 = (i0 + 0.5) * uLutScale.y;
    float u1 = u0 + uLutScale.y;
    vec2 row0Lo = decodeLut16(texture2D(uOpticalLut, vec2(u0, 0.25)));
    vec2 row0Hi = decodeLut16(texture2D(uOpticalLut, vec2(u1, 0.25)));
    vec2 row1Lo = decodeLut16(texture2D(uOpticalLut, vec2(u0, 0.75)));
    vec2 row1Hi = decodeLut16(texture2D(uOpticalLut, vec2(u1, 0.75)));
    vec2 row0 = mix(row0Lo, row0Hi, frac);
    vec2 row1 = mix(row1Lo, row1Hi, frac);
    float chainScale = uLutScale.x / (2.0 * max(duffyS, 0.025));
    dUnitTanDDepth = (row0Hi.y - row0Lo.y) * WEBGL_LUT_UNIT_TAN_SCALE * chainScale;
    dHeightDDepth = (row1Hi.x - row1Lo.x) * WEBGL_LUT_HEIGHT_SCALE * chainScale;
    return vec4(
        row0.y * WEBGL_LUT_UNIT_TAN_SCALE,
        row1.x * WEBGL_LUT_HEIGHT_SCALE,
        row0.x,
        row1.y
    );
}
#endif

vec3 srgbToLinear(vec3 srgbColor) {
    vec3 clampedColor = clamp(srgbColor, 0.0, 1.0);
    return clampedColor * (clampedColor * (clampedColor * 0.305306011 + 0.682171111) + 0.012522878);
}

vec3 linearToSrgb(vec3 linearColor) {
    vec3 safeLinear = max(linearColor, vec3(0.0));
    vec3 root2 = sqrt(safeLinear);
    vec3 root4 = sqrt(root2);
    vec3 root8 = sqrt(root4);
    return clamp(0.662002687 * root2 + 0.684122060 * root4 - 0.323583601 * root8 - 0.022541147 * safeLinear, 0.0, 1.0);
}

vec2 sminPoly(float aDist, float bDist, float kSmooth) {
    float safeK = max(kSmooth, 0.001);
    float h = max(safeK - abs(aDist - bDist), 0.0) / safeK;
    float blended = min(aDist, bDist) - (safeK / 6.0) * h * h * h;
    float weightA = aDist < bDist ? (1.0 - 0.5 * h * h) : (0.5 * h * h);
    return vec2(blended, weightA);
}

float evalAmbientSheen(vec2 uv) {
    vec2 shiftedCenter = vec2(0.34 + uLightTilt.x * 0.20, uLightTilt.y * 0.14);
    float smoothDeltaX = sqrt((uv.x - shiftedCenter.x) * (uv.x - shiftedCenter.x) + 0.015);
    float archTerm = clamp(uv.y * 0.90 + 0.08 + shiftedCenter.y - smoothDeltaX * 0.36, 0.0, 1.0);
    float archTermSq = archTerm * archTerm;
    float topArchSheen = archTermSq * archTerm * (0.82 + 0.18 * archTerm) * 0.19;
    float topBandT = clamp(1.0 - ((1.0 - uv.y + shiftedCenter.y * 0.45) * 3.125), 0.0, 1.0);
    float topStudioBand = topBandT > 0.0 ? pow(topBandT, 1.65) * 0.13 : 0.0;
    float topCatchT = clamp(1.0 - ((1.0 - uv.y + shiftedCenter.y * 0.35) * 9.090909), 0.0, 1.0);
    float topInsetCatchlight = topCatchT > 0.0 ? pow(topCatchT, 2.4) * 0.06 : 0.0;
    float bounceTerm = clamp((0.45 - uv.y - shiftedCenter.y * 0.5) * 2.222222, 0.0, 1.0);
    float bottomBounce = bounceTerm * bounceTerm * (0.83 + 0.17 * bounceTerm) * 0.105;
    return topArchSheen + topStudioBand + topInsetCatchlight + bottomBounce;
}

float evalStudioShade(vec2 uv) {
    float tiltedY = clamp(uv.y + (uv.x - 0.5) * uLightTilt.x * 0.22 + uLightTilt.y * 0.08, 0.0, 1.0);
    return 0.025 * smoothstep(0.58, 0.24, tiltedY) * smoothstep(0.02, 0.24, tiltedY);
}

float compressHighlight(float rawHighlight) {
    float clamped = max(0.0, rawHighlight);
    return clamp(clamped / (1.0 + 0.50 * clamped), 0.0, 0.60);
}

#ifndef LG_TRANSFER_BUILD
vec4 sampleSceneTex(vec2 uv) {
#ifdef LG_WEBGL2
    vec2 gradX = vec2(uUvPerCssPx.x * uPixelSize.x, 0.0);
    vec2 gradY = vec2(0.0, uUvPerCssPx.y * uPixelSize.y);
    return textureGrad(uSceneTex, uv, gradX, gradY);
#else
    return texture2D(uSceneTex, uv);
#endif
}

vec4 sampleSceneTexAniso(vec2 uv, vec2 radialDir, float radialScale) {
#ifdef LG_WEBGL2
    float radialStretch = clamp(radialScale, 1.0, 5.5) - 1.0;
    vec2 jacobianX = vec2(
        1.0 + radialStretch * radialDir.x * radialDir.x,
        radialStretch * radialDir.x * radialDir.y
    ) * (uPixelSize.x * uUvPerCssPx);
    vec2 jacobianY = vec2(
        radialStretch * radialDir.x * radialDir.y,
        1.0 + radialStretch * radialDir.y * radialDir.y
    ) * (uPixelSize.y * uUvPerCssPx);
    return textureGrad(uSceneTex, uv, jacobianX, jacobianY);
#else
    return texture2D(uSceneTex, uv);
#endif
}

vec4 sampleSceneTexFootprint(vec2 uv, vec2 footprintUv) {
#ifdef LG_WEBGL2
    vec2 baseGrad = uUvPerCssPx * uPixelSize;
    vec2 grad = max(baseGrad, footprintUv);
    return textureGrad(uSceneTex, uv, vec2(grad.x, 0.0), vec2(0.0, grad.y));
#else
    return texture2D(uSceneTex, uv);
#endif
}

vec3 sampleGaussian13Tap(vec2 baseUv, vec2 basis1, vec2 basis2, vec2 mipFootprint, bool clampUv) {
    vec2 ring1A = basis1 * 1.22474487;
    vec2 ring1B = basis2 * 1.22474487;
    vec2 diagPlus = (basis1 + basis2) * 1.73205081;
    vec2 diagMinus = (basis1 - basis2) * 1.73205081;
    vec2 ring3A = basis1 * 3.0;
    vec2 ring3B = basis2 * 3.0;
    vec2 centerUv = clampUv ? clamp(baseUv, 0.002, 0.998) : baseUv;
    vec3 center = srgbToLinear(sampleSceneTexFootprint(centerUv, mipFootprint * 0.42).rgb);
    vec2 ring1P = baseUv + ring1A;
    vec2 ring1M = baseUv - ring1A;
    vec2 ring1VP = baseUv + ring1B;
    vec2 ring1VM = baseUv - ring1B;
    vec2 diagP1 = baseUv + diagPlus;
    vec2 diagM1 = baseUv - diagPlus;
    vec2 diagP2 = baseUv + diagMinus;
    vec2 diagM2 = baseUv - diagMinus;
    vec2 outerP1 = baseUv + ring3A;
    vec2 outerM1 = baseUv - ring3A;
    vec2 outerP2 = baseUv + ring3B;
    vec2 outerM2 = baseUv - ring3B;
    if (clampUv) {
        ring1P = clamp(ring1P, 0.002, 0.998);
        ring1M = clamp(ring1M, 0.002, 0.998);
        ring1VP = clamp(ring1VP, 0.002, 0.998);
        ring1VM = clamp(ring1VM, 0.002, 0.998);
        diagP1 = clamp(diagP1, 0.002, 0.998);
        diagM1 = clamp(diagM1, 0.002, 0.998);
        diagP2 = clamp(diagP2, 0.002, 0.998);
        diagM2 = clamp(diagM2, 0.002, 0.998);
        outerP1 = clamp(outerP1, 0.002, 0.998);
        outerM1 = clamp(outerM1, 0.002, 0.998);
        outerP2 = clamp(outerP2, 0.002, 0.998);
        outerM2 = clamp(outerM2, 0.002, 0.998);
    }
    vec3 ring1Sum =
        srgbToLinear(sampleSceneTexFootprint(ring1P, mipFootprint).rgb) +
        srgbToLinear(sampleSceneTexFootprint(ring1M, mipFootprint).rgb) +
        srgbToLinear(sampleSceneTexFootprint(ring1VP, mipFootprint).rgb) +
        srgbToLinear(sampleSceneTexFootprint(ring1VM, mipFootprint).rgb);
    vec3 ring2Sum =
        srgbToLinear(sampleSceneTexFootprint(diagP1, mipFootprint * 1.15).rgb) +
        srgbToLinear(sampleSceneTexFootprint(diagM1, mipFootprint * 1.15).rgb) +
        srgbToLinear(sampleSceneTexFootprint(diagP2, mipFootprint * 1.15).rgb) +
        srgbToLinear(sampleSceneTexFootprint(diagM2, mipFootprint * 1.15).rgb);
    vec3 ring3Sum =
        srgbToLinear(sampleSceneTexFootprint(outerP1, mipFootprint * 1.35).rgb) +
        srgbToLinear(sampleSceneTexFootprint(outerM1, mipFootprint * 1.35).rgb) +
        srgbToLinear(sampleSceneTexFootprint(outerP2, mipFootprint * 1.35).rgb) +
        srgbToLinear(sampleSceneTexFootprint(outerM2, mipFootprint * 1.35).rgb);
    return linearToSrgb(
        center * 0.14814815 + ring1Sum * 0.17777778 + ring2Sum * 0.02777778 + ring3Sum * 0.00740741
    );
}
#endif

#if defined(LG_SAMPLE_BLUR) || defined(LG_INTERIOR_PASS) || defined(LG_SAMPLE_HOLLOW) || (!defined(LG_TRANSFER_BUILD) && !defined(LG_TRANSFER_SAMPLE))
vec3 sampleInteriorBlur5Tap(bool clampUv) {
    vec2 step1 = uBlurOffset1 * 1.73205081;
    vec2 step2 = uBlurOffset2 * 1.73205081;
    vec2 blurFootprint = max(abs(uBlurOffset1), abs(uBlurOffset2)) * 0.58;
    vec2 tap1P = vSceneUv + step1;
    vec2 tap1M = vSceneUv - step1;
    vec2 tap2P = vSceneUv + step2;
    vec2 tap2M = vSceneUv - step2;
    if (clampUv) {
        vec3 centerG = srgbToLinear(sampleSceneTexFootprint(clamp(vSceneUv, 0.002, 0.998), blurFootprint * 0.38).rgb);
        vec3 outerSum =
            srgbToLinear(sampleSceneTexFootprint(clamp(tap1P, 0.002, 0.998), blurFootprint).rgb) +
            srgbToLinear(sampleSceneTexFootprint(clamp(tap1M, 0.002, 0.998), blurFootprint).rgb) +
            srgbToLinear(sampleSceneTexFootprint(clamp(tap2P, 0.002, 0.998), blurFootprint).rgb) +
            srgbToLinear(sampleSceneTexFootprint(clamp(tap2M, 0.002, 0.998), blurFootprint).rgb);
        return linearToSrgb(centerG * 0.33333333 + outerSum * 0.16666667);
    }
    vec3 centerG = srgbToLinear(sampleSceneTexFootprint(vSceneUv, blurFootprint * 0.38).rgb);
    vec3 outerSum =
        srgbToLinear(sampleSceneTexFootprint(tap1P, blurFootprint).rgb) +
        srgbToLinear(sampleSceneTexFootprint(tap1M, blurFootprint).rgb) +
        srgbToLinear(sampleSceneTexFootprint(tap2P, blurFootprint).rgb) +
        srgbToLinear(sampleSceneTexFootprint(tap2M, blurFootprint).rgb);
    return linearToSrgb(centerG * 0.33333333 + outerSum * 0.16666667);
}

vec3 sampleInteriorBlurScaled(float blurScale, bool clampUv) {
    vec2 basis1 = uBlurOffset1 * blurScale;
    vec2 basis2 = uBlurOffset2 * blurScale;
    if (dot(basis1, basis1) + dot(basis2, basis2) <= 1e-12) {
        return sampleSceneTex(clampUv ? clamp(vSceneUv, 0.002, 0.998) : vSceneUv).rgb;
    }
    vec2 sigmaUv = sqrt(basis1 * basis1 + basis2 * basis2);
    vec2 sigmaCss = sigmaUv / max(uUvPerCssPx, vec2(1e-6));
    if (max(sigmaCss.x, sigmaCss.y) <= 0.85 && abs(blurScale - 1.0) < 0.01) {
        return sampleInteriorBlur5Tap(clampUv);
    }
    vec2 blurFootprint = max(abs(basis1), abs(basis2)) * 0.58;
    return sampleGaussian13Tap(vSceneUv, basis1, basis2, blurFootprint, clampUv);
}
#endif

#if defined(LG_SPECIALIZED) && (defined(LG_SAMPLE_BLUR) || defined(LG_SAMPLE_HOLLOW)) && !defined(LG_TRANSFER_BUILD)
vec3 sampleInteriorBlur() {
#if defined(LG_NO_INTERIOR_FASTPATH)
    return sampleInteriorBlurScaled(uInteriorBlurScale, true);
#else
    return sampleInteriorBlurScaled(uInteriorBlurScale, uDirectBlurClamp > 0.5);
#endif
}
#endif

#if !defined(LG_TRANSFER_BUILD) && (!defined(LG_TRANSFER_SAMPLE) || defined(LG_SAMPLE_CHROMA))
vec3 sampleSpectralCenter(
    vec2 rayUv,
    vec2 chromaR,
    vec2 chromaB,
    vec3 centerG,
    float chromaMix,
    float dispersionPxSq,
    vec2 radialDir,
    float radialScale
) {
    if (chromaMix <= 0.0) return centerG;
    vec2 uvR = clamp(rayUv - chromaR, 0.002, 0.998);
    vec2 uvB = clamp(rayUv + chromaB, 0.002, 0.998);
    float redSample = sampleSceneTexAniso(uvR, radialDir, radialScale).r;
    float blueSample = sampleSceneTexAniso(uvB, radialDir, radialScale).b;
    vec3 dualDispersed = vec3(redSample, centerG.g, blueSample);
    if (dispersionPxSq <= 2.25) {
        return mix(centerG, dualDispersed, chromaMix);
    }
    vec2 uvY = clamp(rayUv - chromaR * 0.35, 0.002, 0.998);
    vec2 uvC = clamp(rayUv + chromaB * 0.44, 0.002, 0.998);
    vec2 sampleY = sampleSceneTexAniso(uvY, radialDir, radialScale).rg;
    vec2 sampleC = sampleSceneTexAniso(uvC, radialDir, radialScale).gb;
    vec3 dualLin = srgbToLinear(dualDispersed);
    vec3 sampleYLin = srgbToLinear(vec3(sampleY, 0.0));
    vec3 sampleCLin = srgbToLinear(vec3(0.0, sampleC));
    vec3 quadDispersed = linearToSrgb(vec3(
        dualLin.r * 0.62 + sampleYLin.r * 0.38,
        sampleYLin.g * 0.22 + dualLin.g * 0.56 + sampleCLin.g * 0.22,
        sampleCLin.b * 0.38 + dualLin.b * 0.62
    ));
    float quadBlend = smoothstep(2.25, 6.25, dispersionPxSq);
    return mix(centerG, mix(dualDispersed, quadDispersed, quadBlend), chromaMix);
}

vec3 sampleBlurredCauchySpectrum(
    vec2 rayUv,
    vec2 chromaR,
    vec2 chromaB,
    vec2 tap1,
    vec2 tap2,
    vec3 baseColor,
    float dispersionPxSq
) {
    vec2 uvY = clamp(rayUv - chromaR * 0.35, 0.002, 0.998);
    vec2 uvC = clamp(rayUv + chromaB * 0.44, 0.002, 0.998);
#ifdef LG_WEBGL2
    vec2 baseGradX = vec2((uSceneRect.z / max(1.0, uSize.x)) * uPixelSize.x, 0.0);
    vec2 baseGradY = vec2(0.0, (uSceneRect.w / max(1.0, uSize.y)) * uPixelSize.y);
    float spanX = max(abs(tap1.x), abs(tap2.x));
    float spanY = max(abs(tap1.y), abs(tap2.y));
    vec2 specGradX = vec2(max(spanX * 1.45, baseGradX.x), 0.0);
    vec2 specGradY = vec2(0.0, max(spanY * 1.45, baseGradY.y));
    vec2 sampleY = textureGrad(uSceneTex, uvY, specGradX, specGradY).rg;
    vec2 sampleC = textureGrad(uSceneTex, uvC, specGradX, specGradY).gb;
#else
    vec2 sampleY = sampleSceneTex(uvY).rg;
    vec2 sampleC = sampleSceneTex(uvC).gb;
#endif
    vec3 baseLin = srgbToLinear(baseColor);
    vec3 sampleYLin = srgbToLinear(vec3(sampleY, 0.0));
    vec3 sampleCLin = srgbToLinear(vec3(0.0, sampleC));
    vec3 quadDispersed = linearToSrgb(vec3(
        baseLin.r * 0.62 + sampleYLin.r * 0.38,
        sampleYLin.g * 0.22 + baseLin.g * 0.56 + sampleCLin.g * 0.22,
        sampleCLin.b * 0.38 + baseLin.b * 0.62
    ));
    float quadBlend = smoothstep(2.25, 6.25, dispersionPxSq);
    return mix(baseColor, quadDispersed, quadBlend);
}

vec2 sampleSpectralBlur5Tap(
    vec2 rayUv,
    vec2 chromaR,
    vec2 chromaB,
    vec2 tap1,
    vec2 tap2,
    float centerWeight,
    float crossWeight
) {
    vec2 uvR = rayUv - chromaR;
    vec2 uvB = rayUv + chromaB;
#ifdef LG_WEBGL2
    vec2 baseGradX = vec2((uSceneRect.z / max(1.0, uSize.x)) * uPixelSize.x, 0.0);
    vec2 baseGradY = vec2(0.0, (uSceneRect.w / max(1.0, uSize.y)) * uPixelSize.y);
    float spanX = max(abs(tap1.x), abs(tap2.x));
    float spanY = max(abs(tap1.y), abs(tap2.y));
    if (centerWeight >= 0.26) {
        vec2 blurGradX = vec2(max(spanX * 1.45, baseGradX.x), 0.0);
        vec2 blurGradY = vec2(0.0, max(spanY * 1.45, baseGradY.y));
        float redBlur = textureGrad(uSceneTex, clamp(uvR, 0.002, 0.998), blurGradX, blurGradY).r;
        float blueBlur = textureGrad(uSceneTex, clamp(uvB, 0.002, 0.998), blurGradX, blurGradY).b;
        return vec2(redBlur, blueBlur);
    }
    vec2 dipoleStepA = tap1 * 0.72;
    vec2 dipoleStepB = tap2 * 0.72;
    vec2 dipoleGradX = vec2(max(spanX * 0.95, baseGradX.x), 0.0);
    vec2 dipoleGradY = vec2(0.0, max(spanY * 0.95, baseGradY.y));
    float redBlur = 0.25 * (
        textureGrad(uSceneTex, clamp(uvR + dipoleStepA, 0.002, 0.998), dipoleGradX, dipoleGradY).r +
        textureGrad(uSceneTex, clamp(uvR - dipoleStepA, 0.002, 0.998), dipoleGradX, dipoleGradY).r +
        textureGrad(uSceneTex, clamp(uvR + dipoleStepB, 0.002, 0.998), dipoleGradX, dipoleGradY).r +
        textureGrad(uSceneTex, clamp(uvR - dipoleStepB, 0.002, 0.998), dipoleGradX, dipoleGradY).r
    );
    float blueBlur = 0.25 * (
        textureGrad(uSceneTex, clamp(uvB + dipoleStepA, 0.002, 0.998), dipoleGradX, dipoleGradY).b +
        textureGrad(uSceneTex, clamp(uvB - dipoleStepA, 0.002, 0.998), dipoleGradX, dipoleGradY).b +
        textureGrad(uSceneTex, clamp(uvB + dipoleStepB, 0.002, 0.998), dipoleGradX, dipoleGradY).b +
        textureGrad(uSceneTex, clamp(uvB - dipoleStepB, 0.002, 0.998), dipoleGradX, dipoleGradY).b
    );
    return vec2(redBlur, blueBlur);
#else
    float redBlur =
        sampleSceneTex(clamp(uvR, 0.002, 0.998)).r * centerWeight +
        (sampleSceneTex(clamp(uvR + tap1, 0.002, 0.998)).r +
         sampleSceneTex(clamp(uvR - tap1, 0.002, 0.998)).r +
         sampleSceneTex(clamp(uvR + tap2, 0.002, 0.998)).r +
         sampleSceneTex(clamp(uvR - tap2, 0.002, 0.998)).r) * crossWeight;
    float blueBlur =
        sampleSceneTex(clamp(uvB, 0.002, 0.998)).b * centerWeight +
        (sampleSceneTex(clamp(uvB + tap1, 0.002, 0.998)).b +
         sampleSceneTex(clamp(uvB - tap1, 0.002, 0.998)).b +
         sampleSceneTex(clamp(uvB + tap2, 0.002, 0.998)).b +
         sampleSceneTex(clamp(uvB - tap2, 0.002, 0.998)).b) * crossWeight;
    return vec2(redBlur, blueBlur);
#endif
}
#endif

#if !defined(LG_TRANSFER_BUILD) && (!defined(LG_TRANSFER_SAMPLE) || defined(LG_SAMPLE_BLUR) || defined(LG_SAMPLE_CLEAR))
vec3 applySceneSharpening(vec2 rayUv, vec3 centerColor, vec2 sharpStep, float sharpness) {
    if (sharpness <= 0.0001) return centerColor;
    vec3 tapN = sampleSceneTex(clamp(rayUv + vec2(0.0, sharpStep.y), 0.002, 0.998)).rgb;
    vec3 tapS = sampleSceneTex(clamp(rayUv - vec2(0.0, sharpStep.y), 0.002, 0.998)).rgb;
    vec3 tapE = sampleSceneTex(clamp(rayUv + vec2(sharpStep.x, 0.0), 0.002, 0.998)).rgb;
    vec3 tapW = sampleSceneTex(clamp(rayUv - vec2(sharpStep.x, 0.0), 0.002, 0.998)).rgb;
    vec3 neighborAvg = (tapN + tapS + tapE + tapW) * 0.25;
    vec3 neighborMin = min(centerColor, min(min(tapN, tapS), min(tapE, tapW)));
    vec3 neighborMax = max(centerColor, max(max(tapN, tapS), max(tapE, tapW)));
    vec3 detail = centerColor - neighborAvg;
    float haloMargin = 0.04 * sharpness;
    return clamp(
        centerColor + detail * (sharpness * 0.45),
        max(vec3(0.0), neighborMin - haloMargin),
        min(vec3(1.0), neighborMax + haloMargin)
    );
}

vec3 sampleBorderScene(
    vec2 rayUv,
    vec2 dispUv,
    float chromaSpread,
    vec2 blurUv,
    vec2 sharpStep,
    float chromaMix,
    float dispersionPxSq,
    float sharpness,
    vec2 radialDir,
    float radialScale
) {
    vec2 uvG = clamp(rayUv, 0.002, 0.998);
#if !defined(LG_TRANSFER_SAMPLE) || defined(LG_SAMPLE_CHROMA)
    vec2 chromaR = vec2(0.0);
    vec2 chromaB = vec2(0.0);
    if (chromaMix > 0.0) {
        chromaR = dispUv * min(chromaSpread * ${CHROMATIC_RED_SHIFT_RATIO.toFixed(2)}, 1.0);
        chromaB = dispUv * (chromaSpread * ${CHROMATIC_BLUE_SHIFT_RATIO.toFixed(2)});
    }
#endif
    float blurExtent = max(blurUv.x, blurUv.y);
    if (blurExtent <= 0.00001) {
        vec3 filteredG = sampleSceneTexAniso(uvG, radialDir, radialScale).rgb;
        float compressionSuppress = smoothstep(1.25, 3.2, radialScale);
#ifndef LG_WEBGL2
        if (uHighlight.w <= 0.0001 && compressionSuppress > 0.01) {
            vec2 radialStep = radialDir * sharpStep * (0.65 * compressionSuppress);
            vec3 radialPair = linearToSrgb(
                0.5 * (
                    srgbToLinear(sampleSceneTex(clamp(uvG + radialStep, 0.002, 0.998)).rgb) +
                    srgbToLinear(sampleSceneTex(clamp(uvG - radialStep, 0.002, 0.998)).rgb)
                )
            );
            filteredG = mix(filteredG, radialPair, compressionSuppress * 0.65);
        }
#endif
        float effectiveSharpness = (uHighlight.w > 0.0001 ? sharpness * 0.55 : sharpness) * (1.0 - compressionSuppress * 0.85);
        vec3 crispG = effectiveSharpness > 0.005
            ? applySceneSharpening(uvG, filteredG, sharpStep, effectiveSharpness)
            : filteredG;
#if !defined(LG_TRANSFER_SAMPLE) || defined(LG_SAMPLE_CHROMA)
        if (chromaMix <= 0.0) return crispG;
        vec3 spectral = sampleSpectralCenter(
            rayUv,
            chromaR,
            chromaB,
            filteredG,
            chromaMix,
            dispersionPxSq,
            radialDir,
            radialScale
        );
        float greenDelta = crispG.g - filteredG.g;
        return clamp(mix(crispG + (spectral - filteredG), spectral + vec3(0.0, greenDelta, 0.0), chromaMix), 0.0, 1.0);
#else
        return crispG;
#endif
    }

    vec2 sigmaCss = blurUv / max(uUvPerCssPx, vec2(1e-6));
    vec2 basis1 = vec2(blurUv.x * 0.9299, blurUv.y * 0.3676);
    vec2 basis2 = vec2(-blurUv.x * 0.3676, blurUv.y * 0.9299);
    if (max(sigmaCss.x, sigmaCss.y) <= 0.85) {
        vec2 tap1 = basis1 * 0.88;
        vec2 tap2 = basis2 * 0.88;
        vec2 smallFootprint = max(abs(tap1), abs(tap2)) * 0.52;
        vec3 crossSum =
            srgbToLinear(sampleSceneTexFootprint(clamp(uvG + tap1, 0.002, 0.998), smallFootprint).rgb) +
            srgbToLinear(sampleSceneTexFootprint(clamp(uvG - tap1, 0.002, 0.998), smallFootprint).rgb) +
            srgbToLinear(sampleSceneTexFootprint(clamp(uvG + tap2, 0.002, 0.998), smallFootprint).rgb) +
            srgbToLinear(sampleSceneTexFootprint(clamp(uvG - tap2, 0.002, 0.998), smallFootprint).rgb);
        vec3 baseSmall = linearToSrgb(
            srgbToLinear(sampleSceneTexFootprint(uvG, smallFootprint * 0.4).rgb) * 0.28 + crossSum * 0.18
        );
        vec3 smallSample = baseSmall;
#if !defined(LG_TRANSFER_SAMPLE) || defined(LG_SAMPLE_CHROMA)
        if (chromaMix > 0.0) {
            vec2 dispersedRb = sampleSpectralBlur5Tap(rayUv, chromaR, chromaB, tap1, tap2, 0.28, 0.18);
            vec3 dualBlur = vec3(dispersedRb.x, baseSmall.g, dispersedRb.y);
            if (dispersionPxSq > 2.25) {
                dualBlur = sampleBlurredCauchySpectrum(rayUv, chromaR, chromaB, tap1, tap2, dualBlur, dispersionPxSq);
            }
            smallSample = mix(baseSmall, dualBlur, chromaMix);
        }
#endif
        return smallSample;
    }

    vec2 blurFootprint = max(abs(basis1), abs(basis2)) * 0.58;
    vec3 base = sampleGaussian13Tap(uvG, basis1, basis2, blurFootprint, true);
    vec3 blurredSample = base;
#if !defined(LG_TRANSFER_SAMPLE) || defined(LG_SAMPLE_CHROMA)
    if (chromaMix > 0.0) {
        vec2 dispersedRb = sampleSpectralBlur5Tap(rayUv, chromaR, chromaB, basis1 * 1.15, basis2 * 1.15, 0.18, 0.115);
        vec3 dualLarge = vec3(dispersedRb.x, base.g, dispersedRb.y);
        if (dispersionPxSq > 2.25) {
            dualLarge = sampleBlurredCauchySpectrum(rayUv, chromaR, chromaB, basis1 * 1.15, basis2 * 1.15, dualLarge, dispersionPxSq);
        }
        blurredSample = mix(base, dualLarge, chromaMix);
    }
#endif
    return blurredSample;
}
#endif

float evalSpecularLobe(vec3 normal, vec3 halfVec) {
    float ndoth = clamp(dot(normal, halfVec), 0.0, 1.0);
    float ndothSq = ndoth * ndoth;
    float ndothQuad = ndothSq * ndothSq;
    return (ndothQuad * ndothQuad) / (12.0 - 11.0 * ndothSq);
}

#if !defined(LG_TRANSFER_BUILD) && (defined(LG_INTERIOR_PASS) || defined(LG_SAMPLE_HOLLOW) || !defined(LG_TRANSFER_SAMPLE) || defined(LG_SAMPLE_BLUR) || defined(LG_SAMPLE_CLEAR))
vec3 sampleSharpInterior(vec2 sceneUv, vec3 centerColor, float sharpness, bool isBlurred) {
    if (sharpness <= 0.0001) return centerColor;
    vec2 sharpStep = uUvPerCssPx * 0.65;
    vec2 clampedUv = clamp(sceneUv, 0.002, 0.998);
    if (!isBlurred) {
        return applySceneSharpening(clampedUv, centerColor, sharpStep, sharpness);
    }
    if (max(uBezelBlurUv.x, uBezelBlurUv.y) <= 0.00001) {
        return applySceneSharpening(clampedUv, centerColor, sharpStep, sharpness * 0.55);
    }
    return centerColor;
}
#endif

float spectralMix(vec2 shiftPx) {
    return smoothstep(0.0625, 0.5625, dot(shiftPx, shiftPx));
}

float computeWhiteRimFactor(
    float baseRimTerms,
    float ambientSheen,
    float ambientSheenScale,
    float sheenWeight
) {
    float rawRim = max(0.0, baseRimTerms * min(1.0, uHighlight.x * 2.5) * 1.15);
    float rimHighlight = clamp(rawRim / (1.0 + 0.18 * rawRim), 0.0, 1.0);
    float sheenHighlight = compressHighlight(ambientSheen * ambientSheenScale * uHighlight.x) * sheenWeight;
    return clamp(max(rimHighlight, sheenHighlight), 0.0, 1.0);
}

#if !defined(LG_TRANSFER_BUILD) && !defined(LG_SAMPLE_NO_SCENE)
vec3 applyHollowCoreVibrancy(vec3 sceneColor, float coreBlend) {
    if (coreBlend <= 0.001 || uSaturation >= 0.0) {
        return sceneColor;
    }
    float existingFrost = smoothstep(0.0, 3.2, uHighlight.w);
    float extraFrost = max(0.0, coreBlend - existingFrost);
    if (extraFrost <= 0.001) {
        return sceneColor;
    }
    vec3 linearScene = srgbToLinear(sceneColor);
    float linearLuma = dot(linearScene, vec3(0.2126, 0.7152, 0.0722));
    float maxCh = max(linearScene.r, max(linearScene.g, linearScene.b));
    float minCh = min(linearScene.r, min(linearScene.g, linearScene.b));
    float softSat = mix(1.0, 1.68, 1.0 - 0.34 * (maxCh - minCh));
    vec3 frostedLinear = max(vec3(0.0), mix(vec3(linearLuma), linearScene, softSat)) * 1.03;
    return linearToSrgb(mix(linearScene, frostedLinear, extraFrost));
}

vec4 applyGlassOpticalMedium(
    vec3 sceneColor,
    vec2 frameUv,
    vec2 domeNormalXy,
    float fresnelCosI,
    float depthInBezel,
    float surfaceHeight,
    float bezel
) {
    vec3 sceneLin = srgbToLinear(sceneColor);
    float lumaLin = dot(sceneLin, vec3(0.2126, 0.7152, 0.0722));
    float srgbLuma = dot(sceneColor, vec3(0.2126, 0.7152, 0.0722));

    vec3 vibrantLin;
    if (uSaturation < 0.0) {
        float frostFactor = smoothstep(0.0, 3.2, uHighlight.w);
        float maxCh = max(sceneLin.r, max(sceneLin.g, sceneLin.b));
        float minCh = min(sceneLin.r, min(sceneLin.g, sceneLin.b));
        float chromaLevel = maxCh - minCh;
        float targetSat = mix(1.05, 1.72, frostFactor);
        float softSat = mix(1.0, targetSat, 1.0 - 0.34 * chromaLevel);
        vibrantLin = max(vec3(0.0), mix(vec3(lumaLin), sceneLin, softSat)) * (1.0 + 0.032 * frostFactor);
    } else if (uSaturation == 1.0) {
        vibrantLin = sceneLin;
    } else {
        vibrantLin = srgbToLinear(clamp(mix(vec3(srgbLuma), sceneColor, uSaturation), 0.0, 1.0));
    }

    vec2 reflOffsetUv = domeNormalXy * (uUvPerCssPx * (bezel * 1.35 + uOptical.y * 0.22));
    vec2 envUv = clamp(vSceneUv + reflOffsetUv, 0.004, 0.996);
    vec2 envFootprint = uUvPerCssPx * max(16.0, max(bezel * 1.25, min(uSize.x, uSize.y) * 0.22));
    vec3 envLin = srgbToLinear(sampleSceneTexFootprint(envUv, envFootprint).rgb);
    float envLumaLin = dot(envLin, vec3(0.2126, 0.7152, 0.0722));
    float localLumaLin = mix(lumaLin, envLumaLin, 0.65);

    float safeIor = max(1.01, uOptical.x);
    float sinTSq = max(0.0, 1.0 - fresnelCosI * fresnelCosI) / (safeIor * safeIor);
    float cosT = sqrt(max(0.16, 1.0 - sinTSq));
    float interiorRefThickness = max(1.0, uOptical.y + bezel);
    float localPathThickness = (uOptical.y + bezel * clamp(surfaceHeight, 0.0, 1.25)) / cosT;
    float relativePath = depthInBezel < 0.999
        ? clamp(localPathThickness / interiorRefThickness, 0.62, 2.15)
        : 1.0;

    vec3 tintLin = srgbToLinear(uTint.rgb);
    vec3 baseTransmittance = max(uMedium.rgb, vec3(1e-4));
    vec3 pathTransmittance = depthInBezel < 0.999 && uTint.a > 0.001
        ? pow(baseTransmittance, vec3(relativePath))
        : uMedium.rgb;
    float baseScatter = clamp(uMedium.a, 0.0, 0.92);
    float pathScatter = depthInBezel < 0.999 && baseScatter > 0.001
        ? 1.0 - pow(max(1.0 - baseScatter, 1e-4), mix(1.0, relativePath, 0.45))
        : baseScatter;

    float darkAdapt = 1.0 - smoothstep(0.025, 0.24, localLumaLin);
    float brightAdapt = smoothstep(0.52, 0.90, localLumaLin);
    float whiteTintMask = smoothstep(0.60, 0.92, dot(uTint.rgb, vec3(0.3333)));
    float adaptStrength = clamp(max(uTint.a * 1.4, uHighlight.x * 0.35), 0.0, 1.0);
    float adaptedScatter = pathScatter * mix(1.0, 0.62, darkAdapt * whiteTintMask);
    float brightDensity = 1.0 - 0.045 * brightAdapt * adaptStrength;
    float darkClarity = 1.0 + 0.07 * darkAdapt * adaptStrength;
    vec3 transmittedLin = vibrantLin * pathTransmittance * (brightDensity * darkClarity)
        + tintLin * adaptedScatter
        + vec3(0.014, 0.016, 0.020) * (darkAdapt * adaptStrength * mix(0.25, 1.0, uTint.a));

    if (depthInBezel < 0.999 && uHighlight.x > 0.001) {
        vec2 causticAxis = normalize(vec2(-0.18 + uLightTilt.x * 0.35, -0.98 + uLightTilt.y * 0.35));
        float causticAlign = max(0.0, dot(domeNormalXy, causticAxis));
        float meniscusBody = smoothstep(0.12, 0.38, depthInBezel) * (1.0 - smoothstep(0.55, 0.96, depthInBezel));
        float curvatureFocus = smoothstep(0.15, 0.72, 1.0 - fresnelCosI);
        float causticGain = causticAlign * causticAlign * meniscusBody * curvatureFocus * min(1.0, uHighlight.x) * 0.16;
        transmittedLin *= (1.0 + causticGain * (0.45 + 0.55 * smoothstep(0.04, 0.45, lumaLin)));
    }

    float reflIor = clamp(uOptical.x, 1.32, 1.56);
    float reflSinTSq = max(0.0, 1.0 - fresnelCosI * fresnelCosI) / (reflIor * reflIor);
    float reflCosT = sqrt(max(0.0, 1.0 - reflSinTSq));
    float reflRs = (fresnelCosI - reflIor * reflCosT) / max(1e-5, fresnelCosI + reflIor * reflCosT);
    float reflRp = (reflCosT - reflIor * fresnelCosI) / max(1e-5, reflCosT + reflIor * fresnelCosI);
    float sceneFresnel = 0.5 * (reflRs * reflRs + reflRp * reflRp);
    float bodyReflectMask = depthInBezel < 0.999 ? smoothstep(0.06, 0.24, depthInBezel) : 1.0;
    float reflectWeight = clamp(
        sceneFresnel * mix(0.65, 0.42, depthInBezel) * bodyReflectMask * min(1.0, uHighlight.x * 1.15),
        0.0,
        0.30
    );
    float skyGradient = smoothstep(0.20, 0.95, clamp(frameUv.y + domeNormalXy.y * 0.35 + uLightTilt.y * 0.15, 0.0, 1.0));
    vec3 envReflectLin = envLin * (0.92 + 0.18 * skyGradient) + vec3(0.035) * (skyGradient * (0.35 + 0.65 * envLumaLin));
    vec3 opticalLin = transmittedLin * (1.0 - reflectWeight) + envReflectLin * reflectWeight;

    return vec4(linearToSrgb(opticalLin), srgbLuma);
}

vec3 compositeInteriorScene(vec3 sceneColor, vec2 frameUv, float ambientSheen, float studioShade) {
    vec3 activeScene = applyHollowCoreVibrancy(sceneColor, uHollow);
    vec4 medium = applyGlassOpticalMedium(activeScene, frameUv, vec2(0.0), 1.0, 1.0, 1.0, 1.0);
    float lumaScale = smoothstep(0.10, 0.55, medium.a);
    vec3 shadedMedium = medium.rgb * (1.0 - studioShade * lumaScale * min(1.0, uHighlight.x * 1.4));
    float ambientSheenScale = mix(0.48, 1.0, smoothstep(0.06, 0.44, medium.a));
    float effectiveHighlight = compressHighlight((ambientSheen * ambientSheenScale) * uHighlight.x);
    return clamp(mix(shadedMedium, vec3(1.0), effectiveHighlight * 0.42), 0.0, 1.0);
}

vec3 compositeBorderScene(
    vec3 sceneColor,
    vec2 frameUv,
    vec2 domeNormalXy,
    float fresnelCosI,
    float depthInBezel,
    float surfaceHeight,
    float bezel,
    float ambientSheen,
    float studioShade,
    float baseRimTerms,
    float outerStroke,
    float additiveGlow,
    vec3 interferenceTint
) {
    vec4 medium = applyGlassOpticalMedium(
        sceneColor,
        frameUv,
        domeNormalXy,
        fresnelCosI,
        depthInBezel,
        surfaceHeight,
        bezel
    );
    float lumaScale = smoothstep(0.10, 0.55, medium.a);
    vec3 shadedMedium = medium.rgb * (1.0 - studioShade * lumaScale * min(1.0, uHighlight.x * 1.4));
    float ambientSheenScale = mix(0.48, 1.0, smoothstep(0.06, 0.44, medium.a));
    float whiteRimFactor = computeWhiteRimFactor(baseRimTerms, ambientSheen, ambientSheenScale, 0.42);
    vec3 framedScene = mix(shadedMedium, vec3(0.0), outerStroke * (1.0 - whiteRimFactor) * 0.42 * uHighlight.z);
    vec3 litColor = mix(framedScene, vec3(1.0), whiteRimFactor);
    vec3 specularBoost = (vec3(1.0) - litColor * 0.35) * (additiveGlow * uHighlight.x);
    return clamp(litColor + specularBoost + interferenceTint, 0.0, 1.0);
}
#endif

void main() {
    vec2 frameUv = vUv;
#ifdef LG_TRANSFER_BUILD
    if (uTransferLayout.w > 0.0) {
        highp ivec4 layoutPx = ivec4(uTransferLayout);
        highp ivec2 pixel = ivec2(gl_FragCoord.xy);
        if (pixel.y >= 2 * layoutPx.w) {
            highp int index = (pixel.y - 2 * layoutPx.w) * layoutPx.x + pixel.x;
            highp int stripWidth = 2 * layoutPx.z;
            pixel = ivec2(index % stripWidth, layoutPx.w + index / stripWidth);
            if (pixel.x >= layoutPx.z) pixel.x += layoutPx.x - stripWidth;
        } else if (pixel.y >= layoutPx.w) {
            pixel.y += layoutPx.y - 2 * layoutPx.w;
        }
        frameUv = (vec2(pixel) + 0.5) / uTransferLayout.xy;
    }
#endif
#ifdef LG_INTERIOR_PASS
    vec3 interiorScene = sampleSharpInterior(
        vSceneUv,
        sampleInteriorBlurScaled(1.0, uDirectBlurClamp > 0.5),
        uHollow > 0.5 ? 0.0 : uSharpness,
        uHighlight.w > 0.00001 || uHollow > 0.5
    );
    gl_FragColor = vec4(compositeInteriorScene(interiorScene, frameUv, evalAmbientSheen(frameUv), evalStudioShade(frameUv)), 1.0);
    return;
#endif
#ifndef LG_TRANSFER_SAMPLE
    float edgeAaLimit = 0.78 * length(uPixelSize);
#endif
#if defined(LG_SPECIALIZED) && !defined(LG_NO_INTERIOR_FASTPATH)
    vec2 halfExtents = uSize * 0.5;
    vec2 pt = (frameUv - 0.5) * uSize;
    float radius = clamp(uGeom.z, 0.0, min(halfExtents.x, halfExtents.y));
    vec2 q = abs(pt) - halfExtents + vec2(radius);
    vec2 qPlus = max(q, 0.0);
    bool isSquircleCorner = uSquircle > 0.5 && qPlus.x > 0.0 && qPlus.y > 0.0;
#ifdef LG_TRANSFER_BUILD
    float outLen = 0.0;
    vec2 squircleNormal = vec2(0.0);
    float sd;
    if (isSquircleCorner) {
        vec3 sqGeom = evalSquircleGeom(qPlus, radius);
        sd = sqGeom.x;
        squircleNormal = sqGeom.yz;
    } else {
        outLen = length(qPlus);
        sd = outLen + min(max(q.x, q.y), 0.0) - radius;
    }
    if (sd >= edgeAaLimit) {
        transferGeometry = vec4(0.0);
        transferLighting = vec4(0.0);
        return;
    }
    bool interior = sd <= -uInteriorMargin;
#else
    bool interior;
    float cachedSqSd = 0.0;
    float cachedSqDist = 0.0;
    if (isSquircleCorner) {
        cachedSqSd = evalSquircleSd(qPlus, radius);
        interior = cachedSqSd <= -uInteriorMargin;
    } else {
        cachedSqDist = dot(qPlus, qPlus);
        float inset = radius - uInteriorMargin - min(max(q.x, q.y), 0.0);
        interior = inset >= 0.0 && cachedSqDist <= inset * inset;
    }
#endif
    if (interior) {
#ifdef LG_TRANSFER_BUILD
        transferGeometry = vec4(0.0, 0.0, 0.0, 2017.0);
        transferLighting = vec4(0.0, evalAmbientSheen(frameUv), 0.0, 0.0);
        return;
#else
        float ambientSheen = evalAmbientSheen(frameUv);
#ifdef LG_SAMPLE_NO_SCENE
        float highlight = clamp(ambientSheen * uHighlight.x, 0.0, 0.97);
        float fallbackAlpha = clamp(max(uTint.a, highlight * 0.78), 0.0, 0.92);
        vec3 fallbackColor = clamp(mix(uTint.rgb, vec3(1.0), highlight), 0.0, 1.0);
        gl_FragColor = vec4(fallbackColor * fallbackAlpha, fallbackAlpha);
        return;
#else
#if defined(LG_SAMPLE_BLUR) || defined(LG_SAMPLE_HOLLOW)
        if (uUseInteriorTex > 0.5 && uUseInteriorTex < 1.5) {
            gl_FragColor = vec4(texture2D(uInteriorTex, frameUv).rgb, 1.0);
            return;
        }
        vec3 rawInteriorScene = uUseInteriorTex > 1.5
            ? texture2D(uInteriorTex, clamp(vSceneUv, 0.002, 0.998)).rgb
            : sampleInteriorBlur();
        vec3 sceneColor = sampleSharpInterior(vSceneUv, rawInteriorScene, uHollow > 0.5 ? 0.0 : uSharpness, true);
#else
#ifdef LG_SAMPLE_CLAMP
        vec3 sceneColor = sampleSceneTex(clamp(vSceneUv, 0.002, 0.998)).rgb;
#else
        vec3 sceneColor = sampleSceneTex(vSceneUv).rgb;
#endif
        sceneColor = sampleSharpInterior(vSceneUv, sceneColor, uHollow > 0.5 ? 0.0 : uSharpness, false);
#endif
        gl_FragColor = vec4(compositeInteriorScene(sceneColor, frameUv, ambientSheen, evalStudioShade(frameUv)), 1.0);
        return;
#endif
#endif
    }
#endif

#ifdef LG_TRANSFER_SAMPLE
    highp ivec2 transferPixel = ivec2(gl_FragCoord.xy);
#ifndef LG_NO_INTERIOR_FASTPATH
    if (uTransferLayout.w > 0.0) {
        highp ivec4 layoutPx = ivec4(uTransferLayout);
        if (transferPixel.y >= layoutPx.y - layoutPx.w) {
            transferPixel.y -= layoutPx.y - 2 * layoutPx.w;
        } else if (transferPixel.y >= layoutPx.w) {
            highp int stripX = transferPixel.x;
            if (stripX >= layoutPx.z) stripX -= layoutPx.x - 2 * layoutPx.z;
            highp int index = (transferPixel.y - layoutPx.w) * (2 * layoutPx.z) + stripX;
            highp int row = int((float(index) + 0.5) / uTransferLayout.x);
            transferPixel = ivec2(index - row * layoutPx.x, 2 * layoutPx.w + row);
        }
    }
#endif
    vec4 geometry = texelFetch(uTransferGeometry, transferPixel, 0);
    float rawEdgeOptical = geometry.w;
    if (rawEdgeOptical <= 0.0) {
        gl_FragColor = vec4(0.0);
        return;
    }
    float edgeAA = min(rawEdgeOptical, 1.0);
    float depthInBezel = 0.02;
    float fresnelCosI = 0.25;
    if (rawEdgeOptical >= 1.5) {
        float opticalCode = floor(rawEdgeOptical - 2.0 + 0.5);
        float cosIQ = floor(opticalCode * (1.0 / 32.0) + 0.001);
        float depthQ = opticalCode - cosIQ * 32.0;
        fresnelCosI = clamp(cosIQ * (1.0 / 62.0), 0.0, 1.0);
        depthInBezel = clamp(depthQ * (1.0 / 31.0), 0.0, 1.0);
    }
    vec4 lighting = texelFetch(uTransferLighting, transferPixel, 0);
    vec2 displacement = geometry.xy;
    float packedChromaClarity = geometry.z;
    float packedInt = floor(packedChromaClarity + 0.5);
    float heightQ = floor(packedInt * (1.0 / 16.0) + 0.001);
    float surfaceHeight = heightQ < 0.5 ? 1.0 : heightQ * (1.25 / 127.0);
    float chromaFactor = heightQ < 0.5 ? 0.0 : (packedInt - heightQ * 16.0) * (1.0 / 15.0);
#ifdef LG_SAMPLE_BLUR
    float rimClarity = smoothstep(0.08, 0.62, depthInBezel);
#endif
    float baseRimTerms = lighting.x * 2.0;
    float ambientSheen = lighting.y;
    float additiveGlow = lighting.z;
    float outerStroke = lighting.w;
    vec3 interferenceTint = vec3(0.0);
    if (uHalfPrimary.w > 1e-3) {
        float dispLenSq = dot(displacement, displacement);
        if (dispLenSq > 1e-8 && additiveGlow > 1e-5) {
            float invDispLen = inversesqrt(dispLenSq);
            float dispSign = uOptical.w > 3.5 ? 1.0 : -1.0;
            vec2 normXy = (dispSign * displacement) * invDispLen;
            vec3 approxDome = vec3(normXy * 0.68, 0.733212);
            float staticLobe = evalSpecularLobe(approxDome, HALF_PRIMARY);
            float dynamicNdh = clamp(dot(approxDome, uHalfPrimary.xyz), 0.0, 1.0);
            float dynamicSq = dynamicNdh * dynamicNdh;
            float dynamicQuad = dynamicSq * dynamicSq;
            float dynamicLobe = (dynamicQuad * dynamicQuad) / (12.0 - 11.0 * dynamicSq);
            float specularRatio = clamp(dynamicLobe / max(staticLobe, 0.015), 0.25, 2.2);
            additiveGlow = clamp(additiveGlow * mix(1.0, specularRatio, uHalfPrimary.w), 0.0, 0.60);
        }
        float rimTiltBias = clamp(((frameUv.y - 0.5) * 2.0) * uLightTilt.y * 0.20, -0.22, 0.22);
        baseRimTerms *= (1.0 + rimTiltBias);
        ambientSheen = evalAmbientSheen(frameUv);
    }
#else
#if !defined(LG_SPECIALIZED) || defined(LG_NO_INTERIOR_FASTPATH)
    vec2 halfExtents = uSize * 0.5;
    vec2 pt = (frameUv - 0.5) * uSize;
    float radius = clamp(uGeom.z, 0.0, min(halfExtents.x, halfExtents.y));
    float bezel = max(1.0, uGeom.w);

    vec2 q = abs(pt) - halfExtents + vec2(radius);
    vec2 qPlus = max(q, 0.0);
    vec2 quadrantSign = step(0.0, pt) * 2.0 - 1.0;
    float axisSelector = step(q.y, q.x);
    float selfSd;
    vec2 edgeNormal;
    if (uSquircle > 0.5 && qPlus.x > 0.0 && qPlus.y > 0.0) {
        vec3 sqGeom = evalSquircleGeom(qPlus, radius);
        selfSd = sqGeom.x;
        edgeNormal = quadrantSign * sqGeom.yz;
    } else {
        float outLen = length(qPlus);
        selfSd = outLen + min(max(q.x, q.y), 0.0) - radius;
        edgeNormal = quadrantSign * (outLen > 1e-8 ? qPlus / outLen : vec2(axisSelector, 1.0 - axisSelector));
    }
    vec2 coverageGradient = edgeNormal;
    float sd = selfSd;
    float proximityFactor = 0.0;
    float saddleBlend = 0.0;
    float bridgeNormFactor = 1.0;
    float interferenceWave = 0.0;
    float interferenceMask = 0.0;
    float interferencePhase = 0.0;

    if (uPeerCount > 0.5) {
        vec2 selfNormal = edgeNormal;
        float lsePeerWeightSum = 0.0;
        float lseWeightedK = 0.0;
        vec2 lsePeerNormalSum = vec2(0.0);
        float topOverlapH1 = 0.0;
        float topOverlapH2 = 0.0;
        for (int peerIdx = 0; peerIdx < 4; peerIdx++) {
            if (float(peerIdx) >= uPeerCount) break;
            vec4 peerBounds = uPeerBounds[peerIdx];
            vec4 peerProps = uPeerProps[peerIdx];
            vec2 peerPt = pt - peerBounds.xy;
            vec2 peerQ = abs(peerPt) - peerBounds.zw + vec2(peerProps.x);
            vec2 peerQPlus = max(peerQ, 0.0);
            vec2 peerSign = step(0.0, peerPt) * 2.0 - 1.0;
            float peerSd;
            vec2 peerNormal;
            if (uSquircle > 0.5 && peerQPlus.x > 0.0 && peerQPlus.y > 0.0) {
                vec3 peerSqGeom = evalSquircleGeom(peerQPlus, peerProps.x);
                peerSd = peerSqGeom.x;
                peerNormal = peerSign * peerSqGeom.yz;
            } else {
                float peerOutLen = length(peerQPlus);
                peerSd = peerOutLen + min(max(peerQ.x, peerQ.y), 0.0) - peerProps.x;
                float peerAxisSelector = step(peerQ.y, peerQ.x);
                peerNormal = peerSign * (peerOutLen > 1e-8 ? peerQPlus / peerOutLen : vec2(peerAxisSelector, 1.0 - peerAxisSelector));
            }
            float tieMargin = peerProps.w > 0.5 ? 0.02 : -0.02;
            if (selfSd > peerSd + tieMargin) {
#ifdef LG_TRANSFER_BUILD
                transferGeometry = vec4(0.0);
                transferLighting = vec4(0.0);
#else
                gl_FragColor = vec4(0.0);
#endif
                return;
            }
            float gapDiff = abs(selfSd - peerSd);
            float sumGap = max(0.0, selfSd) + max(0.0, peerSd);
            float pairProximity = exp(-(sumGap * 0.045 + gapDiff * 0.04));
            proximityFactor = max(proximityFactor, pairProximity);
            float safePeerK = max(peerProps.y, 0.001);
            float pairOverlapH = max(safePeerK - gapDiff, 0.0) / safePeerK;
            if (pairOverlapH > topOverlapH1) {
                topOverlapH2 = topOverlapH1;
                topOverlapH1 = pairOverlapH;
            } else if (pairOverlapH > topOverlapH2) {
                topOverlapH2 = pairOverlapH;
            }
            float lseWeight = exp(-clamp((4.15888308 / safePeerK) * (peerSd - selfSd), -0.2, 20.0));
            lsePeerWeightSum += lseWeight;
            lseWeightedK += lseWeight * safePeerK;
            lsePeerNormalSum += lseWeight * peerNormal;
            vec2 merged = sminPoly(sd, peerSd, peerProps.y);
            float hBlend = 4.0 * merged.y * (1.0 - merged.y);
            float smoothH = hBlend * hBlend * (3.0 - 2.0 * hBlend);
            sd = merged.x;
            coverageGradient = mix(peerNormal, coverageGradient, merged.y);
            if (hBlend > 0.0) {
                saddleBlend = max(saddleBlend, smoothH * pairProximity);
                vec2 rawMixedNormal = mix(peerNormal, edgeNormal, merged.y);
                float mixedNormLenSq = dot(rawMixedNormal, rawMixedNormal);
                if (mixedNormLenSq > 1e-8) {
                    float invMixedLen = inversesqrt(mixedNormLenSq);
                    float mixedNormLen = mixedNormLenSq * invMixedLen;
                    bridgeNormFactor = min(bridgeNormFactor, mix(1.0, smoothstep(0.0, 0.52, mixedNormLen), smoothH));
                    edgeNormal = rawMixedNormal * invMixedLen;
                } else {
                    bridgeNormFactor = min(bridgeNormFactor, 1.0 - smoothH);
                    vec2 saddleAxis = edgeNormal - peerNormal;
                    vec2 saddlePerp = vec2(-saddleAxis.y, saddleAxis.x);
                    float saddlePerpLenSq = dot(saddlePerp, saddlePerp);
                    edgeNormal = saddlePerpLenSq > 1e-8
                        ? (saddlePerp * inversesqrt(saddlePerpLenSq)) * (dot(saddlePerp, pt) >= 0.0 ? 1.0 : -1.0)
                        : vec2(0.0, sign(pt.y + 1e-4));
                }
            } else if (merged.y < 0.5) {
                edgeNormal = peerNormal;
            }
            float fringeEnv = exp(-gapDiff * 0.11) * smoothstep(-44.0, 8.0, selfSd) * smoothstep(-44.0, 8.0, peerSd);
            float standing = 0.5 + 0.5 * cos(gapDiff * 0.62 - peerProps.z);
            interferenceWave += standing * fringeEnv;
            interferenceMask = max(interferenceMask, fringeEnv);
            interferencePhase += gapDiff * 0.42 - peerProps.z;
        }
        if (topOverlapH2 > 0.0 && lsePeerWeightSum > 1e-6) {
            float multiBodyBlend = smoothstep(0.0, 0.35, topOverlapH2);
            float effectiveK = lseWeightedK / lsePeerWeightSum;
            float totalLseWeight = 1.0 + lsePeerWeightSum;
            float lseSd = selfSd - (effectiveK * 0.24044917) * log(totalLseWeight);
            vec2 lseGrad = (selfNormal + lsePeerNormalSum) / totalLseWeight;
            sd = mix(sd, lseSd, multiBodyBlend);
            coverageGradient = mix(coverageGradient, lseGrad, multiBodyBlend);
            float lseGradLenSq = dot(lseGrad, lseGrad);
            if (lseGradLenSq > 1e-8) {
                float invLseGradLen = inversesqrt(lseGradLenSq);
                float lseGradLen = lseGradLenSq * invLseGradLen;
                vec2 lseNormal = lseGrad * invLseGradLen;
                vec2 blendedNormal = mix(edgeNormal, lseNormal, multiBodyBlend);
                float blendedLenSq = dot(blendedNormal, blendedNormal);
                edgeNormal = blendedLenSq > 1e-8 ? blendedNormal * inversesqrt(blendedLenSq) : lseNormal;
                bridgeNormFactor = min(bridgeNormFactor, mix(1.0, smoothstep(0.0, 0.52, lseGradLen), multiBodyBlend));
            }
        }
    }

    if (sd >= edgeAaLimit) {
#ifdef LG_TRANSFER_BUILD
        transferGeometry = vec4(0.0);
        transferLighting = vec4(0.0);
#else
        gl_FragColor = vec4(0.0);
#endif
        return;
    }
#ifndef LG_SPECIALIZED
    if (sd <= -uInteriorMargin && (uPeerCount < 0.5 || (proximityFactor < 0.0001 && interferenceMask < 0.0001 && saddleBlend < 0.0001))) {
        if (uHasSceneTex > 0.5) {
            if (uUseInteriorTex > 0.5 && uUseInteriorTex < 1.5) {
                gl_FragColor = vec4(texture2D(uInteriorTex, frameUv).rgb, 1.0);
                return;
            }
            float ambientSheen = evalAmbientSheen(frameUv);
            vec3 sceneColor;
            if (uHighlight.w <= 0.00001 && uHollow <= 0.5) {
                sceneColor = sampleSharpInterior(
                    vSceneUv,
                    sampleSceneTex(clamp(vSceneUv, 0.002, 0.998)).rgb,
                    uSharpness,
                    false
                );
            } else {
                vec3 rawInterior = uUseInteriorTex > 1.5
                    ? texture2D(uInteriorTex, clamp(vSceneUv, 0.002, 0.998)).rgb
                    : sampleInteriorBlurScaled(uInteriorBlurScale, uDirectBlurClamp > 0.5);
                sceneColor = sampleSharpInterior(
                    vSceneUv,
                    rawInterior,
                    uHollow > 0.5 ? 0.0 : uSharpness,
                    true
                );
            }
            gl_FragColor = vec4(compositeInteriorScene(sceneColor, frameUv, ambientSheen, evalStudioShade(frameUv)), 1.0);
            return;
        }
        float ambientSheen = evalAmbientSheen(frameUv);
        float highlight = clamp(ambientSheen * uHighlight.x, 0.0, 0.97);
        float fallbackAlpha = clamp(max(uTint.a, highlight * 0.78), 0.0, 0.92);
        vec3 fallbackColor = clamp(mix(uTint.rgb, vec3(1.0), highlight), 0.0, 1.0);
        gl_FragColor = vec4(fallbackColor * fallbackAlpha, fallbackAlpha);
        return;
    }
#endif
#else
    float bezel = max(1.0, uGeom.w);
    float proximityFactor = 0.0;
    float saddleBlend = 0.0;
    float bridgeNormFactor = 1.0;
    float interferenceWave = 0.0;
    float interferenceMask = 0.0;
    float interferencePhase = 0.0;
    vec2 quadrantSign = step(0.0, pt) * 2.0 - 1.0;
    float axisSelector = step(q.y, q.x);
    vec2 edgeNormal = isSquircleCorner
        ? quadrantSign * squircleNormal
        : quadrantSign * (outLen > 1e-8 ? qPlus / outLen : vec2(axisSelector, 1.0 - axisSelector));
    vec2 coverageGradient = edgeNormal;
#endif
    float edgeAA = sd <= -edgeAaLimit ? 1.0 : edgeCoverage(sd, coverageGradient);
    float invDpr = 1.0 / max(uDpr, 0.0001);
    float pixelSpan = max(invDpr, max(uPixelSize.x, uPixelSize.y));
    float insideEdgeMask = smoothstep(-0.08 * pixelSpan, 1.48 * pixelSpan, -sd);
    float dprScale = max(1.0, uDpr * 0.75);
    float rimInset = max(0.32 / dprScale, 0.58 * pixelSpan);
    float absSdRim = abs(sd + rimInset);
    float hairlineWidth = max(0.95 / dprScale, 1.68 * invDpr);
    float hairlineRatio = absSdRim / (hairlineWidth * 0.34);
    float hairlineInv = 1.0 / (1.0 + hairlineRatio * hairlineRatio);
    float hairline = hairlineInv * hairlineInv * insideEdgeMask;

    float depthInBezel = clamp(-sd / bezel, 0.0, 1.0);
    float taperFade = clamp((depthInBezel - ${BEZEL_TAPER_START.toFixed(2)}) * ${(1 / (1 - BEZEL_TAPER_START)).toFixed(6)}, 0.0, 1.0);
    float inBezelMask = 1.0 - taperFade * taperFade * taperFade * (taperFade * (6.0 * taperFade - 15.0) + 10.0);

    float refractedTilt = 0.0;
    float meniscusTilt = 0.0;
    vec2 svgTerms = vec2(0.0);
    float dUnitTanDDepth = 0.0;
    float dHeightDDepth = 0.0;
    vec3 domeNormal = vec3(0.0, 0.0, 1.0);
    vec2 dispDir = vec2(0.0);
    float specSharp1 = 0.0;
    float specSharp2 = 0.0;
    if (depthInBezel < 1.0) {
        float interiorShift = bezel * (0.08 + 0.38 * depthInBezel * depthInBezel);
        vec2 rawShift = q + interiorShift;
        float smoothCornerEps = radius > 0.5 ? max(bezel * 0.035, 0.12) : max(bezel * 0.16, 0.5);
        vec2 bezelVec = rawShift + sqrt(rawShift * rawShift + vec2(smoothCornerEps));
        vec2 rawBezelNormal = quadrantSign * (bezelVec * inversesqrt(dot(bezelVec, bezelVec)));
        vec2 bezelNormal = rawBezelNormal;
        if (uPeerCount > 0.5) {
            vec2 blendedNormal = mix(rawBezelNormal, edgeNormal, clamp(proximityFactor * 2.2 + saddleBlend, 0.0, 1.0));
            bezelNormal = blendedNormal * inversesqrt(max(dot(blendedNormal, blendedNormal), 1e-8));
        }
#ifdef LG_TRANSFER_BUILD
        vec4 opticalSample = evalSvgSurfaceDisplacementTerms(depthInBezel);
#else
        vec4 opticalSample = evalSvgSurfaceDisplacementTermsWithDeriv(depthInBezel, dUnitTanDDepth, dHeightDDepth);
#endif
        svgTerms = opticalSample.xy;
        refractedTilt = svgTerms.x;
        float xyMag = opticalSample.z;
        meniscusTilt = opticalSample.w;
        domeNormal = vec3(bezelNormal * xyMag, sqrt(max(0.0, 1.0 - xyMag * xyMag)));
        dispDir = edgeNormal;
#ifndef LG_TRANSFER_BUILD
        if (uHighlight.x > 1e-4) {
#endif
            specSharp1 = evalSpecularLobe(domeNormal, uHalfPrimary.xyz);
            specSharp2 = evalSpecularLobe(domeNormal, uHalfSecondary.xyz);
#ifndef LG_TRANSFER_BUILD
        }
#endif
    }

    float nxSq = edgeNormal.x * edgeNormal.x;
    float nySq = edgeNormal.y * edgeNormal.y;
    float cornerArc = 4.0 * nxSq * nySq;
    float rimY = clamp(abs(edgeNormal.y), 0.0, 1.0);
    float rimT = clamp((rimY - 0.68) / 0.32, 0.0, 1.0);
    float rimSmooth = rimT * rimT * rimT * (rimT * (6.0 * rimT - 15.0) + 10.0);
    float topRimWeight = rimSmooth * rimSmooth;
    float cornerRimWeight = cornerArc * cornerArc * 0.08 * rimSmooth;
    float rimShiftY = (frameUv.x - 0.5) * uLightTilt.x * 0.16 + uLightTilt.y * 0.12;
    float rimProjY = clamp(frameUv.y + rimShiftY, 0.0, 1.0);
    float verticalRimFrac = edgeNormal.y >= 0.0
        ? clamp(1.0 - clamp(1.0 - rimProjY, 0.0, 1.0) / 0.145, 0.0, 1.0)
        : clamp(1.0 - clamp(rimProjY, 0.0, 1.0) / 0.145, 0.0, 1.0);
    float cssShoulderWeight = verticalRimFrac * verticalRimFrac * (edgeNormal.y >= 0.0 ? 0.96 : 0.86);
    float dualRimWeight = max(1.0 - (1.0 - topRimWeight) * (1.0 - cornerRimWeight), cssShoulderWeight);

    float fresnelCosI = clamp(domeNormal.z, 0.0, 1.0);
    float fresnelN = max(1.01, uOptical.x);
    float fresnelSinTSq = max(0.0, 1.0 - fresnelCosI * fresnelCosI) / (fresnelN * fresnelN);
    float fresnelCosT = sqrt(max(0.0, 1.0 - fresnelSinTSq));
    float fresnelRs = (fresnelCosI - fresnelN * fresnelCosT) / max(1e-5, fresnelCosI + fresnelN * fresnelCosT);
    float fresnelRp = (fresnelCosT - fresnelN * fresnelCosI) / max(1e-5, fresnelCosT + fresnelN * fresnelCosI);
    float fresnelTerm = 0.5 * (fresnelRs * fresnelRs + fresnelRp * fresnelRp);
    float fresnelRimBoost = mix(0.88, 1.18, clamp(fresnelTerm * 1.35, 0.0, 1.0));
    float verticalRimBias = edgeNormal.y >= 0.0 ? 1.0 : 0.88;
    float baseRimTerms = hairline * dualRimWeight * 0.96 * verticalRimBias * fresnelRimBoost;
    float coalesceDispScale = (0.35 + 0.65 * bridgeNormFactor) * mix(1.0, 0.45, saddleBlend) *
        (1.0 + 0.10 * interferenceMask * (interferenceWave - 0.5));
#ifdef LG_TRANSFER_BUILD
    vec2 displacement = depthInBezel < 1.0
        ? -dispDir * (0.5 * refractedTilt * coalesceDispScale)
        : vec2(0.0);
#else
    vec2 displacement = depthInBezel < 1.0
        ? -dispDir * (0.5 * (bezel * svgTerms.y + uOptical.y) * refractedTilt * coalesceDispScale)
        : vec2(0.0);
#endif
    float directionalRim = 1.0;
    if (uRefraction.x > 0.5) {
        bool horizontal = uRefraction.x < 1.5;
        vec2 axis = horizontal ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
        float crossHalf = horizontal ? halfExtents.y : halfExtents.x;
        float crossPosition = horizontal ? pt.y : pt.x;
        float halfPixel = 0.5 * invDpr;
        float fadeWidth = max(invDpr, crossHalf * uRefraction.y - halfPixel);
        float t = clamp((crossHalf - abs(crossPosition) - halfPixel) / fadeWidth, 0.0, 1.0);
        float feather = t * t * t * (t * (6.0 * t - 15.0) + 10.0);
        float mainNormal = abs(dot(edgeNormal, axis));
        float dirT = clamp((mainNormal - 0.45) / 0.55, 0.0, 1.0);
        float dirSmooth = dirT * dirT * dirT * (dirT * (6.0 * dirT - 15.0) + 10.0);
        displacement = axis * (dot(displacement, axis) * feather);
        directionalRim = dirSmooth * dirSmooth * feather;
        baseRimTerms = hairline * directionalRim * 0.96 * fresnelRimBoost;
    }
    float meniscusChroma = smoothstep(0.08, 0.82, meniscusTilt);
    float chromaFactor = depthInBezel < 1.0 ? mix(meniscusChroma, inBezelMask * smoothstep(0.98, 0.80, depthInBezel), 0.75) : 0.0;
    float ambientSheen = evalAmbientSheen(frameUv);
    float meniscusSpecMask =
        smoothstep(0.04, 0.24, depthInBezel) *
        (1.0 - smoothstep(0.30, 0.82, depthInBezel)) *
        inBezelMask;
    float bevelSkyLift = max(0.0, domeNormal.y);
    float bevelDepthShade = max(0.0, -domeNormal.y);
    float fresnelSpecGain = 0.55 + 0.95 * clamp(fresnelTerm * 1.5, 0.0, 1.0);
    float grazingFresnel = fresnelTerm * smoothstep(0.28, 0.92, 1.0 - fresnelCosI) * inBezelMask;
    float additiveGlow =
        (specSharp1 * 0.20 * hairline +
            ((specSharp1 * 0.14 + specSharp2 * 0.06) * fresnelSpecGain +
                bevelSkyLift * bevelSkyLift * fresnelTerm * 0.22 +
                grazingFresnel * 0.14) *
                meniscusSpecMask) *
        directionalRim;
    float darkRimWidth = max(0.68 / dprScale, 1.42 * invDpr);
    float darkRimRatio = absSdRim / (darkRimWidth * 0.26);
    float darkRimInv = 1.0 / (1.0 + darkRimRatio * darkRimRatio);
    float outerStroke = clamp(
        (darkRimInv * darkRimInv * insideEdgeMask +
            bevelDepthShade * bevelDepthShade * meniscusSpecMask * 0.28) *
            (1.0 - saddleBlend) *
            directionalRim,
        0.0,
        1.0
    );
    vec3 interferenceTint = uPeerCount > 0.5
        ? (0.5 - 0.5 * cos(vec3(0.8185, 1.0, 1.1565) * interferencePhase)) * (interferenceMask * interferenceWave * 0.09)
        : vec3(0.0);
#endif

#ifdef LG_TRANSFER_BUILD
    float packedChromaClarity = 0.0;
    if (depthInBezel < 1.0) {
        float heightQ = max(1.0, floor(clamp(svgTerms.y / 1.25, 0.0, 1.0) * 127.0 + 0.5));
        float chromaQ = floor(clamp(chromaFactor, 0.0, 1.0) * 15.0 + 0.5);
        packedChromaClarity = heightQ * 16.0 + chromaQ;
    }
    float packedEdgeOptical = edgeAA < 0.999
        ? clamp(edgeAA, 0.0005, 0.995)
        : (2.0 + floor(clamp(fresnelCosI, 0.0, 1.0) * 62.0 + 0.5) * 32.0 + floor(clamp(depthInBezel, 0.0, 1.0) * 31.0 + 0.5));
    transferGeometry = vec4(displacement, packedChromaClarity, packedEdgeOptical);
    transferLighting = vec4(clamp(baseRimTerms * 0.5, 0.0, 1.0), ambientSheen, additiveGlow, outerStroke);
#else
#ifdef LG_SPECIALIZED
#ifdef LG_SAMPLE_NO_SCENE
    float highlight = computeWhiteRimFactor(baseRimTerms, ambientSheen, 1.0, 0.72);
    float darkWeight = outerStroke * (1.0 - highlight) * 0.42 * uHighlight.z;
    float specAlpha = additiveGlow * uHighlight.x * 0.85;
    float fallbackAlpha = clamp(max(uTint.a, max(max(highlight * 0.92, darkWeight), specAlpha)), 0.0, 0.96) * edgeAA;
    vec3 fallbackBase = mix(uTint.rgb, vec3(0.0), darkWeight);
    vec3 fallbackColor = clamp(mix(fallbackBase, vec3(1.0), highlight) + vec3(1.0) * additiveGlow * uHighlight.x + interferenceTint, 0.0, 1.0);
    gl_FragColor = vec4(fallbackColor * fallbackAlpha, fallbackAlpha);
    return;
#else
    vec2 sceneUv = vSceneUv;
    float activeBezel = max(1.0, uGeom.w);
#ifdef LG_TRANSFER_SAMPLE
    vec2 dispPx = displacement * ((activeBezel * surfaceHeight + uOptical.y) * uOptical.z);
    float unitDispLenSq = dot(displacement, displacement);
    vec2 radialDir = unitDispLenSq > 1e-8 ? (-displacement * inversesqrt(unitDispLenSq)) : vec2(0.0, 1.0);
    float dispPxLen = length(dispPx);
    float radialScale = depthInBezel < 0.999 && dispPxLen > 0.05
        ? clamp(1.0 + dispPxLen / max(1.0, activeBezel * (0.12 + 0.45 * depthInBezel)), 1.0, 5.5)
        : 1.0;
    vec2 domeNormalXy = depthInBezel < 0.999
        ? radialDir * sqrt(max(0.0, 1.0 - fresnelCosI * fresnelCosI))
        : vec2(0.0);
#else
    vec2 dispPx = displacement * uOptical.z;
    vec2 radialDir = edgeNormal;
    float surfaceHeight = depthInBezel < 1.0 ? svgTerms.y : 1.0;
    float dDispDDepth = depthInBezel < 1.0
        ? 0.5 * uOptical.z * coalesceDispScale * (
              (activeBezel * svgTerms.y + uOptical.y) * dUnitTanDDepth +
              activeBezel * dHeightDDepth * refractedTilt
          )
        : 0.0;
    float radialScale = depthInBezel < 1.0
        ? clamp(abs(1.0 + dDispDDepth / activeBezel), 1.0, 5.5)
        : 1.0;
    vec2 domeNormalXy = domeNormal.xy;
#endif
    vec2 dispUv = dispPx * uUvPerCssPx;
    vec2 uvG = sceneUv + dispUv;
    float chromaSpread = uHighlight.y * chromaFactor;
    vec2 chromaShiftPx = dispPx * (chromaSpread * uDpr);
    float dispersionPxSq = dot(chromaShiftPx, chromaShiftPx);
    float chromaMix = spectralMix(chromaShiftPx);
    vec2 sharpStep = uUvPerCssPx * 0.65;
#ifdef LG_SAMPLE_BLUR
#ifndef LG_TRANSFER_SAMPLE
    float rimClarity = smoothstep(0.08, 0.62, depthInBezel);
    bool inHollowCore = uHollow > 0.5 && depthInBezel >= 1.0;
#else
    bool inHollowCore = uHollow > 0.5 && heightQ < 0.5;
#endif
    vec2 blurUv = vec2(0.0);
    vec3 sceneColor;
    if (inHollowCore && (uUseInteriorTex > 1.5 || uInteriorBlurScale > 1.001 || dot(uBlurOffset1, uBlurOffset1) > 1e-12)) {
        vec3 rawH = uUseInteriorTex > 1.5
            ? texture2D(uInteriorTex, clamp(vSceneUv, 0.002, 0.998)).rgb
            : sampleSharpInterior(vSceneUv, sampleInteriorBlur(), 0.0, true);
        sceneColor = applyHollowCoreVibrancy(rawH, 1.0);
    } else {
        if (max(uBezelBlurUv.x, uBezelBlurUv.y) > 0.00001) {
            float dispAaPx = min(1.45, length(dispPx) * 0.065) * mix(1.0, 0.48, uSharpness);
            blurUv = max(uBezelBlurUv * mix(0.65, 1.0, rimClarity), uUvPerCssPx * dispAaPx);
        }
        sceneColor = sampleBorderScene(
            uvG,
            dispUv,
            chromaSpread,
            blurUv,
            sharpStep,
            chromaMix,
            dispersionPxSq,
            uSharpness,
            radialDir,
            radialScale
        );
        if (inHollowCore) {
            sceneColor = applyHollowCoreVibrancy(sceneColor, 1.0);
        }
    }
#else
    vec3 sceneColor;
#ifdef LG_SAMPLE_HOLLOW
    if (heightQ < 0.5) {
        vec3 hollowRaw = uUseInteriorTex > 1.5
            ? texture2D(uInteriorTex, clamp(vSceneUv, 0.002, 0.998)).rgb
            : sampleInteriorBlur();
        sceneColor = applyHollowCoreVibrancy(sampleSharpInterior(vSceneUv, hollowRaw, 0.0, true), 1.0);
    } else {
        sceneColor = sampleBorderScene(
            uvG,
            dispUv,
            chromaSpread,
            vec2(0.0),
            sharpStep,
            chromaMix,
            dispersionPxSq,
            uSharpness,
            radialDir,
            radialScale
        );
    }
#else
    sceneColor = sampleBorderScene(
        uvG,
        dispUv,
        chromaSpread,
        vec2(0.0),
        sharpStep,
        chromaMix,
        dispersionPxSq,
        uSharpness,
        radialDir,
        radialScale
    );
#endif
#endif
    vec3 finalColor = compositeBorderScene(
        sceneColor,
        frameUv,
        domeNormalXy,
        fresnelCosI,
        depthInBezel,
        surfaceHeight,
        activeBezel,
        ambientSheen,
        evalStudioShade(frameUv),
        baseRimTerms,
        outerStroke,
        additiveGlow,
        interferenceTint
    );
    gl_FragColor = vec4(finalColor * edgeAA, edgeAA);
    return;
#endif
#else
    if (uHasSceneTex > 0.5) {
        vec2 dispPx = displacement * uOptical.z;
        float surfaceHeight = depthInBezel < 1.0 ? svgTerms.y : 1.0;
        float dDispDDepth = depthInBezel < 1.0
            ? 0.5 * uOptical.z * coalesceDispScale * (
                  (bezel * svgTerms.y + uOptical.y) * dUnitTanDDepth +
                  bezel * dHeightDDepth * refractedTilt
              )
            : 0.0;
        float radialScale = depthInBezel < 1.0
            ? clamp(abs(1.0 + dDispDDepth / bezel), 1.0, 5.5)
            : 1.0;
        vec2 blurUv = vec2(0.0);
        if (uHighlight.w > 0.0 && max(uBezelBlurUv.x, uBezelBlurUv.y) > 0.00001) {
            float rimClarity = smoothstep(0.08, 0.62, depthInBezel);
            float dispAaPx = min(1.45, length(dispPx) * 0.065) * mix(1.0, 0.48, uSharpness);
            blurUv = max(uBezelBlurUv * mix(0.65, 1.0, rimClarity), uUvPerCssPx * dispAaPx);
        }
        vec2 dispUv = dispPx * uUvPerCssPx;
        vec2 uvG = vSceneUv + dispUv;
        float chromaSpread = uHighlight.y * chromaFactor;
        vec2 chromaShiftPx = dispPx * (chromaSpread * uDpr);
        float dispersionPxSq = dot(chromaShiftPx, chromaShiftPx);
        float chromaMix = spectralMix(chromaShiftPx);
        vec2 sharpStep = uUvPerCssPx * 0.65;
        vec3 sceneColor;
        bool hasHollowInterior = uHollow > 0.5 && depthInBezel >= 1.0;
        float hollowBlend = hasHollowInterior ? smoothstep(bezel - 0.75, bezel + 0.75, -sd) : 0.0;
        if (hollowBlend >= 0.999) {
            vec3 hollowRaw = uUseInteriorTex > 1.5
                ? texture2D(uInteriorTex, clamp(vSceneUv, 0.002, 0.998)).rgb
                : sampleInteriorBlurScaled(uInteriorBlurScale, uDirectBlurClamp > 0.5);
            sceneColor = applyHollowCoreVibrancy(sampleSharpInterior(vSceneUv, hollowRaw, 0.0, true), 1.0);
        } else {
            sceneColor = sampleBorderScene(
                uvG,
                dispUv,
                chromaSpread,
                blurUv,
                sharpStep,
                chromaMix,
                dispersionPxSq,
                uSharpness,
                edgeNormal,
                radialScale
            );
            if (hollowBlend > 0.001) {
                vec3 hollowRaw = uUseInteriorTex > 1.5
                    ? texture2D(uInteriorTex, clamp(vSceneUv, 0.002, 0.998)).rgb
                    : sampleInteriorBlurScaled(uInteriorBlurScale, uDirectBlurClamp > 0.5);
                vec3 hollowColor = sampleSharpInterior(
                    vSceneUv,
                    hollowRaw,
                    0.0,
                    true
                );
                sceneColor = mix(sceneColor, applyHollowCoreVibrancy(hollowColor, 1.0), hollowBlend);
            }
        }

        vec3 finalColor = compositeBorderScene(
            sceneColor,
            frameUv,
            domeNormal.xy,
            fresnelCosI,
            depthInBezel,
            surfaceHeight,
            bezel,
            ambientSheen,
            evalStudioShade(frameUv),
            baseRimTerms,
            outerStroke,
            additiveGlow,
            interferenceTint
        );
        gl_FragColor = vec4(finalColor * edgeAA, edgeAA);
        return;
    }

    float fallbackHighlight = computeWhiteRimFactor(baseRimTerms, ambientSheen, 1.0, 0.72);
    float darkWeight = outerStroke * (1.0 - fallbackHighlight) * 0.42 * uHighlight.z;
    float specAlpha = additiveGlow * uHighlight.x * 0.85;
    float fallbackAlpha = clamp(max(uTint.a, max(max(fallbackHighlight * 0.92, darkWeight), specAlpha)), 0.0, 0.96) * edgeAA;
    vec3 fallbackBase = mix(uTint.rgb, vec3(0.0), darkWeight);
    vec3 fallbackColor = clamp(mix(fallbackBase, vec3(1.0), fallbackHighlight) + vec3(1.0) * additiveGlow * uHighlight.x + interferenceTint, 0.0, 1.0);
    gl_FragColor = vec4(fallbackColor * fallbackAlpha, fallbackAlpha);
#endif
#endif
}
`;

const SEPARABLE_BLUR_VERTEX = `
attribute vec2 aPosition;
varying vec2 vUv;
void main() {
    vUv = aPosition * 0.5 + 0.5;
    gl_Position = vec4(aPosition, 0.0, 1.0);
}
`;

const SEPARABLE_BLUR_FRAGMENT = `
precision highp float;
varying vec2 vUv;
uniform sampler2D uSourceTex;
uniform vec2 uTexelStep;
uniform vec2 uHalfTexel;
uniform float uPassMode;
uniform float uCenterWeight;
uniform vec4 uPairOffsets;
uniform vec4 uPairWeights;

vec2 clampTexelUv(vec2 uv) {
    return clamp(uv, uHalfTexel, vec2(1.0) - uHalfTexel);
}

vec3 srgbToLinear(vec3 srgbColor) {
    vec3 clampedColor = clamp(srgbColor, 0.0, 1.0);
    return clampedColor * (clampedColor * (clampedColor * 0.305306011 + 0.682171111) + 0.012522878);
}

vec3 linearToSrgb(vec3 linearColor) {
    vec3 safeLinear = max(linearColor, vec3(0.0));
    vec3 root2 = sqrt(safeLinear);
    vec3 root4 = sqrt(root2);
    vec3 root8 = sqrt(root4);
    return clamp(0.662002687 * root2 + 0.684122060 * root4 - 0.323583601 * root8 - 0.022541147 * safeLinear, 0.0, 1.0);
}

vec3 sampleLinearSource(vec2 uv) {
    return srgbToLinear(texture2D(uSourceTex, uv).rgb);
}

vec3 sampleBoxRow4(vec2 baseUv, float stepX, float stepX3, float offsetY) {
    float clampedY = clamp(baseUv.y + offsetY, uHalfTexel.y, 1.0 - uHalfTexel.y);
    float minX = uHalfTexel.x;
    float maxX = 1.0 - uHalfTexel.x;
    return
        sampleLinearSource(vec2(clamp(baseUv.x - stepX3, minX, maxX), clampedY)) +
        sampleLinearSource(vec2(clamp(baseUv.x - stepX, minX, maxX), clampedY)) +
        sampleLinearSource(vec2(clamp(baseUv.x + stepX, minX, maxX), clampedY)) +
        sampleLinearSource(vec2(clamp(baseUv.x + stepX3, minX, maxX), clampedY));
}

void main() {
    if (uPassMode < 0.5) {
        vec2 offset = uTexelStep * 0.5;
        vec3 sum =
            sampleLinearSource(clampTexelUv(vUv + vec2(-offset.x, -offset.y))) +
            sampleLinearSource(clampTexelUv(vUv + vec2(offset.x, -offset.y))) +
            sampleLinearSource(clampTexelUv(vUv + vec2(-offset.x, offset.y))) +
            sampleLinearSource(clampTexelUv(vUv + vec2(offset.x, offset.y)));
        gl_FragColor = vec4(linearToSrgb(sum * 0.25), 1.0);
        return;
    }
    if (uPassMode < 1.5) {
        vec2 offset = uTexelStep;
        vec3 sum =
            sampleLinearSource(clampTexelUv(vUv + vec2(-offset.x, -offset.y))) +
            sampleLinearSource(clampTexelUv(vUv + vec2(offset.x, -offset.y))) +
            sampleLinearSource(clampTexelUv(vUv + vec2(-offset.x, offset.y))) +
            sampleLinearSource(clampTexelUv(vUv + vec2(offset.x, offset.y)));
        gl_FragColor = vec4(linearToSrgb(sum * 0.25), 1.0);
        return;
    }
    if (uPassMode < 2.5) {
        float stepX = uTexelStep.x;
        float stepX3 = stepX * 3.0;
        float stepY = uTexelStep.y;
        float stepY3 = stepY * 3.0;
        vec3 sum =
            sampleBoxRow4(vUv, stepX, stepX3, -stepY3) +
            sampleBoxRow4(vUv, stepX, stepX3, -stepY) +
            sampleBoxRow4(vUv, stepX, stepX3, stepY) +
            sampleBoxRow4(vUv, stepX, stepX3, stepY3);
        gl_FragColor = vec4(linearToSrgb(sum * 0.0625), 1.0);
        return;
    }
    vec3 accum = sampleLinearSource(clampTexelUv(vUv)) * uCenterWeight;
    if (uPairWeights.x > 0.0) {
        vec2 delta1 = uTexelStep * uPairOffsets.x;
        accum += (
            sampleLinearSource(clampTexelUv(vUv + delta1)) +
            sampleLinearSource(clampTexelUv(vUv - delta1))
        ) * uPairWeights.x;
    }
    if (uPairWeights.y > 0.0) {
        vec2 delta2 = uTexelStep * uPairOffsets.y;
        accum += (
            sampleLinearSource(clampTexelUv(vUv + delta2)) +
            sampleLinearSource(clampTexelUv(vUv - delta2))
        ) * uPairWeights.y;
    }
    if (uPairWeights.z > 0.0) {
        vec2 delta3 = uTexelStep * uPairOffsets.z;
        accum += (
            sampleLinearSource(clampTexelUv(vUv + delta3)) +
            sampleLinearSource(clampTexelUv(vUv - delta3))
        ) * uPairWeights.z;
    }
    if (uPairWeights.w > 0.0) {
        vec2 delta4 = uTexelStep * uPairOffsets.w;
        accum += (
            sampleLinearSource(clampTexelUv(vUv + delta4)) +
            sampleLinearSource(clampTexelUv(vUv - delta4))
        ) * uPairWeights.w;
    }
    gl_FragColor = vec4(linearToSrgb(accum), 1.0);
}
`;

const HALF_PRIMARY_X = -0.199003;
const HALF_PRIMARY_Y = 0.479950;
const HALF_PRIMARY_Z = 0.854427;
const HALF_SECONDARY_X = 0.214176;
const HALF_SECONDARY_Y = -0.464049;
const HALF_SECONDARY_Z = 0.859528;

function createLinkedProgram(
    gl: WebGLRenderingContext,
    vertexSource: string,
    fragmentSource: string,
): WebGLProgram | null {
    const vertexShader = gl.createShader(gl.VERTEX_SHADER);
    const fragmentShader = gl.createShader(gl.FRAGMENT_SHADER);
    if (!vertexShader || !fragmentShader) {
        if (vertexShader) gl.deleteShader(vertexShader);
        if (fragmentShader) gl.deleteShader(fragmentShader);
        return null;
    }
    gl.shaderSource(vertexShader, vertexSource);
    gl.compileShader(vertexShader);
    gl.shaderSource(fragmentShader, fragmentSource);
    gl.compileShader(fragmentShader);
    const program = gl.createProgram();
    if (!program) {
        gl.deleteShader(vertexShader);
        gl.deleteShader(fragmentShader);
        return null;
    }
    gl.attachShader(program, vertexShader);
    gl.attachShader(program, fragmentShader);
    gl.bindAttribLocation(program, 0, "aPosition");
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        gl.getShaderParameter(vertexShader, gl.COMPILE_STATUS);
        gl.getShaderParameter(fragmentShader, gl.COMPILE_STATUS);
        gl.deleteShader(vertexShader);
        gl.deleteShader(fragmentShader);
        gl.deleteProgram(program);
        return null;
    }
    gl.deleteShader(vertexShader);
    gl.deleteShader(fragmentShader);
    return program;
}

const ROUNDED_MIN_WEBGL_PIXEL_RATIO = 2;
const ROUNDED_MAX_WEBGL_PIXEL_RATIO = 3;
const EXPLICIT_MAX_WEBGL_PIXEL_RATIO = 4;
const UNROUNDED_WEBGL_PIXEL_RATIO = 0.125;

const MAX_WEBGL_FRAMEBUFFER_PIXELS = 4_194_304;

export function resolveWebglPixelRatio(requestedPixelRatio?: number, radius = 18, deviceDpr?: number): number {
    if (
        typeof requestedPixelRatio === "number" &&
        Number.isFinite(requestedPixelRatio) &&
        requestedPixelRatio > 0
    ) {
        return Math.min(EXPLICIT_MAX_WEBGL_PIXEL_RATIO, Math.max(0.5, requestedPixelRatio));
    }
    if (radius <= 0) {
        return UNROUNDED_WEBGL_PIXEL_RATIO;
    }
    return automaticRoundedPixelRatio(ROUNDED_MIN_WEBGL_PIXEL_RATIO, ROUNDED_MAX_WEBGL_PIXEL_RATIO, deviceDpr);
}

export class GlassWebglRenderer {
    private readonly canvas: HTMLCanvasElement;
    private readonly gl: WebGLRenderingContext;
    private readonly isWebgl2: boolean;
    private readonly program: WebGLProgram;
    private readonly vertexBuffer: WebGLBuffer;
    private readonly maxViewportWidth: number;
    private readonly maxViewportHeight: number;
    private readonly maxTextureSize: number;
    private readonly maxSceneTextureSize: number;
    private readonly smallMemory = useSmallMemoryBudget();
    private readonly framePixelLimit = this.smallMemory ? SMALL_FRAME_PIXELS : MAX_WEBGL_FRAMEBUFFER_PIXELS;
    private readonly hasConstrainedMemoryHint = (() => {
        const mem = typeof navigator !== "undefined" ? (navigator as Navigator & { deviceMemory?: number }).deviceMemory : undefined;
        return typeof mem === "number" && Number.isFinite(mem) && mem <= 4;
    })();
    private readonly programState: SharedGlProgramState;
    private unpackFlipY = -1;
    private readonly blurSamplingScratch: WebglBlurSamplingParams = {
        shaderSigmaPx: 0,
        blurOffset1X: 0,
        blurOffset1Y: 0,
        blurOffset2X: 0,
        blurOffset2Y: 0,
        clampNeeded: false,
    };
    private readonly hollowSamplingScratch: WebglBlurSamplingParams = {
        shaderSigmaPx: 0,
        blurOffset1X: 0,
        blurOffset1Y: 0,
        blurOffset2X: 0,
        blurOffset2Y: 0,
        clampNeeded: false,
    };
    private readonly interiorSamplingScratch: WebglBlurSamplingParams = {
        shaderSigmaPx: 0,
        blurOffset1X: 0,
        blurOffset1Y: 0,
        blurOffset2X: 0,
        blurOffset2Y: 0,
        clampNeeded: false,
    };
    private readonly opticalTexture: WebGLTexture;
    private readonly opticalLutSize: number;
    private opticalLut: Uint8Array | null = null;
    private opticalSurface: GlassSurface | null = null;
    private opticalIor = -1;
    private uploadCanvas: HTMLCanvasElement | null = null;
    private readonly uSizeLoc: WebGLUniformLocation | null;
    private readonly uGeomLoc: WebGLUniformLocation | null;
    private readonly uOpticalLoc: WebGLUniformLocation | null;
    private readonly uRefractionLoc: WebGLUniformLocation | null;
    private lastRefractionDirection = -1;
    private lastRefractionEdgeFade = -1;
    private readonly uTintLoc: WebGLUniformLocation | null;
    private readonly uMediumLoc: WebGLUniformLocation | null;
    private mediumCoefficients: GlassMediumCoefficients | null = null;
    private mediumTintR = Number.NaN;
    private mediumTintG = Number.NaN;
    private mediumTintB = Number.NaN;
    private mediumTintA = Number.NaN;
    private mediumThickness = Number.NaN;
    private lastDirectMedium: GlassMediumCoefficients | null = null;
    private readonly uSaturationLoc: WebGLUniformLocation | null;
    private lastSaturation = -2;
    private readonly uSharpnessLoc: WebGLUniformLocation | null;
    private lastSharpness = -1;
    private readonly uHighlightLoc: WebGLUniformLocation | null;
    private readonly uSceneRectLoc: WebGLUniformLocation | null;
    private readonly uUvPerCssPxLoc: WebGLUniformLocation | null;
    private readonly uBezelBlurUvLoc: WebGLUniformLocation | null;
    private readonly uSceneTexLoc: WebGLUniformLocation | null;
    private readonly uHasSceneTexLoc: WebGLUniformLocation | null;
    private readonly uDprLoc: WebGLUniformLocation | null;
    private readonly uPixelSizeLoc: WebGLUniformLocation | null;
    private readonly uInteriorMarginLoc: WebGLUniformLocation | null;
    private readonly uHollowLoc: WebGLUniformLocation | null;
    private readonly uInteriorBlurScaleLoc: WebGLUniformLocation | null;
    private readonly uBlurOffset1Loc: WebGLUniformLocation | null;
    private readonly uBlurOffset2Loc: WebGLUniformLocation | null;
    private readonly uDirectBlurClampLoc: WebGLUniformLocation | null;
    private readonly uInteriorTexLoc: WebGLUniformLocation | null;
    private readonly uUseInteriorTexLoc: WebGLUniformLocation | null;
    private readonly uLightTiltLoc: WebGLUniformLocation | null;
    private readonly uHalfPrimaryLoc: WebGLUniformLocation | null;
    private readonly uHalfSecondaryLoc: WebGLUniformLocation | null;
    private readonly uSquircleLoc: WebGLUniformLocation | null;
    private readonly uCoalesceBleedLoc: WebGLUniformLocation | null;
    private readonly uPeerCountLoc: WebGLUniformLocation | null;
    private readonly uPeerBoundsLoc: WebGLUniformLocation | null;
    private readonly uPeerPropsLoc: WebGLUniformLocation | null;
    private sceneTexture: WebGLTexture | null = null;
    private boundSceneTexture: WebGLTexture | null = null;
    private hasSceneTextureData = false;
    private hasSceneTextureInitialized = false;
    private sceneTextureMipmapped = false;
    private sceneMipmapsDirty = false;
    private sceneCanvasWidth = 0;
    private sceneCanvasHeight = 0;
    private blurDownsampleProgram: WebGLProgram | null = null;
    private blurTexelStepLoc: WebGLUniformLocation | null = null;
    private blurHalfTexelLoc: WebGLUniformLocation | null = null;
    private blurPassModeLoc: WebGLUniformLocation | null = null;
    private blurCenterWeightLoc: WebGLUniformLocation | null = null;
    private blurPairOffsetsLoc: WebGLUniformLocation | null = null;
    private blurPairWeightsLoc: WebGLUniformLocation | null = null;
    private blurHalfDownFbo: WebGLFramebuffer | null = null;
    private blurHalfDownTexture: WebGLTexture | null = null;
    private blurHalfFbo: WebGLFramebuffer | null = null;
    private blurHalfTexture: WebGLTexture | null = null;
    private blurHalfWidth = 0;
    private blurHalfHeight = 0;
    private blurHalfMipmapped = false;
    private cachedBlurSigmaKeyX = -1;
    private cachedBlurSigmaKeyY = -1;
    private cachedBlurDownscale = -1;
    private preBlurVarianceSrcPxSq = 0;
    private preBlurExact = false;
    private sceneBlurDirty = false;
    private blurDownsampleFailed = false;
    private interiorProgram: WebGLProgram | null = null;
    private interiorUSizeLoc: WebGLUniformLocation | null = null;
    private interiorUOpticalLoc: WebGLUniformLocation | null = null;
    private interiorUTintLoc: WebGLUniformLocation | null = null;
    private interiorUMediumLoc: WebGLUniformLocation | null = null;
    private interiorUSaturationLoc: WebGLUniformLocation | null = null;
    private interiorUSharpnessLoc: WebGLUniformLocation | null = null;
    private interiorUPixelSizeLoc: WebGLUniformLocation | null = null;
    private interiorUHollowLoc: WebGLUniformLocation | null = null;
    private lastInteriorSaturation = -2;
    private lastInteriorSharpness = -1;
    private lastInteriorPixelSizeX = 0;
    private lastInteriorPixelSizeY = 0;
    private interiorUHighlightLoc: WebGLUniformLocation | null = null;
    private interiorUSceneRectLoc: WebGLUniformLocation | null = null;
    private interiorUUvPerCssPxLoc: WebGLUniformLocation | null = null;
    private interiorUBezelBlurUvLoc: WebGLUniformLocation | null = null;
    private interiorUBlurOffset1Loc: WebGLUniformLocation | null = null;
    private interiorUBlurOffset2Loc: WebGLUniformLocation | null = null;
    private interiorUDirectBlurClampLoc: WebGLUniformLocation | null = null;
    private interiorULightTiltLoc: WebGLUniformLocation | null = null;
    private interiorFbo: WebGLFramebuffer | null = null;
    private interiorTexture: WebGLTexture | null = null;
    private interiorWidth = 0;
    private interiorHeight = 0;
    private lastInteriorFrameW = -1;
    private lastInteriorFrameH = -1;
    private lastInteriorIor = -1;
    private lastInteriorThickness = -1;
    private lastInteriorBlurPx = -1;
    private lastInteriorMedium: GlassMediumCoefficients | null = null;
    private lastInteriorHighlight = -1;
    private lastInteriorBlurRadiusPx = -1;
    private lastInteriorHollow = -1;
    private lastInteriorTiltH = Number.NaN;
    private lastInteriorTiltV = Number.NaN;
    private lastInteriorRelX = -1;
    private lastInteriorRelY = -1;
    private lastInteriorRelW = -1;
    private lastInteriorRelH = -1;
    private lastInteriorUseBlurHalf = false;
    private hasInteriorKey = false;
    private sceneInteriorDirty = false;
    private interiorPassFailed = false;
    private boundInteriorTexture: WebGLTexture | null = null;
    private lastUseInteriorTex = -1;
    private pixelWidth = 0;
    private pixelHeight = 0;
    private lastCssWidth = -1;
    private lastCssHeight = -1;
    private lastDpr = -1;
    private lastPixelSizeX = 0;
    private lastPixelSizeY = 0;
    private lastRadius = -1;
    private lastBezel = -1;
    private lastIor = -1;
    private lastThickness = -1;
    private lastScaleRatio = -1;
    private lastSurfaceId = -1;
    private lastTintR = -1;
    private lastTintG = -1;
    private lastTintB = -1;
    private lastTintA = -1;
    private lastHighlight = -1;
    private lastDarkRimScale = -1;
    private lastChromaStrength = -1;
    private lastBlurRadiusPx = -1;
    private lastHasScene = -1;
    private lastRelX = -1;
    private lastRelY = -1;
    private lastRelW = -1;
    private lastRelH = -1;
    private lastUvPerCssX = -1;
    private lastUvPerCssY = -1;
    private lastBezelBlurUvX = Number.NaN;
    private lastBezelBlurUvY = Number.NaN;
    private lastInteriorMargin = -1;
    private lastHollow = -1;
    private lastInteriorBlurScale = -1;
    private lastBlurOffset1X = Number.NaN;
    private lastBlurOffset1Y = Number.NaN;
    private lastBlurOffset2X = Number.NaN;
    private lastBlurOffset2Y = Number.NaN;
    private lastDirectBlurClamp = -1;
    private lastLightTiltHorizontal = Number.NaN;
    private lastLightTiltVertical = Number.NaN;
    private lastSquircle = -1;
    private stableGeomCornerStyle: "circular" | "squircle" | null = null;
    private lastBleedPx = -1;
    private lastPeerCount = -1;
    private lastUploadedPeerBoundsCount = 0;
    private lastUploadedPeerPropsCount = 0;
    private readonly peerBoundsBuffer = new Float32Array(16);
    private readonly peerPropsBuffer = new Float32Array(16);
    private disposed = false;
    private transferCache: OpticalTransferCache | null = null;
    private transferCacheChecked = false;
    private transferLayout: TransferLayout | null = null;
    private stableGeometryFrames = 0;

    private constructor(
        canvas: HTMLCanvasElement,
        gl: WebGLRenderingContext,
        isWebgl2: boolean,
        program: WebGLProgram,
        vertexBuffer: WebGLBuffer,
        opticalTexture: WebGLTexture,
    ) {
        this.canvas = canvas;
        this.gl = gl;
        this.isWebgl2 = isWebgl2;
        this.program = program;
        this.programState = { activeProgram: program };
        this.vertexBuffer = vertexBuffer;
        const viewportDims = gl.getParameter(gl.MAX_VIEWPORT_DIMS) as ArrayLike<number> | null;
        const maxTextureSize = Math.max(256, Number(gl.getParameter(gl.MAX_TEXTURE_SIZE)) || 4096);
        this.maxTextureSize = maxTextureSize;
        this.maxSceneTextureSize = this.smallMemory ? Math.min(maxTextureSize, SMALL_SCENE_DIMENSION) : maxTextureSize;
        this.opticalLutSize = Math.min(OPTICAL_LUT_SIZE, maxTextureSize);
        this.opticalTexture = opticalTexture;
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, this.opticalTexture);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        const nearestFilter = gl.NEAREST ?? 0x2600;
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, nearestFilter);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, nearestFilter);
        gl.uniform1i(gl.getUniformLocation(program, "uOpticalLut"), 1);
        gl.uniform2f(gl.getUniformLocation(program, "uLutScale"),
            this.opticalLutSize - 1, 1 / this.opticalLutSize);
        this.maxViewportWidth =
            viewportDims && Number(viewportDims[0]) > 0 ? Number(viewportDims[0]) : maxTextureSize;
        this.maxViewportHeight =
            viewportDims && Number(viewportDims[1]) > 0 ? Number(viewportDims[1]) : maxTextureSize;
        this.uSizeLoc = gl.getUniformLocation(program, "uSize");
        this.uGeomLoc = gl.getUniformLocation(program, "uGeom");
        this.uOpticalLoc = gl.getUniformLocation(program, "uOptical");
        this.uRefractionLoc = gl.getUniformLocation(program, "uRefraction");
        this.uTintLoc = gl.getUniformLocation(program, "uTint");
        this.uMediumLoc = gl.getUniformLocation(program, "uMedium");
        this.uSaturationLoc = gl.getUniformLocation(program, "uSaturation");
        this.uSharpnessLoc = gl.getUniformLocation(program, "uSharpness");
        this.uHighlightLoc = gl.getUniformLocation(program, "uHighlight");
        this.uSceneRectLoc = gl.getUniformLocation(program, "uSceneRect");
        this.uUvPerCssPxLoc = gl.getUniformLocation(program, "uUvPerCssPx");
        this.uBezelBlurUvLoc = gl.getUniformLocation(program, "uBezelBlurUv");
        this.uSceneTexLoc = gl.getUniformLocation(program, "uSceneTex");
        this.uHasSceneTexLoc = gl.getUniformLocation(program, "uHasSceneTex");
        this.uDprLoc = gl.getUniformLocation(program, "uDpr");
        this.uPixelSizeLoc = gl.getUniformLocation(program, "uPixelSize");
        this.uInteriorMarginLoc = gl.getUniformLocation(program, "uInteriorMargin");
        this.uHollowLoc = gl.getUniformLocation(program, "uHollow");
        this.uInteriorBlurScaleLoc = gl.getUniformLocation(program, "uInteriorBlurScale");
        this.uBlurOffset1Loc = gl.getUniformLocation(program, "uBlurOffset1");
        this.uBlurOffset2Loc = gl.getUniformLocation(program, "uBlurOffset2");
        this.uDirectBlurClampLoc = gl.getUniformLocation(program, "uDirectBlurClamp");
        this.uInteriorTexLoc = gl.getUniformLocation(program, "uInteriorTex");
        this.uUseInteriorTexLoc = gl.getUniformLocation(program, "uUseInteriorTex");
        this.uLightTiltLoc = gl.getUniformLocation(program, "uLightTilt");
        this.uHalfPrimaryLoc = gl.getUniformLocation(program, "uHalfPrimary");
        this.uHalfSecondaryLoc = gl.getUniformLocation(program, "uHalfSecondary");
        this.uSquircleLoc = gl.getUniformLocation(program, "uSquircle");
        this.uCoalesceBleedLoc = gl.getUniformLocation(program, "uCoalesceBleed");
        this.uPeerCountLoc = gl.getUniformLocation(program, "uPeerCount");
        this.uPeerBoundsLoc =
            gl.getUniformLocation(program, "uPeerBounds[0]") ?? gl.getUniformLocation(program, "uPeerBounds");
        this.uPeerPropsLoc =
            gl.getUniformLocation(program, "uPeerProps[0]") ?? gl.getUniformLocation(program, "uPeerProps");
        gl.uniform1i(this.uSceneTexLoc, 0);
        gl.uniform1f(this.uHasSceneTexLoc, 0);
        gl.uniform1f(this.uDprLoc, 1);
        gl.uniform1f(this.uInteriorMarginLoc, 14);
        if (this.uHollowLoc) {
            gl.uniform1f(this.uHollowLoc, 0);
        }
        if (this.uInteriorBlurScaleLoc) {
            gl.uniform1f(this.uInteriorBlurScaleLoc, 1);
        }
        gl.uniform2f(this.uBlurOffset1Loc, 0, 0);
        gl.uniform2f(this.uBlurOffset2Loc, 0, 0);
        gl.uniform1f(this.uDirectBlurClampLoc, 0);
        if (this.uInteriorTexLoc) {
            gl.uniform1i(this.uInteriorTexLoc, 4);
        }
        if (this.uUseInteriorTexLoc) {
            gl.uniform1f(this.uUseInteriorTexLoc, 0);
        }
        if (this.uLightTiltLoc) {
            gl.uniform2f(this.uLightTiltLoc, 0, 0);
        }
        if (this.uHalfPrimaryLoc) {
            gl.uniform4f(this.uHalfPrimaryLoc, HALF_PRIMARY_X, HALF_PRIMARY_Y, HALF_PRIMARY_Z, 0);
        }
        if (this.uHalfSecondaryLoc) {
            gl.uniform4f(this.uHalfSecondaryLoc, HALF_SECONDARY_X, HALF_SECONDARY_Y, HALF_SECONDARY_Z, 0);
        }
        if (this.uSquircleLoc) {
            gl.uniform1f(this.uSquircleLoc, 0);
        }
        if (this.uCoalesceBleedLoc) {
            gl.uniform4f(this.uCoalesceBleedLoc, 0, 0, 0, 0);
        }
        if (this.uPeerCountLoc) {
            gl.uniform1f(this.uPeerCountLoc, 0);
        }
    }

    static create(canvas: HTMLCanvasElement): GlassWebglRenderer | null {
        const contextOptions: WebGLContextAttributes = {
            alpha: true,
            antialias: false,
            depth: false,
            stencil: false,
            premultipliedAlpha: true,
            preserveDrawingBuffer: false,
            powerPreference: "low-power",
        };

        let gl: WebGLRenderingContext | null = null;
        let isWebgl2 = false;
        for (const version of ["webgl2", "webgl"] as const) {
            try {
                gl = canvas.getContext(version, contextOptions) as WebGLRenderingContext | null;
                if (gl) {
                    isWebgl2 = version === "webgl2";
                    break;
                }
            } catch {
            }
        }
        if (!gl) return null;

        // A failed mount has no renderer for the owner to dispose.
        const abandonContext = () => {
            gl.getExtension?.("WEBGL_lose_context")?.loseContext?.();
            return null;
        };
        const programSources = isWebgl2
            ? buildWebgl2Sources(VERTEX_SHADER_SOURCE, FRAGMENT_SHADER_SOURCE, ["LG_WEBGL2"], false)
            : { vertex: VERTEX_SHADER_SOURCE, fragment: FRAGMENT_SHADER_SOURCE };
        const program = createLinkedProgram(gl, programSources.vertex, programSources.fragment);
        if (!program) return abandonContext();

        const vertexBuffer = gl.createBuffer();
        if (!vertexBuffer) {
            gl.deleteProgram(program);
            return abandonContext();
        }

        const opticalTexture = gl.createTexture();
        if (!opticalTexture) {
            gl.deleteBuffer(vertexBuffer);
            gl.deleteProgram(program);
            return abandonContext();
        }

        gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);

        const posLocation = gl.getAttribLocation(program, "aPosition");
        gl.useProgram(program);
        gl.enableVertexAttribArray(posLocation);
        gl.vertexAttribPointer(posLocation, 2, gl.FLOAT, false, 0, 0);

        return new GlassWebglRenderer(canvas, gl, isWebgl2, program, vertexBuffer, opticalTexture);
    }

    get hasSceneTexture(): boolean {
        return this.hasSceneTextureData;
    }

    get hasWarmTransferCache(): boolean {
        return Boolean(this.transferCache?.isGeometryCached);
    }

    /** validateUpload polls the GL error queue and may stall the GPU. Enable only for diagnostics. */
    setSceneCanvas(
        sourceCanvas: HTMLCanvasElement | null,
        sharpness = 0,
        options?: { validateUpload?: boolean },
    ): void {
        if (this.disposed) return;
        const { gl } = this;
        if (typeof gl.isContextLost === "function" && gl.isContextLost()) {
            this.hasSceneTextureData = false;
            return;
        }
        if (!sourceCanvas || sourceCanvas.width <= 0 || sourceCanvas.height <= 0) {
            this.releaseSceneStorage();
            return;
        }

        const safeSharpness = Number.isFinite(sharpness) && sharpness > 0 ? Math.min(1, sharpness) : 0;
        const effectiveMaxSceneDim =
            safeSharpness > 0
                ? Math.min(
                      this.maxTextureSize,
                      Math.max(
                          this.maxSceneTextureSize,
                          Math.round(SMALL_SCENE_DIMENSION + (4096 - SMALL_SCENE_DIMENSION) * safeSharpness),
                      ),
                  )
                : this.maxSceneTextureSize;

        let uploadSource = sourceCanvas;
        if (
            sourceCanvas.width > effectiveMaxSceneDim ||
            sourceCanvas.height > effectiveMaxSceneDim
        ) {
            const fitScale = Math.min(
                effectiveMaxSceneDim / sourceCanvas.width,
                effectiveMaxSceneDim / sourceCanvas.height,
            );
            const scaledWidth = Math.max(1, Math.floor(sourceCanvas.width * fitScale));
            const scaledHeight = Math.max(1, Math.floor(sourceCanvas.height * fitScale));
            if (!this.uploadCanvas && typeof document !== "undefined") {
                this.uploadCanvas = document.createElement("canvas");
            }
            if (this.uploadCanvas) {
                resizeCanvas(this.uploadCanvas, scaledWidth, scaledHeight);
                const uploadCtx = this.uploadCanvas.getContext("2d");
                if (uploadCtx) {
                    uploadCtx.imageSmoothingEnabled = true;
                    uploadCtx.imageSmoothingQuality = "high";
                    uploadCtx.clearRect(0, 0, scaledWidth, scaledHeight);
                    try {
                        uploadCtx.drawImage(sourceCanvas, 0, 0, scaledWidth, scaledHeight);
                    } catch (error) {
                        this.releaseSceneStorage();
                        throw error;
                    }
                    uploadSource = this.uploadCanvas;
                }
            }
            if (uploadSource === sourceCanvas) {
                this.releaseSceneStorage();
                return;
            }
        } else {
            this.releaseUploadCanvas();
        }

        // Separate sticky errors from prior draws from this upload's result.
        const validate = options?.validateUpload === true;
        if (validate) {
            for (let i = 0; i < 8 && gl.getError(); i++) {
                if (gl.isContextLost?.()) {
                    this.releaseSceneStorage();
                    return;
                }
            }
        }
        if (!this.sceneTexture) {
            this.sceneTexture = gl.createTexture();
            this.hasSceneTextureInitialized = false;
        }
        if (!this.sceneTexture) {
            this.releaseUploadCanvas();
            return;
        }

        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this.sceneTexture);
        if (this.unpackFlipY !== 1) {
            this.unpackFlipY = 1;
            gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 1);
            gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);
        }
        try {
            if (
                this.hasSceneTextureInitialized &&
                uploadSource.width === this.sceneCanvasWidth &&
                uploadSource.height === this.sceneCanvasHeight &&
                typeof gl.texSubImage2D === "function"
            ) {
                gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, uploadSource);
            } else {
                gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, uploadSource);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
                this.hasSceneTextureInitialized = true;
                this.sceneTextureMipmapped = false;
            }
        } catch (error) {
            this.releaseSceneStorage();
            throw error;
        }
        // WebGL reports failed allocations and copies via getError without throwing.
        if (validate && gl.getError()) {
            this.releaseSceneStorage();
            return;
        }
        this.sceneMipmapsDirty = this.supportsMipmapGeneration();
        this.sceneCanvasWidth = uploadSource.width;
        this.sceneCanvasHeight = uploadSource.height;
        this.boundSceneTexture = this.sceneTexture;
        this.sceneBlurDirty = true;
        this.sceneInteriorDirty = true;
        this.hasSceneTextureData = true;
    }

    private supportsMipmapGeneration(): boolean {
        return (
            this.isWebgl2 &&
            typeof this.gl.generateMipmap === "function" &&
            typeof this.gl.LINEAR_MIPMAP_LINEAR === "number"
        );
    }

    private prepareSceneMipmaps(needsMipmaps: boolean): void {
        // Filtering can change between shader paths without a new scene upload.
        const rebuild = needsMipmaps && this.sceneMipmapsDirty;
        if (!rebuild && this.sceneTextureMipmapped === needsMipmaps) return;
        const { gl } = this;
        gl.activeTexture(gl.TEXTURE0);
        if (this.boundSceneTexture !== this.sceneTexture) {
            gl.bindTexture(gl.TEXTURE_2D, this.sceneTexture);
            this.boundSceneTexture = this.sceneTexture;
        }
        if (rebuild) {
            gl.generateMipmap(gl.TEXTURE_2D);
            this.sceneMipmapsDirty = false;
        }
        if (this.sceneTextureMipmapped !== needsMipmaps) {
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, needsMipmaps ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
            this.sceneTextureMipmapped = needsMipmaps;
        }
    }

    private allocateHalfResTarget(
        fbo: WebGLFramebuffer,
        texture: WebGLTexture,
        width: number,
        height: number,
        useMipmap = false,
    ): boolean {
        const { gl } = this;
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(
            gl.TEXTURE_2D,
            gl.TEXTURE_MIN_FILTER,
            useMipmap ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR,
        );
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
        return gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    }

    private prepareActiveSceneTexture(
        blurValue: number,
        useScene: boolean,
        texelsPerCssX: number,
        texelsPerCssY: number,
    ): WebGLTexture | null {
        if (!useScene || !this.sceneTexture) {
            this.preBlurVarianceSrcPxSq = 0;
            this.preBlurExact = false;
            return this.sceneTexture;
        }
        if (
            blurValue <= 0 ||
            this.blurDownsampleFailed ||
            this.sceneCanvasWidth < 4 ||
            this.sceneCanvasHeight < 4
        ) {
            this.preBlurVarianceSrcPxSq = 0;
            this.preBlurExact = false;
            return this.sceneTexture;
        }

        const safeTexelsX = Number.isFinite(texelsPerCssX) && texelsPerCssX > 0 ? texelsPerCssX : 1;
        const safeTexelsY = Number.isFinite(texelsPerCssY) && texelsPerCssY > 0 ? texelsPerCssY : 1;
        const sigmaSrcX = blurValue * safeTexelsX;
        const sigmaSrcY = blurValue * safeTexelsY;
        const maxSigmaSrc = Math.max(sigmaSrcX, sigmaSrcY);
        if (maxSigmaSrc < 0.08) {
            this.preBlurVarianceSrcPxSq = 0;
            this.preBlurExact = false;
            return this.sceneTexture;
        }

        const { gl } = this;
        if (
            typeof gl.createFramebuffer !== "function" ||
            typeof gl.bindFramebuffer !== "function" ||
            typeof gl.framebufferTexture2D !== "function" ||
            typeof gl.checkFramebufferStatus !== "function"
        ) {
            this.blurDownsampleFailed = true;
            this.preBlurVarianceSrcPxSq = 0;
            this.preBlurExact = false;
            return this.sceneTexture;
        }
        const minSigmaSrc = Math.min(sigmaSrcX, sigmaSrcY);
        const minSceneDim = Math.min(this.sceneCanvasWidth, this.sceneCanvasHeight);
        let blurDownscale = 1;
        let downVarianceSrcPxSq = 0;
        let downPassMode = -1;
        if (minSigmaSrc >= 9.0 && minSceneDim >= 256) {
            blurDownscale = 0.125;
            downVarianceSrcPxSq = 5.25;
            downPassMode = 2;
        } else if (minSigmaSrc >= 4.0 && minSceneDim >= 64) {
            blurDownscale = 0.25;
            downVarianceSrcPxSq = 1.25;
            downPassMode = 1;
        } else if (minSigmaSrc >= 1.8 && minSceneDim >= 32) {
            blurDownscale = 0.5;
            downVarianceSrcPxSq = 0.25;
            downPassMode = 0;
        }

        const maxBlurWidth = Math.min(
            this.maxTextureSize,
            this.maxViewportWidth,
            Math.max(this.maxSceneTextureSize, this.sceneCanvasWidth),
        );
        const maxBlurHeight = Math.min(
            this.maxTextureSize,
            this.maxViewportHeight,
            Math.max(this.maxSceneTextureSize, this.sceneCanvasHeight),
        );
        let blurWidth = Math.max(2, Math.round(this.sceneCanvasWidth * blurDownscale));
        let blurHeight = Math.max(2, Math.round(this.sceneCanvasHeight * blurDownscale));
        if (blurWidth > maxBlurWidth || blurHeight > maxBlurHeight) {
            const fitScale = Math.min(maxBlurWidth / blurWidth, maxBlurHeight / blurHeight);
            blurWidth = Math.max(2, Math.floor(blurWidth * fitScale));
            blurHeight = Math.max(2, Math.floor(blurHeight * fitScale));
            if (downPassMode < 0) {
                downPassMode = 0;
                downVarianceSrcPxSq = 0.25;
            }
        }

        if (!this.blurDownsampleProgram) {
            const blurProgram = createLinkedProgram(gl, SEPARABLE_BLUR_VERTEX, SEPARABLE_BLUR_FRAGMENT);
            if (!blurProgram) {
                this.blurDownsampleFailed = true;
                this.preBlurVarianceSrcPxSq = 0;
                this.preBlurExact = false;
                return this.sceneTexture;
            }
            gl.useProgram(blurProgram);
            this.programState.activeProgram = blurProgram;
            gl.uniform1i(gl.getUniformLocation(blurProgram, "uSourceTex"), 0);
            this.blurTexelStepLoc = gl.getUniformLocation(blurProgram, "uTexelStep");
            this.blurHalfTexelLoc = gl.getUniformLocation(blurProgram, "uHalfTexel");
            this.blurPassModeLoc = gl.getUniformLocation(blurProgram, "uPassMode");
            this.blurCenterWeightLoc = gl.getUniformLocation(blurProgram, "uCenterWeight");
            this.blurPairOffsetsLoc = gl.getUniformLocation(blurProgram, "uPairOffsets");
            this.blurPairWeightsLoc = gl.getUniformLocation(blurProgram, "uPairWeights");
            this.blurDownsampleProgram = blurProgram;
        }

        if (!this.blurHalfDownFbo) {
            this.blurHalfDownFbo = gl.createFramebuffer();
        }
        if (!this.blurHalfDownTexture) {
            this.blurHalfDownTexture = gl.createTexture();
        }
        if (!this.blurHalfFbo) {
            this.blurHalfFbo = gl.createFramebuffer();
        }
        if (!this.blurHalfTexture) {
            this.blurHalfTexture = gl.createTexture();
        }
        if (
            !this.blurHalfDownFbo ||
            !this.blurHalfDownTexture ||
            !this.blurHalfFbo ||
            !this.blurHalfTexture
        ) {
            if (this.blurHalfDownFbo) {
                gl.deleteFramebuffer(this.blurHalfDownFbo);
                this.blurHalfDownFbo = null;
            }
            if (this.blurHalfDownTexture) {
                gl.deleteTexture(this.blurHalfDownTexture);
                this.blurHalfDownTexture = null;
            }
            if (this.blurHalfFbo) {
                gl.deleteFramebuffer(this.blurHalfFbo);
                this.blurHalfFbo = null;
            }
            if (this.blurHalfTexture) {
                gl.deleteTexture(this.blurHalfTexture);
                this.blurHalfTexture = null;
            }
            this.blurDownsampleFailed = true;
            this.preBlurVarianceSrcPxSq = 0;
            this.preBlurExact = false;
            return this.sceneTexture;
        }

        if (blurWidth !== this.blurHalfWidth || blurHeight !== this.blurHalfHeight) {
            if (this.boundInteriorTexture === this.blurHalfTexture) {
                const tex4 = (gl as unknown as { TEXTURE4?: number }).TEXTURE4 ?? gl.TEXTURE0 + 4;
                gl.activeTexture(tex4);
                gl.bindTexture(gl.TEXTURE_2D, null);
                gl.activeTexture(gl.TEXTURE0);
                this.boundInteriorTexture = null;
            }
            this.blurHalfWidth = blurWidth;
            this.blurHalfHeight = blurHeight;
            const pingReady = this.allocateHalfResTarget(
                this.blurHalfDownFbo,
                this.blurHalfDownTexture,
                blurWidth,
                blurHeight,
            );
            const pongReady = pingReady
                ? this.allocateHalfResTarget(
                      this.blurHalfFbo,
                      this.blurHalfTexture,
                      blurWidth,
                      blurHeight,
                  )
                : false;
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            if (!pongReady) {
                gl.deleteFramebuffer(this.blurHalfDownFbo);
                gl.deleteTexture(this.blurHalfDownTexture);
                gl.deleteFramebuffer(this.blurHalfFbo);
                gl.deleteTexture(this.blurHalfTexture);
                this.blurHalfDownFbo = null;
                this.blurHalfDownTexture = null;
                this.blurHalfFbo = null;
                this.blurHalfTexture = null;
                this.blurHalfWidth = 0;
                this.blurHalfHeight = 0;
                this.boundSceneTexture = null;
                this.blurDownsampleFailed = true;
                this.preBlurVarianceSrcPxSq = 0;
                this.preBlurExact = false;
                return this.sceneTexture;
            }
            this.sceneBlurDirty = true;
            this.cachedBlurSigmaKeyX = -1;
            this.cachedBlurSigmaKeyY = -1;
            this.cachedBlurDownscale = -1;
            this.boundSceneTexture = this.blurHalfTexture;
        }

        const actualScaleX = blurWidth / this.sceneCanvasWidth;
        const actualScaleY = blurHeight / this.sceneCanvasHeight;
        const remSigmaSrcX = Math.sqrt(Math.max(0, sigmaSrcX * sigmaSrcX - downVarianceSrcPxSq));
        const remSigmaSrcY = Math.sqrt(Math.max(0, sigmaSrcY * sigmaSrcY - downVarianceSrcPxSq));
        const targetSigmaTexX = remSigmaSrcX * actualScaleX;
        const targetSigmaTexY = remSigmaSrcY * actualScaleY;
        const maxSigmaTex = Math.max(targetSigmaTexX, targetSigmaTexY);
        const MAX_SIGMA_PER_PASS = 3.2;
        const MAX_ITERATIONS = 4;
        const iterCount =
            maxSigmaTex > MAX_SIGMA_PER_PASS
                ? Math.min(MAX_ITERATIONS, Math.ceil((maxSigmaTex / MAX_SIGMA_PER_PASS) ** 2))
                : 1;
        const invSqrtIter = 1 / Math.sqrt(iterCount);
        const iterSigmaX = Math.min(MAX_SIGMA_PER_PASS, targetSigmaTexX * invSqrtIter);
        const iterSigmaY = Math.min(MAX_SIGMA_PER_PASS, targetSigmaTexY * invSqrtIter);

        const sigmaKeyX = Math.round(sigmaSrcX * 20);
        const sigmaKeyY = Math.round(sigmaSrcY * 20);
        const needsBlurPass =
            this.sceneBlurDirty ||
            blurDownscale !== this.cachedBlurDownscale ||
            Math.abs(sigmaKeyX - this.cachedBlurSigmaKeyX) > 1 ||
            Math.abs(sigmaKeyY - this.cachedBlurSigmaKeyY) > 1;

        if (needsBlurPass) {
            if (this.boundInteriorTexture === this.blurHalfTexture) {
                const tex4 = (gl as unknown as { TEXTURE4?: number }).TEXTURE4 ?? gl.TEXTURE0 + 4;
                gl.activeTexture(tex4);
                gl.bindTexture(gl.TEXTURE_2D, null);
                gl.activeTexture(gl.TEXTURE0);
                this.boundInteriorTexture = null;
            }
            this.sceneBlurDirty = false;
            this.sceneInteriorDirty = true;
            this.cachedBlurDownscale = blurDownscale;
            this.cachedBlurSigmaKeyX = sigmaKeyX;
            this.cachedBlurSigmaKeyY = sigmaKeyY;

            const restoreSceneMipFilter = this.sceneTextureMipmapped;
            gl.activeTexture(gl.TEXTURE0);
            if (restoreSceneMipFilter) {
                gl.bindTexture(gl.TEXTURE_2D, this.sceneTexture);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
            }
            if (this.blurHalfMipmapped) {
                gl.bindTexture(gl.TEXTURE_2D, this.blurHalfTexture);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
                this.blurHalfMipmapped = false;
            }

            gl.viewport(0, 0, blurWidth, blurHeight);
            if (this.programState.activeProgram !== this.blurDownsampleProgram) {
                gl.useProgram(this.blurDownsampleProgram);
                this.programState.activeProgram = this.blurDownsampleProgram;
            }

            const invSceneW = 1 / this.sceneCanvasWidth;
            const invSceneH = 1 / this.sceneCanvasHeight;
            const invBlurW = 1 / blurWidth;
            const invBlurH = 1 / blurHeight;

            let inputTexForFirstH: WebGLTexture = this.sceneTexture;
            let inputHalfTexelX = 0.5 * invSceneW;
            let inputHalfTexelY = 0.5 * invSceneH;
            let inputStepX = invSceneW;

            if (downPassMode >= 0) {
                gl.bindFramebuffer(gl.FRAMEBUFFER, this.blurHalfFbo);
                gl.bindTexture(gl.TEXTURE_2D, this.sceneTexture);
                if (this.blurPassModeLoc) gl.uniform1f(this.blurPassModeLoc, downPassMode);
                if (this.blurTexelStepLoc) gl.uniform2f(this.blurTexelStepLoc, invSceneW, invSceneH);
                if (this.blurHalfTexelLoc) gl.uniform2f(this.blurHalfTexelLoc, 0.5 * invSceneW, 0.5 * invSceneH);
                gl.drawArrays(gl.TRIANGLES, 0, 3);
                inputTexForFirstH = this.blurHalfTexture;
                inputHalfTexelX = 0.5 * invBlurW;
                inputHalfTexelY = 0.5 * invBlurH;
                inputStepX = invBlurW;
            }

            const kernelX = buildSeparableGaussianKernel(iterSigmaX);
            const kernelY = iterSigmaY === iterSigmaX ? kernelX : buildSeparableGaussianKernel(iterSigmaY);
            const isotropicKernel = kernelY === kernelX;
            if (this.blurPassModeLoc) gl.uniform1f(this.blurPassModeLoc, 3);
            if (isotropicKernel) {
                if (this.blurCenterWeightLoc) gl.uniform1f(this.blurCenterWeightLoc, kernelX.centerWeight);
                if (this.blurPairOffsetsLoc) {
                    gl.uniform4f(
                        this.blurPairOffsetsLoc,
                        kernelX.offset1,
                        kernelX.offset2,
                        kernelX.offset3,
                        kernelX.offset4,
                    );
                }
                if (this.blurPairWeightsLoc) {
                    gl.uniform4f(
                        this.blurPairWeightsLoc,
                        kernelX.weight1,
                        kernelX.weight2,
                        kernelX.weight3,
                        kernelX.weight4,
                    );
                }
            }

            for (let iteration = 0; iteration < iterCount; iteration += 1) {
                gl.bindFramebuffer(gl.FRAMEBUFFER, this.blurHalfDownFbo);
                gl.bindTexture(gl.TEXTURE_2D, iteration === 0 ? inputTexForFirstH : this.blurHalfTexture);
                if (this.blurTexelStepLoc) {
                    gl.uniform2f(this.blurTexelStepLoc, iteration === 0 ? inputStepX : invBlurW, 0);
                }
                if (this.blurHalfTexelLoc && (iteration === 0 || (iteration === 1 && downPassMode < 0))) {
                    gl.uniform2f(
                        this.blurHalfTexelLoc,
                        iteration === 0 ? inputHalfTexelX : 0.5 * invBlurW,
                        iteration === 0 ? inputHalfTexelY : 0.5 * invBlurH,
                    );
                }
                if (!isotropicKernel) {
                    if (this.blurCenterWeightLoc) gl.uniform1f(this.blurCenterWeightLoc, kernelX.centerWeight);
                    if (this.blurPairOffsetsLoc) {
                        gl.uniform4f(
                            this.blurPairOffsetsLoc,
                            kernelX.offset1,
                            kernelX.offset2,
                            kernelX.offset3,
                            kernelX.offset4,
                        );
                    }
                    if (this.blurPairWeightsLoc) {
                        gl.uniform4f(
                            this.blurPairWeightsLoc,
                            kernelX.weight1,
                            kernelX.weight2,
                            kernelX.weight3,
                            kernelX.weight4,
                        );
                    }
                }
                gl.drawArrays(gl.TRIANGLES, 0, 3);

                gl.bindFramebuffer(gl.FRAMEBUFFER, this.blurHalfFbo);
                gl.bindTexture(gl.TEXTURE_2D, this.blurHalfDownTexture);
                if (this.blurTexelStepLoc) gl.uniform2f(this.blurTexelStepLoc, 0, invBlurH);
                if (this.blurHalfTexelLoc && iteration === 0 && downPassMode < 0) {
                    gl.uniform2f(this.blurHalfTexelLoc, 0.5 * invBlurW, 0.5 * invBlurH);
                }
                if (!isotropicKernel) {
                    if (this.blurCenterWeightLoc) gl.uniform1f(this.blurCenterWeightLoc, kernelY.centerWeight);
                    if (this.blurPairOffsetsLoc) {
                        gl.uniform4f(
                            this.blurPairOffsetsLoc,
                            kernelY.offset1,
                            kernelY.offset2,
                            kernelY.offset3,
                            kernelY.offset4,
                        );
                    }
                    if (this.blurPairWeightsLoc) {
                        gl.uniform4f(
                            this.blurPairWeightsLoc,
                            kernelY.weight1,
                            kernelY.weight2,
                            kernelY.weight3,
                            kernelY.weight4,
                        );
                    }
                }
                gl.drawArrays(gl.TRIANGLES, 0, 3);
            }

            if (restoreSceneMipFilter) {
                gl.bindTexture(gl.TEXTURE_2D, this.sceneTexture);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
            }

            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            gl.viewport(0, 0, this.pixelWidth, this.pixelHeight);
            gl.bindTexture(gl.TEXTURE_2D, this.blurHalfTexture);
            if (this.supportsMipmapGeneration() && blurDownscale >= 0.5) {
                gl.generateMipmap(gl.TEXTURE_2D);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
                this.blurHalfMipmapped = true;
            }
            this.boundSceneTexture = this.blurHalfTexture;
        }

        const achievedVarSrcX = downVarianceSrcPxSq + iterCount * (iterSigmaX / actualScaleX) ** 2;
        const achievedVarSrcY = downVarianceSrcPxSq + iterCount * (iterSigmaY / actualScaleY) ** 2;
        this.preBlurExact =
            targetSigmaTexX <= MAX_SIGMA_PER_PASS * Math.sqrt(MAX_ITERATIONS) + 1e-4 &&
            targetSigmaTexY <= MAX_SIGMA_PER_PASS * Math.sqrt(MAX_ITERATIONS) + 1e-4;
        this.preBlurVarianceSrcPxSq = this.preBlurExact
            ? sigmaSrcX * sigmaSrcY
            : Math.sqrt(achievedVarSrcX * achievedVarSrcY);

        return this.blurHalfTexture;
    }

    private getMediumCoefficients(frame: GlassFrameParams): GlassMediumCoefficients {
        const [r, g, b] = frame.tintColor;
        const { tintOpacity, thickness } = frame;
        if (
            this.mediumCoefficients === null || r !== this.mediumTintR || g !== this.mediumTintG ||
            b !== this.mediumTintB || tintOpacity !== this.mediumTintA || thickness !== this.mediumThickness
        ) {
            this.mediumTintR = r;
            this.mediumTintG = g;
            this.mediumTintB = b;
            this.mediumTintA = tintOpacity;
            this.mediumThickness = thickness;
            this.mediumCoefficients = resolveGlassMedium(r, g, b, tintOpacity, thickness);
        }
        return this.mediumCoefficients;
    }

    private prepareCoarseInterior(
        frame: GlassFrameParams,
        activeSceneTex: WebGLTexture | null,
        medium: GlassMediumCoefficients,
        blurRadiusPx: number,
        saturation: number,
        sharpness: number,
        dpr: number,
        interiorMargin: number,
        lightTiltHorizontal: number,
        lightTiltVertical: number,
        effectiveHollow: boolean,
        hollowBlurPx: number,
        preBlurVarianceSrcPxSq: number,
        residualInteriorSigmaPx: number,
    ): boolean {
        const innerCssW = frame.width - 2 * interiorMargin;
        const innerCssH = frame.height - 2 * interiorMargin;
        const coarseBlurCss = effectiveHollow ? Math.max(frame.blur, hollowBlurPx) : frame.blur;
        if (
            this.interiorPassFailed ||
            !activeSceneTex ||
            !frame.sceneRect ||
            residualInteriorSigmaPx < 2.0 ||
            coarseBlurCss < 3 ||
            sharpness > 0 ||
            innerCssW < 96 ||
            innerCssH < 96 ||
            this.pixelWidth * this.pixelHeight < 200_000
        ) {
            return false;
        }

        const { gl } = this;
        if (!this.interiorProgram) {
            const interiorSources = this.isWebgl2
                ? buildWebgl2Sources(VERTEX_SHADER_SOURCE, FRAGMENT_SHADER_SOURCE, ["LG_WEBGL2", "LG_INTERIOR_PASS"], false)
                : {
                      vertex: `#define LG_INTERIOR_PASS\n${VERTEX_SHADER_SOURCE}`,
                      fragment: `#define LG_INTERIOR_PASS\n${FRAGMENT_SHADER_SOURCE}`,
                  };
            const prog = createLinkedProgram(gl, interiorSources.vertex, interiorSources.fragment);
            if (!prog) {
                this.interiorPassFailed = true;
                return false;
            }
            gl.useProgram(prog);
            this.programState.activeProgram = prog;
            gl.uniform1i(gl.getUniformLocation(prog, "uSceneTex"), 0);
            const bleedLoc = gl.getUniformLocation(prog, "uCoalesceBleed");
            if (bleedLoc) gl.uniform4f(bleedLoc, 0, 0, 0, 0);
            const blurScaleLoc = gl.getUniformLocation(prog, "uInteriorBlurScale");
            if (blurScaleLoc) gl.uniform1f(blurScaleLoc, 1);
            this.interiorUSizeLoc = gl.getUniformLocation(prog, "uSize");
            this.interiorUOpticalLoc = gl.getUniformLocation(prog, "uOptical");
            this.interiorUTintLoc = gl.getUniformLocation(prog, "uTint");
            this.interiorUMediumLoc = gl.getUniformLocation(prog, "uMedium");
            this.interiorUSaturationLoc = gl.getUniformLocation(prog, "uSaturation");
            this.interiorUSharpnessLoc = gl.getUniformLocation(prog, "uSharpness");
            this.interiorUPixelSizeLoc = gl.getUniformLocation(prog, "uPixelSize");
            this.interiorUHollowLoc = gl.getUniformLocation(prog, "uHollow");
            this.interiorUHighlightLoc = gl.getUniformLocation(prog, "uHighlight");
            this.interiorUSceneRectLoc = gl.getUniformLocation(prog, "uSceneRect");
            this.interiorUUvPerCssPxLoc = gl.getUniformLocation(prog, "uUvPerCssPx");
            this.interiorUBezelBlurUvLoc = gl.getUniformLocation(prog, "uBezelBlurUv");
            if (this.interiorUBezelBlurUvLoc) gl.uniform2f(this.interiorUBezelBlurUvLoc, 0, 0);
            this.interiorUBlurOffset1Loc = gl.getUniformLocation(prog, "uBlurOffset1");
            this.interiorUBlurOffset2Loc = gl.getUniformLocation(prog, "uBlurOffset2");
            this.interiorUDirectBlurClampLoc = gl.getUniformLocation(prog, "uDirectBlurClamp");
            this.interiorULightTiltLoc = gl.getUniformLocation(prog, "uLightTilt");
            this.interiorProgram = prog;
        }

        if (!this.interiorFbo) this.interiorFbo = gl.createFramebuffer();
        if (!this.interiorTexture) this.interiorTexture = gl.createTexture();
        if (!this.interiorFbo || !this.interiorTexture) {
            if (this.interiorFbo) {
                gl.deleteFramebuffer(this.interiorFbo);
                this.interiorFbo = null;
            }
            if (this.interiorTexture) {
                gl.deleteTexture(this.interiorTexture);
                this.interiorTexture = null;
            }
            this.boundInteriorTexture = null;
            this.interiorPassFailed = true;
            return false;
        }

        const interiorScale = Math.min(dpr, this.smallMemory ? 0.5 : 1, Math.max(0.5, dpr * 0.4));
        const interiorW = Math.min(this.maxSceneTextureSize, Math.max(32, Math.round(frame.width * interiorScale)));
        const interiorH = Math.min(this.maxSceneTextureSize, Math.max(32, Math.round(frame.height * interiorScale)));

        if (interiorW !== this.interiorWidth || interiorH !== this.interiorHeight) {
            this.interiorWidth = interiorW;
            this.interiorHeight = interiorH;
            const ready = this.allocateHalfResTarget(
                this.interiorFbo,
                this.interiorTexture,
                interiorW,
                interiorH,
            );
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D, activeSceneTex);
            this.boundSceneTexture = activeSceneTex;
            if (!ready) {
                gl.deleteFramebuffer(this.interiorFbo);
                gl.deleteTexture(this.interiorTexture);
                this.interiorFbo = null;
                this.interiorTexture = null;
                this.interiorWidth = 0;
                this.interiorHeight = 0;
                this.boundInteriorTexture = null;
                this.interiorPassFailed = true;
                return false;
            }
            this.sceneInteriorDirty = true;
        }

        const { relX, relY, relW, relH } = frame.sceneRect;
        const useBlurHalf = activeSceneTex === this.blurHalfTexture;
        const effectivePreBlurVar = useBlurHalf ? preBlurVarianceSrcPxSq : 0;
        const interiorKeyBlur = coarseBlurCss * 1000 + effectivePreBlurVar;
        const hollowFlag = effectiveHollow ? 1 : 0;
        const interiorParamsChanged =
            !this.hasInteriorKey ||
            frame.width !== this.lastInteriorFrameW ||
            frame.height !== this.lastInteriorFrameH ||
            frame.ior !== this.lastInteriorIor ||
            frame.thickness !== this.lastInteriorThickness ||
            interiorKeyBlur !== this.lastInteriorBlurPx ||
            saturation !== this.lastInteriorSaturation ||
            sharpness !== this.lastInteriorSharpness ||
            medium !== this.lastInteriorMedium ||
            frame.highlight !== this.lastInteriorHighlight ||
            blurRadiusPx !== this.lastInteriorBlurRadiusPx ||
            hollowFlag !== this.lastInteriorHollow ||
            lightTiltHorizontal !== this.lastInteriorTiltH ||
            lightTiltVertical !== this.lastInteriorTiltV ||
            relX !== this.lastInteriorRelX ||
            relY !== this.lastInteriorRelY ||
            relW !== this.lastInteriorRelW ||
            relH !== this.lastInteriorRelH ||
            useBlurHalf !== this.lastInteriorUseBlurHalf;

        if (this.sceneInteriorDirty || interiorParamsChanged) {
            const interiorBlurSampling = resolveWebglBlurSamplingParams(
                coarseBlurCss,
                effectivePreBlurVar,
                frame.width,
                frame.height,
                relX,
                relY,
                relW,
                relH,
                this.sceneCanvasWidth,
                this.sceneCanvasHeight,
                this.interiorSamplingScratch,
            );
            const clampFlag = interiorBlurSampling.clampNeeded ? 1 : 0;

            gl.bindFramebuffer(gl.FRAMEBUFFER, this.interiorFbo);
            gl.viewport(0, 0, interiorW, interiorH);
            if (this.programState.activeProgram !== this.interiorProgram) {
                gl.useProgram(this.interiorProgram);
                this.programState.activeProgram = this.interiorProgram;
            }
            if (this.boundSceneTexture !== activeSceneTex) {
                gl.activeTexture(gl.TEXTURE0);
                gl.bindTexture(gl.TEXTURE_2D, activeSceneTex);
                this.boundSceneTexture = activeSceneTex;
            }

            if (this.interiorUSizeLoc && (frame.width !== this.lastInteriorFrameW || frame.height !== this.lastInteriorFrameH)) {
                gl.uniform2f(this.interiorUSizeLoc, frame.width, frame.height);
            }
            if (
                this.interiorUOpticalLoc &&
                (frame.ior !== this.lastInteriorIor || frame.thickness !== this.lastInteriorThickness)
            ) {
                gl.uniform4f(this.interiorUOpticalLoc, frame.ior, frame.thickness, 0, 0);
            }
            const interiorPixelSizeX = frame.width / interiorW;
            const interiorPixelSizeY = frame.height / interiorH;
            if (
                this.interiorUPixelSizeLoc &&
                (interiorPixelSizeX !== this.lastInteriorPixelSizeX ||
                    interiorPixelSizeY !== this.lastInteriorPixelSizeY)
            ) {
                this.lastInteriorPixelSizeX = interiorPixelSizeX;
                this.lastInteriorPixelSizeY = interiorPixelSizeY;
                gl.uniform2f(this.interiorUPixelSizeLoc, interiorPixelSizeX, interiorPixelSizeY);
            }
            if (this.interiorUSaturationLoc && saturation !== this.lastInteriorSaturation) {
                gl.uniform1f(this.interiorUSaturationLoc, saturation);
            }
            if (this.interiorUSharpnessLoc && sharpness !== this.lastInteriorSharpness) {
                gl.uniform1f(this.interiorUSharpnessLoc, sharpness);
            }
            if (this.interiorUHollowLoc && hollowFlag !== this.lastInteriorHollow) {
                gl.uniform1f(this.interiorUHollowLoc, hollowFlag);
            }
            if (medium !== this.lastInteriorMedium) {
                if (this.interiorUTintLoc) {
                    gl.uniform4f(this.interiorUTintLoc, ...frame.tintColor, frame.tintOpacity);
                }
                if (this.interiorUMediumLoc) {
                    gl.uniform4f(this.interiorUMediumLoc, ...medium);
                }
            }
            if (
                this.interiorUHighlightLoc &&
                (frame.highlight !== this.lastInteriorHighlight || blurRadiusPx !== this.lastInteriorBlurRadiusPx)
            ) {
                gl.uniform4f(this.interiorUHighlightLoc, frame.highlight, 0, 4.0, blurRadiusPx);
            }
            if (
                this.interiorUSceneRectLoc &&
                (relX !== this.lastInteriorRelX ||
                    relY !== this.lastInteriorRelY ||
                    relW !== this.lastInteriorRelW ||
                    relH !== this.lastInteriorRelH)
            ) {
                gl.uniform4f(this.interiorUSceneRectLoc, relX, relY, relW, relH);
            }
            if (
                this.interiorUUvPerCssPxLoc &&
                (relW !== this.lastInteriorRelW ||
                    relH !== this.lastInteriorRelH ||
                    frame.width !== this.lastInteriorFrameW ||
                    frame.height !== this.lastInteriorFrameH)
            ) {
                gl.uniform2f(
                    this.interiorUUvPerCssPxLoc,
                    relW / Math.max(1, frame.width),
                    relH / Math.max(1, frame.height),
                );
            }
            if (this.interiorUBlurOffset1Loc) {
                gl.uniform2f(
                    this.interiorUBlurOffset1Loc,
                    interiorBlurSampling.blurOffset1X,
                    interiorBlurSampling.blurOffset1Y,
                );
            }
            if (this.interiorUBlurOffset2Loc) {
                gl.uniform2f(
                    this.interiorUBlurOffset2Loc,
                    interiorBlurSampling.blurOffset2X,
                    interiorBlurSampling.blurOffset2Y,
                );
            }
            if (this.interiorUDirectBlurClampLoc) {
                gl.uniform1f(this.interiorUDirectBlurClampLoc, clampFlag);
            }
            if (
                this.interiorULightTiltLoc &&
                (lightTiltHorizontal !== this.lastInteriorTiltH ||
                    lightTiltVertical !== this.lastInteriorTiltV)
            ) {
                gl.uniform2f(this.interiorULightTiltLoc, lightTiltHorizontal, lightTiltVertical);
            }

            gl.drawArrays(gl.TRIANGLES, 0, 3);
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            gl.viewport(0, 0, this.pixelWidth, this.pixelHeight);

            this.sceneInteriorDirty = false;
            this.hasInteriorKey = true;
            this.lastInteriorFrameW = frame.width;
            this.lastInteriorFrameH = frame.height;
            this.lastInteriorIor = frame.ior;
            this.lastInteriorThickness = frame.thickness;
            this.lastInteriorBlurPx = interiorKeyBlur;
            this.lastInteriorSaturation = saturation;
            this.lastInteriorSharpness = sharpness;
            this.lastInteriorMedium = medium;
            this.lastInteriorHighlight = frame.highlight;
            this.lastInteriorBlurRadiusPx = blurRadiusPx;
            this.lastInteriorHollow = hollowFlag;
            this.lastInteriorTiltH = lightTiltHorizontal;
            this.lastInteriorTiltV = lightTiltVertical;
            this.lastInteriorRelX = relX;
            this.lastInteriorRelY = relY;
            this.lastInteriorRelW = relW;
            this.lastInteriorRelH = relH;
            this.lastInteriorUseBlurHalf = useBlurHalf;
        }

        if (this.boundInteriorTexture !== this.interiorTexture) {
            const tex4 = (gl as unknown as { TEXTURE4?: number }).TEXTURE4 ?? gl.TEXTURE0 + 4;
            gl.activeTexture(tex4);
            gl.bindTexture(gl.TEXTURE_2D, this.interiorTexture);
            gl.activeTexture(gl.TEXTURE0);
            this.boundInteriorTexture = this.interiorTexture;
        }
        return true;
    }

    private materialProgram?: WebGLProgram | null;
    private materialUniforms?: ReturnType<typeof createMaterialUniforms>;

    private drawMaterial(frame: GlassFrameParams, tier: number): boolean {
        const { gl } = this;
        const rect = frame.sceneRect;
        if (!rect || !this.sceneTexture || !this.hasSceneTextureData || !this.isWebgl2) return false;
        if (this.materialProgram === undefined) {
            this.materialProgram = createLinkedProgram(gl, MATERIAL_VERTEX, MATERIAL_FRAGMENT);
            if (this.materialProgram) {
                this.materialUniforms = createMaterialUniforms(gl, this.materialProgram);
            }
        }
        if (!this.materialProgram || !this.materialUniforms) return false;
        if (this.programState.activeProgram !== this.materialProgram) {
            gl.useProgram(this.materialProgram);
            this.programState.activeProgram = this.materialProgram;
        }
        gl.activeTexture(gl.TEXTURE0);
        if (this.boundSceneTexture !== this.sceneTexture) {
            gl.bindTexture(gl.TEXTURE_2D, this.sceneTexture);
            this.boundSceneTexture = this.sceneTexture;
        }
        const blur = Math.min(60, frame.blur) * (tier === 0 ? 1 : tier === 1 ? 0.5 : 0);
        const mipmaps = blur > 0 && this.supportsMipmapGeneration();
        this.prepareSceneMipmaps(mipmaps);
        const u = this.materialUniforms;
        const span = Math.min(frame.width, frame.height);
        const lens = resolveMaterialLens(frame, span, frame.radius, tier);
        const clear = frame.variant === "clear";
        u.rect(rect.relX, 1 - rect.relY - rect.relH, rect.relW, rect.relH);
        u.size(frame.width, frame.height);
        u.radius(Math.min(frame.radius, span * 0.5));
        u.depth(lens.depth);
        u.travel(lens.travel);
        u.dispersion(lens.dispersion);
        u.clearGlass(Number(clear));
        u.dark(frame.dark ? 1 : 0);
        u.blur(blur);
        u.sharpness(frame.sharpness ?? 0);
        u.light(frame.highlight / (clear ? 0.95 : 0.5));
        u.saturation(frame.saturation ?? 1);
        u.tint(frame.tintColor[0], frame.tintColor[1], frame.tintColor[2], frame.tintOpacity);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        return true;
    }

    render(frame: GlassFrameParams): void {
        if (this.disposed) return;
        if (typeof this.gl.isContextLost === "function" && this.gl.isContextLost()) return;
        const minSpan = Math.min(frame.width, frame.height);
        if (!Number.isFinite(Math.max(frame.width, frame.height)) || minSpan < 2) return;
        const peers = frame.coalescePeers ?? [];
        const peerCount = Math.min(4, peers.length);
        const bleedPx = peerCount > 0 ? Math.max(0, frame.bleedPx ?? 0) : 0;
        const cssCanvasWidth = frame.width + bleedPx * 2;
        const cssCanvasHeight = frame.height + bleedPx * 2;

        const rawSharpness = resolveGlassSharpness(frame.sharpness, frame.blur);
        const tier = qualityTier;
        const sharpness = tier >= 2 ? 0 : rawSharpness;
        const deviceDpr = readDevicePixelRatio(this.canvas.ownerDocument);
        const requestedPixelRatio =
            frame.pixelRatio ??
            (sharpness > 0 ? resolveSharpnessPixelRatio(sharpness, deviceDpr) : undefined);
        let desiredDpr = resolveWebglPixelRatio(requestedPixelRatio, frame.radius, deviceDpr);
        if (frame.pixelRatio === undefined && tier >= 1) {
            desiredDpr = tier >= 2 ? Math.min(desiredDpr, 1.0) : Math.min(desiredDpr, Math.max(1, Math.min(deviceDpr, 1.5)));
        }
        const activeFramePixelLimit =
            (frame.sharpness !== undefined && frame.sharpness > 0) ||
            (sharpness > 0 && !this.hasConstrainedMemoryHint)
                ? Math.max(this.framePixelLimit, MAX_WEBGL_FRAMEBUFFER_PIXELS)
                : this.framePixelLimit;
        const maxAreaScale = Math.sqrt(activeFramePixelLimit / (cssCanvasWidth * cssCanvasHeight));
        const maxDimScale = Math.min(
            this.maxViewportWidth / Math.max(1, cssCanvasWidth),
            this.maxViewportHeight / Math.max(1, cssCanvasHeight),
        );
        const dpr = Math.min(desiredDpr, maxAreaScale, maxDimScale);
        const requestedWidth = Math.max(
            1,
            Math.min(this.maxViewportWidth, Math.floor(cssCanvasWidth * dpr)),
        );
        const requestedHeight = Math.max(
            1,
            Math.min(this.maxViewportHeight, Math.floor(cssCanvasHeight * dpr)),
        );

        // The requested canvas size can exceed the drawing buffer the browser grants.
        const dimensionsChanged = !this.pixelWidth || !this.pixelHeight ||
            requestedWidth !== this.canvas.width || requestedHeight !== this.canvas.height;
        if (dimensionsChanged) {
            resizeCanvas(this.canvas, requestedWidth, requestedHeight);
            this.pixelWidth = this.gl.drawingBufferWidth ?? requestedWidth;
            this.pixelHeight = this.gl.drawingBufferHeight ?? requestedHeight;
            if (!this.pixelWidth || !this.pixelHeight) return;
            this.gl.viewport(0, 0, this.pixelWidth, this.pixelHeight);
        }
        const targetWidth = this.pixelWidth;
        const targetHeight = this.pixelHeight;

        if (frame.variant && peerCount === 0 && this.drawMaterial(frame, tier)) return;

        const bezel = resolveRefractionBezel(minSpan, frame.bezel, frame.adaptiveRefraction === true);
        const direction = getRefractionDirectionId(frame.refractionDirection);
        const edgeFade = direction === 0 ? 0 : resolveRefractionEdgeFade(frame.refractionEdgeFade);

        const { gl } = this;
        const cornerStyle = resolveCornerStyle(frame.cornerStyle);
        const squircleFlag = cornerStyle === "squircle" ? 1 : 0;
        const geometryChanged = dimensionsChanged ||
            frame.width !== this.lastCssWidth || frame.height !== this.lastCssHeight ||
            frame.radius !== this.lastRadius || bezel !== this.lastBezel || dpr !== this.lastDpr ||
            frame.surface !== this.opticalSurface || frame.ior !== this.opticalIor ||
            cornerStyle !== this.stableGeomCornerStyle;
        this.stableGeomCornerStyle = cornerStyle;
        if (geometryChanged) {
            this.transferCache?.invalidate(false);
            this.transferLayout = null;
        }
        this.stableGeometryFrames = geometryChanged ? 0 : this.stableGeometryFrames + 1;
        if (frame.surface !== this.opticalSurface || frame.ior !== this.opticalIor) {
            const lut = buildWebglOpticalLut(frame.surface, frame.ior, this.opticalLutSize);
            if (lut !== this.opticalLut) {
                gl.activeTexture(gl.TEXTURE1);
                gl.bindTexture(gl.TEXTURE_2D, this.opticalTexture);
                if (this.unpackFlipY !== 0) {
                    this.unpackFlipY = 0;
                    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
                    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);
                }
                gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, this.opticalLutSize, 2, 0,
                    gl.RGBA, gl.UNSIGNED_BYTE, lut);
                gl.activeTexture(gl.TEXTURE0);
                this.opticalLut = lut;
            }
            this.opticalSurface = frame.surface;
            this.opticalIor = frame.ior;
        }

        const blurRadiusPx = frame.blur > 0 ? Math.min(22.0, frame.blur * 2.2) : 0;
        const effectiveHollow = Boolean(
            frame.hollow && direction === 0 && frame.width > bezel * 2 + 8 && frame.height > bezel * 2 + 8,
        );
        const hollowBlurPx = effectiveHollow ? Math.max(0, frame.hollowBlur ?? 6) : 0;
        const saturation = resolveGlassSaturation(frame.saturation) ?? -1;
        const chromaStrength = resolveEffectiveChromaticAberration(
            frame.chromaticAberration,
            frame.abbeNumber,
            frame.ior,
        );
        let scaleRatio = Math.max(0, frame.scaleRatio);
        const travelSpan = getRefractionSpan(frame.width, frame.height, frame.refractionDirection);
        const travelLimit = frame.adaptiveRefraction === true ? resolveRefractionTravel(travelSpan, bezel) : Infinity;
        const maxTravel = Math.min(
            travelLimit,
            Math.max(0, frame.maxScaleMultiplier ?? Infinity) * bezel * 0.5,
            Math.max(0, frame.maxRefractionPx ?? Infinity),
        );
        if (scaleRatio > 0 && Number.isFinite(maxTravel)) {
            const svgPeakRaw = resolveSvgPeakDisplacement(frame.surface, bezel, frame.thickness, frame.ior);
            const { blueMultiplier: blueGain } = resolveChromaticChannelScales(1, chromaStrength);
            const interferenceGain = 1 + 0.10 * Math.max(0, peerCount - 0.5);
            const peakTravel = 0.5 * svgPeakRaw * interferenceGain * blueGain;
            if (peakTravel > 0) scaleRatio = Math.min(scaleRatio, maxTravel / peakTravel);
        }
        const useSceneFlag = this.hasSceneTextureData && Boolean(frame.sceneRect) ? 1.0 : 0.0;
        const medium = useSceneFlag > 0.5 ? this.getMediumCoefficients(frame) : null;
        const uvPerCssX =
            useSceneFlag > 0.5 && frame.sceneRect ? frame.sceneRect.relW / Math.max(1, frame.width) : 0;
        const uvPerCssY =
            useSceneFlag > 0.5 && frame.sceneRect ? frame.sceneRect.relH / Math.max(1, frame.height) : 0;
        const texelsPerCssX = Math.abs(uvPerCssX) * this.sceneCanvasWidth;
        const texelsPerCssY = Math.abs(uvPerCssY) * this.sceneCanvasHeight;

        const isClearHollow = effectiveHollow && frame.blur <= 0 && hollowBlurPx > 0;
        let activeSceneTex: WebGLTexture | null = this.sceneTexture;
        let hollowSceneTex: WebGLTexture | null = null;
        if (useSceneFlag > 0.5 && frame.sceneRect) {
            if (frame.blur > 0) {
                activeSceneTex = this.prepareActiveSceneTexture(
                    frame.blur,
                    true,
                    texelsPerCssX,
                    texelsPerCssY,
                );
            } else if (isClearHollow) {
                const candidateHollowTex = this.prepareActiveSceneTexture(
                    hollowBlurPx,
                    true,
                    texelsPerCssX,
                    texelsPerCssY,
                );
                if (candidateHollowTex === this.blurHalfTexture && this.preBlurExact) {
                    hollowSceneTex = candidateHollowTex;
                }
                activeSceneTex = this.sceneTexture;
            } else {
                this.preBlurVarianceSrcPxSq = 0;
                this.preBlurExact = false;
                activeSceneTex = this.sceneTexture;
            }
        } else {
            this.preBlurVarianceSrcPxSq = 0;
            this.preBlurExact = false;
        }

        const usesRawSceneOnUnit0 = useSceneFlag > 0.5 && activeSceneTex === this.sceneTexture;
        if (usesRawSceneOnUnit0 && frame.sceneRect && this.supportsMipmapGeneration()) {
            const texelsX = texelsPerCssX * cssCanvasWidth;
            const texelsY = texelsPerCssY * cssCanvasHeight;
            const needsMipmaps =
                (frame.blur > 0 && this.blurDownsampleFailed) ||
                (isClearHollow && !hollowSceneTex) ||
                scaleRatio > 0 ||
                frame.highlight > 0 ||
                texelsX > targetWidth ||
                texelsY > targetHeight;
            this.prepareSceneMipmaps(needsMipmaps);
        }
        if (useSceneFlag > 0.5 && activeSceneTex && activeSceneTex !== this.boundSceneTexture) {
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D, activeSceneTex);
            this.boundSceneTexture = activeSceneTex;
        }

        const effectivePreBlurVar =
            useSceneFlag > 0.5 && activeSceneTex === this.blurHalfTexture ? this.preBlurVarianceSrcPxSq : 0;
        const blurSampling = this.blurSamplingScratch;
        blurSampling.shaderSigmaPx = 0;
        blurSampling.blurOffset1X = 0;
        blurSampling.blurOffset1Y = 0;
        blurSampling.blurOffset2X = 0;
        blurSampling.blurOffset2Y = 0;
        blurSampling.clampNeeded = false;
        let activeBlurSampling: WebglBlurSamplingParams = blurSampling;
        let bezelBlurUvX = 0;
        let bezelBlurUvY = 0;
        let interiorBlurScale = 1;
        let interiorClampNeeded = false;
        let residualInteriorSigmaPx = 0;
        if (useSceneFlag > 0.5 && frame.sceneRect) {
            const { relX, relY, relW, relH } = frame.sceneRect;
            if (frame.blur > 0) {
                const bezelPreBlurVar =
                    activeSceneTex === this.blurHalfTexture && this.preBlurExact
                        ? Number.POSITIVE_INFINITY
                        : effectivePreBlurVar;
                resolveWebglBlurSamplingParams(
                    frame.blur,
                    bezelPreBlurVar,
                    frame.width,
                    frame.height,
                    relX,
                    relY,
                    relW,
                    relH,
                    this.sceneCanvasWidth,
                    this.sceneCanvasHeight,
                    blurSampling,
                );
                if (blurSampling.shaderSigmaPx > 1e-4) {
                    bezelBlurUvX = Math.abs(uvPerCssX) * blurSampling.shaderSigmaPx;
                    bezelBlurUvY = Math.abs(uvPerCssY) * blurSampling.shaderSigmaPx;
                }
                residualInteriorSigmaPx = blurSampling.shaderSigmaPx;
                interiorClampNeeded = blurSampling.clampNeeded;
                if (effectiveHollow && hollowBlurPx > frame.blur) {
                    const hollowSampling = resolveWebglBlurSamplingParams(
                        hollowBlurPx,
                        effectivePreBlurVar,
                        frame.width,
                        frame.height,
                        relX,
                        relY,
                        relW,
                        relH,
                        this.sceneCanvasWidth,
                        this.sceneCanvasHeight,
                        this.hollowSamplingScratch,
                    );
                    residualInteriorSigmaPx = hollowSampling.shaderSigmaPx;
                    if (hollowSampling.shaderSigmaPx > 1e-4) {
                        if (blurSampling.shaderSigmaPx > 1e-4) {
                            interiorBlurScale = hollowSampling.shaderSigmaPx / blurSampling.shaderSigmaPx;
                        } else {
                            activeBlurSampling = hollowSampling;
                        }
                    }
                    interiorClampNeeded = activeBlurSampling.clampNeeded || hollowSampling.clampNeeded;
                }
            } else if (isClearHollow) {
                if (hollowSceneTex) {
                    interiorClampNeeded =
                        relX < 0.002 || relX + relW > 0.998 || relY < 0.002 || relY + relH > 0.998;
                } else {
                    resolveWebglBlurSamplingParams(
                        hollowBlurPx,
                        0,
                        frame.width,
                        frame.height,
                        relX,
                        relY,
                        relW,
                        relH,
                        this.sceneCanvasWidth,
                        this.sceneCanvasHeight,
                        blurSampling,
                    );
                    residualInteriorSigmaPx = blurSampling.shaderSigmaPx;
                    interiorClampNeeded = blurSampling.clampNeeded;
                }
            }
        }

        const interiorMargin = Math.max(Math.max(1.0, bezel), 14.0, 0.707107 / dpr + 0.5);
        const lightTiltHorizontal = frame.lightTilt?.horizontal ?? 0;
        const lightTiltVertical = frame.lightTilt?.vertical ?? 0;
        let interiorTexMode: 0 | 1 | 2 = 0;
        if (hollowSceneTex) {
            if (this.boundInteriorTexture !== hollowSceneTex) {
                const tex4 = (gl as unknown as { TEXTURE4?: number }).TEXTURE4 ?? gl.TEXTURE0 + 4;
                gl.activeTexture(tex4);
                gl.bindTexture(gl.TEXTURE_2D, hollowSceneTex);
                gl.activeTexture(gl.TEXTURE0);
                this.boundInteriorTexture = hollowSceneTex;
            }
            interiorTexMode = 2;
        } else if (
            medium &&
            peerCount === 0 &&
            bleedPx === 0 &&
            this.prepareCoarseInterior(
                frame,
                activeSceneTex ?? this.sceneTexture,
                medium,
                blurRadiusPx,
                saturation,
                sharpness,
                dpr,
                interiorMargin,
                lightTiltHorizontal,
                lightTiltVertical,
                effectiveHollow,
                hollowBlurPx,
                effectivePreBlurVar,
                residualInteriorSigmaPx,
            )
        ) {
            interiorTexMode = 1;
        }

        if (this.isWebgl2 && this.stableGeometryFrames >= 2 && peerCount === 0 && bleedPx === 0) {
            const layout = this.transferLayout ??= resolveTransferLayout(frame, targetWidth, targetHeight, interiorMargin);
            if (!this.transferCacheChecked && canAllocateOpticalTransfer(targetWidth, layout.storageHeight, this.maxTextureSize)) {
                this.transferCacheChecked = true;
                this.transferCache = OpticalTransferCache.create(
                    gl,
                    VERTEX_SHADER_SOURCE,
                    FRAGMENT_SHADER_SOURCE,
                    this.programState,
                );
            }
            if (
                this.transferCache?.render(
                    frame,
                    bezel,
                    scaleRatio,
                    direction,
                    edgeFade,
                    layout,
                    dpr,
                    this.opticalTexture,
                    this.opticalLutSize,
                    useSceneFlag > 0.5,
                    blurRadiusPx,
                    scaleRatio > 0 ? chromaStrength : 0,
                    saturation,
                    sharpness,
                    medium,
                    interiorTexMode,
                    activeBlurSampling,
                    effectiveHollow,
                    hollowBlurPx,
                    interiorBlurScale,
                    interiorClampNeeded,
                    bezelBlurUvX,
                    bezelBlurUvY,
                )
            ) {
                return;
            }
        }
        if (this.programState.activeProgram !== this.program) {
            gl.useProgram(this.program);
            this.programState.activeProgram = this.program;
        }

        const surfaceId = resolveSurfaceId(frame.surface);
        if (direction !== this.lastRefractionDirection || edgeFade !== this.lastRefractionEdgeFade) {
            this.lastRefractionDirection = direction;
            this.lastRefractionEdgeFade = edgeFade;
            gl.uniform2f(this.uRefractionLoc, direction, edgeFade);
        }

        if (
            this.uCoalesceBleedLoc &&
            (bleedPx !== this.lastBleedPx ||
                frame.width !== this.lastCssWidth ||
                frame.height !== this.lastCssHeight)
        ) {
            this.lastBleedPx = bleedPx;
            const bleedScaleX = (2 * bleedPx) / Math.max(1, frame.width);
            const bleedScaleY = (2 * bleedPx) / Math.max(1, frame.height);
            const bleedOffsetX = bleedPx > 0 ? -bleedPx / Math.max(1, frame.width) : 0;
            const bleedOffsetY = bleedPx > 0 ? -bleedPx / Math.max(1, frame.height) : 0;
            gl.uniform4f(this.uCoalesceBleedLoc, bleedScaleX, bleedScaleY, bleedOffsetX, bleedOffsetY);
        }

        if (frame.width !== this.lastCssWidth || frame.height !== this.lastCssHeight) {
            gl.uniform2f(this.uSizeLoc, frame.width, frame.height);
        }
        if (dpr !== this.lastDpr) {
            this.lastDpr = dpr;
            gl.uniform1f(this.uDprLoc, dpr);
        }
        const pixelSizeX = cssCanvasWidth / targetWidth;
        const pixelSizeY = cssCanvasHeight / targetHeight;
        if (pixelSizeX !== this.lastPixelSizeX || pixelSizeY !== this.lastPixelSizeY) {
            this.lastPixelSizeX = pixelSizeX;
            this.lastPixelSizeY = pixelSizeY;
            gl.uniform2f(this.uPixelSizeLoc, pixelSizeX, pixelSizeY);
        }
        if (
            frame.width !== this.lastCssWidth ||
            frame.height !== this.lastCssHeight ||
            frame.radius !== this.lastRadius ||
            bezel !== this.lastBezel
        ) {
            this.lastCssWidth = frame.width;
            this.lastCssHeight = frame.height;
            this.lastRadius = frame.radius;
            this.lastBezel = bezel;
            gl.uniform4f(
                this.uGeomLoc,
                frame.width * 0.5,
                frame.height * 0.5,
                frame.radius,
                bezel,
            );
        }
        if (
            frame.ior !== this.lastIor ||
            frame.thickness !== this.lastThickness ||
            scaleRatio !== this.lastScaleRatio ||
            surfaceId !== this.lastSurfaceId
        ) {
            this.lastIor = frame.ior;
            this.lastThickness = frame.thickness;
            this.lastScaleRatio = scaleRatio;
            this.lastSurfaceId = surfaceId;
            gl.uniform4f(
                this.uOpticalLoc,
                frame.ior,
                frame.thickness,
                scaleRatio,
                surfaceId,
            );
        }
        if (
            frame.tintColor[0] !== this.lastTintR ||
            frame.tintColor[1] !== this.lastTintG ||
            frame.tintColor[2] !== this.lastTintB ||
            frame.tintOpacity !== this.lastTintA
        ) {
            this.lastTintR = frame.tintColor[0];
            this.lastTintG = frame.tintColor[1];
            this.lastTintB = frame.tintColor[2];
            this.lastTintA = frame.tintOpacity;
            gl.uniform4f(
                this.uTintLoc,
                frame.tintColor[0],
                frame.tintColor[1],
                frame.tintColor[2],
                frame.tintOpacity,
            );
        }
        if (medium && medium !== this.lastDirectMedium) {
            this.lastDirectMedium = medium;
            if (this.uMediumLoc) {
                gl.uniform4f(this.uMediumLoc, ...medium);
            }
        }

        const darkRimScale = frame.darkRimScale ?? 1;
        if (this.uSaturationLoc && saturation !== this.lastSaturation) {
            this.lastSaturation = saturation;
            gl.uniform1f(this.uSaturationLoc, saturation);
        }
        if (this.uSharpnessLoc && sharpness !== this.lastSharpness) {
            this.lastSharpness = sharpness;
            gl.uniform1f(this.uSharpnessLoc, sharpness);
        }
        const samplingChroma = scaleRatio > 0 ? chromaStrength : 0;
        if (
            frame.highlight !== this.lastHighlight ||
            darkRimScale !== this.lastDarkRimScale ||
            samplingChroma !== this.lastChromaStrength ||
            blurRadiusPx !== this.lastBlurRadiusPx
        ) {
            this.lastHighlight = frame.highlight;
            this.lastDarkRimScale = darkRimScale;
            this.lastChromaStrength = samplingChroma;
            this.lastBlurRadiusPx = blurRadiusPx;
            gl.uniform4f(this.uHighlightLoc, frame.highlight, samplingChroma, darkRimScale, blurRadiusPx);
        }

        if (interiorMargin !== this.lastInteriorMargin) {
            this.lastInteriorMargin = interiorMargin;
            gl.uniform1f(this.uInteriorMarginLoc, interiorMargin);
        }

        const hollowFlag = effectiveHollow ? 1 : 0;
        if (this.uHollowLoc && hollowFlag !== this.lastHollow) {
            this.lastHollow = hollowFlag;
            gl.uniform1f(this.uHollowLoc, hollowFlag);
        }
        if (this.uInteriorBlurScaleLoc && interiorBlurScale !== this.lastInteriorBlurScale) {
            this.lastInteriorBlurScale = interiorBlurScale;
            gl.uniform1f(this.uInteriorBlurScaleLoc, interiorBlurScale);
        }

        if (this.uUseInteriorTexLoc && interiorTexMode !== this.lastUseInteriorTex) {
            this.lastUseInteriorTex = interiorTexMode;
            gl.uniform1f(this.uUseInteriorTexLoc, interiorTexMode);
        }

        if (useSceneFlag !== this.lastHasScene) {
            this.lastHasScene = useSceneFlag;
            gl.uniform1f(this.uHasSceneTexLoc, useSceneFlag);
        }
        if (useSceneFlag > 0.5 && frame.sceneRect) {
            const { relX, relY, relW, relH } = frame.sceneRect;
            if (
                relX !== this.lastRelX ||
                relY !== this.lastRelY ||
                relW !== this.lastRelW ||
                relH !== this.lastRelH
            ) {
                this.lastRelX = relX;
                this.lastRelY = relY;
                this.lastRelW = relW;
                this.lastRelH = relH;
                gl.uniform4f(this.uSceneRectLoc, relX, relY, relW, relH);
            }
            if (
                this.uUvPerCssPxLoc &&
                (uvPerCssX !== this.lastUvPerCssX || uvPerCssY !== this.lastUvPerCssY)
            ) {
                this.lastUvPerCssX = uvPerCssX;
                this.lastUvPerCssY = uvPerCssY;
                gl.uniform2f(this.uUvPerCssPxLoc, uvPerCssX, uvPerCssY);
            }
            if (
                this.uBezelBlurUvLoc &&
                (bezelBlurUvX !== this.lastBezelBlurUvX || bezelBlurUvY !== this.lastBezelBlurUvY)
            ) {
                this.lastBezelBlurUvX = bezelBlurUvX;
                this.lastBezelBlurUvY = bezelBlurUvY;
                gl.uniform2f(this.uBezelBlurUvLoc, bezelBlurUvX, bezelBlurUvY);
            }
            const { blurOffset1X, blurOffset1Y, blurOffset2X, blurOffset2Y } = activeBlurSampling;
            if (blurOffset1X !== this.lastBlurOffset1X || blurOffset1Y !== this.lastBlurOffset1Y) {
                this.lastBlurOffset1X = blurOffset1X;
                this.lastBlurOffset1Y = blurOffset1Y;
                gl.uniform2f(this.uBlurOffset1Loc, blurOffset1X, blurOffset1Y);
            }
            if (blurOffset2X !== this.lastBlurOffset2X || blurOffset2Y !== this.lastBlurOffset2Y) {
                this.lastBlurOffset2X = blurOffset2X;
                this.lastBlurOffset2Y = blurOffset2Y;
                gl.uniform2f(this.uBlurOffset2Loc, blurOffset2X, blurOffset2Y);
            }
            const directBlurClamp = interiorClampNeeded ? 1 : 0;
            if (directBlurClamp !== this.lastDirectBlurClamp) {
                this.lastDirectBlurClamp = directBlurClamp;
                gl.uniform1f(this.uDirectBlurClampLoc, directBlurClamp);
            }
        }

        if (
            lightTiltHorizontal !== this.lastLightTiltHorizontal ||
            lightTiltVertical !== this.lastLightTiltVertical
        ) {
            this.lastLightTiltHorizontal = lightTiltHorizontal;
            this.lastLightTiltVertical = lightTiltVertical;
            if (this.uLightTiltLoc) {
                gl.uniform2f(this.uLightTiltLoc, lightTiltHorizontal, lightTiltVertical);
            }
            const tiltMag = Math.min(1, Math.hypot(lightTiltHorizontal, lightTiltVertical));
            if (this.uHalfPrimaryLoc) {
                const px = HALF_PRIMARY_X + lightTiltHorizontal * 0.30;
                const py = HALF_PRIMARY_Y + lightTiltVertical * 0.30;
                const invP = 1 / Math.hypot(px, py, HALF_PRIMARY_Z);
                gl.uniform4f(this.uHalfPrimaryLoc, px * invP, py * invP, HALF_PRIMARY_Z * invP, tiltMag);
            }
            if (this.uHalfSecondaryLoc) {
                const sx = HALF_SECONDARY_X - lightTiltHorizontal * 0.24;
                const sy = HALF_SECONDARY_Y - lightTiltVertical * 0.24;
                const invS = 1 / Math.hypot(sx, sy, HALF_SECONDARY_Z);
                gl.uniform4f(this.uHalfSecondaryLoc, sx * invS, sy * invS, HALF_SECONDARY_Z * invS, 0);
            }
        }

        if (this.uSquircleLoc && squircleFlag !== this.lastSquircle) {
            this.lastSquircle = squircleFlag;
            gl.uniform1f(this.uSquircleLoc, squircleFlag);
        }

        if (this.uPeerCountLoc && (peerCount !== this.lastPeerCount || peerCount > 0)) {
            if (peerCount !== this.lastPeerCount) {
                this.lastPeerCount = peerCount;
                gl.uniform1f(this.uPeerCountLoc, peerCount);
            }
            if (peerCount > 0) {
                let boundsChanged = peerCount !== this.lastUploadedPeerBoundsCount;
                let propsChanged = peerCount !== this.lastUploadedPeerPropsCount;
                for (let index = 0; index < peerCount; index += 1) {
                    const peer = peers[index]!;
                    const base = index * 4;
                    const bx = Math.fround(peer.relCenterX);
                    const by = Math.fround(-peer.relCenterY);
                    const bw = Math.fround(peer.halfWidth);
                    const bh = Math.fround(peer.halfHeight);
                    if (
                        this.peerBoundsBuffer[base] !== bx ||
                        this.peerBoundsBuffer[base + 1] !== by ||
                        this.peerBoundsBuffer[base + 2] !== bw ||
                        this.peerBoundsBuffer[base + 3] !== bh
                    ) {
                        this.peerBoundsBuffer[base] = bx;
                        this.peerBoundsBuffer[base + 1] = by;
                        this.peerBoundsBuffer[base + 2] = bw;
                        this.peerBoundsBuffer[base + 3] = bh;
                        boundsChanged = true;
                    }
                    const pr = Math.fround(peer.radius);
                    const pm = Math.fround(peer.mergeRadius);
                    const pw = Math.fround(peer.wavePhase);
                    const tieFlag = peer.priorityWinsTie ? 1 : 0;
                    if (
                        this.peerPropsBuffer[base] !== pr ||
                        this.peerPropsBuffer[base + 1] !== pm ||
                        this.peerPropsBuffer[base + 2] !== pw ||
                        this.peerPropsBuffer[base + 3] !== tieFlag
                    ) {
                        this.peerPropsBuffer[base] = pr;
                        this.peerPropsBuffer[base + 1] = pm;
                        this.peerPropsBuffer[base + 2] = pw;
                        this.peerPropsBuffer[base + 3] = tieFlag;
                        propsChanged = true;
                    }
                }
                if (boundsChanged && this.uPeerBoundsLoc && typeof gl.uniform4fv === "function") {
                    this.lastUploadedPeerBoundsCount = peerCount;
                    gl.uniform4fv(this.uPeerBoundsLoc, this.peerBoundsBuffer);
                }
                if (propsChanged && this.uPeerPropsLoc && typeof gl.uniform4fv === "function") {
                    this.lastUploadedPeerPropsCount = peerCount;
                    gl.uniform4fv(this.uPeerPropsLoc, this.peerPropsBuffer);
                }
            }
        }

        gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    private releaseUploadCanvas(): void {
        if (!this.uploadCanvas) return;
        this.uploadCanvas.width = 0;
        this.uploadCanvas.height = 0;
        this.uploadCanvas = null;
    }

    private releaseSceneStorage(): void {
        if (this.blurHalfDownFbo) this.gl.deleteFramebuffer(this.blurHalfDownFbo);
        if (this.blurHalfFbo) this.gl.deleteFramebuffer(this.blurHalfFbo);
        if (this.interiorFbo) this.gl.deleteFramebuffer(this.interiorFbo);
        this.blurHalfDownFbo = null;
        this.blurHalfFbo = null;
        this.interiorFbo = null;
        if (this.sceneTexture) {
            this.gl.deleteTexture(this.sceneTexture);
            this.sceneTexture = null;
        }
        if (this.blurHalfDownTexture) {
            this.gl.deleteTexture(this.blurHalfDownTexture);
            this.blurHalfDownTexture = null;
        }
        if (this.blurHalfTexture) {
            this.gl.deleteTexture(this.blurHalfTexture);
            this.blurHalfTexture = null;
        }
        if (this.interiorTexture) {
            this.gl.deleteTexture(this.interiorTexture);
            this.interiorTexture = null;
        }
        this.blurHalfWidth = 0;
        this.blurHalfHeight = 0;
        this.blurHalfMipmapped = false;
        this.interiorWidth = 0;
        this.interiorHeight = 0;
        this.hasInteriorKey = false;
        this.boundSceneTexture = null;
        this.boundInteriorTexture = null;
        this.hasSceneTextureInitialized = false;
        this.sceneTextureMipmapped = false;
        this.hasSceneTextureData = false;
        this.sceneMipmapsDirty = false;
        this.preBlurVarianceSrcPxSq = 0;
        this.preBlurExact = false;
        this.cachedBlurSigmaKeyX = -1;
        this.cachedBlurSigmaKeyY = -1;
        this.cachedBlurDownscale = -1;
        this.sceneBlurDirty = false;
        this.releaseUploadCanvas();
    }

    dispose(releaseContext = false): void {
        if (this.disposed) return;
        this.disposed = true;
        this.opticalLut = null;
        // A deleted current program stays live until it is unbound. Query only
        // on teardown of a retained context, which another owner may now use.
        if (!releaseContext && this.programState.activeProgram && typeof this.gl.CURRENT_PROGRAM === "number") {
            if (this.gl.getParameter(this.gl.CURRENT_PROGRAM) === this.programState.activeProgram) {
                this.gl.useProgram(null);
            }
            this.programState.activeProgram = null;
        }
        this.releaseSceneStorage();
        if (this.blurDownsampleProgram) {
            this.gl.deleteProgram(this.blurDownsampleProgram);
            this.blurDownsampleProgram = null;
        }
        if (this.interiorProgram) {
            this.gl.deleteProgram(this.interiorProgram);
            this.interiorProgram = null;
        }
        this.transferCache?.dispose();
        this.transferCache = null;
        this.gl.deleteTexture(this.opticalTexture);
        this.gl.deleteBuffer(this.vertexBuffer);
        if (this.materialProgram) this.gl.deleteProgram(this.materialProgram);
        this.gl.deleteProgram(this.program);
        if (releaseContext) this.gl.getExtension?.("WEBGL_lose_context")?.loseContext?.();
    }
}
