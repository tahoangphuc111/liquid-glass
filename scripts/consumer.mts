import type { Action } from "svelte/action";
import Alpine from "alpinejs";
import { liquidGlassPlugin } from "@tahoangphuc111/liquid-glass/alpine";
import {
    liquidGlass, glassSlider, glassSwitch,
    type LiquidGlassOptions, type LiquidGlassSliderOptions, type LiquidGlassSwitchOptions,
} from "@tahoangphuc111/liquid-glass/svelte";
import { buildGlassCssStyle, type GlassCssProperties } from "@tahoangphuc111/liquid-glass/ssr";
import { getGlassDiagnostics, type GlassDiagnostics } from "@tahoangphuc111/liquid-glass/diagnostics";
import { type SceneCaptureListener, subscribeSceneCanvas, type SceneCaptureController, type SharedSceneCaptureStats, getSharedSceneCaptureStats, createSceneCaptureController } from "@tahoangphuc111/liquid-glass/capture";
import { vGlassSlider, vGlassSwitch, vLiquidGlass } from "@tahoangphuc111/liquid-glass/vue";
import { createApp } from "vue";

const action: Action<HTMLElement, LiquidGlassOptions | undefined> = liquidGlass;
const slider: Action<HTMLInputElement, LiquidGlassSliderOptions | undefined> = glassSlider;
const tabs: Action<HTMLElement, LiquidGlassSwitchOptions | undefined> = glassSwitch;
const style: GlassCssProperties = buildGlassCssStyle({ radius: 12 });
const diagnostics: GlassDiagnostics = getGlassDiagnostics();
const scene: SceneCaptureController = createSceneCaptureController(document.body);
const stats: SharedSceneCaptureStats | null = getSharedSceneCaptureStats(document.body);
const listen: SceneCaptureListener = (canvas, source) => console.log(canvas.width, source.tagName);
const unwatch: (() => void) | null = scene.canvas && subscribeSceneCanvas(scene.canvas, listen);
unwatch?.();
scene.destroy();
Alpine.plugin(liquidGlassPlugin);
createApp({}).directive("liquid-glass", vLiquidGlass).directive("glass-switch", vGlassSwitch)
    .directive("glass-slider", vGlassSlider);
import { stepSpring, type SpringStepResult } from "@tahoangphuc111/liquid-glass/motion";
import { buildOpticalLut, evaluateSellmeierIndex, resolveSvgPeakDisplacement, evaluateSvgRawDisplacement, evaluateSvgSurfaceTerms } from "@tahoangphuc111/liquid-glass/optics";
import { computeWcagContrastRatio } from "@tahoangphuc111/liquid-glass/color";
import { onQualityTierChange } from "@tahoangphuc111/liquid-glass";
const step: SpringStepResult = stepSpring(0, 0, 1, 1 / 60, { stiffness: 420, gamma: 9.5 });
const pixels: Uint8Array = buildOpticalLut("convex_circle", evaluateSellmeierIndex(550));
const peak: number = resolveSvgPeakDisplacement("lip", 24, 4, 1.49);
const shift: number = evaluateSvgRawDisplacement(0.25, "lip", 24, 4, 1.49);
const tilt: number = evaluateSvgSurfaceTerms(0.25, "lip", 1.49).unitTan;
const contrast: number = computeWcagContrastRatio("#000", "#fff");
const stop: () => void = onQualityTierChange((current, previous) => console.log(previous, current));
stop();
import { createDisplacementMap, preloadGlassWasm, type DisplacementMap } from "@tahoangphuc111/liquid-glass/wasm";
const ready: Promise<boolean> = preloadGlassWasm();
const map: DisplacementMap | null = createDisplacementMap(80, 48, { preset: "regular" });
