import type { App, Plugin } from "vue";
import { vGlassSlider, vGlassSwitch, vLiquidGlass } from "./directives.js";
export { vGlassSlider, vGlassSwitch, vLiquidGlass };
import { LiquidGlass } from "./LiquidGlass.js";
import { LiquidGlassSwitch } from "./LiquidGlassSwitch.js";
import { LiquidGlassSlider } from "./LiquidGlassSlider.js";
import { LiquidGlassProvider } from "./context.js";

export { LiquidGlass } from "./LiquidGlass.js";
export {
    LiquidGlassSwitch,
    type LiquidGlassSwitchItem,
} from "./LiquidGlassSwitch.js";
export { LiquidGlassSlider } from "./LiquidGlassSlider.js";
export {
    LiquidGlassProvider,
    LIQUID_GLASS_INJECTION_KEY,
    useLiquidGlassContext,
    type VueLiquidGlassContext,
} from "./context.js";
export { useLiquidGlass, type UseVueLiquidGlassResult } from "./useLiquidGlass.js";
export { useGlassSwitch, type UseVueGlassSwitchResult } from "./useGlassSwitch.js";
export { useGlassSlider, type UseVueGlassSliderResult } from "./useGlassSlider.js";
export { requestDeviceTiltPermission } from "../core/controller.js";
export {
    LIQUID_GLASS_STYLES,
    buildGlassCssStyle,
    configureGlassStyles,
    ensureGlassStyles,
    getGlassStylesConfig,
    removeGlassStyles,
} from "../core/styles.js";
export type {
    EnsureGlassStylesOptions,
    GlassCornerStyle,
    GlassCssProperties,
    GlassDragBounds,
    GlassDragMode,
    GlassEngine,
    GlassEngineMode,
    GlassLightTilt,
    GlassLightTiltMode,
    GlassOrientation,
    GlassPreset,
    GlassRefractionDirection,
    GlassStyleOptions,
    GlassSurface,
    GlassSwitchOrientation,
    GlassTheme,
    LiquidGlassInstance,
    LiquidGlassOptions,
    LiquidGlassSwitchLayerOptions,
    LiquidGlassSwitchOptions,
    LiquidGlassSwitchInstance,
    LiquidGlassSliderOptions,
    LiquidGlassSliderInstance,
} from "../core/types.js";

export const LiquidGlassPlugin: Plugin = {
    install(app: App) {
        app.directive("liquid-glass", vLiquidGlass);
        app.directive("glass-slider", vGlassSlider);
        app.directive("glass-switch", vGlassSwitch);
        app.component("LiquidGlass", LiquidGlass);
        app.component("LiquidGlassSwitch", LiquidGlassSwitch);
        app.component("LiquidGlassSlider", LiquidGlassSlider);
        app.component("LiquidGlassProvider", LiquidGlassProvider);
    },
};
