import { parseCssCornerRadiusPx, resolveSharpnessPixelRatio } from "./config.js";
import { automaticRoundedPixelRatio, readDevicePixelRatio, resizeCanvas, SMALL_SCENE_DIMENSION, useSmallMemoryBudget } from "./renderBudget.js";
import { parseCssColorToRgbaReadonly } from "./cssColor.js";
import { observeSharedElementResize } from "./resize.js";
import { curvedRepeatPattern } from "./sceneGradient.js";
import { getSceneThemeEpoch, subscribeSceneCaptureSignals } from "./sceneCaptureSignals.js";
import {
    prepareSceneTextLayouts,
    resolveWrappedTextLines,
    reconcileClippedTextLines,
    type SceneTextLayouts,
} from "./sceneTextLayout.js";
import type { SceneCaptureController } from "./types.js";

const MODERN_COLOR_PREFIX_PATTERN = /^(?:oklch|oklab|lch|lab|hwb|color-mix|color)\(/i;
const CSS_BLUR_FILTER_PATTERN = /blur\(\s*([\d.]+)px\s*\)/i;
const CSS_DEG_PATTERN = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)deg$/;
const CSS_RAD_PATTERN = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)rad$/;
const CSS_GRAD_PATTERN = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)grad$/;
const CSS_TURN_PATTERN = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)turn$/;
const CSS_COLOR_FUNC_NAME_PATTERN = /^(?:color-mix|rgba?|hsla?|hwb|oklch|oklab|lch|lab|color)$/i;
const SIMPLE_COLOR_STOP_PATTERN = /^(#[0-9a-fA-F]{3,8}|[a-zA-Z]{3,20})(.*)$/;
const STOP_POSITION_TOKENS_PATTERN = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?(?:%|px|deg|rad|grad|turn)/gi;
const GRADIENT_COLOR_SPACE_SUFFIX_PATTERN = /\s+in\s+.*$/i;
const GRADIENT_ONLY_COLOR_SPACE_PATTERN = /^\s*in\s+\S+/i;
const CSS_URL_PATTERN = /url\(\s*(?:"([^"]+)"|'([^']+)'|([^)\s]+))\s*\)/i;
const BOX_SHADOW_LENGTH_PATTERN = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:px)?$/i;
const RGB_FALLBACK_PATTERN = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i;
const CAPITALIZE_WORD_PATTERN = /\b\w/g;

class TwoGenCache<K, V> {
    private current = new Map<K, V>();
    private previous = new Map<K, V>();
    private readonly generationLimit: number;

    constructor(maxEntries: number) {
        this.generationLimit = Math.max(1, Math.ceil(maxEntries * 0.5));
    }

    get(key: K): V | undefined {
        const hit = this.current.get(key);
        if (hit !== undefined) return hit;
        const previousHit = this.previous.get(key);
        if (previousHit !== undefined) {
            this.set(key, previousHit);
            return previousHit;
        }
        return undefined;
    }

    set(key: K, value: V): void {
        if (this.current.size >= this.generationLimit) {
            this.previous = this.current;
            this.current = new Map();
        }
        this.current.set(key, value);
    }
}

type CornerRadii = number | readonly [number, number, number, number];

const modernColorCanvasCache = new TwoGenCache<string, string>(256);

function toCanvasCssColor(rawColor: string): string {
    const len = rawColor.length;
    if (len === 0) return rawColor;
    const ch0 = rawColor.charCodeAt(0);
    if ((ch0 === 114 || ch0 === 35) && rawColor.charCodeAt(len - 1) > 32) {
        return rawColor;
    }
    const trimmed = rawColor.trim();
    if (!MODERN_COLOR_PREFIX_PATTERN.test(trimmed)) {
        return trimmed;
    }
    const cached = modernColorCanvasCache.get(trimmed);
    if (cached !== undefined) return cached;
    const parsed = parseCssColorToRgbaReadonly(trimmed);
    if (!parsed) return trimmed;
    const red = Math.round(parsed[0] * 255);
    const green = Math.round(parsed[1] * 255);
    const blue = Math.round(parsed[2] * 255);
    const formatted = parsed[3] >= 0.999
        ? `rgb(${red}, ${green}, ${blue})`
        : `rgba(${red}, ${green}, ${blue}, ${Number(parsed[3].toFixed(4))})`;
    modernColorCanvasCache.set(trimmed, formatted);
    return formatted;
}

interface GradientStopSpec {
    color: string;
    posPx: number | null;
    posFrac: number | null;
}

function applyLetterSpacing(ctx: CanvasRenderingContext2D, letterSpacing: string): void {
    const target = ctx as CanvasRenderingContext2D & { letterSpacing?: string };
    if (!("letterSpacing" in target)) return;
    target.letterSpacing = letterSpacing === "normal" ? "0px" : letterSpacing;
}

const MAX_BLUR_CACHE = 200;
const blurCache = new TwoGenCache<string, number>(MAX_BLUR_CACHE);
function parseCssBlurPx(filterStr: string): number {
    if (!filterStr || filterStr === "none") return 0;
    const cached = blurCache.get(filterStr);
    if (cached !== undefined) return cached;
    const match = CSS_BLUR_FILTER_PATTERN.exec(filterStr);
    let value = 0;
    if (match) {
        const parsed = Number.parseFloat(match[1]!);
        value = Number.isFinite(parsed) && parsed > 0 ? Math.min(80, parsed) : 0;
    }
    blurCache.set(filterStr, value);
    return value;
}

function splitTopLevelArgs(inner: string): string[] {
    const parts: string[] = [];
    let depth = 0;
    let quote = "";
    let start = 0;
    for (let index = 0; index < inner.length; index++) {
        const ch = inner[index];
        if (ch === "\\") {
            index++;
        } else if (quote) {
            if (ch === quote) quote = "";
        } else if (ch === '"' || ch === "'") {
            quote = ch;
        } else if (ch === "(") depth++;
        else if (ch === ")" && depth > 0) depth--;
        else if (ch === "," && depth === 0) {
            parts.push(inner.slice(start, index).trim());
            start = index + 1;
        }
    }
    const tail = inner.slice(start).trim();
    if (tail) parts.push(tail);
    return parts;
}

function extractFunctionInner(source: string, fnName: string): { isRepeating: boolean; inner: string } | null {
    const repeatingName = `repeating-${fnName}(`;
    const normalName = `${fnName}(`;
    let start = source.indexOf(repeatingName);
    let isRepeating = true;
    let openOffset = repeatingName.length;
    if (start < 0) {
        start = source.indexOf(normalName);
        isRepeating = false;
        openOffset = normalName.length;
    }
    if (start < 0) return null;
    let depth = 1;
    let index = start + openOffset;
    while (index < source.length && depth > 0) {
        if (source[index] === "(") depth++;
        else if (source[index] === ")") depth--;
        index++;
    }
    if (depth !== 0) return null;
    const inner = source.slice(start + openOffset, index - 1);
    if (inner.trimEnd().endsWith(",")) return null;
    return { isRepeating, inner };
}

interface ParsedGradientDirection {
    readonly dx: number;
    readonly dy: number;
    readonly cornerSignX: -1 | 0 | 1;
    readonly cornerSignY: -1 | 0 | 1;
}

function parseCssGradientAngle(token: string): ParsedGradientDirection | null {
    const normalized = token.trim().toLowerCase();
    const degMatch = CSS_DEG_PATTERN.exec(normalized);
    if (degMatch) {
        const rad = (Number.parseFloat(degMatch[1]!) * Math.PI) / 180;
        return { dx: Math.sin(rad), dy: -Math.cos(rad), cornerSignX: 0, cornerSignY: 0 };
    }
    const radMatch = CSS_RAD_PATTERN.exec(normalized);
    if (radMatch) {
        const rad = Number.parseFloat(radMatch[1]!);
        return { dx: Math.sin(rad), dy: -Math.cos(rad), cornerSignX: 0, cornerSignY: 0 };
    }
    const gradMatch = CSS_GRAD_PATTERN.exec(normalized);
    if (gradMatch) {
        const rad = (Number.parseFloat(gradMatch[1]!) * Math.PI) / 200;
        return { dx: Math.sin(rad), dy: -Math.cos(rad), cornerSignX: 0, cornerSignY: 0 };
    }
    const turnMatch = CSS_TURN_PATTERN.exec(normalized);
    if (turnMatch) {
        const rad = Number.parseFloat(turnMatch[1]!) * Math.PI * 2;
        return { dx: Math.sin(rad), dy: -Math.cos(rad), cornerSignX: 0, cornerSignY: 0 };
    }
    if (!normalized.startsWith("to ")) return null;
    const keywords = normalized.slice(3).trim().split(/\s+/);
    if (keywords.length === 0 || keywords.length > 2) return null;
    let signX: -1 | 0 | 1 = 0;
    let signY: -1 | 0 | 1 = 0;
    for (let index = 0; index < keywords.length; index++) {
        const keyword = keywords[index]!;
        if (keyword === "left" && signX === 0) signX = -1;
        else if (keyword === "right" && signX === 0) signX = 1;
        else if (keyword === "top" && signY === 0) signY = -1;
        else if (keyword === "bottom" && signY === 0) signY = 1;
        else return null;
    }
    const mag = Math.hypot(signX, signY);
    if (mag === 0) return null;
    return {
        dx: signX / mag,
        dy: signY / mag,
        cornerSignX: signX !== 0 && signY !== 0 ? signX : 0,
        cornerSignY: signX !== 0 && signY !== 0 ? signY : 0,
    };
}

function parseCssAngleRadians(token: string): number | null {
    const normalized = token.trim().toLowerCase();
    const degMatch = CSS_DEG_PATTERN.exec(normalized);
    if (degMatch) return (Number.parseFloat(degMatch[1]!) * Math.PI) / 180;
    const radMatch = CSS_RAD_PATTERN.exec(normalized);
    if (radMatch) return Number.parseFloat(radMatch[1]!);
    const gradMatch = CSS_GRAD_PATTERN.exec(normalized);
    if (gradMatch) return (Number.parseFloat(gradMatch[1]!) * Math.PI) / 200;
    const turnMatch = CSS_TURN_PATTERN.exec(normalized);
    if (turnMatch) return Number.parseFloat(turnMatch[1]!) * Math.PI * 2;
    return null;
}

const MAX_SPLIT_BG_LAYERS_CACHE = 128;
const splitBgLayersCache = new TwoGenCache<string, readonly string[]>(MAX_SPLIT_BG_LAYERS_CACHE);

function getCachedBackgroundLayers(backgroundImage: string): readonly string[] {
    const cached = splitBgLayersCache.get(backgroundImage);
    if (cached !== undefined) return cached;
    const layers = splitTopLevelArgs(backgroundImage);
    splitBgLayersCache.set(backgroundImage, layers);
    return layers;
}

interface ParsedStopToken {
    readonly color: string;
    readonly kind: "none" | "px" | "frac";
    readonly value: number;
}

const MAX_PARSED_STOPS_CACHE = 128;
const parsedGradientStopsCache = new TwoGenCache<string, readonly ParsedStopToken[]>(MAX_PARSED_STOPS_CACHE);

function extractGradientStopColorAndRest(part: string): { colorToken: string; rest: string } | null {
    const trimmed = part.trim();
    if (!trimmed) return null;
    const parenIndex = trimmed.indexOf("(");
    if (
        parenIndex > 0 &&
        CSS_COLOR_FUNC_NAME_PATTERN.test(trimmed.slice(0, parenIndex))
    ) {
        let depth = 0;
        for (let index = parenIndex; index < trimmed.length; index++) {
            const char = trimmed[index];
            if (char === "(") {
                depth++;
            } else if (char === ")") {
                depth--;
                if (depth === 0) {
                    return {
                        colorToken: trimmed.slice(0, index + 1),
                        rest: trimmed.slice(index + 1).trim(),
                    };
                }
            }
        }
        return null;
    }
    const simpleMatch = SIMPLE_COLOR_STOP_PATTERN.exec(trimmed);
    if (!simpleMatch) return null;
    return {
        colorToken: simpleMatch[1]!,
        rest: simpleMatch[2]!.trim(),
    };
}

const STOP_POSITION_PATTERN = new RegExp("^" + STOP_POSITION_TOKENS_PATTERN.source + "$", "i");
const UNITLESS_ZERO_PATTERN = /^[+-]?(?:0+(?:\.0+)?|\.0+)(?:e[+-]?\d+)?$/i;

function getCachedStopTokens(cacheKey: string, args: readonly string[], angleStops: boolean): readonly ParsedStopToken[] {
    const cached = parsedGradientStopsCache.get(cacheKey);
    if (cached !== undefined) return cached;
    const tokens: ParsedStopToken[] = [];
    for (let idx = 0; idx < args.length; idx++) {
        const part = args[idx]!;
        const parsedStop = extractGradientStopColorAndRest(part);
        if (!parsedStop) {
            // A standalone transition hint is not a color stop.
            if (idx > 0 && idx < args.length - 1 && STOP_POSITION_PATTERN.test(part)) continue;
            return [];
        }
        const color = toCanvasCssColor(parsedStop.colorToken);
        const rest = parsedStop.rest;
        if (!rest) {
            tokens.push({ color, kind: "none", value: 0 });
            continue;
        }
        const positions = rest.split(/\s+/, 3);
        if (positions.length > 2) return [];
        for (const position of positions) {
            if (UNITLESS_ZERO_PATTERN.test(position)) {
                tokens.push({ color, kind: "frac", value: 0 });
                continue;
            }
            if (!STOP_POSITION_PATTERN.test(position) || /\.(?:%|[a-z])/i.test(position)) return [];
            const value = Number.parseFloat(position);
            if (!Number.isFinite(value)) return [];
            if (position.endsWith("%")) {
                tokens.push({ color, kind: "frac", value: value / 100 });
            } else if (angleStops) {
                const angle = parseCssAngleRadians(position);
                if (angle === null || !Number.isFinite(angle)) return [];
                tokens.push({ color, kind: "frac", value: angle / (Math.PI * 2) });
            } else if (position.toLowerCase().endsWith("px")) {
                tokens.push({ color, kind: "px", value });
            } else {
                return [];
            }
        }
    }
    parsedGradientStopsCache.set(cacheKey, tokens);
    return tokens;
}

function resolveGradientStopSeries(
    count: number,
    readExplicit: (index: number) => number | null,
    fallbackEnd: number,
): number[] {
    const resolved = new Array<number>(count);
    if (count === 0) return resolved;

    const firstExplicit = readExplicit(0);
    // CSS fixes up explicit positions and distributes gaps on the unbounded line.
    let maxExplicit = firstExplicit !== null && Number.isFinite(firstExplicit) ? firstExplicit : 0;
    resolved[0] = maxExplicit;
    let anchorIndex = 0;

    for (let index = 1; index < count; index++) {
        const raw = readExplicit(index);
        let value: number | null = null;
        if (raw !== null && Number.isFinite(raw)) {
            maxExplicit = Math.max(maxExplicit, raw);
            value = maxExplicit;
        } else if (index === count - 1) {
            value = Math.max(maxExplicit, fallbackEnd);
        }
        if (value === null) continue;

        resolved[index] = value;
        const gapCount = index - anchorIndex;
        if (gapCount > 1) {
            const startVal = resolved[anchorIndex]!;
            const stepDelta = (value - startVal) / gapCount;
            for (let step = 1; step < gapCount; step++) {
                resolved[anchorIndex + step] = startVal + stepDelta * step;
            }
        }
        anchorIndex = index;
    }
    return resolved;
}

function interpolateCssColorAt(colorA: string, colorB: string, t: number): string {
    const rgbaA = parseCssColorToRgbaReadonly(colorA);
    const rgbaB = parseCssColorToRgbaReadonly(colorB);
    if (!rgbaA || !rgbaB) return t < 0.5 ? colorA : colorB;
    const weightA = (1 - t) * rgbaA[3];
    const weightB = t * rgbaB[3];
    return formatGradientColor(
        rgbaA[0] * weightA + rgbaB[0] * weightB,
        rgbaA[1] * weightA + rgbaB[1] * weightB,
        rgbaA[2] * weightA + rgbaB[2] * weightB,
        weightA + weightB,
    );
}

function formatGradientColor(red: number, green: number, blue: number, alpha: number): string {
    if (alpha === 0) return "transparent";
    const r = Math.round((red / alpha) * 255);
    const g = Math.round((green / alpha) * 255);
    const b = Math.round((blue / alpha) * 255);
    return alpha >= 1
        ? `rgb(${r}, ${g}, ${b})`
        : `rgba(${r}, ${g}, ${b}, ${Number(alpha.toFixed(4))})`;
}

function averageCollapsedStops(stops: readonly GradientStopSpec[]): string | null {
    // A zero-length repeat averages equally spaced segments, counting each endpoint once.
    let red = 0;
    let green = 0;
    let blue = 0;
    let alpha = 0;
    const last = stops.length - 1;
    for (let i = 0; i <= last; i++) {
        const rgba = parseCssColorToRgbaReadonly(stops[i]!.color);
        if (!rgba) return null;
        const weight = rgba[3] * (i === 0 || i === last ? 1 : 2);
        red += rgba[0] * weight;
        green += rgba[1] * weight;
        blue += rgba[2] * weight;
        alpha += weight;
    }
    const total = 2 * last;
    return formatGradientColor(red / total, green / total, blue / total, alpha / total);
}

function addClippedGradientStops(
    gradient: CanvasGradient,
    stops: readonly { color: string }[],
    positions: readonly number[],
    lineLen = 1,
    shift = 0,
): void {
    const last = stops.length - 1;
    if (positions[last]! + shift < 0) {
        gradient.addColorStop(0, stops[last]!.color);
        return;
    }
    if (positions[0]! + shift > lineLen) {
        gradient.addColorStop(1, stops[0]!.color);
        return;
    }
    let prev = positions[0]! + shift;
    for (let i = 0; i <= last; i++) {
        const pos = positions[i]! + shift;
        const color = stops[i]!.color;
        if (prev < 0 && pos > 0) {
            gradient.addColorStop(0, interpolateCssColorAt(stops[i - 1]!.color, color, -prev / (pos - prev)));
        }
        if (pos > lineLen) {
            if (prev < lineLen) {
                const t = (lineLen - prev) / (pos - prev);
                gradient.addColorStop(1, interpolateCssColorAt(stops[i - 1]!.color, color, t));
            }
            break;
        }
        if (pos >= 0) gradient.addColorStop(pos / lineLen, color);
        prev = pos;
    }
}

const MAX_GRADIENT_CYCLES = 96;

function addResolvedGradientStops(
    gradient: CanvasGradient,
    stops: readonly GradientStopSpec[],
    lineLen: number,
    isRepeating: boolean,
    extent = lineLen,
): boolean {
    if (!isRepeating) {
        const fractions = resolveGradientStopSeries(stops.length, (idx) => stops[idx]!.posFrac, 1);
        addClippedGradientStops(gradient, stops, fractions, extent / lineLen);
        return true;
    }

    const positions = resolveGradientStopSeries(stops.length, (idx) => stops[idx]!.posPx, lineLen);
    const first = positions[0]!;
    const period = positions[positions.length - 1]! - first;
    if (period === 0) {
        const color = averageCollapsedStops(stops);
        if (color === null) return false;
        gradient.addColorStop(0, color);
        return true;
    }
    if (!Number.isFinite(period)) return false;
    // Use a local cycle counter so even very distant origins make progress.
    const remainder = first % period;
    const origin = remainder > 0 ? remainder - period : remainder;
    for (let i = 0; i < positions.length; i++) positions[i] -= first;
    for (let cycle = 0; cycle < MAX_GRADIENT_CYCLES; cycle++) {
        const shift = origin + cycle * period;
        if (shift >= extent) break;
        addClippedGradientStops(gradient, stops, positions, extent, shift);
    }
    return true;
}

function parseStyleCornerRadiusPx(
    rawRadius: string | undefined,
    widthPx: number,
    heightPx: number,
): number {
    if (!rawRadius || rawRadius === "0px" || rawRadius === "0") return 0;
    const parsed = parseCssCornerRadiusPx(rawRadius, widthPx, heightPx);
    if (parsed === null || !Number.isFinite(parsed) || parsed <= 0) return 0;
    return Math.min(Math.min(widthPx, heightPx) * 0.5, parsed);
}

function parseElementCornerRadii(
    style: CSSStyleDeclaration,
    widthPx: number,
    heightPx: number,
): CornerRadii {
    const tlRaw = style.borderTopLeftRadius;
    const trRaw = style.borderTopRightRadius;
    const brRaw = style.borderBottomRightRadius;
    const blRaw = style.borderBottomLeftRadius;
    if (!tlRaw && !trRaw && !brRaw && !blRaw) return 0;
    const tl = parseStyleCornerRadiusPx(tlRaw, widthPx, heightPx);
    if (!trRaw && !brRaw && !blRaw) {
        return tl;
    }
    if (trRaw === tlRaw && brRaw === tlRaw && blRaw === tlRaw) {
        return tl;
    }
    const tr = parseStyleCornerRadiusPx(trRaw, widthPx, heightPx);
    const br = parseStyleCornerRadiusPx(brRaw, widthPx, heightPx);
    const bl = parseStyleCornerRadiusPx(blRaw, widthPx, heightPx);
    if (tl === tr && tl === br && tl === bl) {
        return tl;
    }
    const topSum = tl + tr;
    const bottomSum = bl + br;
    const leftSum = tl + bl;
    const rightSum = tr + br;
    const scale = Math.min(
        1,
        topSum > 0 ? widthPx / topSum : 1,
        bottomSum > 0 ? widthPx / bottomSum : 1,
        leftSum > 0 ? heightPx / leftSum : 1,
        rightSum > 0 ? heightPx / rightSum : 1,
    );
    return [tl * scale, tr * scale, br * scale, bl * scale];
}

function offsetCornerRadii(radii: CornerRadii, deltaPx: number): CornerRadii {
    if (typeof radii === "number") {
        return Math.max(0, radii + deltaPx);
    }
    return [
        Math.max(0, radii[0] + deltaPx),
        Math.max(0, radii[1] + deltaPx),
        Math.max(0, radii[2] + deltaPx),
        Math.max(0, radii[3] + deltaPx),
    ];
}

interface CompiledLinearGradient {
    readonly isRepeating: boolean;
    readonly dx: number;
    readonly dy: number;
    readonly cornerSignX: -1 | 0 | 1;
    readonly cornerSignY: -1 | 0 | 1;
    readonly tokens: readonly ParsedStopToken[];
    readonly preResolvedFractions: readonly number[] | null;
}

function resolveLinearGradientDirection(
    compiled: CompiledLinearGradient,
    width: number,
    height: number,
): { dx: number; dy: number } {
    if (compiled.cornerSignX !== 0 && compiled.cornerSignY !== 0) {
        const diag = Math.hypot(width, height);
        if (diag > 0) {
            return {
                dx: (compiled.cornerSignX * height) / diag,
                dy: (compiled.cornerSignY * width) / diag,
            };
        }
    }
    return { dx: compiled.dx, dy: compiled.dy };
}

type CompiledGradientAxisPos =
    | { readonly kind: "frac"; readonly value: number }
    | { readonly kind: "px"; readonly value: number }
    | { readonly kind: "token"; readonly token: string };

function compileGradientAxisPosition(token: string | null): CompiledGradientAxisPos | null {
    if (!token) return null;
    const lower = token.trim().toLowerCase();
    if (!lower) return null;
    if (lower === "left" || lower === "top") return { kind: "frac", value: 0 };
    if (lower === "right" || lower === "bottom") return { kind: "frac", value: 1 };
    if (lower === "center") return { kind: "frac", value: 0.5 };
    if (lower.endsWith("%")) {
        const pct = Number.parseFloat(lower);
        return { kind: "frac", value: Number.isFinite(pct) ? pct / 100 : 0.5 };
    }
    if (lower.endsWith("px")) {
        const px = Number.parseFloat(lower);
        if (Number.isFinite(px)) return { kind: "px", value: px };
    }
    return { kind: "token", token };
}

function resolveCompiledGradientAxisCenter(
    compiledPos: CompiledGradientAxisPos | null,
    origin: number,
    size: number,
): number {
    if (!compiledPos) return origin + size * 0.5;
    if (compiledPos.kind === "frac") return origin + size * compiledPos.value;
    if (compiledPos.kind === "px") return origin + compiledPos.value;
    return origin + resolveObjectPositionOffsetPx(compiledPos.token, size, 0);
}

interface CompiledRadialGradient {
    readonly circle: boolean;
    readonly radiusX: CompiledGradientAxisPos | null;
    readonly radiusY: CompiledGradientAxisPos | null;
    readonly isRepeating: boolean;
    readonly atX: CompiledGradientAxisPos | null;
    readonly atY: CompiledGradientAxisPos | null;
    readonly sizeKeyword: "closest-side" | "farthest-side" | "closest-corner" | "farthest-corner";
    readonly tokens: readonly ParsedStopToken[];
    readonly preResolvedFractions: readonly number[] | null;
}

interface CompiledConicGradient {
    readonly isRepeating: boolean;
    readonly startAngleRad: number;
    readonly atX: CompiledGradientAxisPos | null;
    readonly atY: CompiledGradientAxisPos | null;
    readonly tokens: readonly ParsedStopToken[];
    readonly preResolvedFractions: readonly number[] | null;
}

const MAX_COMPILED_GRADIENTS = 128;
const compiledLinearGradientCache = new TwoGenCache<string, CompiledLinearGradient | null>(MAX_COMPILED_GRADIENTS);
const compiledRadialGradientCache = new TwoGenCache<string, CompiledRadialGradient | null>(MAX_COMPILED_GRADIENTS);
const compiledConicGradientCache = new TwoGenCache<string, CompiledConicGradient | null>(MAX_COMPILED_GRADIENTS);

function preResolveUnitFractions(
    tokens: readonly ParsedStopToken[],
    isRepeating: boolean,
): readonly number[] | null {
    if (isRepeating) return null;
    for (let idx = 0; idx < tokens.length; idx++) {
        if (tokens[idx]!.kind === "px") return null;
    }
    return resolveGradientStopSeries(
        tokens.length,
        (idx) => {
            const tok = tokens[idx]!;
            return tok.kind === "frac" ? tok.value : null;
        },
        1,
    );
}

function buildGradientStopSpecs(
    tokens: readonly ParsedStopToken[],
    lineLen: number,
): GradientStopSpec[] {
    const stops = new Array<GradientStopSpec>(tokens.length);
    for (let idx = 0; idx < tokens.length; idx++) {
        const tok = tokens[idx]!;
        if (tok.kind === "px") {
            stops[idx] = {
                color: tok.color,
                posPx: tok.value,
                posFrac: lineLen > 0 ? tok.value / lineLen : 0,
            };
        } else if (tok.kind === "frac") {
            stops[idx] = {
                color: tok.color,
                posPx: tok.value * lineLen,
                posFrac: tok.value,
            };
        } else {
            stops[idx] = { color: tok.color, posPx: null, posFrac: null };
        }
    }
    return stops;
}

function applyCompiledGradientStops(
    gradient: CanvasGradient,
    tokens: readonly ParsedStopToken[],
    preResolvedFractions: readonly number[] | null,
    lineLen: number,
    isRepeating: boolean,
    extent = lineLen,
): boolean {
    try {
        if (preResolvedFractions) {
            addClippedGradientStops(gradient, tokens, preResolvedFractions, extent / lineLen);
            return true;
        }
        const stops = buildGradientStopSpecs(tokens, lineLen);
        return addResolvedGradientStops(gradient, stops, lineLen, isRepeating, extent);
    } catch {
        // Canvas rejects colors it cannot parse. Leave this layer unpainted.
        return false;
    }
}

function getCompiledLinearGradient(backgroundImage: string): CompiledLinearGradient | null {
    const cached = compiledLinearGradientCache.get(backgroundImage);
    if (cached !== undefined) return cached;
    let compiled: CompiledLinearGradient | null = null;
    const parsed = extractFunctionInner(backgroundImage, "linear-gradient");
    if (parsed) {
        const args = splitTopLevelArgs(parsed.inner);
        if (args.length >= 2) {
            const firstArg = args[0]!;
            const isColorSpaceOnly = GRADIENT_ONLY_COLOR_SPACE_PATTERN.test(firstArg);
            const strippedFirstArg = firstArg.replace(GRADIENT_COLOR_SPACE_SUFFIX_PATTERN, "").trim();
            const angleVec = isColorSpaceOnly ? null : parseCssGradientAngle(strippedFirstArg);
            const dx = angleVec ? angleVec.dx : 0;
            const dy = angleVec ? angleVec.dy : 1;
            const cornerSignX = angleVec ? angleVec.cornerSignX : 0;
            const cornerSignY = angleVec ? angleVec.cornerSignY : 0;
            const stopArgs = isColorSpaceOnly || angleVec ? args.slice(1) : args;
            const tokens = getCachedStopTokens(`l:${stopArgs.join("|")}`, stopArgs, false);
            if (tokens.length >= 2) {
                compiled = {
                    isRepeating: parsed.isRepeating,
                    dx,
                    dy,
                    cornerSignX,
                    cornerSignY,
                    tokens,
                    preResolvedFractions: preResolveUnitFractions(tokens, parsed.isRepeating),
                };
            }
        }
    }
    compiledLinearGradientCache.set(backgroundImage, compiled);
    return compiled;
}

function getCompiledRadialGradient(backgroundImage: string): CompiledRadialGradient | null {
    const cached = compiledRadialGradientCache.get(backgroundImage);
    if (cached !== undefined) return cached;
    let compiled: CompiledRadialGradient | null = null;
    const parsed = extractFunctionInner(backgroundImage, "radial-gradient");
    if (parsed) {
        const args = splitTopLevelArgs(parsed.inner);
        if (args.length >= 2) {
            const firstArg = args[0]!;
            const isColorSpaceOnly = GRADIENT_ONLY_COLOR_SPACE_PATTERN.test(firstArg);
            const strippedFirstArg = firstArg.replace(GRADIENT_COLOR_SPACE_SUFFIX_PATTERN, "").trim();
            // Both engines serialize an explicit circle radius without "circle".
            const shape = strippedFirstArg.split(/\bat\b/i, 1)[0]!.trim();
            const sizes = shape.replace(/\b(?:circle|ellipse)\b/i, "").trim().split(/\s+/);
            const explicit = sizes.length <= 2 && sizes.every(size =>
                /^(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?(?:%|px)$/i.test(size) && Number.isFinite(parseFloat(size)));
            const firstIsShape =
                isColorSpaceOnly || explicit || /\b(circle|ellipse|at|closest|farthest)\b/i.test(strippedFirstArg);
            const stopArgs = firstIsShape ? args.slice(1) : args;
            let atXToken: string | null = null;
            let atYToken: string | null = null;
            let sizeKeyword: CompiledRadialGradient["sizeKeyword"] = "farthest-corner";
            if (firstIsShape && !isColorSpaceOnly) {
                const shapeSpec = strippedFirstArg;
                const atMatch = shapeSpec.match(
                    /\bat\s+([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?(?:%|px)|left|right|center)(?:\s+([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?(?:%|px)|top|bottom|center))?/i,
                );
                if (atMatch) {
                    atXToken = atMatch[1]!;
                    atYToken = atMatch[2] ?? "center";
                }
                const sizeMatch = shapeSpec.match(
                    /\b(closest-side|farthest-side|closest-corner|farthest-corner)\b/i,
                );
                if (sizeMatch) {
                    sizeKeyword = sizeMatch[1]!.toLowerCase() as CompiledRadialGradient["sizeKeyword"];
                }
            }
            const tokens = getCachedStopTokens(`l:${stopArgs.join("|")}`, stopArgs, false);
            if (tokens.length >= 2) {
                compiled = {
                    isRepeating: parsed.isRepeating,
                    atX: compileGradientAxisPosition(atXToken),
                    atY: compileGradientAxisPosition(atYToken),
                    sizeKeyword,
                    circle: explicit ? sizes.length === 1 : /\bcircle\b/i.test(shape),
                    radiusX: explicit ? compileGradientAxisPosition(sizes[0]!) : null,
                    radiusY: explicit && sizes.length === 2 ? compileGradientAxisPosition(sizes[1]!) : null,
                    tokens,
                    preResolvedFractions: preResolveUnitFractions(tokens, parsed.isRepeating),
                };
            }
        }
    }
    compiledRadialGradientCache.set(backgroundImage, compiled);
    return compiled;
}

function getCompiledConicGradient(backgroundImage: string): CompiledConicGradient | null {
    const cached = compiledConicGradientCache.get(backgroundImage);
    if (cached !== undefined) return cached;
    let compiled: CompiledConicGradient | null = null;
    const parsed = extractFunctionInner(backgroundImage, "conic-gradient");
    if (parsed) {
        const args = splitTopLevelArgs(parsed.inner);
        if (args.length >= 2) {
            let startAngleRad = -Math.PI * 0.5;
            let atXToken: string | null = null;
            let atYToken: string | null = null;
            let stopArgs = args;
            const firstArg = args[0]!;
            const isColorSpaceOnly = GRADIENT_ONLY_COLOR_SPACE_PATTERN.test(firstArg);
            const strippedFirstArg = firstArg.replace(GRADIENT_COLOR_SPACE_SUFFIX_PATTERN, "").trim();
            if (isColorSpaceOnly || /^\s*(from\b|at\b)/i.test(strippedFirstArg)) {
                if (!isColorSpaceOnly) {
                    const fromMatch = strippedFirstArg.match(
                        /\bfrom\s+([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?(?:deg|rad|grad|turn))/i,
                    );
                    if (fromMatch) {
                        const parsedAngle = parseCssAngleRadians(fromMatch[1]!);
                        if (parsedAngle !== null) startAngleRad = parsedAngle - Math.PI * 0.5;
                    }
                    const atMatch = strippedFirstArg.match(
                        /\bat\s+([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?(?:%|px)|left|right|center)(?:\s+([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?(?:%|px)|top|bottom|center))?/i,
                    );
                    if (atMatch) {
                        atXToken = atMatch[1]!;
                        atYToken = atMatch[2] ?? "center";
                    }
                }
                stopArgs = args.slice(1);
            }
            const tokens = getCachedStopTokens(`a:${stopArgs.join("|")}`, stopArgs, true);
            if (tokens.length >= 2) {
                compiled = {
                    isRepeating: parsed.isRepeating,
                    startAngleRad,
                    atX: compileGradientAxisPosition(atXToken),
                    atY: compileGradientAxisPosition(atYToken),
                    tokens,
                    preResolvedFractions: preResolveUnitFractions(tokens, parsed.isRepeating),
                };
            }
        }
    }
    compiledConicGradientCache.set(backgroundImage, compiled);
    return compiled;
}

interface RepeatTile {
    length: number | null;
    explicitLimit: number;
    origin: number;
    scale: number;
    pattern: CanvasPattern;
}

// Keep one size per live token list. Neither old gradients nor removed iframe
// documents should be kept alive just to reuse their single-row pattern.
const repeatTiles = new WeakMap<Document, WeakMap<readonly ParsedStopToken[], RepeatTile>>();

function resolveRepeatPositions(tokens: readonly ParsedStopToken[], length: number): number[] {
    return resolveGradientStopSeries(tokens.length, index => {
        const token = tokens[index]!;
        return token.kind === "none" ? null : token.kind === "px" ? token.value : token.value * length;
    }, length);
}

// A gradient with hundreds of repeats exhausts the explicit stop budget and
// leaves the tail solid. Rasterize one period along +x and align it to the line.
function linearRepeatPattern(
    ctx: CanvasRenderingContext2D,
    tokens: readonly ParsedStopToken[],
    length: number,
    x: number, y: number, dx: number, dy: number,
): CanvasPattern | null {
    const doc = ctx.canvas?.ownerDocument;
    if (!doc || typeof ctx.createPattern !== "function") return null;
    let tiles = repeatTiles.get(doc);
    const cached = tiles?.get(tokens);
    if (cached && (cached.length === null || cached.length === length)) {
        if (length <= cached.explicitLimit) return null;
        return alignRepeatTile(cached, x, y, dx, dy);
    }
    const positions = resolveRepeatPositions(tokens, length);
    const first = positions[0]!;
    const period = positions[positions.length - 1]! - first;
    if (!(period > 0 && Number.isFinite(period))) return null;
    const phase = first % period;
    const origin = phase > 0 ? phase - period : phase;
    const explicitLimit = origin + MAX_GRADIENT_CYCLES * period;
    if (length <= explicitLimit) return null;
    const tile = doc.createElement("canvas");
    // Oversample hard stops, with a fixed upper bound even for huge CSS boxes.
    const samples = Math.min(2048, Math.max(16, Math.ceil(period * 8)));
    resizeCanvas(tile, samples, 1);
    try {
        const paint = tile.getContext("2d", { willReadFrequently: true });
        if (!paint) return null;
        const gradient = paint.createLinearGradient(0, 0, samples, 0);
        for (let i = 0; i < tokens.length; ++i) {
            gradient.addColorStop((positions[i]! - first) / period, tokens[i]!.color);
        }
        paint.fillStyle = gradient;
        paint.fillRect(0, 0, samples, 1);
        const pattern = ctx.createPattern(tile, "repeat");
        if (!pattern?.setTransform) return null;
        const relative = tokens[tokens.length - 1]!.kind === "none" ||
            tokens.some(token => token.kind === "frac" && token.value !== 0);
        const entry = { length: relative ? length : null, explicitLimit, origin, scale: period / samples, pattern };
        if (!tiles) {
            tiles = new WeakMap();
            repeatTiles.set(doc, tiles);
        }
        tiles.set(tokens, entry);
        return alignRepeatTile(entry, x, y, dx, dy);
    } catch {
        return null;
    }
}

function alignRepeatTile(
    { origin, scale, pattern }: RepeatTile, x: number, y: number, dx: number, dy: number,
): CanvasPattern {
    pattern.setTransform({
        a: dx * scale, b: dy * scale, c: -dy, d: dx,
        e: x + origin * dx, f: y + origin * dy,
    });
    return pattern;
}

function drawLinearGradientBox(
    ctx: CanvasRenderingContext2D,
    backgroundImage: string,
    x: number,
    y: number,
    width: number,
    height: number,
    radius: CornerRadii,
): boolean {
    const compiled = getCompiledLinearGradient(backgroundImage);
    if (!compiled) return false;

    const { dx, dy } = resolveLinearGradientDirection(compiled, width, height);
    const lineLen = Math.max(1, Math.abs(width * dx) + Math.abs(height * dy));
    const halfLen = lineLen * 0.5;
    const cx = x + width * 0.5;
    const cy = y + height * 0.5;
    const x0 = cx - dx * halfLen;
    const y0 = cy - dy * halfLen;
    const x1 = cx + dx * halfLen;
    const y1 = cy + dy * halfLen;

    if (compiled.isRepeating) {
        const pattern = linearRepeatPattern(ctx, compiled.tokens, lineLen, x0, y0, dx, dy);
        if (pattern) {
            ctx.fillStyle = pattern;
            fillRoundedOrRect(ctx, x, y, width, height, radius);
            return true;
        }
    }
    const gradient = ctx.createLinearGradient(x0, y0, x1, y1);
    if (
        !applyCompiledGradientStops(
            gradient,
            compiled.tokens,
            compiled.preResolvedFractions,
            lineLen,
            compiled.isRepeating,
        )
    ) {
        return false;
    }

    ctx.fillStyle = gradient;
    fillRoundedOrRect(ctx, x, y, width, height, radius);
    return true;
}

function denseCurve(
    ctx: CanvasRenderingContext2D,
    rule: CompiledRadialGradient | CompiledConicGradient,
    x: number, y: number, width: number, height: number, cx: number, cy: number,
    lineLen = 1, extent = 1, scaleY = 1,
): CanvasPattern | null {
    const positions = resolveRepeatPositions(rule.tokens, lineLen);
    const period = positions[positions.length - 1]! - positions[0]!;
    const cycles = extent / period;
    if (cycles <= 64 || !Number.isFinite(cycles)) return null;
    return curvedRepeatPattern(ctx, rule, positions, period, x, y, width, height, cx, cy, scaleY,
        cycles > MAX_GRADIENT_CYCLES);
}

function drawRadialGradientBox(
    ctx: CanvasRenderingContext2D,
    backgroundImage: string,
    x: number,
    y: number,
    width: number,
    height: number,
    radius: CornerRadii,
): boolean {
    const compiled = getCompiledRadialGradient(backgroundImage);
    if (!compiled) return false;

    const cx = resolveCompiledGradientAxisCenter(compiled.atX, x, width);
    const cy = resolveCompiledGradientAxisCenter(compiled.atY, y, height);

    const dxLeft = Math.abs(cx - x);
    const dxRight = Math.abs(x + width - cx);
    const dyTop = Math.abs(cy - y);
    const dyBottom = Math.abs(y + height - cy);
    const farX = Math.max(dxLeft, dxRight);
    const farY = Math.max(dyTop, dyBottom);
    const closest = compiled.sizeKeyword.startsWith("closest");
    const corner = compiled.sizeKeyword.endsWith("corner");
    const sideX = closest ? Math.min(dxLeft, dxRight) : farX;
    const sideY = closest ? Math.min(dyTop, dyBottom) : farY;
    let rx: number, ry: number;
    if (compiled.radiusX) {
        rx = resolveCompiledGradientAxisCenter(compiled.radiusX, 0, width);
        ry = compiled.radiusY ? resolveCompiledGradientAxisCenter(compiled.radiusY, 0, height) : rx;
    } else if (compiled.circle) {
        rx = ry = corner ? Math.hypot(sideX, sideY) :
            closest ? Math.min(sideX, sideY) : Math.max(sideX, sideY);
    } else {
        // A corner ellipse has the aspect ratio of the corresponding side
        // ellipse. In normalized coordinates its corner is at (1, 1).
        rx = sideX * (corner ? Math.SQRT2 : 1);
        ry = sideY * (corner ? Math.SQRT2 : 1);
    }
    rx = Math.max(0.001, rx);
    ry = Math.max(0.001, ry);
    const scaleY = ry / rx;
    // CSS measures percentages on the horizontal ray. Canvas clamps at the
    // last radius, so extend that ray to cover visible repeats and stops >100%.
    const extent = Math.max(rx, Math.hypot(farX, farY / scaleY));
    if (!Number.isFinite(extent) || !Number.isFinite(scaleY)) return false;
    if (compiled.isRepeating) {
        const pattern = denseCurve(ctx, compiled, x, y, width, height, cx, cy, rx, extent, scaleY);
        if (pattern) {
            ctx.fillStyle = pattern;
            fillRoundedOrRect(ctx, x, y, width, height, radius);
            return true;
        }
    }
    const gradient = ctx.createRadialGradient(cx, cy, 0, cx, cy, extent);
    if (!applyCompiledGradientStops(gradient, compiled.tokens, compiled.preResolvedFractions,
        rx, compiled.isRepeating, extent)) return false;
    if (scaleY === 1) {
        ctx.fillStyle = gradient;
        fillRoundedOrRect(ctx, x, y, width, height, radius);
        return true;
    }

    // Build the rounded path before changing the axes to keep the box and
    // its corner radii in the original coordinate system.
    const rounded = traceRoundedOrRectPath(ctx, x, y, width, height, radius);
    ctx.save();
    try {
        ctx.transform(1, 0, 0, scaleY, 0, cy * (1 - scaleY));
        ctx.fillStyle = gradient;
        if (rounded) ctx.fill();
        else ctx.fillRect(x, cy + (y - cy) / scaleY, width, height / scaleY);
    } finally {
        ctx.restore();
    }
    return true;
}

function drawConicGradientBox(
    ctx: CanvasRenderingContext2D,
    backgroundImage: string,
    x: number,
    y: number,
    width: number,
    height: number,
    radius: CornerRadii,
): boolean {
    if (
        typeof (ctx as CanvasRenderingContext2D & { createConicGradient?: unknown })
            .createConicGradient !== "function"
    ) {
        return false;
    }
    const compiled = getCompiledConicGradient(backgroundImage);
    if (!compiled) return false;

    const cx = resolveCompiledGradientAxisCenter(compiled.atX, x, width);
    const cy = resolveCompiledGradientAxisCenter(compiled.atY, y, height);

    if (compiled.isRepeating) {
        const pattern = denseCurve(ctx, compiled, x, y, width, height, cx, cy);
        if (pattern) {
            ctx.fillStyle = pattern;
            fillRoundedOrRect(ctx, x, y, width, height, radius);
            return true;
        }
    }
    const gradient = ctx.createConicGradient(compiled.startAngleRad, cx, cy);
    if (
        !applyCompiledGradientStops(
            gradient,
            compiled.tokens,
            compiled.preResolvedFractions,
            1,
            compiled.isRepeating,
        )
    ) {
        return false;
    }
    ctx.fillStyle = gradient;
    fillRoundedOrRect(ctx, x, y, width, height, radius);
    return true;
}

interface SceneImageEntry {
    image: HTMLImageElement | null;
    status: "loading" | "ready" | "error";
    listeners: Set<() => void>;
    retryAt?: number;
    cancel?: () => void;
    untracked?: boolean;
}

// A controller owns only requests used by its latest frame. Direct callers can
// also share the request, including callers that poll without a callback.
interface AssetOwner {
    frame: number;
    pending: Map<SceneImageEntry, number>;
    urls: Map<string, number>;
}
const assetOwners = new WeakMap<() => void, AssetOwner>();

// Evicting a live URL between load and repaint can restart the same capture
// forever. Only the latest frame of each controller pins entries outside the
// bounded reuse cache. Count controllers, not occurrences within a frame.
const activeUrls = new Map<string, { entry: SceneImageEntry; users: number }>();

// Direct paints have no destroy hook. Keep just the last pass per destination,
// weakly keyed so neither the destination nor its images are globally pinned.
type UrlEntries = Map<string, SceneImageEntry>;
const directUrls = new WeakMap<object, UrlEntries>();
type ImageFrame = AssetOwner | { previous?: UrlEntries; current: UrlEntries };

function beginImageFrame(target: object, listener?: () => void): ImageFrame {
    const owner = listener && assetOwners.get(listener);
    if (owner) return owner;
    const previous = directUrls.get(target);
    const current: UrlEntries = new Map();
    directUrls.set(target, current);
    return { previous, current };
}

function watchSceneImage(entry: SceneImageEntry, listener?: () => void): void {
    if (!listener) {
        entry.untracked = true;
        return;
    }
    entry.listeners.add(listener);
    const owner = assetOwners.get(listener);
    if (owner) owner.pending.set(entry, owner.frame);
}

function releaseSceneImages(owner: AssetOwner, listener: () => void): void {
    for (const [key, frame] of owner.urls) {
        if (frame === owner.frame) continue;
        owner.urls.delete(key);
        const active = activeUrls.get(key)!;
        if (--active.users === 0) activeUrls.delete(key);
    }
    for (const [entry, frame] of owner.pending) {
        if (frame === owner.frame) continue;
        owner.pending.delete(entry);
        entry.listeners.delete(listener);
        if (!entry.listeners.size && !entry.untracked) entry.cancel?.();
    }
}

// Allow a subsequent capture to recover from a transient failure without
// starting another request on every frame for a permanently broken URL.
const IMAGE_RETRY_DELAY_MS = 1000;

function canRetryImage(entry: SceneImageEntry): boolean {
    return entry.status === "error" && Date.now() >= (entry.retryAt ?? 0);
}

function loadSceneImage(
    entry: SceneImageEntry,
    source: URL | string,
    isCurrent?: () => boolean,
    cacheDecoded?: (image: HTMLImageElement) => void,
): void {
    let img: HTMLImageElement | undefined;
    let blobUrl: string | undefined;
    const finish = (result: "loaded" | "immediate" | "failed" | "cancelled") => {
        if (entry.status !== "loading") return;
        entry.cancel = undefined;
        if (img) {
            img.onload = null;
            img.onerror = null;
        }
        if (blobUrl !== undefined) {
            try {
                URL.revokeObjectURL?.(blobUrl);
            } catch {
            }
        }
        if ((result === "loaded" || result === "immediate") && img &&
            img.naturalWidth > 0 && img.naturalHeight > 0 && (!isCurrent || isCurrent())) {
            entry.image = img;
            entry.status = "ready";
            cacheDecoded?.(img);
        } else {
            entry.status = "error";
            if (result === "cancelled") img?.removeAttribute?.("src");
            else entry.retryAt = Date.now() + IMAGE_RETRY_DELAY_MS;
        }
        for (const listener of entry.listeners) {
            assetOwners.get(listener)?.pending.delete(entry);
            if (entry.status !== "ready" || result === "immediate") continue;
            try {
                listener();
            } catch (error) {
                console.error("[LiquidGlass] Scene asset listener failed", error);
            }
        }
        entry.listeners.clear();
    };
    entry.cancel = () => finish("cancelled");
    try {
        img = new Image();
        img.onload = () => finish("loaded");
        img.onerror = () => finish("failed");
        if (typeof source !== "string") {
            if (source.protocol === "http:" || source.protocol === "https:") img.crossOrigin = "anonymous";
            img.src = source.href;
            if (img.complete && img.naturalWidth > 0 && img.naturalHeight > 0) finish("immediate");
        } else {
            blobUrl = URL.createObjectURL(new Blob([source], { type: "image/svg+xml;charset=utf-8" }));
            img.src = blobUrl;
        }
    } catch {
        finish("failed");
    }
}

const MAX_BG_URL_CACHE_ENTRIES = 128;
const backgroundUrlCache = new TwoGenCache<string, SceneImageEntry>(MAX_BG_URL_CACHE_ENTRIES);

function extractCssUrl(layer: string): string | null {
    const match = CSS_URL_PATTERN.exec(layer);
    if (!match) return null;
    const raw = (match[1] ?? match[2] ?? match[3] ?? "").trim();
    return raw.length > 0 ? raw : null;
}

function layerValues(raw: string | undefined): readonly string[] {
    if (!raw) return [""];
    return raw.includes(",") ? splitTopLevelArgs(raw) : [raw.trim()];
}

function getDocumentOrigin(doc: Document | null): string | null {
    const windowOrigin = doc?.defaultView?.location?.origin;
    if (windowOrigin && windowOrigin !== "null") return windowOrigin;
    const baseUri = doc?.baseURI;
    if (baseUri && typeof URL === "function") {
        try {
            const parsedBase = new URL(baseUri);
            if (parsedBase.origin && parsedBase.origin !== "null") {
                return parsedBase.origin;
            }
        } catch {
        }
    }
    return null;
}

function isCrossOriginMediaUrl(rawUrl: string, doc: Document | null): boolean {
    const trimmed = rawUrl.trim();
    if (!trimmed) return false;
    const lower = trimmed.toLowerCase();
    if (lower.startsWith("data:") || lower.startsWith("blob:")) {
        return false;
    }
    if (typeof URL !== "function") return false;
    const baseUri = doc?.baseURI || doc?.defaultView?.location?.href;
    let parsed: URL;
    try {
        parsed = baseUri ? new URL(trimmed, baseUri) : new URL(trimmed);
    } catch {
        return false;
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return false;
    }
    const documentOrigin = getDocumentOrigin(doc);
    if (!documentOrigin) return true;
    return parsed.origin !== documentOrigin;
}

function hasCorsAttribute(media: HTMLImageElement | HTMLVideoElement): boolean {
    if (media.crossOrigin) return true;
    return typeof media.hasAttribute === "function" && media.hasAttribute("crossorigin");
}

// A single global context pins its iframe and churns when captures alternate
// between windows. Cache only the scratch surface, never a source's verdict.
const taintProbes = new WeakMap<Document, CanvasRenderingContext2D>();

function isCanvasOriginClean(
    sourceCanvas: HTMLCanvasElement,
    targetCtx: CanvasRenderingContext2D,
    doc: Document | null,
): boolean {
    if (typeof targetCtx.getImageData !== "function") return true;
    const targetDoc = sourceCanvas.ownerDocument ?? doc ?? (typeof document !== "undefined" ? document : null);
    if (!targetDoc) return true;
    let probeCtx = taintProbes.get(targetDoc);
    if (!probeCtx) {
        const probeCanvas = targetDoc.createElement("canvas");
        probeCanvas.width = 1;
        probeCanvas.height = 1;
        probeCtx = probeCanvas.getContext?.("2d", { willReadFrequently: true }) ?? undefined;
        if (!probeCtx || probeCtx === targetCtx || typeof probeCtx.drawImage !== "function" ||
            typeof probeCtx.getImageData !== "function") return true;
        taintProbes.set(targetDoc, probeCtx);
    }
    if (probeCtx === targetCtx) return true;
    try {
        probeCtx.clearRect?.(0, 0, 1, 1);
        probeCtx.drawImage(sourceCanvas, 0, 0, 1, 1, 0, 0, 1, 1);
        probeCtx.getImageData(0, 0, 1, 1);
        return true;
    } catch {
        if (taintProbes.get(targetDoc) === probeCtx) taintProbes.delete(targetDoc);
        return false;
    }
}

function resolveCorsSafeImage(
    imageUrl: string,
    baseUrl: string,
    frame: ImageFrame,
    onAsyncAssetReady?: () => void,
): HTMLImageElement | null {
    if (typeof Image === "undefined" || typeof URL !== "function") return null;
    const cacheKey = `${baseUrl}\n${imageUrl}`;
    // A DOM read during capture may have destroyed the controller.
    if ("urls" in frame && (!onAsyncAssetReady || !assetOwners.has(onAsyncAssetReady))) return null;
    const active = activeUrls.get(cacheKey);
    const local = "current" in frame ? frame.current.get(cacheKey) ?? frame.previous?.get(cacheKey) : undefined;
    let entry = active?.entry ?? (local && !canRetryImage(local) ? local : backgroundUrlCache.get(cacheKey));
    let url: URL | undefined;
    if (!entry || canRetryImage(entry)) {
        try {
            url = new URL(imageUrl, baseUrl);
        } catch {
            return null;
        }
        entry = { image: null, status: "loading", listeners: new Set() };
        backgroundUrlCache.set(cacheKey, entry);
        if (active) active.entry = entry;
    }
    if ("urls" in frame) {
        if (!active) activeUrls.set(cacheKey, { entry, users: 1 });
        else if (!frame.urls.has(cacheKey)) active.users++;
        frame.urls.set(cacheKey, frame.frame);
    } else {
        frame.current.set(cacheKey, entry);
    }
    if (entry.status === "loading") {
        watchSceneImage(entry, onAsyncAssetReady);
        if (url) loadSceneImage(entry, url);
    }

    if (entry.status !== "ready" || !entry.image) {
        return null;
    }
    return entry.image;
}

function drawBackgroundUrlLayer(
    ctx: CanvasRenderingContext2D,
    layer: string,
    size: string,
    position: string,
    x: number,
    y: number,
    width: number,
    height: number,
    radius: CornerRadii,
    frame: ImageFrame,
    onAsyncAssetReady?: () => void,
): boolean {
    if (typeof Image === "undefined" || typeof ctx.drawImage !== "function") return false;
    const imageUrl = extractCssUrl(layer);
    if (!imageUrl) return false;
    const baseUrl = (ctx.canvas?.ownerDocument ?? document).baseURI;
    const img = resolveCorsSafeImage(imageUrl, baseUrl, frame, onAsyncAssetReady);
    if (!img) return false;
    const natW = img.naturalWidth;
    const natH = img.naturalHeight;
    if (natW <= 0 || natH <= 0 || width <= 0 || height <= 0) return false;

    const bgSizeRaw = size.toLowerCase();
    const bgPosParts = position.split(/\s+/);
    const natAspect = natW / natH;
    const boxAspect = width / height;

    let drawW = width;
    let drawH = height;
    if (bgSizeRaw === "cover") {
        if (natAspect > boxAspect) {
            drawH = height;
            drawW = height * natAspect;
        } else {
            drawW = width;
            drawH = width / natAspect;
        }
    } else if (bgSizeRaw === "contain") {
        if (natAspect > boxAspect) {
            drawW = width;
            drawH = width / natAspect;
        } else {
            drawH = height;
            drawW = height * natAspect;
        }
    } else if (bgSizeRaw && bgSizeRaw !== "auto") {
        const sizeParts = bgSizeRaw.split(/\s+/);
        const parseDim = (tok: string | undefined, ref: number): number | null => {
            if (!tok || tok === "auto") return null;
            const n = Number.parseFloat(tok);
            if (!Number.isFinite(n) || n <= 0) return null;
            return tok.endsWith("%") ? (n / 100) * ref : n;
        };
        const parsedW = parseDim(sizeParts[0], width);
        const parsedH = parseDim(sizeParts[1], height);
        if (parsedW !== null && parsedH !== null) {
            drawW = parsedW;
            drawH = parsedH;
        } else if (parsedW !== null) {
            drawW = parsedW;
            drawH = parsedW / natAspect;
        } else if (parsedH !== null) {
            drawH = parsedH;
            drawW = parsedH * natAspect;
        }
    }

    const drawX = x + resolveObjectPositionOffsetPx(bgPosParts[0] ?? "50%", width, drawW);
    const drawY = y + resolveObjectPositionOffsetPx(bgPosParts[1] ?? bgPosParts[0] ?? "50%", height, drawH);

    if (typeof ctx.save === "function" && typeof ctx.restore === "function" && typeof ctx.clip === "function") {
        ctx.save();
        if (!traceRoundedOrRectPath(ctx, x, y, width, height, radius)) {
            if (typeof ctx.beginPath === "function" && typeof ctx.rect === "function") {
                ctx.beginPath();
                ctx.rect(x, y, width, height);
            }
        }
        ctx.clip();
        try {
            ctx.drawImage(img, drawX, drawY, drawW, drawH);
        } catch {
        }
        ctx.restore();
    } else {
        try {
            ctx.drawImage(img, drawX, drawY, drawW, drawH);
        } catch {
        }
    }
    return true;
}

export function drawBackgroundImageLayers(
    ctx: CanvasRenderingContext2D,
    backgroundImage: string,
    x: number,
    y: number,
    width: number,
    height: number,
    radius: CornerRadii,
    style: CSSStyleDeclaration | null = null,
    onAsyncAssetReady?: () => void,
    frame = beginImageFrame(ctx, onAsyncAssetReady),
): void {
    const layers = getCachedBackgroundLayers(backgroundImage);
    let sizes: readonly string[] | undefined;
    let positions: readonly string[] | undefined;
    for (let index = layers.length - 1; index >= 0; index--) {
        const layer = layers[index]!.trim();
        if (!layer || layer === "none") continue;
        if (layer.includes("linear-gradient(")) {
            drawLinearGradientBox(ctx, layer, x, y, width, height, radius);
        } else if (layer.includes("radial-gradient(")) {
            drawRadialGradientBox(ctx, layer, x, y, width, height, radius);
        } else if (layer.includes("conic-gradient(")) {
            drawConicGradientBox(ctx, layer, x, y, width, height, radius);
        } else if (layer.includes("url(")) {
            // CSS repeats each list independently, including non-URL layer indices.
            sizes ??= layerValues(style?.backgroundSize);
            positions ??= layerValues(style?.backgroundPosition);
            const size = sizes[index % sizes.length] || "auto";
            const position = positions[index % positions.length] || "0% 0%";
            drawBackgroundUrlLayer(ctx, layer, size, position, x, y, width, height, radius, frame, onAsyncAssetReady);
        }
    }
}

type TextBounds = Pick<DOMRect, "left" | "top" | "width" | "height">;

// Range.getClientRects materializes a DOMRect for every fragment, including
// clipped lines. Only use a prefix where later rows cannot re-enter the clip.
// Text gradients need the full bounding box even when only one row is visible.
function canBoundTextRange(element: Element, style: CSSStyleDeclaration): boolean {
    if (element.childNodes.length !== 1 || (style.display !== "block" && style.display !== "flow-root") ||
        (style.writingMode && style.writingMode !== "horizontal-tb") ||
        (style.columnCount && style.columnCount !== "auto" && style.columnCount !== "1") ||
        (style.columnWidth && style.columnWidth !== "auto") || isTextBackgroundClip(style) ||
        element.getClientRects().length !== 1) return false;
    const view = element.ownerDocument.defaultView;
    if (!view) return false;
    for (let current: Element | null = element; current; current = current.parentElement) {
        const css = current === element ? style : view.getComputedStyle(current);
        if ((css.transform && css.transform !== "none") || (css.rotate && css.rotate !== "none") ||
            (css.scale && css.scale !== "none") || (css.perspective && css.perspective !== "none")) return false;
    }
    return element.getRootNode() === element.ownerDocument;
}

// Store a hint only. A second capture must verify the current row boundary
// even when the node, text, font and viewport all appear unchanged.
const lastTextOffset = new WeakMap<Node, number>();

// Search for a complete row just above a deeply scrolled viewport. A native
// range may return no box for a collapsed character. In that case retain the
// original start and the full-layout semantics.
function findTextStart(
    range: Range, node: Node, text: string, start: number, end: number, before: number, preservesNewlines: boolean,
): number {
    let low = start;
    let high = end;
    // A preserved newline starts a new row even when soft wrapping is
    // enabled. Rewind to that boundary so partially wrapped rows stay intact.
    if (preservesNewlines) {
        while (high - low > 2048) {
            const mid = high === end && low === start ? end - 1024 : low + Math.floor((high - low) / 2);
            range.setStart(node, mid);
            range.setEnd(node, mid + 1);
            const box = range.getClientRects()[0];
            if (!box || !box.height) break;
            if (box.top < before) {
                low = mid;
                if (box.top >= before - 2048) break;
            } else high = mid;
        }
        return Math.max(start, text.lastIndexOf("\n", low - 1) + 1);
    }
    const hint = lastTextOffset.get(node);
    if (hint !== undefined && hint > start && hint < end && !/[ \n\t\r]/.test(text[hint]!)) {
        let previous = hint - 1;
        while (previous > start && /[ \n\t\r]/.test(text[previous]!)) previous--;
        range.setStart(node, previous);
        range.setEnd(node, hint + 1);
        const boundary = range.getClientRects();
        if (boundary.length >= 2 && boundary[0]!.top < before &&
            boundary[boundary.length - 1]!.top >= before) return hint;
    }
    while (low < high) {
        const mid = low + Math.floor((high - low) / 2);
        range.setStart(node, mid);
        range.setEnd(node, mid + 1);
        let box = range.getClientRects()[0];
        // Collapsed whitespace may have no box at all. Anchor the decision
        // on its next visible character instead of abandoning the search.
        if ((!box || !box.height) && /[ \n\t\r]/.test(text[mid]!)) {
            // Discard this entire run from subsequent probes. Otherwise a
            // long run ending at the next row can be rescanned at each step.
            let next = mid + 1;
            while (next < high && /[ \n\t\r]/.test(text[next]!)) next++;
            if (next === high) {
                high = mid;
                continue;
            }
            range.setStart(node, next);
            range.setEnd(node, next + 1);
            box = range.getClientRects()[0];
            if (box?.height && box.top < before) {
                low = next + 1;
                continue;
            }
        }
        if (!box || !box.height) return start;
        if (box.top < before) low = mid + 1;
        else high = mid;
    }
    while (low < end && /[ \n\t\r]/.test(text[low]!)) low++;
    if (low === start || low >= end) return start;
    // For wrapping within a token, ensure the previous code unit
    // belongs to a different row, even for multi-unit graphemes.
    if (/[ \n\t\r]/.test(text[low - 1]!)) return low;
    range.setStart(node, low - 1);
    range.setEnd(node, low);
    const previous = range.getClientRects()[0];
    return previous && previous.top < before ? low : start;
}

function textFragments(
    range: Range, node: Node, text: string, start: number, end: number, clipTop: number, clipBottom: number,
    element: Element, style: CSSStyleDeclaration,
): DOMRectList | undefined {
    range.setStart(node, start);
    let length = end - start;
    if (length > 8192 && range.getClientRects && canBoundTextRange(element, style)) {
        // Bound the number of native layout queries even when scrolled deep
        // into the block. The last probed line may be partial, so require
        // lookahead beyond the same margin used by collectTextRows.
        for (let span = 1024; span < length / 2 && span <= 16384; span *= 4) {
            range.setEnd(node, start + span);
            const rects = range.getClientRects();
            if (rects.length < 2) break;
            const last = rects[rects.length - 1]!;
            if (last.top > clipBottom + Math.max(last.height, 16)) return rects;
            if (span === 1024 && last.top < clipTop - (style.whiteSpace === "normal" ? 64 : 4096) &&
                (style.whiteSpace === "normal" || style.whiteSpace === "pre" ||
                    style.whiteSpace === "pre-line" || style.whiteSpace === "pre-wrap" ||
                    style.whiteSpace === "break-spaces") &&
                style.direction === "ltr" && style.textTransform === "none") {
                const offset = findTextStart(range, node, text, start, end,
                    clipTop - Math.max(64, 4 * last.height), style.whiteSpace !== "normal");
                if (offset > start && style.whiteSpace === "normal") lastTextOffset.set(node, offset);
                start = offset;
                range.setStart(node, start);
                length = end - start;
            }
        }
    }
    range.setEnd(node, end);
    return range.getClientRects?.();
}

// Ranges report fragments, including zero-width line breaks and sometimes
// separate runs for spaces. Merge adjacent boxes on the same baseline, keeping
// the standalone zero-width box of a blank line. Avoid copying unfragmented rows.
function collectTextRows(rects: DOMRectList, clipBottom: number, hardBreaks?: number[]) {
    const first = rects[0]!;
    let { left, top, right, bottom } = first;
    let row: TextBounds = first;
    if (first.width === 0) hardBreaks?.push(1);
    let merged: TextBounds[] | undefined;
    let visibleEnd = top <= clipBottom + Math.max(first.height, 16) ? 1 : 0;
    for (let index = 1; index < rects.length; index++) {
        const box = rects[index]!;
        left = Math.min(left, box.left);
        top = Math.min(top, box.top);
        right = Math.max(right, box.right);
        bottom = Math.max(bottom, box.bottom);
        if (box.top === row.top && box.height === row.height &&
            box.left <= row.left + row.width + 0.5 && box.right >= row.left - 0.5) {
            merged ??= Array.prototype.slice.call(rects, 0, index) as TextBounds[];
            const x = Math.min(row.left, box.left);
            const end = Math.max(row.left + row.width, box.right);
            if (x !== row.left || end !== row.left + row.width) {
                row = { left: x, top: row.top, width: end - x, height: row.height };
                merged[merged.length - 1] = row;
            }
        } else {
            row = box;
            merged?.push(box);
            if (box.top <= clipBottom + Math.max(box.height, 16)) visibleEnd = merged?.length ?? index + 1;
        }
        if (box.width === 0) hardBreaks?.push(merged?.length ?? index + 1);
    }
    return { left, top, width: right - left, height: bottom - top, rows: merged ?? rects, visibleEnd };
}

function isTextBackgroundClip(style: CSSStyleDeclaration): boolean {
    return (
        style.backgroundClip === "text" ||
        (style as CSSStyleDeclaration & { webkitBackgroundClip?: string }).webkitBackgroundClip === "text"
    );
}

function resolveTextFill(
    ctx: CanvasRenderingContext2D,
    style: CSSStyleDeclaration,
    rect: TextBounds,
    sourceRect: DOMRect,
): string | CanvasGradient {
    if (isTextBackgroundClip(style) && style.backgroundImage.includes("linear-gradient(")) {
        const compiled = getCompiledLinearGradient(style.backgroundImage);
        if (compiled) {
            const left = rect.left - sourceRect.left;
            const top = rect.top - sourceRect.top;
            const width = rect.width;
            const height = rect.height;
            const { dx, dy } = resolveLinearGradientDirection(compiled, width, height);
            const lineLen = Math.max(1, Math.abs(width * dx) + Math.abs(height * dy));
            const halfLen = lineLen * 0.5;
            const cx = left + width * 0.5;
            const cy = top + height * 0.5;
            const gradient = ctx.createLinearGradient(
                cx - dx * halfLen,
                cy - dy * halfLen,
                cx + dx * halfLen,
                cy + dy * halfLen,
            );
            if (
                applyCompiledGradientStops(
                    gradient,
                    compiled.tokens,
                    compiled.preResolvedFractions,
                    lineLen,
                    compiled.isRepeating,
                )
            ) {
                return gradient;
            }
        }
    }
    return toCanvasCssColor(style.color);
}

function traceRoundedOrRectPath(
    ctx: CanvasRenderingContext2D,
    leftPx: number,
    topPx: number,
    widthPx: number,
    heightPx: number,
    radiusPx: CornerRadii,
): boolean {
    if (typeof ctx.roundRect !== "function") {
        return false;
    }
    const maxRadius = Math.min(widthPx, heightPx) * 0.5;
    if (typeof radiusPx === "number") {
        if (radiusPx <= 0.5) return false;
        ctx.beginPath();
        ctx.roundRect(leftPx, topPx, widthPx, heightPx, Math.min(radiusPx, maxRadius));
        return true;
    }
    if (Math.max(radiusPx[0], radiusPx[1], radiusPx[2], radiusPx[3]) <= 0.5) {
        return false;
    }
    ctx.beginPath();
    ctx.roundRect(leftPx, topPx, widthPx, heightPx, [
        Math.min(radiusPx[0], maxRadius),
        Math.min(radiusPx[1], maxRadius),
        Math.min(radiusPx[2], maxRadius),
        Math.min(radiusPx[3], maxRadius),
    ]);
    return true;
}

function fillRoundedOrRect(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    width: number,
    height: number,
    radius: CornerRadii,
): void {
    if (traceRoundedOrRectPath(ctx, x, y, width, height, radius)) {
        ctx.fill();
    } else {
        ctx.fillRect(x, y, width, height);
    }
}

interface ParsedBoxShadow {
    inset: boolean;
    offsetX: number;
    offsetY: number;
    blur: number;
    spread: number;
    color: string;
}

const MAX_BOX_SHADOW_CACHE = 200;
const boxShadowCache = new TwoGenCache<string, readonly ParsedBoxShadow[]>(MAX_BOX_SHADOW_CACHE);
const EMPTY_BOX_SHADOWS: readonly ParsedBoxShadow[] = Object.freeze([]);

function isOverflowClipped(value: string): boolean {
    return value === "hidden" || value === "clip" || value === "auto" || value === "scroll";
}

function splitTopLevelWhitespace(text: string): string[] {
    const tokens: string[] = [];
    let depth = 0;
    let tokenStart = -1;
    for (let index = 0; index < text.length; index++) {
        const code = text.charCodeAt(index);
        if (code === 40) {
            if (tokenStart < 0) tokenStart = index;
            depth++;
        } else if (code === 41) {
            if (tokenStart < 0) tokenStart = index;
            if (depth > 0) depth--;
        } else if (code <= 32 && depth === 0) {
            if (tokenStart >= 0) {
                tokens.push(text.slice(tokenStart, index));
                tokenStart = -1;
            }
        } else if (tokenStart < 0) {
            tokenStart = index;
        }
    }
    if (tokenStart >= 0) {
        tokens.push(text.slice(tokenStart));
    }
    return tokens;
}

function parseCssBoxShadows(boxShadowStr: string): readonly ParsedBoxShadow[] {
    if (!boxShadowStr || boxShadowStr === "none") return EMPTY_BOX_SHADOWS;
    const cached = boxShadowCache.get(boxShadowStr);
    if (cached) return cached;

    const layers = splitTopLevelArgs(boxShadowStr);
    const parsed: ParsedBoxShadow[] = [];

    for (let index = 0; index < layers.length; index++) {
        const layer = layers[index].trim();
        if (!layer) continue;

        let inset = false;
        const lengths: number[] = [];
        let color = "rgba(0, 0, 0, 0.25)";

        const tokens = splitTopLevelWhitespace(layer);
        for (let tokenIndex = 0; tokenIndex < tokens.length; tokenIndex++) {
            const token = tokens[tokenIndex]!;
            if (token.toLowerCase() === "inset") {
                inset = true;
            } else if (BOX_SHADOW_LENGTH_PATTERN.test(token)) {
                const value = Number.parseFloat(token);
                if (Number.isFinite(value)) lengths.push(value);
            } else {
                color = toCanvasCssColor(token);
            }
        }

        if (lengths.length >= 2) {
            parsed.push({
                inset,
                offsetX: lengths[0] ?? 0,
                offsetY: lengths[1] ?? 0,
                blur: Math.max(0, lengths[2] ?? 0),
                spread: lengths[3] ?? 0,
                color,
            });
        }
    }

    boxShadowCache.set(boxShadowStr, parsed);
    return parsed;
}

function drawBoxShadows(
    ctx: CanvasRenderingContext2D,
    shadows: readonly ParsedBoxShadow[],
    leftPx: number,
    topPx: number,
    widthPx: number,
    heightPx: number,
    radiusPx: CornerRadii,
    insetPass: boolean,
    scaleX = 1,
    scaleY = 1,
): void {
    if (typeof ctx.save !== "function" || typeof ctx.restore !== "function") return;
    const blurScale = Math.sqrt(scaleX * scaleY);
    for (let index = shadows.length - 1; index >= 0; index--) {
        const shadow = shadows[index];
        if (shadow.inset !== insetPass) continue;
        if (
            shadow.blur === 0 &&
            shadow.spread === 0 &&
            shadow.offsetX === 0 &&
            shadow.offsetY === 0
        ) {
            continue;
        }

        ctx.save();
        if (!insetPass) {
            const spreadW = widthPx + shadow.spread * 2;
            const spreadH = heightPx + shadow.spread * 2;
            if (spreadW <= 0 || spreadH <= 0) {
                ctx.restore();
                continue;
            }
            const spreadRadius = offsetCornerRadii(radiusPx, shadow.spread);
            const farOffset = Math.max(widthPx, heightPx, 4096) + 1024;
            ctx.shadowColor = shadow.color;
            ctx.shadowBlur = shadow.blur * blurScale;
            ctx.shadowOffsetX = (shadow.offsetX - farOffset) * scaleX;
            ctx.shadowOffsetY = shadow.offsetY * scaleY;
            ctx.fillStyle = shadow.color;
            fillRoundedOrRect(
                ctx,
                leftPx - shadow.spread + farOffset,
                topPx - shadow.spread,
                spreadW,
                spreadH,
                spreadRadius,
            );
        } else {
            if (traceRoundedOrRectPath(ctx, leftPx, topPx, widthPx, heightPx, radiusPx)) {
                ctx.clip();
            } else {
                ctx.beginPath();
                ctx.rect(leftPx, topPx, widthPx, heightPx);
                ctx.clip();
            }
            const pad = Math.max(shadow.blur, Math.abs(shadow.spread), Math.abs(shadow.offsetX), Math.abs(shadow.offsetY)) + 32;
            const innerLeft = leftPx + shadow.spread;
            const innerTop = topPx + shadow.spread;
            const innerW = Math.max(0, widthPx - shadow.spread * 2);
            const innerH = Math.max(0, heightPx - shadow.spread * 2);
            const innerRadius = offsetCornerRadii(radiusPx, -shadow.spread);
            ctx.beginPath();
            ctx.rect(leftPx - pad, topPx - pad, widthPx + pad * 2, heightPx + pad * 2);
            if (innerW > 0 && innerH > 0) {
                const maxInnerR = Math.min(innerW, innerH) * 0.5;
                if (typeof innerRadius === "number") {
                    if (innerRadius > 0.5 && typeof ctx.roundRect === "function") {
                        ctx.roundRect(innerLeft, innerTop, innerW, innerH, Math.min(innerRadius, maxInnerR));
                    } else {
                        ctx.rect(innerLeft, innerTop, innerW, innerH);
                    }
                } else if (Math.max(...innerRadius) > 0.5 && typeof ctx.roundRect === "function") {
                    ctx.roundRect(innerLeft, innerTop, innerW, innerH, [
                        Math.min(innerRadius[0], maxInnerR),
                        Math.min(innerRadius[1], maxInnerR),
                        Math.min(innerRadius[2], maxInnerR),
                        Math.min(innerRadius[3], maxInnerR),
                    ]);
                } else {
                    ctx.rect(innerLeft, innerTop, innerW, innerH);
                }
            }
            ctx.shadowColor = shadow.color;
            ctx.shadowBlur = shadow.blur * blurScale;
            ctx.shadowOffsetX = shadow.offsetX * scaleX;
            ctx.shadowOffsetY = shadow.offsetY * scaleY;
            ctx.fillStyle = shadow.color;
            ctx.fill("evenodd");
        }
        ctx.restore();
    }
}

function applyBorderLineDash(
    ctx: CanvasRenderingContext2D,
    borderStyle: string,
    lineWidth: number,
): void {
    if (typeof ctx.setLineDash !== "function") return;
    if (borderStyle === "dashed") {
        ctx.setLineDash([Math.max(2, lineWidth * 3), Math.max(2, lineWidth * 2)]);
    } else if (borderStyle === "dotted") {
        ctx.setLineDash([Math.max(1, lineWidth), Math.max(1, lineWidth)]);
    } else {
        ctx.setLineDash([]);
    }
}

interface ResolvedBorderMetrics {
    topW: number;
    rightW: number;
    bottomW: number;
    leftW: number;
    topStyle: string;
    rightStyle: string;
    bottomStyle: string;
    leftStyle: string;
}

function drawElementBorder(
    ctx: CanvasRenderingContext2D,
    style: CSSStyleDeclaration,
    leftPx: number,
    topPx: number,
    widthPx: number,
    heightPx: number,
    radiusPx: CornerRadii,
    metrics?: ResolvedBorderMetrics,
): void {
    if (typeof ctx.stroke !== "function") return;
    let topStyle: string;
    let rightStyle: string;
    let bottomStyle: string;
    let leftStyle: string;
    let topW: number;
    let rightW: number;
    let bottomW: number;
    let leftW: number;
    if (metrics) {
        ({ topStyle, rightStyle, bottomStyle, leftStyle, topW, rightW, bottomW, leftW } = metrics);
    } else {
        const hasBorderStyle = (value: string) => Boolean(value && value !== "none" && value !== "hidden");
        topStyle = style.borderTopStyle;
        rightStyle = style.borderRightStyle;
        bottomStyle = style.borderBottomStyle;
        leftStyle = style.borderLeftStyle;
        topW = hasBorderStyle(topStyle) ? Number.parseFloat(style.borderTopWidth || "0") || 0 : 0;
        rightW = hasBorderStyle(rightStyle) ? Number.parseFloat(style.borderRightWidth || "0") || 0 : 0;
        bottomW = hasBorderStyle(bottomStyle) ? Number.parseFloat(style.borderBottomWidth || "0") || 0 : 0;
        leftW = hasBorderStyle(leftStyle) ? Number.parseFloat(style.borderLeftWidth || "0") || 0 : 0;
        if (topW <= 0 && rightW <= 0 && bottomW <= 0 && leftW <= 0) return;
    }

    const topColor = style.borderTopColor;
    const rightColor = style.borderRightColor;
    const bottomColor = style.borderBottomColor;
    const leftColor = style.borderLeftColor;

    const isUniform =
        topW === rightW &&
        topW === bottomW &&
        topW === leftW &&
        topStyle === rightStyle &&
        topStyle === bottomStyle &&
        topStyle === leftStyle &&
        topColor === rightColor &&
        topColor === bottomColor &&
        topColor === leftColor;

    if (isUniform && topW > 0) {
        if (!topColor || topColor === "transparent" || topColor === "rgba(0, 0, 0, 0)") return;
        const inset = topW * 0.5;
        const strokeW = Math.max(0, widthPx - topW);
        const strokeH = Math.max(0, heightPx - topW);
        if (strokeW <= 0 || strokeH <= 0) return;
        ctx.strokeStyle = toCanvasCssColor(topColor);
        ctx.lineWidth = topW;
        applyBorderLineDash(ctx, topStyle, topW);
        if (traceRoundedOrRectPath(ctx, leftPx + inset, topPx + inset, strokeW, strokeH, offsetCornerRadii(radiusPx, -inset))) {
            ctx.stroke();
        } else if (typeof ctx.strokeRect === "function") {
            ctx.strokeRect(leftPx + inset, topPx + inset, strokeW, strokeH);
        } else if (typeof ctx.beginPath === "function" && typeof ctx.rect === "function") {
            ctx.beginPath();
            ctx.rect(leftPx + inset, topPx + inset, strokeW, strokeH);
            ctx.stroke();
        }
        return;
    }

    if (typeof ctx.beginPath !== "function" || typeof ctx.moveTo !== "function" || typeof ctx.lineTo !== "function") {
        return;
    }
    const drawSide = (
        edgeW: number,
        edgeStyle: string,
        color: string,
        x1: number,
        y1: number,
        x2: number,
        y2: number,
    ) => {
        if (edgeW <= 0 || !color || color === "transparent" || color === "rgba(0, 0, 0, 0)") return;
        ctx.beginPath();
        ctx.strokeStyle = toCanvasCssColor(color);
        ctx.lineWidth = edgeW;
        applyBorderLineDash(ctx, edgeStyle, edgeW);
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
    };
    drawSide(topW, topStyle, topColor, leftPx, topPx + topW * 0.5, leftPx + widthPx, topPx + topW * 0.5);
    drawSide(rightW, rightStyle, rightColor, leftPx + widthPx - rightW * 0.5, topPx, leftPx + widthPx - rightW * 0.5, topPx + heightPx);
    drawSide(bottomW, bottomStyle, bottomColor, leftPx, topPx + heightPx - bottomW * 0.5, leftPx + widthPx, topPx + heightPx - bottomW * 0.5);
    drawSide(leftW, leftStyle, leftColor, leftPx + leftW * 0.5, topPx, leftPx + leftW * 0.5, topPx + heightPx);
}

function resolveObjectPositionOffsetPx(token: string, axisSize: number, contentSize: number): number {
    const trimmed = token.trim().toLowerCase();
    const freeSpace = axisSize - contentSize;
    if (trimmed === "left" || trimmed === "top") return 0;
    if (trimmed === "right" || trimmed === "bottom") return freeSpace;
    if (trimmed === "center" || !trimmed) return freeSpace * 0.5;
    if (trimmed.endsWith("%")) {
        const pct = Number.parseFloat(trimmed);
        return Number.isFinite(pct) ? freeSpace * (pct / 100) : freeSpace * 0.5;
    }
    if (trimmed.endsWith("px") || trimmed === "0") {
        const px = Number.parseFloat(trimmed);
        return Number.isFinite(px) ? px : freeSpace * 0.5;
    }
    return freeSpace * 0.5;
}

export function drawMediaElementFitted(
    ctx: CanvasRenderingContext2D,
    media: HTMLImageElement | HTMLVideoElement,
    natW: number,
    natH: number,
    style: CSSStyleDeclaration,
    drawW: number,
    drawH: number,
): void {
    const fit = (style.objectFit || "fill").toLowerCase();
    if (fit === "fill" || natW <= 0 || natH <= 0 || drawW <= 0 || drawH <= 0) {
        ctx.drawImage(media, -drawW * 0.5, -drawH * 0.5, drawW, drawH);
        return;
    }

    const posParts = (style.objectPosition || "50% 50%").trim().split(/\s+/);
    const natAspect = natW / natH;
    const boxAspect = drawW / drawH;

    let renderedW = drawW;
    let renderedH = drawH;
    if (fit === "contain" || (fit === "scale-down" && (natW > drawW || natH > drawH))) {
        if (natAspect > boxAspect) {
            renderedW = drawW;
            renderedH = drawW / natAspect;
        } else {
            renderedH = drawH;
            renderedW = drawH * natAspect;
        }
    } else if (fit === "scale-down") {
        renderedW = natW;
        renderedH = natH;
    } else if (fit === "none") {
        renderedW = natW;
        renderedH = natH;
    } else if (fit === "cover") {
        if (natAspect > boxAspect) {
            renderedH = drawH;
            renderedW = drawH * natAspect;
        } else {
            renderedW = drawW;
            renderedH = drawW / natAspect;
        }
    }

    const offsetLeft = resolveObjectPositionOffsetPx(posParts[0] ?? "50%", drawW, renderedW);
    const offsetTop = resolveObjectPositionOffsetPx(posParts[1] ?? posParts[0] ?? "50%", drawH, renderedH);

    if (typeof ctx.beginPath === "function" && typeof ctx.rect === "function" && typeof ctx.clip === "function") {
        ctx.beginPath();
        ctx.rect(-drawW * 0.5, -drawH * 0.5, drawW, drawH);
        ctx.clip();
    }
    ctx.drawImage(media, -drawW * 0.5 + offsetLeft, -drawH * 0.5 + offsetTop, renderedW, renderedH);
}

interface SvgRasterEntry extends SceneImageEntry {
    hash: string;
    rawKey: string | null;
    hasForeignContent: boolean;
    widthPx: number;
    heightPx: number;
    color: string;
    themeEpoch: number;
}

const svgRasterCache = new WeakMap<SVGSVGElement, SvgRasterEntry>();
const dirtySvgs = new WeakSet<SVGSVGElement>();
const decodedSvgImageCache = new TwoGenCache<string, HTMLImageElement>(128);
let sharedXmlSerializer: XMLSerializer | null = null;

function drawInlineSvgElement(
    ctx: CanvasRenderingContext2D,
    svgEl: SVGSVGElement,
    style: CSSStyleDeclaration,
    leftPx: number,
    topPx: number,
    widthPx: number,
    heightPx: number,
    onAsyncReady?: () => void,
    useObservedSvgDirty = false,
): void {
    if (
        typeof XMLSerializer === "undefined" ||
        typeof Image === "undefined" ||
        typeof URL === "undefined" ||
        typeof URL.createObjectURL !== "function"
    ) {
        return;
    }

    const cached = svgRasterCache.get(svgEl);
    const existing = cached && !canRetryImage(cached) ? cached : undefined;
    const colorStr = style.color || "";
    const themeEpoch = getSceneThemeEpoch();
    if (
        useObservedSvgDirty &&
        existing &&
        // HTML descendants of foreignObject have no ownerSVGElement. Their
        // mutations schedule a frame but cannot mark this root via the SVG chain.
        !existing.hasForeignContent &&
        !dirtySvgs.has(svgEl) &&
        existing.widthPx === widthPx &&
        existing.heightPx === heightPx &&
        existing.color === colorStr &&
        existing.themeEpoch === themeEpoch
    ) {
        if (existing.status === "ready" && existing.image) {
            try {
                ctx.drawImage(existing.image, leftPx, topPx, widthPx, heightPx);
            } catch {
            }
        } else if (existing.status === "loading") {
            watchSceneImage(existing, onAsyncReady);
        }
        return;
    }

    const markup = svgEl.outerHTML;
    const rawHtml = typeof markup === "string" ? markup : null;
    const rawKey = rawHtml !== null ? `${widthPx}x${heightPx}|${colorStr}|${rawHtml}` : null;
    if (existing && rawKey !== null && existing.rawKey === rawKey && (!useObservedSvgDirty || existing.themeEpoch === themeEpoch)) {
        dirtySvgs.delete(svgEl);
        if (existing.status === "ready" && existing.image) {
            try {
                ctx.drawImage(existing.image, leftPx, topPx, widthPx, heightPx);
            } catch {
            }
        } else if (existing.status === "loading") {
            watchSceneImage(existing, onAsyncReady);
        }
        return;
    }

    let serialized: string;
    try {
        const clone = svgEl.cloneNode(true) as SVGSVGElement;
        if (!clone.getAttribute("xmlns")) {
            clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
        }
        clone.setAttribute("width", String(widthPx));
        clone.setAttribute("height", String(heightPx));
        // The canvas compositor already paints the root box and applies its
        // opacity. Preserve paint and opacity on descendants inside the image.
        clone.style.setProperty("opacity", "1", "important");
        clone.style.setProperty("background", "none", "important");
        clone.style.setProperty("box-shadow", "none", "important");
        clone.style.setProperty("border", "none", "important");
        if (colorStr && !clone.style.color) {
            clone.style.color = colorStr;
        }
        sharedXmlSerializer ??= new XMLSerializer();
        serialized = sharedXmlSerializer.serializeToString(clone);
    } catch {
        return;
    }

    dirtySvgs.delete(svgEl);
    const hash = `${widthPx}x${heightPx}|${serialized}`;
    if (existing && existing.hash === hash) {
        existing.rawKey = rawKey;
        existing.widthPx = widthPx;
        existing.heightPx = heightPx;
        existing.color = colorStr;
        existing.themeEpoch = themeEpoch;
        if (existing.status === "ready" && existing.image) {
            try {
                ctx.drawImage(existing.image, leftPx, topPx, widthPx, heightPx);
            } catch {
            }
        } else if (existing.status === "loading") {
            watchSceneImage(existing, onAsyncReady);
        }
        return;
    }

    // A different serialization supersedes the pending raster for this node.
    existing?.cancel?.();
    const hasForeignContent = serialized.includes("foreignObject");
    const pooledDecoded = decodedSvgImageCache.get(hash);
    if (pooledDecoded && pooledDecoded.complete && pooledDecoded.naturalWidth > 0 && pooledDecoded.naturalHeight > 0) {
        svgRasterCache.set(svgEl, {
            hash,
            rawKey,
            hasForeignContent,
            widthPx,
            heightPx,
            color: colorStr,
            themeEpoch,
            image: pooledDecoded,
            status: "ready",
            listeners: new Set(),
        });
        try {
            ctx.drawImage(pooledDecoded, leftPx, topPx, widthPx, heightPx);
        } catch {
        }
        return;
    }

    const entry: SvgRasterEntry = {
        hash,
        rawKey,
        hasForeignContent,
        widthPx,
        heightPx,
        color: colorStr,
        themeEpoch,
        image: null,
        status: "loading",
        listeners: new Set(),
    };
    watchSceneImage(entry, onAsyncReady);
    svgRasterCache.set(svgEl, entry);
    loadSceneImage(
        entry,
        serialized,
        () => svgRasterCache.get(svgEl) === entry,
        image => decodedSvgImageCache.set(hash, image),
    );
}

function intersectsClipBounds(
    left: number,
    top: number,
    width: number,
    height: number,
    clipMinX: number,
    clipMinY: number,
    clipMaxX: number,
    clipMaxY: number,
    marginPx = 0,
): boolean {
    return (
        width > 0 &&
        height > 0 &&
        left + width + marginPx > clipMinX &&
        left - marginPx < clipMaxX &&
        top + height + marginPx > clipMinY &&
        top - marginPx < clipMaxY
    );
}

const MAX_CAPTURE_DIM = 3072;
const MAX_CAPTURE_AREA = 8_388_608;
const ROUNDED_MIN_CAPTURE_SCALE = 2.5;
const ROUNDED_MAX_CAPTURE_SCALE = 3.5;
const UNROUNDED_MAX_CAPTURE_DIM = 256;
const UNROUNDED_CAPTURE_SCALE = 0.0625;

export interface SceneCaptureQualityOptions {
    pixelRatio?: number;
    radius?: number;
    sharpness?: number;
}

export function resolveCaptureDimensions(
    sourceWidth: number,
    sourceHeight: number,
    requestedPixelRatio?: number,
    radius?: number,
    sharpness?: number,
): { texWidth: number; texHeight: number } {
    return fitCaptureDimensions(sourceWidth, sourceHeight, requestedPixelRatio, radius, sharpness);
}

function fitCaptureDimensions(
    sourceWidth: number, sourceHeight: number, requestedPixelRatio?: number,
    radius?: number, sharpness?: number, doc?: Document, explicitFloor = 0,
): { texWidth: number; texHeight: number } {
    if (!Number.isFinite(sourceWidth) || !Number.isFinite(sourceHeight) ||
        sourceWidth < 0 || sourceHeight < 0 || sourceWidth > Number.MAX_SAFE_INTEGER ||
        sourceHeight > Number.MAX_SAFE_INTEGER) {
        throw new RangeError("Capture dimensions must be non-negative finite CSS sizes within the safe numeric range");
    }
    const hasExplicitPixelRatio =
        typeof requestedPixelRatio === "number" &&
        Number.isFinite(requestedPixelRatio) &&
        requestedPixelRatio > 0;
    const safeSharpness =
        typeof sharpness === "number" && Number.isFinite(sharpness) && sharpness > 0
            ? Math.min(1, sharpness)
            : 0;
    const isUnrounded =
        !hasExplicitPixelRatio &&
        safeSharpness <= 0 &&
        typeof radius === "number" &&
        Number.isFinite(radius) &&
        radius <= 0;

    if (isUnrounded) {
        const desiredW = Math.max(32, Math.round(sourceWidth * UNROUNDED_CAPTURE_SCALE));
        const desiredH = Math.max(32, Math.round(sourceHeight * UNROUNDED_CAPTURE_SCALE));
        const dimScale = UNROUNDED_MAX_CAPTURE_DIM / Math.max(desiredW, desiredH);
        const fitScale = Math.min(1, dimScale);
        return {
            texWidth: Math.max(2, Math.round(desiredW * fitScale)),
            texHeight: Math.max(2, Math.round(desiredH * fitScale)),
        };
    }

    const dprScale = hasExplicitPixelRatio
        ? Math.min(4, Math.max(0.5, requestedPixelRatio!))
        : automaticCaptureScale(safeSharpness, doc);
    const smallMemory = useSmallMemoryBudget();
    const maxDim =
        safeSharpness > 0
            ? smallMemory
                ? Math.round(SMALL_SCENE_DIMENSION + (4096 - SMALL_SCENE_DIMENSION) * safeSharpness)
                : 4096
            : smallMemory
              ? SMALL_SCENE_DIMENSION
              : hasExplicitPixelRatio
                ? 4096
                : MAX_CAPTURE_DIM;
    const maxArea =
        safeSharpness > 0
            ? Math.round(MAX_CAPTURE_AREA + (16_000_000 - MAX_CAPTURE_AREA) * safeSharpness)
            : hasExplicitPixelRatio
              ? 16_000_000
              : MAX_CAPTURE_AREA;
    const desiredW = Math.max(2, Math.round(sourceWidth * dprScale));
    const desiredH = Math.max(2, Math.round(sourceHeight * dprScale));
    const dimScale = maxDim / Math.max(desiredW, desiredH);
    const areaScale = Math.sqrt(maxArea / Math.max(1, desiredW * desiredH));
    const fitScale = Math.min(1, dimScale, areaScale);
    const width = desiredW * fitScale;
    const height = desiredH * fitScale;
    let texWidth = Math.max(2, Math.round(width));
    let texHeight = Math.max(2, Math.round(height));
    // Independent rounding can exceed the hard area budget by a pixel row.
    if (texWidth * texHeight > maxArea) {
        texWidth = Math.floor(width);
        texHeight = Math.floor(height);
    }
    // An explicit lease can fit more pixels under a different area or
    // dimension cap, even when its requested scale is lower.
    if (explicitFloor && (!hasExplicitPixelRatio || safeSharpness)) {
        const fixed = resolveCaptureDimensions(sourceWidth, sourceHeight, explicitFloor);
        if (fixed.texWidth * fixed.texHeight > texWidth * texHeight) return fixed;
    }
    return { texWidth, texHeight };
}

function isOpaqueBackground(color: string | undefined): boolean {
    if (!color || color === "rgba(0, 0, 0, 0)" || color === "transparent") return false;
    return parseCssColorToRgbaReadonly(color)?.[3] === 1;
}

function getCssColorLuminance(color: string | undefined): number | null {
    if (!color) return null;
    const parsed = parseCssColorToRgbaReadonly(color);
    if (parsed) {
        return 0.299 * parsed[0] + 0.587 * parsed[1] + 0.114 * parsed[2];
    }
    const match = RGB_FALLBACK_PATTERN.exec(color.trim());
    if (!match) return null;
    const red = Number.parseFloat(match[1]) / 255;
    const green = Number.parseFloat(match[2]) / 255;
    const blue = Number.parseFloat(match[3]) / 255;
    if (!Number.isFinite(red) || !Number.isFinite(green) || !Number.isFinite(blue)) return null;
    return 0.299 * red + 0.587 * green + 0.114 * blue;
}

function isDarkColorScheme(source: HTMLElement, rootStyle: CSSStyleDeclaration): boolean {
    const scheme = (rootStyle.colorScheme || "").toLowerCase();
    if (scheme.includes("dark") && !scheme.startsWith("light")) return true;
    if (scheme.startsWith("light") && !scheme.includes("dark")) return false;
    const ancestorTheme = source.closest?.("[data-theme]")?.getAttribute("data-theme")?.trim().toLowerCase();
    if (ancestorTheme === "dark") return true;
    if (ancestorTheme === "light") return false;
    if (source.classList.contains("dark")) return true;
    if (source.classList.contains("light")) return false;
    const doc = source.ownerDocument;
    const view = doc.defaultView ?? window;
    if (doc.documentElement) {
        const docEl = doc.documentElement;
        const docScheme = (view.getComputedStyle(docEl).colorScheme || "").toLowerCase();
        if (docScheme.includes("dark") && !docScheme.startsWith("light")) return true;
        if (docScheme.startsWith("light") && !docScheme.includes("dark")) return false;
        if (
            docEl.classList.contains("dark") ||
            docEl.getAttribute("data-theme") === "dark" ||
            doc.body?.classList.contains("dark") ||
            doc.body?.getAttribute("data-theme") === "dark"
        ) {
            return true;
        }
        if (
            docEl.classList.contains("light") ||
            docEl.getAttribute("data-theme") === "light" ||
            doc.body?.classList.contains("light") ||
            doc.body?.getAttribute("data-theme") === "light"
        ) {
            return false;
        }
    }
    const inkLuma = getCssColorLuminance(rootStyle.color);
    if (inkLuma !== null) {
        if (inkLuma < 0.35) return false;
        if (inkLuma > 0.65) return true;
    }
    if (typeof view.matchMedia === "function") {
        let query = darkSchemeQueries.get(doc);
        if (!query) {
            query = view.matchMedia("(prefers-color-scheme: dark)");
            darkSchemeQueries.set(doc, query);
        }
        return query.matches;
    }
    return false;
}

const darkSchemeQueries = new WeakMap<Document, MediaQueryList>();

export interface CaptureBackdropSource {
    canvas: HTMLCanvasElement;
    element?: HTMLElement | null;
}

export function captureDomToCanvas(
    source: HTMLElement,
    canvas: HTMLCanvasElement,
    range: Range,
    pixelRatio?: number,
    radius?: number,
    backdropOverride?: CaptureBackdropSource | null,
    onAsyncAssetReady?: () => void,
    sharpness?: number,
    useObservedSvgDirty = false,
): boolean {
    return rasterizeScene(source, canvas, range, pixelRatio, radius, backdropOverride,
        onAsyncAssetReady, sharpness, useObservedSvgDirty);
}

function needsOpacityGroup(element: Element, style: CSSStyleDeclaration, visible: boolean): boolean {
    const first = element.firstElementChild;
    const tag = element.tagName;
    const media = tag === "CANVAS" || tag === "IMG" || tag === "VIDEO" || isSvgRoot(element);
    // Replaced content can overlap its own background even without child nodes.
    if (!media && first?.nextElementSibling) return true;
    // A wrapper with a single child and no paint of its own can pass alpha through.
    if (!visible) return false;
    if (!media && element.firstChild !== element.lastChild) return true;
    const color = style.backgroundColor;
    const solid = color && color !== "rgba(0, 0, 0, 0)" && color !== "transparent";
    const image = style.backgroundImage;
    const hasImage = image && image !== "none";
    // Even an empty leaf can paint over itself (border, shadows or stacked fills).
    if (media || element.firstChild) {
        if (solid || hasImage) return true;
    } else if (hasImage && (solid || getCachedBackgroundLayers(image).length > 1)) {
        return true;
    }
    return Boolean(
        (style.boxShadow && style.boxShadow !== "none") ||
        Number.parseFloat(style.borderTopWidth) || Number.parseFloat(style.borderRightWidth) ||
        Number.parseFloat(style.borderBottomWidth) || Number.parseFloat(style.borderLeftWidth)
    );
}

interface OpacityLayer {
    canvas: HTMLCanvasElement;
    ctx: CanvasRenderingContext2D;
    x: number;
    y: number;
    alpha: number;
    inherited: number;
    cumulative: number;
}

// Reuse one transparent surface per active depth within this paint only.
// The clip, not the element box, bounds descendants with visible overflow.
function prepareOpacityLayer(
    layers: OpacityLayer[], depth: number, destination: CanvasRenderingContext2D,
    x: number, y: number, width: number, height: number,
): OpacityLayer | null {
    if (depth >= 4 || !(width > 0 && height > 0)) return null;
    let pixels = width * height;
    for (let i = 0; i < layers.length; i++) {
        if (i !== depth) pixels += layers[i].canvas.width * layers[i].canvas.height;
    }
    const budget = useSmallMemoryBudget() ? 2 * SMALL_SCENE_DIMENSION ** 2 : 2 * MAX_CAPTURE_AREA;
    // Idle surfaces from a previous, deeper subtree must not crowd out this group.
    while (pixels > budget && layers.length > depth + 1) {
        const idle = layers.pop()!.canvas;
        pixels -= idle.width * idle.height;
        resizeCanvas(idle, 0, 0);
    }
    if (pixels > budget) return null;
    let layer = layers[depth];
    if (!layer) {
        const canvas = destination.canvas?.ownerDocument?.createElement("canvas");
        if (!canvas) return null;
        let ctx: CanvasRenderingContext2D | null;
        try {
            ctx = canvas.getContext("2d");
        } catch {
            return null;
        }
        if (!ctx || ctx === destination || layers.some(item => item.ctx === ctx)) return null;
        layer = { canvas, ctx, x, y, alpha: 1, inherited: 1, cumulative: 1 };
        layers.push(layer);
    }
    const { canvas, ctx } = layer;
    if (canvas.width === width && canvas.height === height) {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, width, height);
    } else {
        resizeCanvas(canvas, width, height);
    }
    layer.x = x;
    layer.y = y;
    return layer;
}

interface SourceSize {
    width: number;
    height: number;
}

function rasterizeScene(
    ...args: [...Parameters<typeof captureDomToCanvas>, canPaint?: () => boolean, explicitFloor?: number, size?: SourceSize]
): boolean {
    const layers: OpacityLayer[] = [];
    try {
        return paintScene(layers, ...args);
    } finally {
        for (const layer of layers) resizeCanvas(layer.canvas, 0, 0);
    }
}

function paintScene(
    layers: OpacityLayer[],
    source: HTMLElement,
    canvas: HTMLCanvasElement,
    range: Range,
    pixelRatio?: number,
    radius?: number,
    backdropOverride?: CaptureBackdropSource | null,
    onAsyncAssetReady?: () => void,
    sharpness?: number,
    useObservedSvgDirty = false,
    canPaint?: () => boolean,
    explicitFloor = 0,
    size?: SourceSize,
): boolean {
    const imageFrame = beginImageFrame(canvas, onAsyncAssetReady);
    const sourceRect = source.getBoundingClientRect();
    // A synchronous layout hook can release the canvas before we resize it.
    if (canPaint && !canPaint()) return false;
    if (sourceRect.width < 2 || sourceRect.height < 2) return false;
    const overrideElement = backdropOverride?.element;
    const overrideRect =
        backdropOverride?.canvas &&
        backdropOverride.canvas.width > 0 &&
        backdropOverride.canvas.height > 0 &&
        overrideElement?.isConnected
            ? overrideElement.getBoundingClientRect()
            : null;

    if (size) {
        size.width = sourceRect.width;
        size.height = sourceRect.height;
    }
    const { texWidth, texHeight } = fitCaptureDimensions(
        sourceRect.width, sourceRect.height, pixelRatio, radius, sharpness, source.ownerDocument, explicitFloor,
    );
    resizeCanvas(canvas, texWidth, texHeight);

    const destination = canvas.getContext("2d");
    if (!destination) return false;
    let ctx = destination;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";

    const view = source.ownerDocument.defaultView ?? window;
    const rootStyle = view.getComputedStyle(source);
    const backdropLayers: Array<{
        element: HTMLElement;
        bgColor: string;
        bgImage: string;
        style: CSSStyleDeclaration;
    }> = [];
    let cursor: HTMLElement | null = source;
    let foundOpaque = false;
    while (cursor) {
        const style = cursor === source ? rootStyle : view.getComputedStyle(cursor);
        if (style.visibility === "hidden" || style.visibility === "collapse") {
            cursor = cursor.parentElement;
            continue;
        }
        const bgColor = style.backgroundColor;
        const bgImage = style.backgroundImage;
        const hasBgColor = Boolean(
            bgColor && bgColor !== "rgba(0, 0, 0, 0)" && bgColor !== "transparent",
        );
        const hasBgImage = Boolean(bgImage && bgImage !== "none");
        if (hasBgColor || hasBgImage) {
            backdropLayers.push({
                element: cursor,
                bgColor: hasBgColor ? bgColor : "",
                bgImage: hasBgImage ? bgImage : "",
                style,
            });
        }
        if (isOpaqueBackground(bgColor)) {
            foundOpaque = true;
            break;
        }
        cursor = cursor.parentElement;
    }

    const scaleX = texWidth / sourceRect.width;
    const scaleY = texHeight / sourceRect.height;

    ctx.setTransform(scaleX, 0, 0, scaleY, 0, 0);
    ctx.globalAlpha = 1;
    if (!foundOpaque) {
        ctx.fillStyle = isDarkColorScheme(source, rootStyle) ? "#0b0f19" : "#f3f2f6";
        ctx.fillRect(0, 0, sourceRect.width, sourceRect.height);
    }
    for (let index = backdropLayers.length - 1; index >= 0; index--) {
        const layer = backdropLayers[index]!;
        if (layer.bgColor) {
            ctx.fillStyle = toCanvasCssColor(layer.bgColor);
            ctx.fillRect(0, 0, sourceRect.width, sourceRect.height);
        }
        if (layer.bgImage) {
            let bgX = 0;
            let bgY = 0;
            let bgW = sourceRect.width;
            let bgH = sourceRect.height;
            if (layer.element !== source) {
                const ancestorRect = layer.element.getBoundingClientRect();
                if (ancestorRect.width > 0 && ancestorRect.height > 0) {
                    bgX = ancestorRect.left - sourceRect.left;
                    bgY = ancestorRect.top - sourceRect.top;
                    bgW = ancestorRect.width;
                    bgH = ancestorRect.height;
                }
            }
            drawBackgroundImageLayers(
                ctx,
                layer.bgImage,
                bgX,
                bgY,
                bgW,
                bgH,
                0,
                layer.style,
                onAsyncAssetReady,
                imageFrame,
            );
        }
    }

    if (
        backdropOverride?.canvas &&
        backdropOverride.canvas.width > 0 &&
        backdropOverride.canvas.height > 0 &&
        isCanvasOriginClean(backdropOverride.canvas, ctx, source.ownerDocument)
    ) {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        const overrideCanvas = backdropOverride.canvas;
        if (overrideRect) {
            if (overrideRect.width >= 2 && overrideRect.height >= 2) {
                const overlapLeft = Math.max(sourceRect.left, overrideRect.left);
                const overlapTop = Math.max(sourceRect.top, overrideRect.top);
                const overlapRight = Math.min(sourceRect.right, overrideRect.right);
                const overlapBottom = Math.min(sourceRect.bottom, overrideRect.bottom);
                if (overlapRight > overlapLeft && overlapBottom > overlapTop) {
                    const srcX =
                        ((overlapLeft - overrideRect.left) / overrideRect.width) * overrideCanvas.width;
                    const srcY =
                        ((overlapTop - overrideRect.top) / overrideRect.height) * overrideCanvas.height;
                    const srcW =
                        ((overlapRight - overlapLeft) / overrideRect.width) * overrideCanvas.width;
                    const srcH =
                        ((overlapBottom - overlapTop) / overrideRect.height) * overrideCanvas.height;
                    const dstX = ((overlapLeft - sourceRect.left) / sourceRect.width) * texWidth;
                    const dstY = ((overlapTop - sourceRect.top) / sourceRect.height) * texHeight;
                    const dstW = ((overlapRight - overlapLeft) / sourceRect.width) * texWidth;
                    const dstH = ((overlapBottom - overlapTop) / sourceRect.height) * texHeight;
                    try {
                        ctx.drawImage(overrideCanvas, srcX, srcY, srcW, srcH, dstX, dstY, dstW, dstH);
                    } catch {
                    }
                }
            }
        } else if (!overrideElement) {
            try {
                ctx.drawImage(overrideCanvas, 0, 0, texWidth, texHeight);
            } catch {
            }
        }
        ctx.setTransform(scaleX, 0, 0, scaleY, 0, 0);
    }

    let clipMinX = 0;
    let clipMinY = 0;
    let clipMaxX = sourceRect.width;
    let clipMaxY = sourceRect.height;
    let currentOpacity = 1;
    let depth = 0;
    let groupOpacity = 1;
    let textLayouts: SceneTextLayouts | null | undefined;
    let activeTextFont = "";
    let activeTextLetterSpacing: string | null = null;
    let activeTextAlign = "";
    let activeTextBaseline = "";
    let activeTextFill: string | CanvasGradient | CanvasPattern | null = null;
    let activeGlobalAlpha = -1;

    const resetPaintState = () => {
        activeGlobalAlpha = -1;
        activeTextFont = activeTextAlign = activeTextBaseline = "";
        activeTextLetterSpacing = activeTextFill = null;
        textLayouts = undefined;
    };

    const clipTextStateStack: Array<
        [number, string, string | null, string, string, string | CanvasGradient | CanvasPattern | null]
    > = [];
    const borderMetrics: ResolvedBorderMetrics = {
        topW: 0,
        rightW: 0,
        bottomW: 0,
        leftW: 0,
        topStyle: "",
        rightStyle: "",
        bottomStyle: "",
        leftStyle: "",
    };

    const POP_CLIP_SENTINEL = 0 as const;
    const POP_OPACITY_SENTINEL = 1 as const;
    const POP_GROUP_SENTINEL = 2 as const;
    const stack: Array<Element | typeof POP_CLIP_SENTINEL | typeof POP_OPACITY_SENTINEL | typeof POP_GROUP_SENTINEL> = [source];
    const clipRestoreBounds: number[] = [];
    const opacityRestoreStack: number[] = [];
    while (stack.length > 0) {
        const entry = stack.pop()!;
        if (entry === POP_GROUP_SENTINEL) {
            const group = layers[--depth];
            const parent = layers[depth - 1];
            ctx = parent?.ctx ?? destination;
            ctx.save();
            try {
                ctx.setTransform(1, 0, 0, 1, 0, 0);
                ctx.globalAlpha = group.alpha;
                ctx.drawImage(group.canvas, group.x - (parent?.x ?? 0), group.y - (parent?.y ?? 0));
            } finally {
                ctx.restore();
            }
            currentOpacity = group.inherited;
            groupOpacity = group.cumulative;
            resetPaintState();
            continue;
        }
        if (entry === POP_CLIP_SENTINEL) {
            ctx.restore();
            const restoredText = clipTextStateStack.pop();
            if (restoredText) {
                activeGlobalAlpha = restoredText[0];
                activeTextFont = restoredText[1];
                activeTextLetterSpacing = restoredText[2];
                activeTextAlign = restoredText[3];
                activeTextBaseline = restoredText[4];
                activeTextFill = restoredText[5];
            }
            clipMaxY = clipRestoreBounds.pop()!;
            clipMaxX = clipRestoreBounds.pop()!;
            clipMinY = clipRestoreBounds.pop()!;
            clipMinX = clipRestoreBounds.pop()!;
            continue;
        }
        if (entry === POP_OPACITY_SENTINEL) {
            currentOpacity = opacityRestoreStack.pop()!;
            continue;
        }
        const element = entry;
        const tagName = element.tagName;
        if (element !== source) {
            if (
                tagName === "SCRIPT" ||
                tagName === "STYLE" ||
                tagName === "NOSCRIPT" ||
                tagName === "TEMPLATE" ||
                tagName === "LINK" ||
                tagName === "META" ||
                tagName === "HEAD" ||
                element.hasAttribute("data-lg-surface") ||
                element.hasAttribute("hidden")
            ) {
                continue;
            }
        }

        const style = element === source ? rootStyle : view.getComputedStyle(element);
        if (style.display === "none") continue;
        const rawOwnOpacity = element === source ? 1 : Number.parseFloat(style.opacity || "1");
        const ownOpacity = Number.isFinite(rawOwnOpacity) ? Math.min(1, Math.max(0, rawOwnOpacity)) : 1;
        let opacity = currentOpacity * ownOpacity;
        if (!(groupOpacity * opacity > 0.01)) continue;
        // Visibility is inherited but descendants can override it. Keep clipping
        // and opacity on hidden containers without drawing their own box or text.
        const visible = style.visibility !== "hidden" && style.visibility !== "collapse";
        if (!visible && !element.firstElementChild) continue;

        let elementRect = element === source ? sourceRect : undefined;
        const hasChildNodes = element.firstChild !== null;

        let clipsX = false;
        let clipsY = false;
        let clipsOverflow = false;
        let clippedNextMinX = clipMinX;
        let clippedNextMinY = clipMinY;
        let clippedNextMaxX = clipMaxX;
        let clippedNextMaxY = clipMaxY;
        if (element !== source && (hasChildNodes || tagName === "IMG" || tagName === "VIDEO" ||
            tagName === "CANVAS" || tagName === "svg" || tagName === "SVG")) {
            const overflow = style.overflow || "";
            const overflowSeparator = overflow.indexOf(" ");
            clipsX = isOverflowClipped(
                style.overflowX || (overflowSeparator < 0 ? overflow : overflow.slice(0, overflowSeparator)),
            );
            clipsY = isOverflowClipped(
                style.overflowY || (overflowSeparator < 0 ? overflow : overflow.slice(overflowSeparator + 1)),
            );
            clipsOverflow = clipsX || clipsY;
            if (clipsOverflow) {
                const clipRect = elementRect ??= element.getBoundingClientRect();
                const clipLeft = clipRect.left - sourceRect.left;
                const clipTop = clipRect.top - sourceRect.top;
                if (clipsX) {
                    clippedNextMinX = Math.max(clipMinX, clipLeft);
                    clippedNextMaxX = Math.min(clipMaxX, clipLeft + clipRect.width);
                }
                if (clipsY) {
                    clippedNextMinY = Math.max(clipMinY, clipTop);
                    clippedNextMaxY = Math.min(clipMaxY, clipTop + clipRect.height);
                }
            }
        }

        // Transparent single-child wrappers can defer isolation to this node.
        if (opacity < 1 && needsOpacityGroup(element, style, visible)) {
            // Overflow clips descendants, but a shadow or filter can extend
            // the group's own paint beyond its border. Keep the parent clip then.
            const bounded = (clipsOverflow || !hasChildNodes) &&
                (!style.boxShadow || style.boxShadow === "none") && (!style.filter || style.filter === "none");
            if (bounded && !hasChildNodes) {
                const box = elementRect ??= element.getBoundingClientRect();
                const left = box.left - sourceRect.left;
                const top = box.top - sourceRect.top;
                clippedNextMinX = Math.max(clipMinX, left);
                clippedNextMinY = Math.max(clipMinY, top);
                clippedNextMaxX = Math.min(clipMaxX, left + box.width);
                clippedNextMaxY = Math.min(clipMaxY, top + box.height);
            }
            const x = Math.floor((bounded ? clippedNextMinX : clipMinX) * scaleX);
            const y = Math.floor((bounded ? clippedNextMinY : clipMinY) * scaleY);
            const right = Math.ceil((bounded ? clippedNextMaxX : clipMaxX) * scaleX);
            const bottom = Math.ceil((bounded ? clippedNextMaxY : clipMaxY) * scaleY);
            const group = prepareOpacityLayer(layers, depth, destination, x, y,
                Math.min(texWidth, right) - x, Math.min(texHeight, bottom) - y);
            if (group) {
                group.alpha = opacity;
                group.inherited = currentOpacity;
                group.cumulative = groupOpacity;
                groupOpacity *= opacity;
                currentOpacity = opacity = 1;
                depth++;
                stack.push(POP_GROUP_SENTINEL);
                ctx = group.ctx;
                ctx.setTransform(scaleX, 0, 0, scaleY, -x, -y);
                ctx.imageSmoothingQuality = "high";
                resetPaintState();
            }
        }

        let elementCornerRadii: CornerRadii | undefined;

        if (visible && element !== source) {
            const bgColor = style.backgroundColor;
            const bgImage = style.backgroundImage;
            const boxShadowRaw = style.boxShadow;
            const hasSolidColor = Boolean(
                bgColor && bgColor !== "rgba(0, 0, 0, 0)" && bgColor !== "transparent",
            );
            const hasBgImage = Boolean(bgImage && bgImage !== "none");
            const hasGradientCandidate =
                hasBgImage && (bgImage.includes("gradient(") || bgImage.includes("url("));

            let hasSolidBg = hasSolidColor;
            let hasGradientBg = hasGradientCandidate;
            if (hasSolidColor || hasGradientCandidate) {
                if (isTextBackgroundClip(style)) {
                    hasSolidBg = false;
                    hasGradientBg = false;
                }
            }

            const parsedShadows =
                boxShadowRaw && boxShadowRaw !== "none" ? parseCssBoxShadows(boxShadowRaw) : EMPTY_BOX_SHADOWS;
            const topStyle = style.borderTopStyle;
            const rightStyle = style.borderRightStyle;
            const bottomStyle = style.borderBottomStyle;
            const leftStyle = style.borderLeftStyle;
            const btW = style.borderTopWidth;
            const brW = style.borderRightWidth;
            const bbW = style.borderBottomWidth;
            const blW = style.borderLeftWidth;
            const topW =
                btW !== "0px" && btW !== "" && btW !== "0" && topStyle !== "none" && topStyle !== "hidden"
                    ? Number.parseFloat(btW) || 0
                    : 0;
            const rightW =
                brW !== "0px" && brW !== "" && brW !== "0" && rightStyle !== "none" && rightStyle !== "hidden"
                    ? Number.parseFloat(brW) || 0
                    : 0;
            const bottomW =
                bbW !== "0px" && bbW !== "" && bbW !== "0" && bottomStyle !== "none" && bottomStyle !== "hidden"
                    ? Number.parseFloat(bbW) || 0
                    : 0;
            const leftW =
                blW !== "0px" && blW !== "" && blW !== "0" && leftStyle !== "none" && leftStyle !== "hidden"
                    ? Number.parseFloat(blW) || 0
                    : 0;
            const hasBorder = topW > 0 || rightW > 0 || bottomW > 0 || leftW > 0;
            if (hasBorder) {
                borderMetrics.topW = topW;
                borderMetrics.rightW = rightW;
                borderMetrics.bottomW = bottomW;
                borderMetrics.leftW = leftW;
                borderMetrics.topStyle = topStyle;
                borderMetrics.rightStyle = rightStyle;
                borderMetrics.bottomStyle = bottomStyle;
                borderMetrics.leftStyle = leftStyle;
            }

            if (hasSolidBg || hasGradientBg || parsedShadows.length > 0 || hasBorder) {
                const bgRect = elementRect ??= element.getBoundingClientRect();
                const left = bgRect.left - sourceRect.left;
                const top = bgRect.top - sourceRect.top;
                const blurPx = parseCssBlurPx(style.filter);
                let shadowMargin = blurPx * 2;
                let hasOuterShadow = false;
                let hasInsetShadow = false;
                for (let index = 0; index < parsedShadows.length; index++) {
                    const shadowItem = parsedShadows[index]!;
                    if (shadowItem.inset) {
                        hasInsetShadow = true;
                    } else {
                        hasOuterShadow = true;
                        shadowMargin = Math.max(
                            shadowMargin,
                            shadowItem.blur * 2 + shadowItem.spread + Math.max(Math.abs(shadowItem.offsetX), Math.abs(shadowItem.offsetY)),
                        );
                    }
                }
                if (
                    intersectsClipBounds(
                        left,
                        top,
                        bgRect.width,
                        bgRect.height,
                        clipMinX,
                        clipMinY,
                        clipMaxX,
                        clipMaxY,
                        shadowMargin,
                    )
                ) {
                    const cornerRadii = elementCornerRadii = parseElementCornerRadii(
                        style,
                        bgRect.width,
                        bgRect.height,
                    );
                    if (
                        hasSolidBg &&
                        !hasGradientBg &&
                        parsedShadows.length === 0 &&
                        !hasBorder &&
                        blurPx === 0
                    ) {
                        if (activeGlobalAlpha !== opacity) {
                            ctx.globalAlpha = opacity;
                            activeGlobalAlpha = opacity;
                        }
                        const solidFill = toCanvasCssColor(bgColor);
                        if (activeTextFill !== solidFill) {
                            ctx.fillStyle = solidFill;
                            activeTextFill = solidFill;
                        }
                        fillRoundedOrRect(ctx, left, top, bgRect.width, bgRect.height, cornerRadii);
                    } else {
                        ctx.save();
                        ctx.globalAlpha = opacity;
                        if (blurPx > 0 && "filter" in ctx) {
                            ctx.filter = `blur(${blurPx}px)`;
                        }
                        if (hasOuterShadow) {
                            drawBoxShadows(ctx, parsedShadows, left, top, bgRect.width, bgRect.height, cornerRadii, false, scaleX, scaleY);
                        }
                        if (hasSolidBg) {
                            ctx.fillStyle = toCanvasCssColor(bgColor);
                            fillRoundedOrRect(ctx, left, top, bgRect.width, bgRect.height, cornerRadii);
                        }
                        if (hasGradientBg) {
                            drawBackgroundImageLayers(
                                ctx,
                                bgImage,
                                left,
                                top,
                                bgRect.width,
                                bgRect.height,
                                cornerRadii,
                                style,
                                onAsyncAssetReady,
                                imageFrame,
                            );
                        }
                        if (hasInsetShadow) {
                            drawBoxShadows(ctx, parsedShadows, left, top, bgRect.width, bgRect.height, cornerRadii, true, scaleX, scaleY);
                        }
                        if (hasBorder) {
                            drawElementBorder(ctx, style, left, top, bgRect.width, bgRect.height, cornerRadii, borderMetrics);
                        }
                        ctx.restore();
                    }
                }
            }
        }

        if (style.contentVisibility === "hidden") continue;

        // Adopted nodes retain their creation realm's prototype.
        const isInlineSvg = (tagName === "svg" || tagName === "SVG") && isSvgRoot(element);
        const isCanvasEl = tagName === "CANVAS" && isHtmlMedia(element, "canvas");
        const isVideoEl = tagName === "VIDEO" && isHtmlMedia(element, "video");
        if (!visible && (isInlineSvg || isCanvasEl || isVideoEl)) continue;
        const readyImg =
            visible && tagName === "IMG" &&
            isHtmlMedia(element, "img") &&
            element.complete &&
            element.naturalWidth > 0
                ? element
                : null;
        const readyVideo =
            !readyImg &&
            isVideoEl &&
            element.readyState >= 2 &&
            element.videoWidth > 0 &&
            element.videoHeight > 0
                ? element
                : null;
        const readyMedia = readyImg ?? readyVideo;
        if (clipsOverflow && (clippedNextMaxX <= clippedNextMinX || clippedNextMaxY <= clippedNextMinY)) {
            continue;
        }

        if (readyMedia) {
            let drawMediaTarget: HTMLImageElement | HTMLVideoElement | null = readyMedia;
            if (readyImg) {
                const mediaUrl = readyImg.currentSrc || readyImg.src || "";
                if (!hasCorsAttribute(readyImg) && isCrossOriginMediaUrl(mediaUrl, source.ownerDocument)) {
                    const baseUrl = (canvas.ownerDocument ?? source.ownerDocument ?? document).baseURI;
                    drawMediaTarget = resolveCorsSafeImage(mediaUrl, baseUrl, imageFrame, onAsyncAssetReady);
                }
            } else if (readyVideo) {
                const mediaUrl = readyVideo.currentSrc || readyVideo.src || "";
                if (!hasCorsAttribute(readyVideo) && isCrossOriginMediaUrl(mediaUrl, source.ownerDocument)) {
                    drawMediaTarget = null;
                }
            }
            if (drawMediaTarget) {
                const natW = readyImg ? (drawMediaTarget as HTMLImageElement).naturalWidth : readyVideo!.videoWidth;
                const natH = readyImg ? (drawMediaTarget as HTMLImageElement).naturalHeight : readyVideo!.videoHeight;
                const mediaRect = elementRect ??= element.getBoundingClientRect();
                const mediaLeft = mediaRect.left - sourceRect.left;
                const mediaTop = mediaRect.top - sourceRect.top;
                if (
                    natW > 0 &&
                    natH > 0 &&
                    intersectsClipBounds(
                        mediaLeft,
                        mediaTop,
                        mediaRect.width,
                        mediaRect.height,
                        clipMinX,
                        clipMinY,
                        clipMaxX,
                        clipMaxY,
                    )
                ) {
                    const transformStr = style.transform;
                    const hasOwnTransform = Boolean(transformStr && transformStr !== "none");
                    const baseW = hasOwnTransform
                        ? ((element as HTMLElement).offsetWidth || mediaRect.width)
                        : mediaRect.width;
                    const baseH = hasOwnTransform
                        ? ((element as HTMLElement).offsetHeight || mediaRect.height)
                        : mediaRect.height;
                    const cx = mediaLeft + mediaRect.width * 0.5;
                    const cy = mediaTop + mediaRect.height * 0.5;
                    const mediaCornerRadii = parseElementCornerRadii(style, baseW, baseH);
                    const hasMediaCornerRadius =
                        typeof mediaCornerRadii === "number"
                            ? mediaCornerRadii > 0.5
                            : Math.max(
                                  mediaCornerRadii[0],
                                  mediaCornerRadii[1],
                                  mediaCornerRadii[2],
                                  mediaCornerRadii[3],
                              ) > 0.5;
                    ctx.save();
                    ctx.globalAlpha = opacity;
                    ctx.translate(cx, cy);
                    if (hasOwnTransform) {
                        if (transformStr.startsWith("matrix(") && transformStr.endsWith(")")) {
                            const comma1 = transformStr.indexOf(",", 7);
                            const comma2 = comma1 >= 0 ? transformStr.indexOf(",", comma1 + 1) : -1;
                            const comma3 = comma2 >= 0 ? transformStr.indexOf(",", comma2 + 1) : -1;
                            const comma4 = comma3 >= 0 ? transformStr.indexOf(",", comma3 + 1) : -1;
                            if (comma4 >= 0) {
                                const ma = Number.parseFloat(transformStr.slice(7, comma1));
                                const mb = Number.parseFloat(transformStr.slice(comma1 + 1, comma2));
                                const mc = Number.parseFloat(transformStr.slice(comma2 + 1, comma3));
                                const md = Number.parseFloat(transformStr.slice(comma3 + 1, comma4));
                                if (Number.isFinite(ma) && Number.isFinite(mb) && Number.isFinite(mc) && Number.isFinite(md)) {
                                    ctx.transform(ma, mb, mc, md, 0, 0);
                                }
                            }
                        } else if (typeof DOMMatrixReadOnly === "function") {
                            try {
                                const matrix = new DOMMatrixReadOnly(transformStr);
                                ctx.transform(matrix.a, matrix.b, matrix.c, matrix.d, 0, 0);
                            } catch {
                            }
                        }
                    }
                    if (
                        hasMediaCornerRadius &&
                        traceRoundedOrRectPath(ctx, -baseW * 0.5, -baseH * 0.5, baseW, baseH, mediaCornerRadii)
                    ) {
                        ctx.clip();
                    }
                    try {
                        drawMediaElementFitted(ctx, drawMediaTarget, natW, natH, style, baseW, baseH);
                    } catch {
                    }
                    ctx.restore();
                }
            }
        } else if (isInlineSvg) {
            const svgRect = elementRect ??= element.getBoundingClientRect();
            if (canPaint && !canPaint()) return false;
            const svgLeft = svgRect.left - sourceRect.left;
            const svgTop = svgRect.top - sourceRect.top;
            if (
                intersectsClipBounds(
                    svgLeft,
                    svgTop,
                    svgRect.width,
                    svgRect.height,
                    clipMinX,
                    clipMinY,
                    clipMaxX,
                    clipMaxY,
                )
            ) {
                ctx.save();
                ctx.globalAlpha = opacity;
                drawInlineSvgElement(
                    ctx,
                    element,
                    style,
                    svgLeft,
                    svgTop,
                    svgRect.width,
                    svgRect.height,
                    onAsyncAssetReady,
                    useObservedSvgDirty,
                );
                ctx.restore();
            }
        } else if (isCanvasEl) {
            if (
                element !== canvas &&
                !element.classList.contains("lg-webgl-canvas") &&
                element.width > 0 &&
                element.height > 0
            ) {
                const canvasRect = elementRect ??= element.getBoundingClientRect();
                const canvasLeft = canvasRect.left - sourceRect.left;
                const canvasTop = canvasRect.top - sourceRect.top;
                if (
                    intersectsClipBounds(
                        canvasLeft,
                        canvasTop,
                        canvasRect.width,
                        canvasRect.height,
                        clipMinX,
                        clipMinY,
                        clipMaxX,
                        clipMaxY,
                    ) &&
                    isCanvasOriginClean(element, ctx, source.ownerDocument)
                ) {
                    ctx.save();
                    ctx.globalAlpha = opacity;
                    const canvasCornerRadii = parseElementCornerRadii(
                        style,
                        canvasRect.width,
                        canvasRect.height,
                    );
                    if (
                        typeof ctx.clip === "function" &&
                        traceRoundedOrRectPath(
                            ctx,
                            canvasLeft,
                            canvasTop,
                            canvasRect.width,
                            canvasRect.height,
                            canvasCornerRadii,
                        )
                    ) {
                        ctx.clip();
                    }
                    try {
                        ctx.drawImage(
                            element,
                            canvasLeft,
                            canvasTop,
                            canvasRect.width,
                            canvasRect.height,
                        );
                    } catch {
                    }
                    ctx.restore();
                }
            }
        } else if (!isVideoEl) {
            if (clipsOverflow && element.firstChild !== null) {
                const clipRect = elementRect!;
                if (
                    typeof ctx.save === "function" &&
                    typeof ctx.restore === "function" &&
                    typeof ctx.clip === "function"
                ) {
                    ctx.save();
                    const traced = clipsX && clipsY && traceRoundedOrRectPath(
                        ctx,
                        clipRect.left - sourceRect.left,
                        clipRect.top - sourceRect.top,
                        clipRect.width,
                        clipRect.height,
                        elementCornerRadii ?? parseElementCornerRadii(style, clipRect.width, clipRect.height),
                    );
                    if (!traced && typeof ctx.beginPath === "function" && typeof ctx.rect === "function") {
                        ctx.beginPath();
                        ctx.rect(
                            clippedNextMinX, clippedNextMinY,
                            clippedNextMaxX - clippedNextMinX, clippedNextMaxY - clippedNextMinY,
                        );
                    }
                    ctx.clip();
                    clipTextStateStack.push([
                        activeGlobalAlpha,
                        activeTextFont,
                        activeTextLetterSpacing,
                        activeTextAlign,
                        activeTextBaseline,
                        activeTextFill,
                    ]);
                    clipRestoreBounds.push(clipMinX, clipMinY, clipMaxX, clipMaxY);
                    stack.push(POP_CLIP_SENTINEL);
                    clipMinX = clippedNextMinX;
                    clipMinY = clippedNextMinY;
                    clipMaxX = clippedNextMaxX;
                    clipMaxY = clippedNextMaxY;
                }
            }
            let elementFont: string | undefined;
            let elementLetterSpacing: string | undefined;
            let elementTextTransform: string | undefined;
            let elementWhiteSpace: string | undefined;
            for (let node = visible ? element.firstChild : null; node; node = node.nextSibling) {
                if (node.nodeType !== Node.TEXT_NODE || !node.textContent) continue;
                const rawText = node.textContent;
                let start = 0;
                let end = rawText.length;
                while (start < end && rawText.charCodeAt(start) <= 32) start++;
                if (start === end) continue;
                while (end > start && rawText.charCodeAt(end - 1) <= 32) end--;

                const clipBottom = sourceRect.top + clipMaxY;
                const initialStart = start;
                const fragments = textFragments(range, node, rawText, start, end,
                    sourceRect.top + clipMinY, clipBottom, element, style);
                if (range.startContainer === node) start = range.startOffset;
                // A preserved line break has a zero-width fragment. Accept these
                // markers only when they match every newline in the measured
                // range. Some engines also emit zero-width spaces or omit breaks.
                elementWhiteSpace ??= style.whiteSpace;
                let hardBreaks: number[] | undefined;
                if (fragments && fragments.length > 1 && (elementWhiteSpace === "pre-line" ||
                    elementWhiteSpace === "pre-wrap" || elementWhiteSpace === "break-spaces")) {
                    hardBreaks = [];
                }
                const block = fragments && fragments.length > 1
                    ? collectTextRows(fragments, clipBottom, hardBreaks) : undefined;
                if (hardBreaks) {
                    const measured = rawText.slice(start, range.endContainer === node ? range.endOffset : end);
                    let count = 0;
                    for (let i = measured.indexOf("\n"); i !== -1; i = measured.indexOf("\n", i + 1)) count++;
                    if (!count || count !== hardBreaks.length) hardBreaks = undefined;
                }
                const rects = block?.rows ?? fragments;
                const textRect = block ?? (fragments ? fragments[0] : range.getBoundingClientRect?.());
                if (!textRect) continue;
                const textLeft = textRect.left - sourceRect.left;
                const textTop = textRect.top - sourceRect.top;
                if (!intersectsClipBounds(
                    textLeft, textTop, textRect.width, textRect.height,
                    clipMinX, clipMinY, clipMaxX, clipMaxY,
                )) continue;

                elementFont ??= `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
                elementLetterSpacing ??= style.letterSpacing;
                elementTextTransform ??= style.textTransform;

                let content = start === 0 && end === rawText.length ? rawText : rawText.slice(start, end);
                if (elementTextTransform === "uppercase") {
                    content = content.toUpperCase();
                } else if (elementTextTransform === "lowercase") {
                    content = content.toLowerCase();
                } else if (elementTextTransform === "capitalize") {
                    content = content.replace(CAPITALIZE_WORD_PATTERN, (ch) => ch.toUpperCase());
                }

                if (activeGlobalAlpha !== opacity) {
                    ctx.globalAlpha = opacity;
                    activeGlobalAlpha = opacity;
                }
                if (elementFont !== activeTextFont) {
                    ctx.font = elementFont;
                    activeTextFont = elementFont;
                }
                if (elementLetterSpacing !== activeTextLetterSpacing) {
                    applyLetterSpacing(ctx, elementLetterSpacing);
                    activeTextLetterSpacing = elementLetterSpacing;
                }
                const nextTextFill = resolveTextFill(ctx, style, textRect, sourceRect);
                if (typeof nextTextFill !== "string" || nextTextFill !== activeTextFill) {
                    ctx.fillStyle = nextTextFill;
                    activeTextFill = nextTextFill;
                }
                if (activeTextBaseline !== "middle") {
                    ctx.textBaseline = "middle";
                    activeTextBaseline = "middle";
                }
                if (activeTextAlign !== "left") {
                    ctx.textAlign = "left";
                    activeTextAlign = "left";
                }
                if (!rects || rects.length === 1) {
                    const singleLineContent =
                        elementWhiteSpace === "pre" ||
                        elementWhiteSpace === "pre-wrap" ||
                        elementWhiteSpace === "break-spaces"
                            ? content
                            : content.replace(/[ \t\r\n]+/g, " ");
                    ctx.fillText(singleLineContent, textLeft, textTop + textRect.height * 0.5);
                } else {
                    if (textLayouts === undefined) textLayouts = prepareSceneTextLayouts(depth ? ctx.canvas : canvas, ctx);
                    const allLinesVisible = textLeft >= clipMinX && textTop >= clipMinY &&
                        textLeft + textRect.width <= clipMaxX && textTop + textRect.height <= clipMaxY;
                    const maxVisibleLines = block?.visibleEnd ?? rects.length;
                    let lines = resolveWrappedTextLines(
                        textLayouts,
                        ctx,
                        node,
                        content,
                        elementWhiteSpace,
                        rects,
                        activeTextFont,
                        activeTextLetterSpacing,
                        maxVisibleLines,
                        hardBreaks,
                    );
                    if (elementWhiteSpace === "normal" && elementTextTransform === "none" &&
                        style.direction === "ltr" && range.endContainer === node &&
                        (start > initialStart || range.endOffset < end)) {
                        lines = reconcileClippedTextLines(ctx, rawText.slice(start, range.endOffset),
                            rects, lines, maxVisibleLines);
                    }
                    const drawLimit = Math.min(lines.length, maxVisibleLines);
                    for (let index = 0; index < drawLimit; index++) {
                        const text = lines[index];
                        if (text === undefined) continue;
                        const line = rects[index]!;
                        const left = line.left - sourceRect.left;
                        const top = line.top - sourceRect.top;
                        if (allLinesVisible || intersectsClipBounds(
                            left, top, line.width, line.height,
                            clipMinX, clipMinY, clipMaxX, clipMaxY, line.height,
                        )) {
                            ctx.fillText(text, left, top + line.height * 0.5);
                        }
                    }
                }
            }
            if (activeGlobalAlpha !== -1 && activeGlobalAlpha !== 1) {
                ctx.globalAlpha = 1;
                activeGlobalAlpha = 1;
            }
        }

        if (isInlineSvg || isCanvasEl || isVideoEl) {
            continue;
        }

        let child = element.lastElementChild;
        if (child) {
            if (opacity !== currentOpacity) {
                opacityRestoreStack.push(currentOpacity);
                stack.push(POP_OPACITY_SENTINEL);
                currentOpacity = opacity;
            }
            while (child) {
                stack.push(child as HTMLElement);
                child = child.previousElementSibling;
            }
        }
    }

    if (activeGlobalAlpha !== -1 && activeGlobalAlpha !== 1) {
        ctx.globalAlpha = 1;
    }

    return true;
}

function isHtmlMedia<K extends "canvas" | "video" | "img">(element: Element, name: K): element is HTMLElementTagNameMap[K] {
    return element.namespaceURI === "http://www.w3.org/1999/xhtml" && element.localName === name;
}

function isSvgRoot(element: Element): element is SVGSVGElement {
    return element.namespaceURI === "http://www.w3.org/2000/svg" && element.localName === "svg";
}

function isSvgFilterContainer(node: Node): boolean {
    if (node.nodeType !== 1) return false;
    const element = node as Element;
    return element.hasAttribute("data-lg-defs") || element.id === "svg-defs" ||
        (element.localName === "svg" && element.childElementCount === 1 && element.firstElementChild?.id === "svg-defs");
}

export type SceneCaptureListener = (canvas: HTMLCanvasElement, source: HTMLElement) => void;
const sceneCanvasListeners = new WeakMap<HTMLCanvasElement, Set<SceneCaptureListener>>();

/** Observe future publications of a borrowed capture canvas without acquiring a lease.
 * Returns null for unmanaged or released canvases. No initial frame is replayed.
 */
export function subscribeSceneCanvas(
    canvas: HTMLCanvasElement,
    listener: SceneCaptureListener,
): (() => void) | null {
    const listeners = sceneCanvasListeners.get(canvas);
    if (!listeners) return null;
    const subscription: SceneCaptureListener = (frame, source) => listener(frame, source);
    listeners.add(subscription);
    return () => { listeners.delete(subscription); };
}

// Read accessors inside the same error and reentrancy boundary as the callback.
function readCaptureQuality(raw: number | SceneCaptureQualityOptions | undefined): SceneCaptureQualityOptions {
    if (typeof raw === "number") return { pixelRatio: raw };
    return { pixelRatio: raw?.pixelRatio, radius: raw?.radius, sharpness: raw?.sharpness };
}

export function createSceneCaptureController(
    sourceElement: HTMLElement,
    getQualityOptions?: () => number | SceneCaptureQualityOptions | undefined,
): SceneCaptureController {
    return createCaptureScheduler(sourceElement, () => readCaptureQuality(getQualityOptions?.()));
}

function notifyCapture(listener: SceneCaptureListener, canvas: HTMLCanvasElement, source: HTMLElement): void {
    try {
        listener(canvas, source);
    } catch (error) {
        console.error("[LiquidGlass] Scene capture listener failed", error);
    }
}

interface NegotiatedQuality extends SceneCaptureQualityOptions {
    explicitFloor?: number;
}

type QualityCheck = "upgrade" | "resize";
interface CaptureScheduler extends SceneCaptureController {
    readonly pendingImages: number;
    readonly urlCount: number;
    scheduleQualityCheck(check: QualityCheck): void;
}

interface CapturePublication {
    latestCanvas: HTMLCanvasElement | null;
    revision: number;
}

function createCaptureScheduler(
    sourceElement: HTMLElement,
    getQualityOptions: () => NegotiatedQuality | false,
    publication: CapturePublication = { latestCanvas: null, revision: 0 },
    initiallyActive = true,
): CaptureScheduler {
    const listeners = new Set<SceneCaptureListener>();
    let doc = sourceElement.ownerDocument;
    let view = doc.defaultView ?? window;
    let captureCanvas: HTMLCanvasElement | null = doc.createElement("canvas");
    resizeCanvas(captureCanvas, 0, 0);
    sceneCanvasListeners.set(captureCanvas, listeners);
    const minObserverDelayMs = 100;
    const maxObserverDelayMs = 500;
    let observerDelayMs = minObserverDelayMs;
    const now = () => typeof performance !== "undefined" ? performance.now() : Date.now();
    let hasCaptured = false;
    const paintedSize = { width: 0, height: 0 };
    // The raster cache outlives an individual observer. Validate markup on the
    // first frame and when a subtree may have changed outside our observation.
    let verifySvgMarkup = true;
    let captureFrame: { id?: number } | null = null;
    let qualityCheck: QualityCheck | null = null;
    let resolvingQuality = false;
    let recaptureTimer: ReturnType<typeof setTimeout> | null = null;
    let lastCaptureAt = -Infinity;
    let isActive = initiallyActive;
    let pendingWhileInactive = false;
    let disposed = false;

    let range = doc.createRange();
    const assets: AssetOwner = { frame: 0, pending: new Map(), urls: new Map() };

    const clearPendingSchedule = () => {
        if (captureFrame !== null) {
            const { id } = captureFrame;
            captureFrame = null;
            if (id !== undefined) view.cancelAnimationFrame?.(id);
        }
        if (recaptureTimer !== null) {
            clearTimeout(recaptureTimer);
            recaptureTimer = null;
        }
    };

    // Element listeners and the subtree observer follow the node. Document
    // signals, the range and pending animation frames belong to its old view.
    function syncDocument() {
        const next = sourceElement.ownerDocument;
        if (next === doc) return;
        const nextRange = next.createRange();
        const unsubscribe = subscribeSceneCaptureSignals({
            source: sourceElement, scheduleCapture, scheduleObserverCapture, handleVisibilityChange: syncActivity,
        });
        // Adoption is the last fallible setup step. Leave the previous
        // scheduler intact and release the new signals if the move fails.
        try {
            next.adoptNode(captureCanvas!);
        } catch (error) {
            unsubscribe();
            throw error;
        }
        clearPendingSchedule();
        unsubscribeDocumentSignals?.();
        unsubscribeDocumentSignals = unsubscribe;
        doc = next;
        view = doc.defaultView ?? window;
        range = nextRange;
        publication.latestCanvas = null;
        verifySvgMarkup = true;
        qualityCheck = null;
    }

    const canPaint = () => !disposed && isActive && !doc.hidden && sourceElement.isConnected &&
        doc === sourceElement.ownerDocument;

    const performCapture = () => {
        captureFrame = null;
        const canvas = captureCanvas;
        if (disposed || !canvas) return;
        if (doc !== sourceElement.ownerDocument) return scheduleCapture();
        const frameDoc = doc;
        if (!isActive || doc.hidden) {
            if (!qualityCheck) pendingWhileInactive = true;
            return;
        }
        const startedAt = now();
        const check = qualityCheck;
        qualityCheck = null;
        let resolved;
        resolvingQuality = true;
        try {
            resolved = getQualityOptions();
        } catch (error) {
            console.error("[LiquidGlass] Scene quality callback failed", error);
        } finally {
            resolvingQuality = false;
        }
        if (disposed) return;
        if (frameDoc !== sourceElement.ownerDocument) return scheduleCapture();
        if (!isActive || doc.hidden) {
            // The frame has already left the queue, so pausing couldn't cancel it.
            if (!check) pendingWhileInactive = true;
            else if (qualityCheck !== "resize") qualityCheck = check;
            return;
        }
        if (resolved === false) return;
        // Membership alone cannot dirty content. Compare the actual fitted
        // dimensions of the last successful frame, without another layout read.
        // Leave any trailing observer timer intact when skipping this pass.
        if (check && hasCaptured && publication.latestCanvas && sourceElement.isConnected) {
            const { texWidth, texHeight } = fitCaptureDimensions(
                paintedSize.width, paintedSize.height, resolved?.pixelRatio, resolved?.radius,
                resolved?.sharpness, doc, resolved?.explicitFloor,
            );
            if (check === "upgrade"
                ? texWidth <= canvas.width && texHeight <= canvas.height
                : texWidth === canvas.width && texHeight === canvas.height) return;
        }
        if (recaptureTimer !== null) {
            clearTimeout(recaptureTimer);
            recaptureTimer = null;
        }
        let captured = false;
        // The borrowed canvas is overwritten in place. Don't replay partial
        // pixels to a subscriber joining or resuming during a DOM read.
        publication.latestCanvas = null;
        assets.frame++;
        try {
            if (sourceElement.isConnected) {
                captured = rasterizeScene(
                    sourceElement,
                    canvas,
                    range,
                    resolved?.pixelRatio,
                    resolved?.radius,
                    null,
                    scheduleObserverCapture,
                    resolved?.sharpness,
                    mutationObserver !== null && !verifySvgMarkup,
                    canPaint,
                    resolved?.explicitFloor,
                    paintedSize,
                );
            }
        } catch (error) {
            console.error("[LiquidGlass] Scene capture failed", error);
        } finally {
            releaseSceneImages(assets, scheduleObserverCapture);
            range.collapse?.(true);
        }
        if (!disposed && frameDoc !== sourceElement.ownerDocument) return scheduleCapture();
        if (disposed || !isActive || doc.hidden) {
            resizeCanvas(canvas, 0, 0);
            if (!disposed) pendingWhileInactive = true;
            return;
        }
        captured = captured && sourceElement.isConnected;
        publication.latestCanvas = canvas;
        if (captured) {
            verifySvgMarkup = false;
            lastCaptureAt = now();
            observerDelayMs = Math.min(maxObserverDelayMs, Math.max(
                minObserverDelayMs, (lastCaptureAt - startedAt) * 9, observerDelayMs * 0.5,
            ));
        } else {
            resizeCanvas(canvas, 0, 0);
            if (!hasCaptured) return;
        }
        hasCaptured = captured;
        const revision = ++publication.revision;
        // subscribe() immediately replays a painted frame. A live Set iterator
        // would deliver that frame again to listeners added by another listener.
        for (const listener of Array.from(listeners)) {
            // A listener can migrate, release or repaint this same borrowed canvas.
            if (publication.revision !== revision || !publication.latestCanvas || frameDoc !== sourceElement.ownerDocument) break;
            if (listeners.has(listener)) notifyCapture(listener, canvas, sourceElement);
        }
    };

    // Use request identity even if a clock reuses ids or dispatches inline.
    // Never overwrite a new request queued by the callback itself.
    function enqueueCapture() {
        const frame: { id?: number } = {};
        captureFrame = frame;
        try {
            frame.id = view.requestAnimationFrame(() => {
                if (captureFrame === frame) performCapture();
            });
        } catch (error) {
            if (captureFrame === frame) captureFrame = null;
            throw error;
        }
    }

    // A pending paint always wins over a conditional resize. Membership changes
    // can share the paint's quality pass, even when they arrive before it.
    const scheduleQualityCheck = (check: QualityCheck) => {
        if (disposed) return;
        if (doc !== sourceElement.ownerDocument) return scheduleCapture();
        if (typeof view.requestAnimationFrame !== "function") return;
        // The in-flight pass reconciles reactivated leases before painting.
        if (resolvingQuality && check === "upgrade") return;
        if (captureFrame !== null) {
            if (qualityCheck === "upgrade") qualityCheck = check;
            return;
        }
        if (qualityCheck !== "resize") qualityCheck = check;
        if (!isActive || doc.hidden) return;
        enqueueCapture();
    };

    const scheduleCapture = () => {
        if (disposed) return;
        syncDocument();
        qualityCheck = null;
        if (!isActive || doc.hidden) {
            pendingWhileInactive = true;
            return;
        }
        if (recaptureTimer !== null) {
            clearTimeout(recaptureTimer);
            recaptureTimer = null;
        }
        if (captureFrame !== null || typeof view.requestAnimationFrame !== "function") return;
        enqueueCapture();
    };

    const scheduleObserverCapture = () => {
        if (disposed) return;
        if (doc !== sourceElement.ownerDocument) return scheduleCapture();
        if (!isActive || doc.hidden) {
            pendingWhileInactive = true;
            return;
        }
        if (!hasCaptured) {
            scheduleCapture();
            return;
        }
        if (captureFrame !== null) {
            qualityCheck = null;
            return;
        }
        if (recaptureTimer !== null) return;
        const elapsed = now() - lastCaptureAt;
        if (elapsed >= observerDelayMs) {
            scheduleCapture();
            return;
        }
        recaptureTimer = setTimeout(() => {
            recaptureTimer = null;
            scheduleCapture();
        }, observerDelayMs - elapsed);
    };

    const syncActivity = () => {
        if (disposed) return;
        if (isActive && doc !== sourceElement.ownerDocument) {
            syncDocument();
            pendingWhileInactive = true;
        }
        if (!isActive || doc.hidden) {
            if ((captureFrame !== null && !qualityCheck) || recaptureTimer !== null) {
                pendingWhileInactive = true;
            }
            clearPendingSchedule();
            return;
        }
        if (pendingWhileInactive || (!hasCaptured && !resolvingQuality)) {
            pendingWhileInactive = false;
            try {
                scheduleCapture();
            } catch (error) {
                // A retry must repaint even if the last published size still
                // satisfies the lease's requested quality.
                pendingWhileInactive = true;
                throw error;
            }
        } else if (qualityCheck) {
            scheduleQualityCheck(qualityCheck);
        }
    };

    const setActive = (active: boolean) => {
        if (disposed || isActive === active) return;
        isActive = active;
        try {
            syncActivity();
        } catch (error) {
            isActive = !active;
            throw error;
        }
    };

    const nonVisualMutationAttrs = new Set([
        "aria-label",
        "aria-hidden",
        "aria-expanded",
        "aria-selected",
        "aria-checked",
        "aria-current",
        "aria-controls",
        "aria-describedby",
        "aria-labelledby",
        "tabindex",
        "title",
        "role",
        "autocomplete",
        "spellcheck",
    ]);

    const isExcludedFromCapture = (
        element: Element,
        ignoreOwnGlassSurface: boolean,
        isSliderRoot: boolean,
        excludedBatch: Set<Element>,
        includedBatch: Set<Element>,
    ): boolean => {
        if (!ignoreOwnGlassSurface && excludedBatch.has(element)) return true;
        if (!ignoreOwnGlassSurface && includedBatch.has(element)) return false;

        let cursor: Element | null = element;
        const visited: Element[] = [];
        while (cursor) {
            if (!ignoreOwnGlassSurface || cursor !== element) {
                if (excludedBatch.has(cursor)) {
                    for (let i = 0; i < visited.length; i++) excludedBatch.add(visited[i]!);
                    return true;
                }
                if (includedBatch.has(cursor)) {
                    for (let i = 0; i < visited.length; i++) includedBatch.add(visited[i]!);
                    return false;
                }
            }
            if (cursor.id === "svg-defs") {
                for (let i = 0; i < visited.length; i++) excludedBatch.add(visited[i]!);
                return true;
            }
            if (
                cursor !== sourceElement &&
                (cursor.hasAttribute("data-lg-surface") || (!isSliderRoot && cursor.classList.contains("lg-slider")))
            ) {
                for (let i = 0; i < visited.length; i++) excludedBatch.add(visited[i]!);
                excludedBatch.add(cursor);
                return true;
            }
            visited.push(cursor);
            if (cursor === sourceElement) break;
            cursor = cursor.parentElement;
        }
        for (let i = 0; i < visited.length; i++) {
            const nodeEl = visited[i]!;
            if (!ignoreOwnGlassSurface || nodeEl !== element) includedBatch.add(nodeEl);
        }
        return false;
    };

    let mutationObserver: MutationObserver | null = null;
    if (typeof MutationObserver === "function") {
        mutationObserver = new MutationObserver((records) => {
            const isSliderRoot = sourceElement.classList.contains("lg-slider");
            let hasSceneMutation = false;
            let hasImmediateThemeMutation = false;
            const excludedBatch = new Set<Element>();
            const includedBatch = new Set<Element>();
            for (let index = 0; index < records.length; index++) {
                const record = records[index]!;
                const attrName = record.attributeName;
                if (record.type === "attributes" && attrName !== null) {
                    if (
                        (attrName !== "data-lg-surface" && attrName.startsWith("data-lg-")) ||
                        nonVisualMutationAttrs.has(attrName)
                    ) {
                        continue;
                    }
                }
                const target = record.target;
                const svgNode = target.nodeType === 1 ? target as Element : target.parentElement;
                if (svgNode?.namespaceURI === "http://www.w3.org/2000/svg") {
                    let ownerSvg = isSvgRoot(svgNode) ? svgNode : (svgNode as SVGElement).ownerSVGElement;
                    if (ownerSvg?.hasAttribute("data-lg-defs")) continue;
                    while (ownerSvg) {
                        dirtySvgs.add(ownerSvg);
                        ownerSvg = ownerSvg.ownerSVGElement;
                    }
                }
                const isThemeAttribute =
                    record.type === "attributes" &&
                    (attrName === "data-theme" ||
                        attrName === "data-color-scheme");
                if (record.type === "childList" && record.addedNodes.length > 0) {
                    verifySvgMarkup = true;
                }
                if (hasSceneMutation && !isThemeAttribute) continue;
                const element = target.nodeType === 1 && attrName !== "data-lg-surface"
                    ? target as Element
                    : target.parentElement;
                if (
                    element &&
                    isExcludedFromCapture(
                        element,
                        attrName === "data-lg-surface",
                        isSliderRoot,
                        excludedBatch,
                        includedBatch,
                    )
                ) {
                    continue;
                }
                if (
                    record.type === "childList" &&
                    Array.prototype.every.call(record.removedNodes, isSvgFilterContainer) &&
                    Array.prototype.every.call(record.addedNodes, isSvgFilterContainer)
                ) {
                    continue;
                }
                if (
                    target === sourceElement &&
                    (attrName === "style" || attrName === "class") &&
                    sourceElement.classList.contains("lg-switch") &&
                    (sourceElement.classList.contains("is-dragging") ||
                        sourceElement.classList.contains("is-animating") ||
                        sourceElement.classList.contains("is-pressed"))
                ) {
                    continue;
                }
                hasSceneMutation = true;
                // Subsequent records in this batch can still invalidate SVGs.
                if (isThemeAttribute) hasImmediateThemeMutation = true;
            }
            if (hasImmediateThemeMutation) {
                scheduleCapture();
            } else if (hasSceneMutation) {
                scheduleObserverCapture();
            }
        });
    }

    let unobserveResize: (() => void) | undefined;
    let unsubscribeDocumentSignals: (() => void) | undefined;
    const handleSceneContentEvent = (event: Event) => {
        const target = event.target as Element | null;
        if (target?.nodeType === 1 && target !== sourceElement) {
            const glassSurface = target.closest("[data-lg-surface]");
            if (glassSurface && glassSurface !== sourceElement && sourceElement.contains(glassSurface)) return;
        }
        scheduleObserverCapture();
    };

    function destroy() {
        if (disposed) return;
        disposed = true;
        publication.latestCanvas = null;
        assets.frame++;
        releaseSceneImages(assets, scheduleObserverCapture);
        assetOwners.delete(scheduleObserverCapture);
        listeners.clear();
        mutationObserver?.disconnect();
        unobserveResize?.();
        unsubscribeDocumentSignals?.();
        sourceElement.removeEventListener("load", handleSceneContentEvent, true);
        sourceElement.removeEventListener("loadeddata", handleSceneContentEvent, true);
        sourceElement.removeEventListener("seeked", handleSceneContentEvent, true);
        sourceElement.removeEventListener("scroll", handleSceneContentEvent, true);
        clearPendingSchedule();
        range.collapse(true);
        if (captureCanvas) {
            sceneCanvasListeners.delete(captureCanvas);
            captureCanvas.width = 0;
            captureCanvas.height = 0;
            captureCanvas = null;
        }
    }

    try {
        assetOwners.set(scheduleObserverCapture, assets);
        mutationObserver?.observe(sourceElement, {
            subtree: true,
            childList: true,
            characterData: true,
            attributes: true,
        });

        unobserveResize = observeSharedElementResize(sourceElement, scheduleObserverCapture);
        sourceElement.addEventListener("load", handleSceneContentEvent, true);
        sourceElement.addEventListener("loadeddata", handleSceneContentEvent, true);
        sourceElement.addEventListener("seeked", handleSceneContentEvent, true);
        sourceElement.addEventListener("scroll", handleSceneContentEvent, { capture: true, passive: true });
        unsubscribeDocumentSignals = subscribeSceneCaptureSignals({
            source: sourceElement,
            scheduleCapture,
            scheduleObserverCapture,
            handleVisibilityChange: syncActivity,
        });

        scheduleCapture();
    } catch (error) {
        destroy();
        throw error;
    }

    return {
        get canvas() {
            return hasCaptured && doc === sourceElement.ownerDocument ? publication.latestCanvas : null;
        },
        get pendingImages() { return assets.pending.size; },
        get urlCount() { return assets.urls.size; },
        get source() {
            return sourceElement;
        },
        subscribe(listener) {
            if (disposed) return () => {};
            const unsubscribe = subscribeSceneCanvas(captureCanvas!, listener)!;
            const canvas = publication.latestCanvas;
            if (hasCaptured && canvas && canvas.width > 0 && sourceElement.isConnected && doc === sourceElement.ownerDocument) {
                notifyCapture(listener, canvas, sourceElement);
            }
            return unsubscribe;
        },
        scheduleQualityCheck,
        scheduleCapture,
        setActive,
        destroy,
    };
}

interface SharedCaptureSubscription {
    listener: SceneCaptureListener;
    deliveredRevision: number;
}

interface SharedCaptureLease {
    getQuality?: () => number | undefined | SceneCaptureQualityOptions;
    active: boolean;
}

interface SharedSceneCaptureEntry extends CapturePublication {
    controller: CaptureScheduler;
    activeLeases: Set<SharedCaptureLease>;
    leaseCount: number;
    activeSubscriptions: Set<SharedCaptureSubscription>;
}

const sharedSceneCaptures = new WeakMap<HTMLElement, SharedSceneCaptureEntry>();

/** O(1) snapshot for one shared source. Does not start or retain a capture. */
export function getSharedSceneCaptureStats(source: HTMLElement) {
    const entry = sharedSceneCaptures.get(source);
    if (!entry) return null;
    const canvas = entry.latestCanvas;
    return {
        leases: entry.leaseCount,
        activeLeases: entry.activeLeases.size,
        activeSubscriptions: entry.activeSubscriptions.size,
        frames: entry.revision,
        width: canvas?.width ?? 0,
        height: canvas?.height ?? 0,
        urlCount: entry.controller.urlCount,
        pendingImages: entry.controller.pendingImages,
    };
}

export type SharedSceneCaptureStats = NonNullable<ReturnType<typeof getSharedSceneCaptureStats>>;

function evaluateLeaseQuality(lease: SharedCaptureLease): { pixelRatio?: number; radius: number; sharpness: number } {
    let raw;
    try {
        raw = readCaptureQuality(lease.getQuality?.());
    } catch (error) {
        console.error("[LiquidGlass] Scene quality callback failed", error);
    }
    const { pixelRatio, radius, sharpness } = raw ?? {};
    return {
        pixelRatio: pixelRatio !== undefined && Number.isFinite(pixelRatio) && pixelRatio > 0
            ? Math.min(4, Math.max(0.5, pixelRatio))
            : undefined,
        radius: radius !== undefined && Number.isFinite(radius) ? Math.max(0, radius) : 9999,
        sharpness: sharpness !== undefined && Number.isFinite(sharpness) && sharpness > 0
            ? Math.min(1, sharpness)
            : 0,
    };
}

function automaticCaptureScale(sharpness: number, doc?: Document): number {
    const dpr = automaticRoundedPixelRatio(ROUNDED_MIN_CAPTURE_SCALE, ROUNDED_MAX_CAPTURE_SCALE, readDevicePixelRatio(doc));
    return sharpness > 0 ? resolveSharpnessPixelRatio(sharpness, dpr) : dpr;
}

function activeCaptureQuality(entry: SharedSceneCaptureEntry, doc: Document): NegotiatedQuality | false {
    // A callback can remove/reinsert itself, cancel a peer, or add a new
    // consumer. Bound callback work to the original membership, then reduce
    // only the surviving requests. Never publish a partially negotiated frame.
    const leases = Array.from(entry.activeLeases);
    const requests = leases.map(lease => entry.activeLeases.has(lease) ? evaluateLeaseQuality(lease) : undefined);
    if (!entry.activeLeases.size) return false;
    let evaluated = 0;
    let radius = 0;
    let explicit = 0;
    let explicitFloor = 0;
    let sharpness = 0;
    let autoSharpness = -1;
    for (let i = 0; i < leases.length; i++) {
        const quality = requests[i];
        if (!quality || !entry.activeLeases.has(leases[i]!)) continue;
        evaluated++;
        radius = Math.max(radius, quality.radius);
        sharpness = Math.max(sharpness, quality.sharpness);
        if (quality.pixelRatio !== undefined) {
            explicit = Math.max(explicit, quality.pixelRatio);
            if (quality.sharpness === 0) explicitFloor = Math.max(explicitFloor, quality.pixelRatio);
        } else if (quality.radius > 0 || quality.sharpness > 0) {
            autoSharpness = Math.max(autoSharpness, quality.sharpness);
        }
    }
    if (evaluated !== entry.activeLeases.size) {
        entry.controller.scheduleCapture();
        return false;
    }
    const automatic = autoSharpness < 0 ? 0 : automaticCaptureScale(autoSharpness, doc);
    const pixelRatio = explicit > 0 && explicit >= automatic ? explicit : undefined;
    return { radius, pixelRatio, sharpness, explicitFloor };
}

function deliverSharedCapture(
    subscription: SharedCaptureSubscription,
    revision: number,
    canvas: HTMLCanvasElement,
    source: HTMLElement,
): void {
    if (subscription.deliveredRevision >= revision) return;
    subscription.deliveredRevision = revision;
    notifyCapture(subscription.listener, canvas, source);
}

function publishSharedCapture(
    entry: SharedSceneCaptureEntry,
    canvas: HTMLCanvasElement,
    source: HTMLElement,
    subscriptions: Set<SharedCaptureSubscription>,
    resuming?: SharedCaptureLease,
): void {
    const revision = entry.revision;
    const frameDoc = source.ownerDocument;
    for (const subscription of subscriptions) {
        if (entry.revision !== revision || !entry.latestCanvas || frameDoc !== source.ownerDocument) break;
        if (resuming) {
            if (!resuming.active) break;
            // Only existing consumers need a replay of an invalidation.
            if (!subscription.deliveredRevision && (!canvas.width || !source.isConnected)) continue;
        }
        deliverSharedCapture(subscription, revision, canvas, source);
    }
}

// Publish membership before requesting a frame, including on synchronous
// clocks. Migration or scheduling may throw before the caller owns the lease.
function activateSharedLease(entry: SharedSceneCaptureEntry, lease: SharedCaptureLease): void {
    lease.active = true;
    entry.activeLeases.add(lease);
    try {
        entry.controller.scheduleQualityCheck("upgrade");
        entry.controller.setActive?.(true);
    } catch (error) {
        entry.activeLeases.delete(lease);
        lease.active = false;
        throw error;
    }
}

export function acquireSharedSceneCapture(
    sourceElement: HTMLElement,
    getQualityOptions?: () => number | undefined | SceneCaptureQualityOptions,
): SceneCaptureController {
    let entry = sharedSceneCaptures.get(sourceElement);
    const lease: SharedCaptureLease = {
        getQuality: getQualityOptions,
        active: true,
    };

    if (!entry) {
        const newEntry: SharedSceneCaptureEntry = {
            controller: null as unknown as CaptureScheduler,
            activeLeases: new Set(),
            leaseCount: 0,
            activeSubscriptions: new Set(),
            revision: 0,
            latestCanvas: null,
        };
        // Register the scheduler and publication listener before the first
        // lease can run user code, even on an inline animation clock.
        newEntry.controller = createCaptureScheduler(
            sourceElement, () => activeCaptureQuality(newEntry, sourceElement.ownerDocument), newEntry, false,
        );
        newEntry.controller.subscribe((canvas, source) => {
            publishSharedCapture(newEntry, canvas, source, newEntry.activeSubscriptions);
        });
        sharedSceneCaptures.set(sourceElement, newEntry);
        entry = newEntry;
    }
    entry.leaseCount++;
    try {
        activateSharedLease(entry, lease);
    } catch (error) {
        if (--entry.leaseCount === 0) {
            sharedSceneCaptures.delete(sourceElement);
            entry.controller.destroy();
        }
        throw error;
    }

    const currentEntry = entry;
    let leaseDestroyed = false;
    const subscriptions = new Set<SharedCaptureSubscription>();

    return {
        get canvas() {
            return currentEntry.controller.canvas;
        },
        get source() {
            return currentEntry.controller.source;
        },
        subscribe(listener) {
            if (leaseDestroyed) return () => {};
            const subscription: SharedCaptureSubscription = { listener, deliveredRevision: 0 };
            subscriptions.add(subscription);
            if (lease.active) {
                currentEntry.activeSubscriptions.add(subscription);
                const canvas = currentEntry.controller.canvas;
                if (canvas && canvas.width > 0 && sourceElement.isConnected) {
                    deliverSharedCapture(subscription, currentEntry.revision, canvas, sourceElement);
                }
            }
            return () => {
                subscriptions.delete(subscription);
                currentEntry.activeSubscriptions.delete(subscription);
            };
        },
        scheduleCapture() {
            if (leaseDestroyed) return;
            currentEntry.controller.scheduleCapture();
        },
        setActive(active: boolean) {
            if (leaseDestroyed || lease.active === active) return;
            if (active) {
                activateSharedLease(currentEntry, lease);
                if (!lease.active || leaseDestroyed) return;
                for (const subscription of subscriptions) currentEntry.activeSubscriptions.add(subscription);
            } else {
                if (currentEntry.activeLeases.size === 1) currentEntry.controller.setActive?.(false);
                lease.active = false;
                currentEntry.activeLeases.delete(lease);
                for (const subscription of subscriptions) currentEntry.activeSubscriptions.delete(subscription);
            }
            const canvas = currentEntry.latestCanvas;
            if (active && canvas) {
                publishSharedCapture(currentEntry, canvas, sourceElement, subscriptions, lease);
            }
        },
        destroy() {
            if (leaseDestroyed) return;
            leaseDestroyed = true;
            for (const subscription of subscriptions) {
                currentEntry.activeSubscriptions.delete(subscription);
            }
            subscriptions.clear();
            currentEntry.activeLeases.delete(lease);
            if (--currentEntry.leaseCount === 0) {
                sharedSceneCaptures.delete(sourceElement);
                currentEntry.controller.destroy();
            } else {
                currentEntry.controller.setActive?.(currentEntry.activeLeases.size > 0);
                currentEntry.controller.scheduleQualityCheck("resize");
            }
        },
    };
}
