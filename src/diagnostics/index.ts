import { getLiquidGlassStats, getSvgBudgetStats } from "../core/engine.js";
import { getDisplacementCacheStats } from "../core/wasm.js";
import { getWebglPoolStats } from "../core/webglPool.js";
import { addTierChangeListener, isRenderOverloaded, qualityTier, type TierChangeListener } from "../core/telemetry.js";

export { getLiquidGlassStats, getSvgBudgetStats, getDisplacementCacheStats, getWebglPoolStats };
export type { TierChangeListener };
export { getSharedSceneCaptureStats, type SharedSceneCaptureStats } from "../core/sceneCapture.js";

export function onQualityTierChange(listener: TierChangeListener): () => void {
    return addTierChangeListener((tier, previous) => listener(tier, previous));
}

/** A detached snapshot. Cache bytes count encoded bitmaps, not GPU or decoded storage. */
export function getGlassDiagnostics() {
    return {
        glass: getLiquidGlassStats(),
        displacement: getDisplacementCacheStats(),
        webgl: getWebglPoolStats(),
        svg: getSvgBudgetStats(),
        tier: qualityTier,
        overloaded: isRenderOverloaded,
    };
}

export type GlassDiagnostics = ReturnType<typeof getGlassDiagnostics>;
