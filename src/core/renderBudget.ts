import { isRenderOverloaded } from "./telemetry.js";
import type { GlassEngineMode } from "./types.js";

export function shouldUseLiteGlass(mode?: GlassEngineMode): boolean {
    if (mode === "css") return false;
    return mode === "lite" || isRenderOverloaded || hasMinimalHardware() ||
        (typeof window !== "undefined" && typeof WebAssembly === "undefined" &&
            typeof WebGLRenderingContext === "undefined" && typeof WebGL2RenderingContext === "undefined") ||
        (typeof document !== "undefined" && document.documentElement.classList.contains("low-end-device"));
}

export function hasMinimalHardware(): boolean {
    if (typeof navigator === "undefined") return false;
    const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
    const cores = navigator.hardwareConcurrency;
    const limitedMemory = typeof memory === "number" && memory > 0 && memory <= 4;
    return (limitedMemory && memory <= 2) || (cores > 0 && cores <= (limitedMemory ? 2 : 1));
}

export function useSmallMemoryBudget(): boolean {
    if (typeof navigator === "undefined") return true;
    const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
    return !(typeof memory === "number" && Number.isFinite(memory) && memory > 4);
}

export function readDevicePixelRatio(doc?: Document): number {
    const view = doc?.defaultView ?? (typeof window !== "undefined" ? window : undefined);
    const dpr = view?.devicePixelRatio ?? 1;
    return Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
}

export function automaticRoundedPixelRatio(minRatio: number, maxRatio: number, dpr = readDevicePixelRatio()): number {
    if (typeof navigator !== "undefined") {
        const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
        const cores = navigator.hardwareConcurrency;
        if ((memory !== undefined && memory > 0 && memory <= 4) || (cores > 0 && cores <= 2)) {
            return Math.min(1.5, Math.max(1, dpr));
        }
    }
    return Math.min(maxRatio, Math.max(minRatio, dpr));
}

export const SMALL_FRAME_PIXELS = 1_048_576;
export const SMALL_SCENE_DIMENSION = 1024;

export function resizeCanvas(canvas: HTMLCanvasElement, width: number, height: number): void {
    if (height < canvas.height) canvas.height = height;
    if (width !== canvas.width) canvas.width = width;
    if (height > canvas.height) canvas.height = height;
}
