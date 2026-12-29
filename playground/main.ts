import "../src/styles.css";
import "../src/lite.css";
import "./playground.css";
import { parseCssColorToRgb } from "../src/core/cssColor.js";
import { prepareDragLayer } from "../src/core/controller.js";
import {
    DEFAULT_ABBE_NUMBER,
    DEFAULT_CHROMATIC_ABERRATION,
    GLASS_PRESETS,
    checkIsChromium,
    computeMergedOptionPatch,
    createGlassSwitch,
    createLiquidGlass,
    getLiquidGlassStats,
    shouldUseLiteGlass,
    type GlassEngineMode,
    type GlassPreset,
    type GlassRefractionDirection,
    type GlassTheme,
    type LiquidGlassSwitchOptions,
    type GlassSurface,
    type LiquidGlassOptions,
} from "../src/index.js";

function drawSceneCanvas(canvas: HTMLCanvasElement): void {
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const grad = ctx.createLinearGradient(0, 0, canvas.width, canvas.height);
    grad.addColorStop(0, "#1d4ed8");
    grad.addColorStop(0.5, "#ec4899");
    grad.addColorStop(1, "#f59e0b");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    ctx.strokeStyle = "rgba(255, 255, 255, 0.45)";
    ctx.lineWidth = 2;
    for (let x = 24; x < canvas.width; x += 36) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x + 40, canvas.height);
        ctx.stroke();
    }

    ctx.fillStyle = "rgba(255, 255, 255, 0.9)";
    ctx.font = "700 32px system-ui, sans-serif";
    ctx.fillText("REFRACTION GRID 12345", 32, 120);
}

const sceneEl = document.getElementById("scene")!;
const sceneArt = document.getElementById("scene-art") as HTMLCanvasElement;
const params = new URLSearchParams(window.location.search);
const queryEngine = params.get("engine");
let sceneDrawn = false;

function syncSceneCost(lite: boolean) {
    document.documentElement.toggleAttribute("data-lite", lite);
    if (!sceneDrawn) {
        drawSceneCanvas(sceneArt);
        sceneDrawn = true;
    }
}

const dockEl = document.getElementById("glass-dock")!;
const panelEl = document.getElementById("glass-panel")!;
const pillEl = document.getElementById("glass-pill")!;
const circleEl = document.getElementById("glass-circle")!;
const sliderEl = document.getElementById("glass-slider") as HTMLInputElement;
const switchEl = document.getElementById("glass-switch")!;
const engineBadge = document.getElementById("engine-badge")!;
const statsOutput = document.getElementById("stats-output")!;

const rimColors = document.getElementById("rim-colors")!;
const rimControls = ["top", "bottom"].map(edge => {
    const enabled = document.getElementById(`rim-${edge}-enabled`) as HTMLInputElement;
    const color = document.getElementById(`rim-${edge}`) as HTMLInputElement;
    const apply = () => {
        const property = `--lg-rim-${edge}-color`;
        for (const surface of [dockEl, panelEl, pillEl, circleEl]) {
            if (enabled.checked) surface.style.setProperty(property, color.value);
            else surface.style.removeProperty(property);
        }
    };
    enabled.addEventListener("change", apply);
    color.addEventListener("input", () => {
        enabled.checked = true;
        apply();
    });
    return () => {
        enabled.checked = false;
        color.value = color.defaultValue;
        apply();
    };
});

const controlsPanel = document.getElementById("controls-panel")!;
const ctrlEngine = document.getElementById("ctrl-engine") as HTMLSelectElement;
const ctrlTheme = document.getElementById("ctrl-theme") as HTMLSelectElement;
const ctrlPreset = document.getElementById("ctrl-preset") as HTMLSelectElement;
const ctrlSurface = document.getElementById("ctrl-surface") as HTMLSelectElement;
const ctrlLightTilt = document.getElementById("ctrl-light-tilt") as HTMLSelectElement;
const ctrlThickness = document.getElementById("ctrl-thickness") as HTMLInputElement;
const ctrlBezel = document.getElementById("ctrl-bezel") as HTMLInputElement;
const ctrlScaleRatio = document.getElementById("ctrl-scale-ratio") as HTMLInputElement;
const ctrlIor = document.getElementById("ctrl-ior") as HTMLInputElement;
const ctrlBlur = document.getElementById("ctrl-blur") as HTMLInputElement;
const ctrlSharpness = document.getElementById("ctrl-sharpness") as HTMLInputElement;
const ctrlRadius = document.getElementById("ctrl-radius") as HTMLInputElement;
const ctrlHighlight = document.getElementById("ctrl-highlight") as HTMLInputElement;
const ctrlPill = document.getElementById("ctrl-pill") as HTMLInputElement;
const ctrlSquircle = document.getElementById("ctrl-squircle") as HTMLInputElement;
const ctrlHollow = document.getElementById("ctrl-hollow") as HTMLInputElement;
const ctrlAdaptive = document.getElementById("ctrl-adaptive") as HTMLInputElement;
const ctrlCoalesce = document.getElementById("ctrl-coalesce") as HTMLInputElement;
const ctrlSaturation = document.getElementById("ctrl-saturation") as HTMLInputElement;
const ctrlChroma = document.getElementById("ctrl-chroma") as HTMLInputElement;
const ctrlAbbe = document.getElementById("ctrl-abbe") as HTMLInputElement;
const ctrlTintEnabled = document.getElementById("ctrl-tint-enabled") as HTMLInputElement;
const ctrlTintColor = document.getElementById("ctrl-tint-color") as HTMLInputElement;
const ctrlTintOpacity = document.getElementById("ctrl-tint-opacity") as HTMLInputElement;
const ctrlSwitchRefraction = document.getElementById("ctrl-switch-refraction") as HTMLSelectElement;
const ctrlSwitchFade = document.getElementById("ctrl-switch-fade") as HTMLInputElement;
const ctrlGliderStrength = document.getElementById("ctrl-glider-strength") as HTMLInputElement;
const ctrlSwitchColor = document.getElementById("ctrl-switch-color") as HTMLInputElement;
const ctrlSwitchTrackColor = document.getElementById("ctrl-switch-track-color") as HTMLInputElement;
const ctrlSwitchTrackOpacity = document.getElementById("ctrl-switch-track-opacity") as HTMLInputElement;
const ctrlSwitchGliderColor = document.getElementById("ctrl-switch-glider-color") as HTMLInputElement;
const ctrlSwitchGliderOpacity = document.getElementById("ctrl-switch-glider-opacity") as HTMLInputElement;
const toggleThemeBtn = document.getElementById("toggle-theme") as HTMLButtonElement;
const copyConfigBtn = document.getElementById("copy-config") as HTMLButtonElement;
const resetControlsBtn = document.getElementById("reset-controls") as HTMLButtonElement;
const togglePanelBtn = document.getElementById("toggle-panel") as HTMLButtonElement;

function hexToRgba(hex: string, alpha: number): string {
    const clean = hex.replace("#", "");
    const r = Number.parseInt(clean.slice(0, 2), 16) || 0;
    const g = Number.parseInt(clean.slice(2, 4), 16) || 0;
    const b = Number.parseInt(clean.slice(4, 6), 16) || 0;
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

let statsPending = false;
function scheduleStats(): void {
    if (statsPending) return;
    statsPending = true;
    requestAnimationFrame(refreshStats);
}

function readOptions(): LiquidGlassOptions {
    return {
        preset: (ctrlPreset.value || undefined) as GlassPreset | undefined,
        sceneElement: sceneEl,
        engine: ctrlEngine.value as GlassEngineMode,
        theme: ctrlTheme.value as GlassTheme,
        surface: ctrlSurface.value as GlassSurface,
        thickness: Number(ctrlThickness.value),
        bezel: Number(ctrlBezel.value),
        scaleRatio: Number(ctrlScaleRatio.value),
        adaptiveRefraction: ctrlAdaptive.checked,
        ior: Number(ctrlIor.value),
        blur: Number(ctrlBlur.value),
        sharpness: ctrlSharpness.valueAsNumber < 0 ? undefined : ctrlSharpness.valueAsNumber,
        saturation: ctrlSaturation.valueAsNumber < 0 ? undefined : ctrlSaturation.valueAsNumber,
        radius: Number(ctrlRadius.value),
        highlight: Number(ctrlHighlight.value),
        lightTilt: ctrlLightTilt.value === "pointer" ? "pointer" : { horizontal: 0, vertical: 0 },
        tintColor: ctrlTintEnabled.checked ? ctrlTintColor.value : undefined,
        tintOpacity: ctrlTintEnabled.checked ? Number(ctrlTintOpacity.value) : undefined,
        pill: ctrlPill.checked,
        cornerStyle: ctrlSquircle.checked ? "squircle" : "circular",
        hollow: ctrlHollow.checked,
        coalesce: ctrlCoalesce.checked,
        chromaticAberration: ctrlChroma.valueAsNumber,
        abbeNumber: Number(ctrlAbbe.value),
        onEngineChange: scheduleStats,
    };
}

let chromaEdited = false;
applyPresetValues("regular");

if (queryEngine && Array.from(ctrlEngine.options).some(option => option.value === queryEngine)) {
    ctrlEngine.value = queryEngine;
}
if (shouldUseLiteGlass(ctrlEngine.value as GlassEngineMode)) ctrlChroma.value = "0.25";
let lastOptions = readOptions();
syncSceneCost(shouldUseLiteGlass(lastOptions.engine));
const dockGlass = createLiquidGlass(dockEl, {
    ...lastOptions, pill: true, interactive: true, draggable: false,
});
const panelGlass = createLiquidGlass(panelEl, { ...lastOptions, interactive: true, draggable: false });
const pillGlass = createLiquidGlass(pillEl, { ...lastOptions, pill: true });
const circleGlass = createLiquidGlass(circleEl, { ...lastOptions, pill: true });

function toSliderOptions({ engine, theme, sharpness, chromaticAberration, abbeNumber, saturation }: LiquidGlassOptions) {
    return { engine, theme, sharpness, chromaticAberration, abbeNumber, saturation };
}

let lastSliderOptions = toSliderOptions(lastOptions);
const sliderGlass = sliderEl.glassEffect({ ...lastSliderOptions, sceneElement: sceneEl });

function toSwitchGlassOptions(options: LiquidGlassOptions): LiquidGlassSwitchOptions {
    return {
        ...options,
        adaptiveRefraction: true,
        blur: 0,
        ior: Number((1 + ((options.ior ?? 2.15) - 1) * 0.42).toFixed(2)),
        thickness: Math.max(14, Math.round((options.thickness ?? 52) * 0.54)),
        bezel: Math.min(11, Math.max(6, Math.round((options.bezel ?? 16) * 0.62))),
        refractionDirection: ctrlSwitchRefraction.value as GlassRefractionDirection,
        refractionEdgeFade: Number(ctrlSwitchFade.value),
        gliderOptions: { scaleRatio: Number(ctrlGliderStrength.value) },
        pill: true,
    };
}

function applySwitchStyleVars(): void {
    switchEl.style.setProperty("--lg-switch-active-ink", ctrlSwitchColor.value);
    switchEl.style.setProperty(
        "--lg-switch-track-bg",
        hexToRgba(ctrlSwitchTrackColor.value, Number(ctrlSwitchTrackOpacity.value)),
    );
    switchEl.style.setProperty(
        "--lg-switch-glider-bg",
        hexToRgba(ctrlSwitchGliderColor.value, Number(ctrlSwitchGliderOpacity.value)),
    );
}

applySwitchStyleVars();

let lastSwitchOptions = toSwitchGlassOptions(lastOptions);
const switchGlass = createGlassSwitch(switchEl, {
    ...lastSwitchOptions,
    defaultValue: "home",
});

function refreshStats() {
    statsPending = false;
    const stats = getLiquidGlassStats();
    const lite = panelEl.hasAttribute("data-lg-lite");
    syncSceneCost(lite);
    engineBadge.textContent = panelGlass.engine;
    for (const input of [ctrlCoalesce, ctrlHollow, ctrlSquircle]) {
        input.disabled = lite;
    }
    ctrlLightTilt.disabled = lite || ctrlPreset.value === "clear" || ctrlPreset.value === "regular";
    statsOutput.textContent =
        `engine: ${panelGlass.engine}\n` +
        `tier: ${lite ? "Lite" : stats.qualityTier}\n` +
        `filters: ${stats.liveFilters} (${stats.filterNodeCount} dom)\n` +
        `wasm: ${stats.wasmReady}`;
}

function applyPresetValues(presetKey: GlassPreset): void {
    const preset = GLASS_PRESETS[presetKey];
    if (!preset) return;
    chromaEdited = false;
    if (presetKey === "regular" || presetKey === "clear") {
        ctrlLightTilt.value = "off";
        ctrlSquircle.checked = false;
        ctrlHollow.checked = false;
        ctrlAdaptive.checked = false;
    }
    if (preset.surface) ctrlSurface.value = preset.surface;
    if (preset.thickness !== undefined) ctrlThickness.value = String(preset.thickness);
    if (preset.bezel !== undefined) ctrlBezel.value = String(preset.bezel);
    if (preset.scaleRatio !== undefined) ctrlScaleRatio.value = String(preset.scaleRatio);
    if (preset.ior !== undefined) ctrlIor.value = String(preset.ior);
    if (preset.blur !== undefined) ctrlBlur.value = String(preset.blur);
    ctrlSharpness.value = preset.sharpness !== undefined ? String(preset.sharpness) : "-0.05";
    if (preset.highlight !== undefined) ctrlHighlight.value = String(preset.highlight);
    ctrlSaturation.value = preset.saturation !== undefined ? String(preset.saturation) : "-0.05";
    ctrlAbbe.value = String(preset.abbeNumber ?? DEFAULT_ABBE_NUMBER);
    ctrlChroma.value =
        preset.chromaticAberration === undefined || preset.chromaticAberration === false
            ? shouldUseLiteGlass(ctrlEngine.value as GlassEngineMode) ? "0.25" : "0"
            : preset.chromaticAberration === true
              ? String(DEFAULT_CHROMATIC_ABERRATION)
              : String(preset.chromaticAberration);
    if (preset.tintColor !== undefined || preset.tintOpacity !== undefined) {
        ctrlTintEnabled.checked = true;
        if (preset.tintColor) {
            const [red, green, blue] = parseCssColorToRgb(preset.tintColor);
            const toHex = (channel: number) =>
                Math.round(Math.min(1, Math.max(0, channel)) * 255)
                    .toString(16)
                    .padStart(2, "0");
            ctrlTintColor.value = `#${toHex(red)}${toHex(green)}${toHex(blue)}`;
        } else {
            ctrlTintColor.value = "#ffffff";
        }
        if (preset.tintOpacity !== undefined) ctrlTintOpacity.value = String(preset.tintOpacity);
    } else {
        ctrlTintEnabled.checked = false;
    }
}

let pendingControlSyncRaf: number | null = null;

function updateControlReadouts(): void {
    document.getElementById("val-thickness")!.textContent = ctrlThickness.value;
    document.getElementById("val-bezel")!.textContent = ctrlBezel.value;
    document.getElementById("val-scale-ratio")!.textContent = ctrlScaleRatio.value;
    document.getElementById("val-ior")!.textContent = ctrlIor.value;
    document.getElementById("val-blur")!.textContent = ctrlBlur.value;
    document.getElementById("val-sharpness")!.textContent =
        ctrlSharpness.valueAsNumber < 0 ? "auto" : ctrlSharpness.value;
    document.getElementById("val-radius")!.textContent = ctrlRadius.value;
    document.getElementById("val-highlight")!.textContent = ctrlHighlight.value;
    document.getElementById("val-saturation")!.textContent = ctrlSaturation.valueAsNumber < 0 ? "auto" : ctrlSaturation.value;
    document.getElementById("val-chroma")!.textContent = ctrlChroma.valueAsNumber === 0 ? "off" : ctrlChroma.value;
    document.getElementById("val-abbe")!.textContent = ctrlAbbe.value;
    document.getElementById("val-tint-opacity")!.textContent = ctrlTintOpacity.value;
    document.getElementById("val-switch-fade")!.textContent = ctrlSwitchFade.value;
    document.getElementById("val-glider-strength")!.textContent = ctrlGliderStrength.value;
    document.getElementById("val-switch-color")!.textContent = ctrlSwitchColor.value;
    document.getElementById("val-switch-track-opacity")!.textContent = ctrlSwitchTrackOpacity.value;
    document.getElementById("val-switch-glider-opacity")!.textContent = ctrlSwitchGliderOpacity.value;
}

function flushGlassControlUpdates(): void {
    pendingControlSyncRaf = null;
    const opts = readOptions();
    const patch = computeMergedOptionPatch(lastOptions, opts);
    lastOptions = opts;
    if (Object.keys(patch).length) {
        panelGlass.update(patch);
        const { pill: _pill, ...fixedShape } = patch;
        if (Object.keys(fixedShape).length) {
            dockGlass.update(fixedShape);
            pillGlass.update(fixedShape);
            circleGlass.update(fixedShape);
        }
        const sliderOptions = toSliderOptions(opts);
        const sliderPatch = computeMergedOptionPatch(lastSliderOptions, sliderOptions);
        if (Object.keys(sliderPatch).length) sliderGlass.update(sliderPatch);
        lastSliderOptions = sliderOptions;
    }
    const switchOptions = toSwitchGlassOptions(opts);
    const switchPatch = computeMergedOptionPatch(lastSwitchOptions, switchOptions);
    if (Object.keys(switchPatch).length) switchGlass.update(switchPatch);
    lastSwitchOptions = switchOptions;
    applySwitchStyleVars();
    scheduleStats();
}

function syncControls(event?: Event) {
    if (event?.target === ctrlChroma) chromaEdited = true;
    if (event?.target === ctrlEngine && !chromaEdited && ctrlChroma.valueAsNumber === 0 &&
        shouldUseLiteGlass(ctrlEngine.value as GlassEngineMode)) ctrlChroma.value = "0.25";
    if (event?.target === ctrlPreset && ctrlPreset.value) {
        applyPresetValues(ctrlPreset.value as GlassPreset);
    } else if (event && event.target !== ctrlPreset && event.target !== ctrlEngine &&
        !["regular", "clear"].includes(ctrlPreset.value)) {
        ctrlPreset.value = "";
    }

    const hasFixedRim = ctrlPreset.value === "regular" || ctrlPreset.value === "clear";
    if (hasFixedRim && (ctrlSurface.value !== "convex_squircle" || ctrlSquircle.checked || ctrlHollow.checked)) {
        ctrlPreset.value = "";
    }
    ctrlLightTilt.disabled = shouldUseLiteGlass(ctrlEngine.value as GlassEngineMode) || (hasFixedRim && !!ctrlPreset.value);
    rimColors.hidden = !ctrlLightTilt.disabled;
    updateControlReadouts();

    if (event?.type === "input") {
        if (pendingControlSyncRaf === null) {
            pendingControlSyncRaf = requestAnimationFrame(flushGlassControlUpdates);
        }
        return;
    }

    if (pendingControlSyncRaf !== null) {
        cancelAnimationFrame(pendingControlSyncRaf);
        pendingControlSyncRaf = null;
    }
    flushGlassControlUpdates();
}

const allControls = [
    ctrlEngine,
    ctrlTheme,
    ctrlPreset,
    ctrlSurface,
    ctrlLightTilt,
    ctrlThickness,
    ctrlBezel,
    ctrlScaleRatio,
    ctrlIor,
    ctrlBlur,
    ctrlSharpness,
    ctrlRadius,
    ctrlHighlight,
    ctrlPill,
    ctrlSquircle,
    ctrlHollow,
    ctrlAdaptive,
    ctrlCoalesce,
    ctrlSaturation,
    ctrlChroma,
    ctrlAbbe,
    ctrlTintEnabled,
    ctrlTintColor,
    ctrlTintOpacity,
    ctrlSwitchRefraction,
    ctrlSwitchFade,
    ctrlGliderStrength,
    ctrlSwitchColor,
    ctrlSwitchTrackColor,
    ctrlSwitchTrackOpacity,
    ctrlSwitchGliderColor,
    ctrlSwitchGliderOpacity,
];

for (const input of allControls) {
    input.addEventListener("input", syncControls);
    input.addEventListener("change", syncControls);
}

copyConfigBtn.addEventListener("click", async () => {
    const opts = readOptions();
    const { sceneElement: _scene, onEngineChange: _cb, ...serializable } = opts;
    const cleaned = Object.fromEntries(
        Object.entries(serializable).filter(([, value]) => value !== undefined),
    );
    const snippet = JSON.stringify(cleaned, null, 2);
    try {
        await navigator.clipboard.writeText(snippet);
        copyConfigBtn.textContent = "copied!";
        window.setTimeout(() => {
            copyConfigBtn.textContent = "copy";
        }, 1200);
    } catch {
        console.log(snippet);
    }
});

function applySwitchThemeDefaults(isDark: boolean): void {
    ctrlSwitchColor.value = isDark ? "#409cff" : "#007aff";
    ctrlSwitchTrackColor.value = isDark ? "#1c1c1e" : "#ffffff";
    ctrlSwitchTrackOpacity.value = isDark ? "0.60" : "0.22";
    ctrlSwitchGliderColor.value = isDark ? "#8e8e93" : "#cbd5e1";
    ctrlSwitchGliderOpacity.value = isDark ? "0.30" : "0.36";
}

resetControlsBtn.addEventListener("click", () => {
    ctrlEngine.value = "auto";
    ctrlTheme.value = "auto";
    ctrlPreset.value = "regular";
    for (const resetRim of rimControls) resetRim();
    ctrlSurface.value = "convex_squircle";
    ctrlLightTilt.value = "off";
    ctrlRadius.value = "22";
    ctrlTintEnabled.checked = false;
    ctrlTintColor.value = "#ffffff";
    ctrlTintOpacity.value = "0.12";
    ctrlPill.checked = false;
    ctrlSquircle.checked = false;
    ctrlHollow.checked = false;
    ctrlAdaptive.checked = false;
    ctrlCoalesce.checked = false;
    ctrlSwitchRefraction.value = "horizontal";
    ctrlSwitchFade.value = "0.35";
    ctrlGliderStrength.value = "2.1";
    applyPresetValues("regular");
    applySwitchThemeDefaults(document.documentElement.classList.contains("dark"));
    syncControls();
});

togglePanelBtn.addEventListener("click", () => {
    const collapsed = controlsPanel.classList.toggle("is-collapsed");
    togglePanelBtn.textContent = collapsed ? "+" : "−";
    togglePanelBtn.setAttribute("aria-expanded", String(!collapsed));
});

toggleThemeBtn.addEventListener("click", () => {
    const isDark = document.documentElement.classList.toggle("dark");
    toggleThemeBtn.textContent = isDark ? "light" : "dark";
    applySwitchThemeDefaults(isDark);
    syncControls();
    panelGlass.refresh();
    dockGlass.refresh();
    pillGlass.refresh();
    circleGlass.refresh();
    sliderGlass.refresh();
    switchGlass.refresh();
});

function attachDrag(target: HTMLElement, glass: typeof panelGlass, bounded: boolean) {
    if (checkIsChromium()) {
        const cleanup = prepareDragLayer(target, true);
        import.meta.hot?.dispose(cleanup);
    }
    let pointer: number | null = null;
    let startX = 0, startY = 0, left = 0, top = 0;
    let x = 0, y = 0, maxX = 0, maxY = 0;
    let pending = 0;

    function refresh() {
        if (glass.engine === "webgl" || glass.engine === "lite") {
            glass.refreshMotion?.();
        } else if (ctrlCoalesce.checked && !target.hasAttribute("data-lg-lite") && !pending) {
            pending = requestAnimationFrame(() => {
                pending = 0;
                glass.refresh();
            });
        }
    }

    target.addEventListener("pointerdown", event => {
        if (pointer !== null || (event.pointerType === "mouse" && event.button !== 0)) return;
        pointer = event.pointerId;
        startX = event.clientX;
        startY = event.clientY;
        left = target.offsetLeft;
        top = target.offsetTop;
        if (bounded) {
            maxX = window.innerWidth - target.offsetWidth - 8;
            maxY = window.innerHeight - target.offsetHeight - 8;
        }
        target.setPointerCapture(pointer);
    });

    target.addEventListener("pointermove", event => {
        if (event.pointerId !== pointer) return;
        const dx = event.clientX - startX;
        const dy = event.clientY - startY;
        const nextX = bounded ? Math.max(8, Math.min(maxX, left + dx)) - left : Math.round(left + dx) - left;
        const nextY = bounded ? Math.max(8, Math.min(maxY, top + dy)) - top : Math.round(top + dy) - top;
        if (nextX === x && nextY === y) return;
        x = nextX;
        y = nextY;
        target.style.translate = x + "px " + y + "px";
        refresh();
    });

    function finish(event: PointerEvent) {
        if (event.pointerId !== pointer) return;
        pointer = null;
        if (!x && !y) return;
        if (bounded) {
            target.style.right = "auto";
            target.style.marginInline = "0";
        }
        target.style.left = left + x + "px";
        target.style.top = top + y + "px";
        target.style.removeProperty("translate");
        x = y = 0;
        refresh();
    }

    target.addEventListener("pointerup", finish);
    target.addEventListener("pointercancel", finish);
    target.addEventListener("lostpointercapture", finish);
}

attachDrag(panelEl, panelGlass, false);
attachDrag(dockEl, dockGlass, true);

ctrlLightTilt.disabled = true;
updateControlReadouts();

const queryTheme = params.get("theme");
if (queryTheme === "dark") {
    document.getElementById("toggle-theme")?.click();
}

refreshStats();
