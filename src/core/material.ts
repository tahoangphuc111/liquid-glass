import { resolveRefractionBezel, resolveRefractionTravel } from "./refractionBounds.js";
import type { GlassConfig } from "./types.js";

type Lens = { maxScaleMultiplier?: number } & Pick<GlassConfig, "variant" | "bezel" | "thickness" | "ior" | "scaleRatio" |
    "adaptiveRefraction" | "maxRefractionPx" | "chromaticAberration" | "abbeNumber">;

export function resolveMaterialLens(config: Lens, span: number, radius: number, _tier: number) {
    const clear = config.variant === "clear";
    const scale = Math.min(1, span / 80);
    const bezel = resolveRefractionBezel(span, config.bezel * scale, config.adaptiveRefraction);
    const depth = Math.min(bezel, Math.max(1, radius));
    const power = (config.scaleRatio / 2.35) * (config.thickness / 48) * ((config.ior - 1) / 1.15);
    const distance = (clear ? 52 : 40) * scale;
    const amount = config.chromaticAberration;
    const intensity = typeof amount === "number" ? amount : amount ? (clear ? 0.35 : 0.25) : 0;
    const spread = Math.min(12, intensity * 10 * 58.5 / (config.abbeNumber ?? 58.5));
    const limit = Math.min(
        config.maxRefractionPx ?? Infinity,
        (config.maxScaleMultiplier ?? 5.5) * bezel * 0.5,
        config.adaptiveRefraction ? resolveRefractionTravel(span, bezel) : Infinity,
    );
    const strength = Math.min(power, limit / (distance + spread * 0.5));
    return { depth, travel: distance * strength, dispersion: spread * strength };
}

export function materialFallback(config: GlassConfig, dark: boolean): string {
    const clear = config.variant === "clear";
    const clarity = Math.max(0, 1 - config.blur / 1.5);
    const offset = 0.125 - 0.045 * clarity;
    const exposure = clear ? 0.955 + 2 * offset : dark ? 0.86 : 1.529;
    const contrast = clear ? 0.955 / exposure : dark ? 0.60 : 0.306;
    const saturation = config.saturation ?? (clear ? (1.061 + 0.105 * clarity) / 0.955 : dark ? 2.18 : 1.90);
    return `blur(${config.blur}px) contrast(${contrast.toFixed(4)}) brightness(${exposure.toFixed(4)}) saturate(${saturation.toFixed(4)})`;
}

export const MATERIAL_SHADOW = "0 8px 15px -4px rgb(0 0 0 / 10%)";

export function materialFallbackShadow(clear: boolean, dark: boolean, highlight: number): string {
    const soft = clear
        ? "inset 0 -4px 7px -4px rgb(255 255 255 / 32%), inset 0 4px 7px -4px rgb(255 255 255 / 32%)"
        : MATERIAL_SHADOW + ", inset 0 3px 6px -3px rgb(255 255 255 / 18%), inset 0 -3px 6px -3px rgb(255 255 255 / 18%)";
    const seam = `rgb(255 255 255 / ${highlight * (dark && !clear ? 0.79 : 0.18)})`;
    return `${soft}, 0 -.5px 0 ${seam}, 0 .5px 0 ${seam}`;
}
