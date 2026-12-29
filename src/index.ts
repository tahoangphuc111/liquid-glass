export * from "./core/types.js";
export * from "./core/config.js";
export {
    initWasmSimdModule,
    preloadGlassWasm,
    getWasmDisplacementBmp,
    isWasmReady,
    onWasmReady,
    revokeBlobUrlSafely,
} from "./core/wasm.js";
export {
    qualityTier,
    isGlassDowngraded,
    qualityUpgrades,
    qualityDowngrades,
    applyQualityTier,
    recordJankFrame,
    downgradeLiquidGlass,
} from "./core/telemetry.js";
export {
    checkIsChromium,
    canUseSvgGlass,
    canUseWebglRefraction,
    resolveGlassEngine,
    shouldUseLiteGlass,
} from "./core/observer.js";
export {
    initLiquidGlass,
    destroyLiquidGlass,
    rebuildAllLiquidGlassFilters,
    downgradeLiquidGlassToCss,
    getLiquidGlassStats,
    registerManagedElement,
    unregisterManagedElement,
} from "./core/engine.js";
export {
    acquireSharedSceneCapture,
    subscribeSceneCanvas,
    type SceneCaptureListener,
    getSharedSceneCaptureStats,
    type SharedSceneCaptureStats,
    createSceneCaptureController,
    captureDomToCanvas,
    resolveCaptureDimensions,
    type CaptureBackdropSource,
    type SceneCaptureQualityOptions,
} from "./core/sceneCapture.js";
export { GlassWebglRenderer, type GlassFrameParams } from "./core/webglRenderer.js";
export {
    parseCssColorToRgb,
    parseCssColorToRgba,
    computeRelativeLuminance,
    computeWcagContrastRatio,
    srgbChannelToLinear,
    linearSrgbToSrgbChannel,
} from "./core/cssColor.js";
export { getGlassDiagnostics, onQualityTierChange, type GlassDiagnostics, type TierChangeListener } from "./diagnostics/index.js";
export {
    OPTICAL_LUT_SIZE,
    resolveGlassMedium,
    buildSeparableGaussianKernel,
    type ChromaticDispersionSample,
    type GlassMediumCoefficients,
    type SeparableGaussianKernel,
    SCHOTT_BK7_SELLMEIER,
    SCHOTT_SF11_SELLMEIER,
    buildDuffyOpticalLut,
    buildOpticalLut,
    evaluateOpticalProfile,
    evaluateChromaticDispersion,
    evaluateCauchyIndex,
    evaluateSellmeierIndex,
    evaluateBeerLambertTransmittance,
    evaluateFresnelReflectance,
    evaluateBrewsterAngle,
    evaluateCriticalAngle,
    evaluateSpectralRefraction,
    evaluateThinFilmInterference,
    evaluateDerjaguinEffectiveRadius,
    evaluateYoungLaplacePressure,
    solveRefractionRay,
    type FresnelReflectanceSample,
    type SellmeierCoefficients,
    type SpectralRefractionSample,
    type ThinFilmInterferenceSample,
    type VectorRefractionResult,
} from "./core/optics.js";
export {
    buildSpringPropagator,
    stepSpring,
    stepSpringInPlace,
    quantizeSpringDtSeconds,
    evaluateSpringEnergy,
    evaluateRayleighDissipationRate,
    predictMomentumOffset,
    type DampedSpringParams,
    type SpringStepResult,
    type SpringPropagator,
} from "./core/spring.js";
export { createLiquidGlass, requestDeviceTiltPermission } from "./core/controller.js";
export { createGlassSlider } from "./core/slider.js";
export { createGlassSwitch } from "./core/switch.js";
export {
    registerLiquidGlassElement,
    type LiquidGlassCustomElement,
} from "./core/customElement.js";
export {
    LIQUID_GLASS_STYLES,
    STYLE_ELEMENT_ATTRIBUTE,
    STYLE_ELEMENT_VALUE,
    configureGlassStyles,
    getGlassStylesConfig,
    ensureGlassStyles,
    removeGlassStyles,
    buildGlassCssStyle,
} from "./core/styles.js";
export {
    DEFAULT_GLASS_EFFECT_SELECTOR,
    glassEffect,
    type AnyGlassEffectOptions,
    type AnyGlassInstance,
    type GlassEffectFunction,
    type LiquidGlassGroup,
} from "./core/glassEffect.js";
export type {
    LiquidGlassSwitchOptions,
    LiquidGlassSwitchInstance,
} from "./core/types.js";
