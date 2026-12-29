import { resolveGlassConfig } from "../core/config.js";
import { resolveMaterialLens } from "../core/material.js";
import { resolveRefractionBezel } from "../core/refractionBounds.js";
import type { LiquidGlassOptions } from "../core/types.js";
import { getWasmDisplacementBmp, isValidDisplacementSize, type WasmDisplacementResult } from "../core/wasm.js";

export {
    getDisplacementCacheStats,
    getWasmDisplacementBmp,
    initWasmSimdModule,
    isWasmReady,
    MAX_DISPLACEMENT_TEXELS,
    onWasmReady,
    preloadGlassWasm,
    type WasmDisplacementResult,
} from "../core/wasm.js";

export type DisplacementMapOptions = Pick<LiquidGlassOptions,
    "preset" | "surface" | "thickness" | "bezel" | "adaptiveRefraction" | "refractionDirection" |
    "refractionEdgeFade" | "ior" | "radius" | "cornerStyle" | "pill"
>;

export interface DisplacementMap extends WasmDisplacementResult {
    /** Material maps stack X, Y and illumination vertically in a grayscale BMP. */
    readonly layout: "material" | "rgba";
    readonly bitmapWidth: number;
    readonly bitmapHeight: number;
}

/** Generate the full 2D map at one texel per pixel, independently of the DOM and device DPR. */
export function createDisplacementMap(
    width: number, height: number, options: DisplacementMapOptions = {},
): DisplacementMap | null {
    if (!isValidDisplacementSize(width, height) || !options || typeof options !== "object") return null;
    // Snapshot the public map fields before preset merging enumerates the options.
    const { preset, surface, thickness, bezel, adaptiveRefraction, refractionDirection,
        refractionEdgeFade, ior, radius: requestedRadius, cornerStyle, pill } = options;
    const config = resolveGlassConfig({
        preset: typeof preset === "string" ? preset : undefined,
        surface: typeof surface === "string" ? surface : undefined,
        thickness, bezel, adaptiveRefraction, refractionDirection, refractionEdgeFade, ior,
        radius: requestedRadius, cornerStyle, pill: pill === true,
    });
    const span = Math.min(width, height);
    const radius = config.pill ? span / 2 : Math.min(config.radius, span / 2);
    const depth = config.variant
        ? resolveMaterialLens(config, span, radius, 0).depth
        : resolveRefractionBezel(span, config.bezel, config.adaptiveRefraction);
    const map = getWasmDisplacementBmp(width, height, radius, depth, config.thickness, 1, config.ior,
        config.surface, config.pill, false, config.cornerStyle, config);
    if (!map) return null;
    return {
        ...map,
        layout: config.variant ? "material" : "rgba",
        bitmapWidth: width,
        bitmapHeight: config.variant ? 3 * height : height,
    };
}
