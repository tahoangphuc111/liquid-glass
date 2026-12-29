import { resolveRefractionDirection, resolveRefractionEdgeFade } from "./refractionBounds.js";
import type {
    GlassConfig,
    GlassCornerStyle,
    GlassEngineMode,
    GlassLightTiltMode,
    GlassPreset,
    LegacyPreset,
    GlassSurface,
    GlassTheme,
    LiquidGlassOptions,
} from "./types.js";

export const SVG_NS = "http://www.w3.org/2000/svg";
export const PREBLUR_MODE: "css" | "svg" = "css";
export const BLUR_EDGE_MODE: "none" | "duplicate" | "wrap" = "none";
export const USE_CSS_SATURATION = true;

export const GLASS_COLOR_MATRIX =
    "1.15 0 0 0 0  0 1.15 0 0 0  0 0 1.15 0 0  0 0 0 1 0";

export const DEFAULT_GLASS_CONFIG: GlassConfig = {
    id: "liquid-glass",
    selector: "[data-liquid-glass], .lg-surface",
    surface: "convex_squircle",
    thickness: 48,
    bezel: 14,
    adaptiveRefraction: false,
    refractionDirection: "all",
    refractionEdgeFade: 0.35,
    scaleRatio: 2.35,
    maxScaleMultiplier: 5.5,
    blur: 2,
    ior: 2.15,
    colorMatrix: GLASS_COLOR_MATRIX,
    coreFilter: "blur(6px) saturate(200%) brightness(1.03)",
    radius: 18,
    cornerStyle: "circular",
    pill: false,
    alwaysOn: true,
    hollow: false,
    chromaticAberration: false,
};

export const MAX_ELEMENT_DEVICE_AREA = 1_500_000;
export const MAX_TOTAL_DEVICE_AREA = 4_000_000;
export const CSS_FALLBACK_BACKDROP = "blur(8px) saturate(210%) brightness(1.04)";

export const MAP_MAX_SCALE = 1.0;
export const MAP_MIN_SCALE = 0.5;
export const UNROUNDED_MAP_SCALE = 0.0625;
export const MAP_MAX_PIXELS = 262_144;
export const MAP_PRELOAD_TIMEOUT_MS = 350;

export function pickMapScale(
    width: number,
    height: number,
    bezel: number,
    radius = 0,
    blur = 0,
    isAxisX = false,
): number {
    if (isAxisX) return 1.0;

    if (radius <= 0) return UNROUNDED_MAP_SCALE;

    const area = width * height;
    const scaleBudget =
        area > MAP_MAX_PIXELS ? Math.sqrt(MAP_MAX_PIXELS / Math.max(1, area)) : 1.0;
    const effectiveCurvatureRadius = Math.max(1.0, Math.min(radius, bezel > 0 ? bezel : radius));
    const curvatureRetention = Math.min(1.0, 24.0 / effectiveCurvatureRadius);
    const excessBlur = blur > 8.0 ? blur - 8.0 : 0.0;
    const blurAttenuation =
        excessBlur > 0.0
            ? 1.0 /
              Math.sqrt(
                  1.0 + 0.06 * (1.0 - 0.5 * curvatureRetention) * excessBlur * excessBlur,
              )
            : 1.0;

    const clampedScale = Math.min(
        MAP_MAX_SCALE,
        Math.max(MAP_MIN_SCALE, Math.min(scaleBudget, blurAttenuation)),
    );

    if (clampedScale >= 0.875) return 1.0;
    if (clampedScale >= 0.625) return 0.75;
    return 0.5;
}

export const DEFAULT_CLEAR_SHARPNESS = 0.65;

export function resolveGlassSaturation(value?: number): number | undefined {
    return typeof value === "number" && Number.isFinite(value)
        ? Math.min(4, Math.max(0, value))
        : undefined;
}

export function resolveGlassSharpness(sharpness?: number, blur?: number): number {
    if (typeof sharpness === "number" && Number.isFinite(sharpness)) {
        return Math.min(1, Math.max(0, sharpness));
    }
    return typeof blur === "number" && Number.isFinite(blur) && blur <= 0
        ? DEFAULT_CLEAR_SHARPNESS
        : 0;
}

export function resolveSceneCaptureSharpness(options: Partial<LiquidGlassOptions>): number {
    const resolvedBlur =
        options.blur !== undefined || options.preset !== undefined
            ? resolveGlassConfig(options).blur
            : undefined;
    return resolveGlassSharpness(options.sharpness, resolvedBlur);
}

export function resolveSharpnessPixelRatio(sharpness: number, baseDpr = 1): number {
    const safeDpr = Number.isFinite(baseDpr) && baseDpr > 0 ? baseDpr : 1;
    const safeSharpness = Number.isFinite(sharpness) ? Math.min(1, Math.max(0, sharpness)) : 0;
    if (safeSharpness <= 0) return Math.min(4, safeDpr);
    return Math.min(4, Math.max(safeDpr, 2) + safeSharpness * 2);
}

function resolveOptionalSharpness(sharpness?: number): number | undefined {
    return typeof sharpness === "number" && Number.isFinite(sharpness)
        ? Math.min(1, Math.max(0, sharpness))
        : undefined;
}

function formatExplicitSaturation(saturation: number): string {
    return saturation === 1 ? "" : ` saturate(${saturation})`;
}

function resolveAutoVibrancyPercent(blur: number, maxPercent: number): number {
    if (!Number.isFinite(blur) || blur <= 0) return 100;
    const clamped = Math.min(1, blur / 1.5);
    const smoothRamp = clamped * clamped * (3 - 2 * clamped);
    return Math.round(100 + (maxPercent - 100) * smoothRamp);
}

export function formatGlassFilterStyle(
    filterId: string,
    blur: number,
    qualityTier: number,
    saturation?: number,
): string {
    const amount = resolveGlassSaturation(saturation);
    let satPart = "";
    if (amount === undefined && USE_CSS_SATURATION && blur > 0) {
        const autoPercent = resolveAutoVibrancyPercent(blur, 200);
        if (autoPercent > 100) {
            satPart = `saturate(${autoPercent}%) `;
        }
    }
    const filter = `${satPart}url(#${filterId})${amount === undefined ? "" : formatExplicitSaturation(amount)}`;
    if (PREBLUR_MODE === "css" && blur > 0 && qualityTier < 2) {
        const effectiveBlur = qualityTier === 1 ? (blur * 0.5).toFixed(2) : blur;
        return `blur(${effectiveBlur}px) ${filter}`;
    }
    return filter;
}

export function formatCssFallbackFilter(saturation?: number, blur?: number): string {
    const amount = resolveGlassSaturation(saturation);
    if (blur === undefined) {
        return amount === undefined
            ? CSS_FALLBACK_BACKDROP
            : `blur(8px)${formatExplicitSaturation(amount)} brightness(1.04)`;
    }
    const blurPart = `blur(${(blur * 3.5).toFixed(1)}px)`;
    if (amount !== undefined) {
        return blurPart + formatExplicitSaturation(amount);
    }
    const autoPercent = resolveAutoVibrancyPercent(blur, 180);
    return autoPercent > 100 ? `${blurPart} saturate(${autoPercent}%)` : blurPart;
}

export function formatGlassCoreFilter(filter?: string, saturation?: number): string {
    const amount = resolveGlassSaturation(saturation);
    if (filter === undefined) return formatCssFallbackFilter(amount);
    if (amount === undefined || filter !== DEFAULT_GLASS_CONFIG.coreFilter) return filter;
    return `blur(6px)${formatExplicitSaturation(amount)} brightness(1.03)`;
}

export function resolveSurfaceId(surface: GlassSurface): number {
    if (surface === "convex_circle") return 1;
    if (surface === "linear") return 2;
    if (surface === "lip") return 3;
    if (surface === "concave") return 4;
    return 0;
}

export function resolveCornerStyle(cornerStyle?: GlassCornerStyle): GlassCornerStyle {
    return cornerStyle === "squircle" ? "squircle" : "circular";
}

export function resolveGlassTheme(
    theme?: GlassTheme,
    element?: Element | null,
): "light" | "dark" {
    if (theme === "dark" || theme === "light") return theme;
    const ancestorTheme = element?.closest?.("[data-theme]")?.getAttribute("data-theme")?.trim().toLowerCase();
    if (ancestorTheme === "dark") return "dark";
    if (ancestorTheme === "light") return "light";
    const doc = element?.ownerDocument ?? (typeof document !== "undefined" ? document : null);
    const view = doc?.defaultView ?? (typeof window !== "undefined" ? window : null);
    if (doc) {
        const docEl = doc.documentElement;
        const body = doc.body;
        if (
            docEl?.classList.contains("dark") ||
            docEl?.getAttribute("data-theme") === "dark" ||
            body?.classList.contains("dark") ||
            body?.getAttribute("data-theme") === "dark"
        ) {
            return "dark";
        }
        if (
            docEl?.classList.contains("light") ||
            docEl?.getAttribute("data-theme") === "light" ||
            body?.classList.contains("light") ||
            body?.getAttribute("data-theme") === "light"
        ) {
            return "light";
        }
        if (docEl && view && typeof view.getComputedStyle === "function") {
            const docScheme = (view.getComputedStyle(docEl).colorScheme || "").toLowerCase();
            if (docScheme.includes("dark") && !docScheme.startsWith("light")) return "dark";
            if (docScheme.startsWith("light") && !docScheme.includes("dark")) return "light";
        }
    }
    if (view && typeof view.matchMedia === "function") {
        if (view.matchMedia("(prefers-color-scheme: dark)")?.matches) return "dark";
    }
    return "light";
}

export const DEFAULT_ABBE_NUMBER = 58.5;
export const MIN_ABBE_NUMBER = 10;
export const MAX_ABBE_NUMBER = 120;
export const DEFAULT_CHROMATIC_ABERRATION = 0.22;
export const CHROMATIC_BASE_SPREAD = 0.42;
export const MAX_CHROMATIC_SPREAD = 0.42;
export const CHROMATIC_RED_SHIFT_RATIO = 0.72;
export const CHROMATIC_BLUE_SHIFT_RATIO = 1.28;
export const MIN_CHROMATIC_IOR_SPREAD = 0.35;
export const MAX_CHROMATIC_IOR_SPREAD = 1.65;

const REFERENCE_DISPERSION_IOR_DELTA = DEFAULT_GLASS_CONFIG.ior - 1;

const presets: Record<Exclude<GlassPreset, LegacyPreset>, Partial<LiquidGlassOptions>> = {
    regular: {
        surface: "convex_squircle",
        thickness: 48,
        bezel: 20,
        scaleRatio: 2.35,
        blur: 12,
        ior: 2.15,
        highlight: 0.5,
        chromaticAberration: 0.25,
        abbeNumber: 58.5,
    },
    clear: {
        surface: "convex_squircle",
        thickness: 48,
        bezel: 20,
        scaleRatio: 2.35,
        blur: 0.75,
        ior: 2.15,
        highlight: 0.95,
        chromaticAberration: 0.35,
        abbeNumber: 58.5,
    },
    frosted: {
        surface: "convex_squircle",
        thickness: 34,
        bezel: 12,
        scaleRatio: 1.65,
        blur: 14,
        ior: 1.52,
        tintOpacity: 0.22,
        highlight: 0.55,
        chromaticAberration: false,
    },
    crystal: {
        surface: "convex_circle",
        thickness: 64,
        bezel: 18,
        scaleRatio: 2.8,
        blur: 0.5,
        ior: 1.75,
        highlight: 1.0,
        chromaticAberration: true,
        abbeNumber: 28,
    },
    water: {
        surface: "convex_squircle",
        thickness: 52,
        bezel: 20,
        scaleRatio: 2.6,
        blur: 1,
        ior: 1.333,
        highlight: 0.85,
        chromaticAberration: 0.2,
        abbeNumber: 55.7,
    },
    obsidian: {
        surface: "lip",
        thickness: 40,
        bezel: 14,
        scaleRatio: 1.9,
        blur: 10,
        ior: 1.62,
        tintColor: "rgba(14, 18, 28, 1)",
        tintOpacity: 0.42,
        highlight: 0.72,
        chromaticAberration: false,
    },
    subtle: {
        surface: "linear",
        thickness: 24,
        bezel: 10,
        scaleRatio: 1.25,
        blur: 6,
        ior: 1.48,
        highlight: 0.4,
        chromaticAberration: false,
    },
    prism: {
        surface: "convex_squircle",
        thickness: 68,
        bezel: 20,
        scaleRatio: 2.95,
        blur: 0.4,
        ior: 1.785,
        highlight: 1.0,
        chromaticAberration: true,
        abbeNumber: 25.8,
    },
    diamond: {
        surface: "convex_circle",
        thickness: 58,
        bezel: 16,
        scaleRatio: 2.75,
        blur: 0,
        ior: 2.417,
        highlight: 1.0,
        chromaticAberration: true,
        abbeNumber: 55.3,
    },
    smoke: {
        surface: "convex_squircle",
        thickness: 42,
        bezel: 14,
        scaleRatio: 1.85,
        blur: 12,
        ior: 1.52,
        tintColor: "rgba(18, 22, 32, 1)",
        tintOpacity: 0.32,
        highlight: 0.58,
        chromaticAberration: false,
    },
    ice: {
        surface: "concave",
        thickness: 46,
        bezel: 16,
        scaleRatio: 2.2,
        blur: 9,
        ior: 1.309,
        tintColor: "rgba(218, 240, 255, 1)",
        tintOpacity: 0.24,
        highlight: 0.88,
        chromaticAberration: true,
        abbeNumber: 95,
    },
};

Object.defineProperty(presets, "apple_liquid", { value: presets.regular });
Object.defineProperty(presets, "apple_clear", { value: presets.clear });
export const GLASS_PRESETS = presets as Record<GlassPreset, Partial<LiquidGlassOptions>>;

export function resolvePresetOptions<T extends LiquidGlassOptions>(options: T): T {
    if (!options.preset) return options;
    const presetDefaults = GLASS_PRESETS[options.preset];
    if (!presetDefaults) return options;
    return mergeGlassOptions(presetDefaults, options);
}

const VALID_GLASS_SURFACES = new Set<GlassSurface>([
    "convex_squircle",
    "convex_circle",
    "linear",
    "lip",
    "concave",
]);

const VALID_ENGINE_MODES = new Set<GlassEngineMode>(["auto", "wasm-svg", "webgl", "css", "lite"]);

const DECIMAL_NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

function parseOptionalFiniteNumber(raw: string | null): number | undefined {
    if (raw === null || !DECIMAL_NUMBER.test(raw.trim())) return undefined;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : undefined;
}

function parseOptionalPixels(raw: string | null): number | undefined {
    return parseOptionalFiniteNumber(raw?.trim().replace(/px$/i, "") ?? null);
}

function parseLightTilt(raw: string | null): GlassLightTiltMode | undefined {
    const value = raw?.trim();
    if (value === "pointer" || value === "gyro") return value;
    if (!value) return undefined;
    const parts = value.split(",", 3);
    if (parts.length !== 2) return undefined;
    const horizontal = parseOptionalFiniteNumber(parts[0]);
    const vertical = parseOptionalFiniteNumber(parts[1]);
    if (horizontal !== undefined && vertical !== undefined) return { horizontal, vertical };
    return undefined;
}

function parseOptionalBoolean(raw: string | null): boolean | undefined {
    if (raw === null) return undefined;
    const normalized = raw.trim().toLowerCase();
    if (normalized === "" || normalized === "true" || normalized === "1") return true;
    if (normalized === "false" || normalized === "0") return false;
    return undefined;
}

export function parseElementGlassAttributes(
    element: Pick<Element, "getAttribute"> & { readonly attributes?: NamedNodeMap },
): Partial<LiquidGlassOptions> | null {
    const attrList = element.attributes;
    if (attrList) {
        if (attrList.length === 0) return null;
        let overrides: Record<string, unknown> | null = null;
        const assign = (key: string, value: unknown) => {
            if (value === undefined) return;
            overrides ??= {};
            overrides[key] = value;
        };
        for (let index = 0; index < attrList.length; index++) {
            const attr = attrList[index]!;
            const name = attr.name;
            if (!name.startsWith("data-lg-")) continue;
            const rawValue = attr.value;
            switch (name) {
                case "data-lg-preset": {
                    const presetRaw = rawValue.trim() as GlassPreset;
                    if (presetRaw && Object.prototype.hasOwnProperty.call(GLASS_PRESETS, presetRaw)) {
                        assign("preset", presetRaw);
                    }
                    break;
                }
                case "data-lg-surface": {
                    const surfaceRaw = rawValue.trim() as GlassSurface;
                    if (surfaceRaw && VALID_GLASS_SURFACES.has(surfaceRaw)) {
                        assign("surface", surfaceRaw);
                    }
                    break;
                }
                case "data-lg-engine": {
                    const engineRaw = rawValue.trim() as GlassEngineMode;
                    if (engineRaw && VALID_ENGINE_MODES.has(engineRaw)) {
                        assign("engine", engineRaw);
                    }
                    break;
                }
                case "data-lg-blur":
                    assign("blur", parseOptionalPixels(rawValue));
                    break;
                case "data-lg-sharpness":
                    assign("sharpness", parseOptionalFiniteNumber(rawValue));
                    break;
                case "data-lg-saturation":
                    assign("saturation", parseOptionalFiniteNumber(rawValue));
                    break;
                case "data-lg-thickness":
                    assign("thickness", parseOptionalPixels(rawValue));
                    break;
                case "data-lg-bezel":
                    assign("bezel", parseOptionalPixels(rawValue));
                    break;
                case "data-lg-adaptive-refraction":
                    assign("adaptiveRefraction", parseOptionalBoolean(rawValue));
                    break;
                case "data-lg-refraction-direction": {
                    const direction = rawValue.trim();
                    if (direction === "all" || direction === "horizontal" || direction === "vertical") {
                        assign("refractionDirection", direction);
                    }
                    break;
                }
                case "data-lg-refraction-edge-fade":
                    assign("refractionEdgeFade", parseOptionalFiniteNumber(rawValue));
                    break;
                case "data-lg-max-refraction-px":
                    assign("maxRefractionPx", parseOptionalPixels(rawValue));
                    break;
                case "data-lg-ior":
                    assign("ior", parseOptionalFiniteNumber(rawValue));
                    break;
                case "data-lg-radius":
                    assign("radius", parseOptionalPixels(rawValue));
                    break;
                case "data-lg-scale-ratio":
                    assign("scaleRatio", parseOptionalFiniteNumber(rawValue));
                    break;
                case "data-lg-tint-opacity":
                    assign("tintOpacity", parseOptionalFiniteNumber(rawValue));
                    break;
                case "data-lg-highlight":
                    assign("highlight", parseOptionalFiniteNumber(rawValue));
                    break;
                case "data-lg-abbe-number":
                    assign("abbeNumber", parseOptionalFiniteNumber(rawValue));
                    break;
                case "data-lg-theme": {
                    const themeRaw = rawValue.trim().toLowerCase();
                    if (themeRaw === "auto" || themeRaw === "light" || themeRaw === "dark") {
                        assign("theme", themeRaw);
                    }
                    break;
                }
                case "data-lg-corner-style": {
                    const cornerRaw = rawValue.trim();
                    if (cornerRaw === "squircle" || cornerRaw === "circular") {
                        assign("cornerStyle", cornerRaw);
                    }
                    break;
                }
                case "data-lg-pill":
                    assign("pill", parseOptionalBoolean(rawValue));
                    break;
                case "data-lg-hollow":
                    assign("hollow", parseOptionalBoolean(rawValue));
                    break;
                case "data-lg-interactive":
                    assign("interactive", parseOptionalBoolean(rawValue));
                    break;
                case "data-lg-coalesce":
                    assign("coalesce", parseOptionalBoolean(rawValue));
                    break;
                case "data-lg-always-on":
                    assign("alwaysOn", parseOptionalBoolean(rawValue));
                    break;
                case "data-lg-pixel-ratio":
                    assign("pixelRatio", parseOptionalFiniteNumber(rawValue));
                    break;
                case "data-lg-max-scale-multiplier":
                    assign("maxScaleMultiplier", parseOptionalFiniteNumber(rawValue));
                    break;
                case "data-lg-draggable": {
                    const draggableRaw = rawValue.trim().toLowerCase();
                    if (draggableRaw === "elastic" || draggableRaw === "free") {
                        assign("draggable", draggableRaw);
                    } else {
                        assign("draggable", parseOptionalBoolean(draggableRaw));
                    }
                    break;
                }
                case "data-lg-drag-bounds": {
                    const dragBoundsRaw = rawValue.trim().toLowerCase();
                    if (dragBoundsRaw === "viewport" || dragBoundsRaw === "parent") {
                        assign("dragBounds", dragBoundsRaw);
                    }
                    break;
                }
                case "data-lg-chromatic-aberration": {
                    const chromaRaw = rawValue.trim().toLowerCase();
                    if (chromaRaw === "" || chromaRaw === "true") {
                        assign("chromaticAberration", true);
                    } else if (chromaRaw === "false") {
                        assign("chromaticAberration", false);
                    } else {
                        assign("chromaticAberration", parseOptionalFiniteNumber(chromaRaw));
                    }
                    break;
                }
                case "data-lg-tint-color": {
                    const tintColorRaw = rawValue.trim();
                    if (tintColorRaw) assign("tintColor", tintColorRaw);
                    break;
                }
                case "data-lg-inject-styles":
                    assign("injectStyles", parseOptionalBoolean(rawValue));
                    break;
                case "data-lg-style-nonce": {
                    const nonceRaw = rawValue.trim();
                    if (nonceRaw) assign("styleNonce", nonceRaw);
                    break;
                }
                case "data-lg-light-tilt":
                    assign("lightTilt", parseLightTilt(rawValue));
                    break;
            }
        }
        return overrides as Partial<LiquidGlassOptions> | null;
    }
    let overrides: Record<string, unknown> | null = null;
    const assign = (key: string, value: unknown) => {
        if (value === undefined) return;
        overrides ??= {};
        overrides[key] = value;
    };

    const presetRaw = element.getAttribute("data-lg-preset")?.trim() as GlassPreset | undefined;
    if (presetRaw && Object.prototype.hasOwnProperty.call(GLASS_PRESETS, presetRaw)) {
        assign("preset", presetRaw);
    }

    const surfaceRaw = element.getAttribute("data-lg-surface")?.trim() as GlassSurface | undefined;
    if (surfaceRaw && VALID_GLASS_SURFACES.has(surfaceRaw)) {
        assign("surface", surfaceRaw);
    }

    const engineRaw = element.getAttribute("data-lg-engine")?.trim() as GlassEngineMode | undefined;
    if (engineRaw && VALID_ENGINE_MODES.has(engineRaw)) {
        assign("engine", engineRaw);
    }

    assign("blur", parseOptionalPixels(element.getAttribute("data-lg-blur")));
    assign("sharpness", parseOptionalFiniteNumber(element.getAttribute("data-lg-sharpness")));
    assign("saturation", parseOptionalFiniteNumber(element.getAttribute("data-lg-saturation")));
    assign("thickness", parseOptionalPixels(element.getAttribute("data-lg-thickness")));
    assign("bezel", parseOptionalPixels(element.getAttribute("data-lg-bezel")));
    assign("adaptiveRefraction", parseOptionalBoolean(element.getAttribute("data-lg-adaptive-refraction")));
    const direction = element.getAttribute("data-lg-refraction-direction")?.trim();
    if (direction === "all" || direction === "horizontal" || direction === "vertical") {
        assign("refractionDirection", direction);
    }
    assign("refractionEdgeFade", parseOptionalFiniteNumber(element.getAttribute("data-lg-refraction-edge-fade")));
    assign("maxRefractionPx", parseOptionalPixels(element.getAttribute("data-lg-max-refraction-px")));
    assign("ior", parseOptionalFiniteNumber(element.getAttribute("data-lg-ior")));
    assign("radius", parseOptionalPixels(element.getAttribute("data-lg-radius")));
    assign("scaleRatio", parseOptionalFiniteNumber(element.getAttribute("data-lg-scale-ratio")));
    assign("tintOpacity", parseOptionalFiniteNumber(element.getAttribute("data-lg-tint-opacity")));
    assign("highlight", parseOptionalFiniteNumber(element.getAttribute("data-lg-highlight")));
    assign("abbeNumber", parseOptionalFiniteNumber(element.getAttribute("data-lg-abbe-number")));

    const themeRaw = element.getAttribute("data-lg-theme")?.trim().toLowerCase();
    if (themeRaw === "auto" || themeRaw === "light" || themeRaw === "dark") {
        assign("theme", themeRaw);
    }

    const cornerRaw = element.getAttribute("data-lg-corner-style")?.trim();
    if (cornerRaw === "squircle" || cornerRaw === "circular") {
        assign("cornerStyle", cornerRaw);
    }

    assign("pill", parseOptionalBoolean(element.getAttribute("data-lg-pill")));
    assign("hollow", parseOptionalBoolean(element.getAttribute("data-lg-hollow")));
    assign("interactive", parseOptionalBoolean(element.getAttribute("data-lg-interactive")));
    assign("coalesce", parseOptionalBoolean(element.getAttribute("data-lg-coalesce")));
    assign("alwaysOn", parseOptionalBoolean(element.getAttribute("data-lg-always-on")));
    assign("pixelRatio", parseOptionalFiniteNumber(element.getAttribute("data-lg-pixel-ratio")));
    assign(
        "maxScaleMultiplier",
        parseOptionalFiniteNumber(element.getAttribute("data-lg-max-scale-multiplier")),
    );

    const draggableAttr = element.getAttribute("data-lg-draggable");
    if (draggableAttr !== null) {
        const draggableRaw = draggableAttr.trim().toLowerCase();
        if (draggableRaw === "elastic" || draggableRaw === "free") {
            assign("draggable", draggableRaw);
        } else {
            assign("draggable", parseOptionalBoolean(draggableRaw));
        }
    }

    const dragBoundsRaw = element.getAttribute("data-lg-drag-bounds")?.trim().toLowerCase();
    if (dragBoundsRaw === "viewport" || dragBoundsRaw === "parent") {
        assign("dragBounds", dragBoundsRaw);
    }

    const chromaAttr = element.getAttribute("data-lg-chromatic-aberration");
    if (chromaAttr !== null) {
        const chromaRaw = chromaAttr.trim().toLowerCase();
        if (chromaRaw === "" || chromaRaw === "true") {
            assign("chromaticAberration", true);
        } else if (chromaRaw === "false") {
            assign("chromaticAberration", false);
        } else {
            assign("chromaticAberration", parseOptionalFiniteNumber(chromaRaw));
        }
    }

    const tintColorRaw = element.getAttribute("data-lg-tint-color")?.trim();
    if (tintColorRaw) {
        assign("tintColor", tintColorRaw);
    }

    assign("injectStyles", parseOptionalBoolean(element.getAttribute("data-lg-inject-styles")));
    const styleNonceRaw = element.getAttribute("data-lg-style-nonce")?.trim();
    if (styleNonceRaw) {
        assign("styleNonce", styleNonceRaw);
    }

    assign("lightTilt", parseLightTilt(element.getAttribute("data-lg-light-tilt")));

    return overrides as Partial<LiquidGlassOptions> | null;
}

export function parseCssCornerRadiusPx(
    rawRadius: string | undefined,
    widthPx: number,
    heightPx: number,
): number | null {
    if (!rawRadius) return null;
    if (rawRadius === "0px" || rawRadius === "0") return 0;
    const trimmed = rawRadius.trim();
    if (!trimmed) return null;
    const minDimension = Math.min(widthPx, heightPx);
    if (!trimmed.includes(" ") && !trimmed.includes("\t")) {
        const numeric = Number.parseFloat(trimmed);
        if (!Number.isFinite(numeric)) return null;
        const resolved = trimmed.endsWith("%") ? (numeric / 100) * minDimension : numeric;
        return Math.min(Math.max(resolved, 0), minDimension * 0.5);
    }
    const tokens = trimmed.split(/\s+/, 2);
    const firstToken = tokens[0] ?? "";
    if (!firstToken) return null;
    const firstNumeric = Number.parseFloat(firstToken);
    if (!Number.isFinite(firstNumeric)) return null;
    const secondToken = tokens[1];
    if (secondToken) {
        const secondNumeric = Number.parseFloat(secondToken);
        if (Number.isFinite(secondNumeric)) {
            const rx = firstToken.endsWith("%") ? (firstNumeric / 100) * widthPx : firstNumeric;
            const ry = secondToken.endsWith("%") ? (secondNumeric / 100) * heightPx : secondNumeric;
            const effective = Math.min(rx, ry);
            return Math.min(Math.max(effective, 0), minDimension * 0.5);
        }
    }
    const resolved = firstToken.endsWith("%") ? (firstNumeric / 100) * minDimension : firstNumeric;
    return Math.min(Math.max(resolved, 0), minDimension * 0.5);
}

export function mergeGlassOptions<T extends LiquidGlassOptions>(
    defaults: Partial<LiquidGlassOptions> | undefined,
    options: T,
): T {
    const merged: Record<string, unknown> = defaults ? { ...defaults } : {};
    for (const [key, value] of Object.entries(options)) {
        if (value !== undefined) {
            merged[key] = value;
        }
    }
    return merged as T;
}

function isPlainRecordObject(value: unknown): value is Record<string, unknown> {
    if (!value || typeof value !== "object") return false;
    if ("nodeType" in value && typeof (value as { nodeType?: unknown }).nodeType === "number") {
        return false;
    }
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
}

function areOptionFieldValuesEqual(
    key: string,
    prevValue: unknown,
    nextValue: unknown,
): boolean {
    if (Object.is(prevValue, nextValue)) return true;
    if (key === "lightTilt") {
        return (
            serializeLightTiltKey(prevValue as GlassLightTiltMode | undefined) ===
            serializeLightTiltKey(nextValue as GlassLightTiltMode | undefined)
        );
    }
    if (key === "dragBounds") {
        if (isPlainRecordObject(prevValue) && isPlainRecordObject(nextValue)) {
            return (
                Object.is(prevValue.minX, nextValue.minX) &&
                Object.is(prevValue.maxX, nextValue.maxX) &&
                Object.is(prevValue.minY, nextValue.minY) &&
                Object.is(prevValue.maxY, nextValue.maxY)
            );
        }
        return false;
    }
    if (key === "trackOptions" || key === "gliderOptions") {
        return areOptionRecordsEqual(prevValue, nextValue);
    }
    return false;
}

function areOptionRecordsEqual(prevValue: unknown, nextValue: unknown): boolean {
    if (Object.is(prevValue, nextValue)) return true;
    if (!isPlainRecordObject(prevValue) || !isPlainRecordObject(nextValue)) return false;
    const prevKeys = Object.keys(prevValue);
    for (let index = 0; index < prevKeys.length; index++) {
        const key = prevKeys[index]!;
        if (!areOptionFieldValuesEqual(key, prevValue[key], nextValue[key])) {
            return false;
        }
    }
    const nextKeys = Object.keys(nextValue);
    for (let index = 0; index < nextKeys.length; index++) {
        const key = nextKeys[index]!;
        if (!(key in prevValue) && nextValue[key] !== undefined) {
            return false;
        }
    }
    return true;
}

export function computeMergedOptionPatch<T extends object>(
    prevOptions: T | null,
    nextOptions: T,
): T {
    if (!prevOptions) return nextOptions;
    const prevRecord = prevOptions as Record<string, unknown>;
    const nextRecord = nextOptions as Record<string, unknown>;
    const patch: Record<string, unknown> = {};
    for (const key of Object.keys(nextRecord)) {
        const nextValue = nextRecord[key];
        const prevValue = prevRecord[key];
        if (!areOptionFieldValuesEqual(key, prevValue, nextValue)) {
            patch[key] = nextValue;
        }
    }
    for (const key of Object.keys(prevRecord)) {
        if (!(key in nextRecord) && prevRecord[key] !== undefined) {
            patch[key] = undefined;
        }
    }
    return patch as T;
}

export function serializeLightTiltKey(lightTilt: GlassLightTiltMode | undefined): string {
    if (typeof lightTilt === "string") return lightTilt;
    if (lightTilt && typeof lightTilt === "object") {
        return `${lightTilt.horizontal}:${lightTilt.vertical}`;
    }
    return "";
}

export interface ChromaticChannelScales {
    readonly redScale: number;
    readonly blueScale: number;
    readonly blueMultiplier: number;
}

export function resolveAbbeNumber(abbeNumber?: number): number | undefined {
    if (typeof abbeNumber !== "number" || !Number.isFinite(abbeNumber) || abbeNumber <= 0) {
        return undefined;
    }
    return Math.min(MAX_ABBE_NUMBER, Math.max(MIN_ABBE_NUMBER, abbeNumber));
}

export function normalizeChromaticAberrationOption(
    value?: boolean | number,
    abbeNumber?: number,
): boolean | number {
    if (typeof value === "boolean") return value;
    if (typeof value === "number") {
        return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : false;
    }
    return resolveAbbeNumber(abbeNumber) !== undefined;
}

export function resolveChromaticMaterialSpread(ior?: number): number {
    if (typeof ior !== "number" || !Number.isFinite(ior)) return 1;
    return Math.min(
        MAX_CHROMATIC_IOR_SPREAD,
        Math.max(MIN_CHROMATIC_IOR_SPREAD, (ior - 1) / REFERENCE_DISPERSION_IOR_DELTA),
    );
}

function compressChromaticSpread(rawSpread: number): number {
    if (!Number.isFinite(rawSpread) || rawSpread <= 0) return 0;
    return rawSpread / (1 + rawSpread / MAX_CHROMATIC_SPREAD);
}

function computeRawChromaticSpread(
    value?: boolean | number,
    abbeNumber?: number,
    ior?: number,
): number {
    if (value === false) return 0;
    const normalizedAbbe = resolveAbbeNumber(abbeNumber);
    let normalizedIntensity = 0;
    if (typeof value === "number") {
        if (!Number.isFinite(value) || value <= 0) return 0;
        normalizedIntensity = Math.min(1, value);
    } else if (value === true || normalizedAbbe !== undefined) {
        normalizedIntensity = DEFAULT_CHROMATIC_ABERRATION;
    } else {
        return 0;
    }
    const abbeGain = normalizedAbbe !== undefined ? DEFAULT_ABBE_NUMBER / normalizedAbbe : 1;
    const iorSpread = resolveChromaticMaterialSpread(ior);
    return normalizedIntensity * CHROMATIC_BASE_SPREAD * abbeGain * iorSpread;
}

export function resolveChromaticAberration(
    value?: boolean | number,
    abbeNumber?: number,
): number {
    return compressChromaticSpread(computeRawChromaticSpread(value, abbeNumber));
}

export function resolveEffectiveChromaticAberration(
    value?: boolean | number,
    abbeNumber?: number,
    ior?: number,
): number {
    return compressChromaticSpread(computeRawChromaticSpread(value, abbeNumber, ior));
}

export function resolveChromaticChannelScales(
    baseScale: number,
    effectiveChroma: number,
): ChromaticChannelScales {
    const safeScale = Number.isFinite(baseScale) ? Math.max(0, baseScale) : 0;
    const safeChroma = Number.isFinite(effectiveChroma) ? Math.max(0, effectiveChroma) : 0;
    const redOffset = Math.min(1, safeChroma * CHROMATIC_RED_SHIFT_RATIO);
    const blueOffset = safeChroma * CHROMATIC_BLUE_SHIFT_RATIO;
    return {
        redScale: safeScale * (1 - redOffset),
        blueScale: safeScale * (1 + blueOffset),
        blueMultiplier: 1 + blueOffset,
    };
}

export function resolveGlassConfig(options: LiquidGlassOptions = {}): GlassConfig {
    return resolveGlassConfigFromEffective(resolvePresetOptions(options));
}

export function resolveGlassConfigFromEffective(effectiveOptions: LiquidGlassOptions = {}): GlassConfig {
    const surface = effectiveOptions.surface ?? DEFAULT_GLASS_CONFIG.surface;
    const thickness =
        Number.isFinite(effectiveOptions.thickness)
            ? Math.max(0, effectiveOptions.thickness!)
            : DEFAULT_GLASS_CONFIG.thickness;
    const bezel =
        Number.isFinite(effectiveOptions.bezel)
            ? Math.max(0, effectiveOptions.bezel!)
            : DEFAULT_GLASS_CONFIG.bezel;
    const adaptiveRefraction = effectiveOptions.adaptiveRefraction === true;
    const refractionDirection = resolveRefractionDirection(effectiveOptions.refractionDirection);
    const refractionEdgeFade = resolveRefractionEdgeFade(effectiveOptions.refractionEdgeFade);
    const maxRefractionPx = Number.isFinite(effectiveOptions.maxRefractionPx)
        ? Math.max(0, effectiveOptions.maxRefractionPx!)
        : undefined;
    const scaleRatio =
        Number.isFinite(effectiveOptions.scaleRatio)
            ? Math.max(0, effectiveOptions.scaleRatio!)
            : DEFAULT_GLASS_CONFIG.scaleRatio;
    const maxScaleMultiplier =
        Number.isFinite(effectiveOptions.maxScaleMultiplier)
            ? Math.max(0, effectiveOptions.maxScaleMultiplier!)
            : DEFAULT_GLASS_CONFIG.maxScaleMultiplier;
    const blur =
        Number.isFinite(effectiveOptions.blur)
            ? Math.max(0, effectiveOptions.blur!)
            : DEFAULT_GLASS_CONFIG.blur;
    const sharpness = resolveOptionalSharpness(effectiveOptions.sharpness);
    const effectiveSharpness = resolveGlassSharpness(sharpness, blur);
    const saturation = resolveGlassSaturation(effectiveOptions.saturation);
    const ior =
        Number.isFinite(effectiveOptions.ior)
            ? Math.max(1, effectiveOptions.ior!)
            : DEFAULT_GLASS_CONFIG.ior;
    const radius =
        Number.isFinite(effectiveOptions.radius)
            ? Math.max(0, effectiveOptions.radius!)
            : DEFAULT_GLASS_CONFIG.radius;
    const cornerStyle = resolveCornerStyle(
        effectiveOptions.cornerStyle ?? DEFAULT_GLASS_CONFIG.cornerStyle,
    );
    const pill = effectiveOptions.pill ?? DEFAULT_GLASS_CONFIG.pill;
    const hollow = effectiveOptions.hollow ?? DEFAULT_GLASS_CONFIG.hollow;
    const alwaysOn = effectiveOptions.alwaysOn ?? DEFAULT_GLASS_CONFIG.alwaysOn;
    const coreFilter = effectiveOptions.coreFilter ?? DEFAULT_GLASS_CONFIG.coreFilter;
    const abbeNumber = resolveAbbeNumber(effectiveOptions.abbeNumber);
    const chromaticAberration = normalizeChromaticAberrationOption(
        effectiveOptions.chromaticAberration,
        abbeNumber,
    );
    const chromaAmount = resolveEffectiveChromaticAberration(chromaticAberration, abbeNumber, ior);

    const preset = effectiveOptions.preset && GLASS_PRESETS[effectiveOptions.preset];
    const variant = surface === "convex_squircle" && cornerStyle === "circular" &&
        refractionDirection === "all" && !hollow
        ? preset === presets.clear ? "clear"
            : preset === presets.regular ? "regular" : undefined
        : undefined;
    const idParts = [
        "lg",
        surface,
        thickness,
        bezel,
        adaptiveRefraction,
        refractionDirection,
        refractionEdgeFade,
        maxRefractionPx,
        scaleRatio,
        blur,
        ior.toFixed(2),
        pill ? 1 : 0,
        chromaAmount > 0 ? `ca${chromaAmount.toFixed(3)}` : "ca0",
    ];
    if (variant) idParts.push(variant);
    if (saturation !== undefined) idParts.push(`sat${saturation}`);
    if (effectiveSharpness > 0) idParts.push(`sh${effectiveSharpness.toFixed(2)}`);
    if (cornerStyle === "squircle") {
        idParts.push("sq");
    }
    const id = idParts.join("_");

    return {
        ...DEFAULT_GLASS_CONFIG,
        ...(variant ? {
            variant,
            dark: effectiveOptions.theme === "dark",
            highlight: Number.isFinite(effectiveOptions.highlight) ? Math.max(0, Math.min(1, effectiveOptions.highlight!)) : undefined,
        } : {}),
        id,
        surface,
        thickness,
        bezel,
        adaptiveRefraction,
        refractionDirection,
        refractionEdgeFade,
        maxRefractionPx,
        scaleRatio,
        maxScaleMultiplier,
        blur,
        ...(sharpness !== undefined ? { sharpness } : {}),
        saturation,
        ior,
        radius,
        cornerStyle,
        pill,
        hollow,
        alwaysOn,
        coreFilter,
        chromaticAberration,
        ...(abbeNumber !== undefined ? { abbeNumber } : {}),
    };
}
