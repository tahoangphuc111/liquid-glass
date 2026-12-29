import { ensureSvgDefs, releaseEmptyDefs } from "./svgScope.js";
import { resolveMaterialLens } from "./material.js";
import { addMaterialDetail, hazeScale, addMaterialMaps, finishMaterialFilter, reflectionGain, type MaterialFilter, type MaterialNodes } from "./materialSvg.js";
import {
    BLUR_EDGE_MODE,
    GLASS_COLOR_MATRIX,
    MAP_MIN_SCALE,
    MAP_PRELOAD_TIMEOUT_MS,
    PREBLUR_MODE,
    SVG_NS,
    USE_CSS_SATURATION,
    pickMapScale,
    resolveChromaticChannelScales,
    resolveEffectiveChromaticAberration,
    resolveGlassSharpness,
} from "./config.js";
import { getRefractionSpan, resolveRefractionBezel, resolveRefractionTravel } from "./refractionBounds.js";
import type { GlassConfig, GlassSurface } from "./types.js";
import {
    acquireCachedDisplacementBlobUrl,
    getWasmDisplacementBmp,
    markDisplacementBlobUrlDecoded,
    MAX_DISPLACEMENT_TEXELS,
    releaseCachedDisplacementBlobUrl,
    setOnBlobUrlEvicted,
    setOnDisplacementEvicted,
} from "./wasm.js";

export interface FilterArchetype {
    readonly cacheKey: string;
    targetW: number;
    targetH: number;
    effectiveScale: number;
    clampedBezel: number;
    blob: Blob;
    blobUrl: string | null;
    maxDisplacement: number;
    needsSeparateT1Filter: boolean;
    filterX: string;
    filterY: string;
    filterW: string;
    filterH: string;
    debugStr: string;
    decoded: boolean;
    decodeFailed?: boolean;
    preloadPromise: Promise<void> | null;
    finishPreload?: (completed: boolean, reuseImage: boolean) => void;
    refCount: number;
    evicted: boolean;
    bitmapEvicted?: boolean;
}

export interface PooledFilterElement extends SVGFilterElement {
    _material?: MaterialNodes;
    _isStd?: boolean;
    _isChroma?: boolean;
    _hasMatrix?: boolean;
    _lastX?: string;
    _lastY?: string;
    _lastW?: string;
    _lastH?: string;
    _feImage?: PooledFeImageElement;
    _feDisp?: PooledFeDisplacementElement;
    _feDispWarm?: PooledFeDisplacementElement;
    _feDispBase?: PooledFeDisplacementElement;
    _feDispCool?: PooledFeDisplacementElement;
}

interface PooledFeImageElement extends SVGFEImageElement {
    _lastHref?: string;
    _lastW?: number;
    _lastH?: number;
}

interface PooledFeDisplacementElement extends SVGFEDisplacementMapElement {
    _lastScale?: string;
}

export interface SharedFilterRecord {
    key: string;
    scoped?: boolean;
    baseKey?: string;
    filterId: string;
    filterIdT1: string;
    node: PooledFilterElement | null;
    nodeT1: PooledFilterElement | null;
    feImage: PooledFeImageElement | null;
    feImageT1: PooledFeImageElement | null;
    refCount: number;
    blobUrl: string | null;
    lastUsed: number;
    ready: boolean;
    readyPromise: Promise<void> | null;
    preloadImage: HTMLImageElement | null;
    preloadTimerId: ReturnType<typeof setTimeout> | null;
    finishPreload?: (completed: boolean, reuseImage: boolean) => void;
    actualW: number;
    actualH: number;
    lastFeW: number;
    lastFeH: number;
    archetype: FilterArchetype | null;
}

export interface AcquireFilterOptions {
    sharedKey: string;
    baseKey?: string;
    config: GlassConfig;
    w: number;
    h: number;
    actualW?: number;
    actualH?: number;
    radius: number;
    surface: GlassSurface;
    rasterScale: number;
    mapScale?: number;
    halfMinDim: number;
    svgDefs: SVGDefsElement;
}

export const sharedFilters = new Map<string, SharedFilterRecord>();
export const lruUnusedFilterKeys = new Set<string>();
export const filterArchetypeCache = new Map<string, FilterArchetype>();

export let activeBlobUrlCount = 0;

let filterIdCounter = 0;
let lruEvictionTimer: ReturnType<typeof setTimeout> | null = null;

const MAX_LRU_FILTERS = 2;
const LRU_IDLE_EVICT_MS = 5000;
const MAX_FILTER_ARCHETYPES = 64;
const MAX_POOLED_STD_FILTERS = 16;
const MAX_POOLED_CHROMA_FILTERS = 16;
const MAX_POOLED_PRELOAD_IMAGES = 8;
const MIN_CHROMATIC_SCALE_DELTA = 0.4;
const RESOLVED_VOID_PROMISE = Promise.resolve();

function formatBoundedDisplacementScale(scale: number): string {
    return String(Math.floor(Math.max(0, scale) * 1000 + 1e-9) / 1000);
}

const freeStdFilterPool: PooledFilterElement[] = [];
const freeChromaFilterPool: PooledFilterElement[] = [];
const freePreloadImages: HTMLImageElement[] = [];

export function clearFilterElementPools(): void {
    freeStdFilterPool.length = 0;
    freeChromaFilterPool.length = 0;
    freePreloadImages.length = 0;
}

let lastArchKey1: string | null = null;
let lastArchVal1: FilterArchetype | null = null;
let lastArchKey2: string | null = null;
let lastArchVal2: FilterArchetype | null = null;

export function resetArchetypeHotSlots(): void {
    lastArchKey1 = null;
    lastArchKey2 = null;
    lastArchVal1 = null;
    lastArchVal2 = null;
}

function evictArchetype(arch: FilterArchetype): void {
    arch.evicted = true;
    if (filterArchetypeCache.get(arch.cacheKey) === arch) {
        filterArchetypeCache.delete(arch.cacheKey);
    }
    if (lastArchVal1 === arch || lastArchVal2 === arch) resetArchetypeHotSlots();
    if (arch.refCount === 0 && arch.blobUrl) {
        if (releaseCachedDisplacementBlobUrl(arch.blobUrl)) decrementActiveBlobUrlCount();
        arch.blobUrl = null;
    }
}

function releaseArchetype(arch: FilterArchetype): void {
    if (arch.refCount > 0) arch.refCount--;
    // Keep healthy idle maps warm, but retire evicted or failed ones with their last owner.
    if (arch.refCount === 0 && (arch.evicted || arch.bitmapEvicted || arch.decodeFailed)) {
        evictArchetype(arch);
    }
}

setOnDisplacementEvicted((blob) => {
    // Multiple archetypes can share the same f32 bitmap. Keep active ones
    // shareable until the last record leaves, even under byte pressure.
    for (const arch of filterArchetypeCache.values()) {
        if (arch.blob !== blob) continue;
        if (arch.refCount === 0) evictArchetype(arch);
        else arch.bitmapEvicted = true;
    }
});

const getNowMs = (): number =>
    typeof performance !== "undefined" ? performance.now() : Date.now();

export function scheduleLruEviction(delay = LRU_IDLE_EVICT_MS): void {
    if (lruEvictionTimer !== null) return;
    lruEvictionTimer = setTimeout(processLruEviction, delay);
}

export function clearLruEvictionTimer(): void {
    if (lruEvictionTimer !== null) {
        clearTimeout(lruEvictionTimer);
        lruEvictionTimer = null;
    }
}

export function processLruEviction(): void {
    lruEvictionTimer = null;
    const now = getNowMs();
    let nextDelay = LRU_IDLE_EVICT_MS;
    for (const key of lruUnusedFilterKeys) {
        const record = sharedFilters.get(key);
        if (!record) {
            lruUnusedFilterKeys.delete(key);
            continue;
        }
        if (record.refCount <= 0) {
            const idleTime = now - record.lastUsed;
            if (idleTime >= LRU_IDLE_EVICT_MS) {
                disposeSharedFilter(key, false);
            } else {
                nextDelay = Math.max(50, LRU_IDLE_EVICT_MS - idleTime);
                break;
            }
        }
    }
    if (lruUnusedFilterKeys.size > 0) {
        scheduleLruEviction(nextDelay);
    }
}

function createDisplacementNode(
    dispMapIn: string,
    dispMapSource: string,
    scaleValue: string,
    resultId: string,
    xChannel: "A" | "R",
): PooledFeDisplacementElement {
    const feDisp = document.createElementNS(
        SVG_NS,
        "feDisplacementMap",
    ) as PooledFeDisplacementElement;
    feDisp.setAttribute("in", dispMapIn);
    feDisp.setAttribute("in2", dispMapSource);
    feDisp.setAttribute("scale", scaleValue);
    feDisp._lastScale = scaleValue;
    feDisp.setAttribute("xChannelSelector", xChannel);
    feDisp.setAttribute("yChannelSelector", "G");
    feDisp.setAttribute("result", resultId);
    return feDisp;
}

function createChannelMatrixNode(
    sourceId: string,
    matrixValues: string,
    resultId: string,
): SVGFEColorMatrixElement {
    const feMatrix = document.createElementNS(SVG_NS, "feColorMatrix");
    feMatrix.setAttribute("in", sourceId);
    feMatrix.setAttribute("type", "matrix");
    feMatrix.setAttribute("values", matrixValues);
    feMatrix.setAttribute("result", resultId);
    return feMatrix;
}

export function buildFilterElement(
    id: string,
    filterX: string,
    filterY: string,
    filterW: string,
    filterH: string,
    combinedUrl: string,
    width: number,
    height: number,
    scale: string,
    colorMatrix: string | undefined,
    blurAmt: number | string,
    isT1 = false,
    dispSmooth = 0,
    chromaticAberration?: boolean | number,
    abbeNumber?: number,
    ior?: number,
    material?: MaterialFilter,
): { filterNode: PooledFilterElement; feImage: PooledFeImageElement } {
    const numericBlur = typeof blurAmt === "string" ? parseFloat(blurAmt) : blurAmt;
    const effectiveChroma = resolveEffectiveChromaticAberration(chromaticAberration, abbeNumber, ior);
    const numericScale = parseFloat(scale) || 0;
    const { redScale: scaleMinus, blueScale: scalePlus } = resolveChromaticChannelScales(
        numericScale,
        effectiveChroma,
    );
    const useChromatic = material?.useChromatic ?? (effectiveChroma > 0 && scalePlus - scaleMinus >= MIN_CHROMATIC_SCALE_DELTA);
    const warmScaleStr = material?.warmScale ?? scaleMinus.toFixed(2);
    const coolScaleStr = material?.coolScale ?? formatBoundedDisplacementScale(scalePlus);

    const isPoolableShape = !material &&
        !(PREBLUR_MODE === "svg" && numericBlur > 0) &&
        !isT1 &&
        dispSmooth <= 0 &&
        (colorMatrix === GLASS_COLOR_MATRIX || !colorMatrix || USE_CSS_SATURATION);
    const isStandard = !useChromatic && isPoolableShape;
    const isChromaticStandard = useChromatic && isPoolableShape;
    const hasMatrix = !USE_CSS_SATURATION && Boolean(colorMatrix);

    if (isStandard && !hasMatrix && freeStdFilterPool.length > 0) {
        const pooledFilter = freeStdFilterPool.pop()!;
        const pooledFeImage = pooledFilter._feImage;
        const pooledFeDisp = pooledFilter._feDisp;
        if (pooledFeImage && pooledFeDisp) {
            pooledFilter.id = id;
            if (pooledFilter._lastX !== filterX) {
                pooledFilter.setAttribute("x", filterX);
                pooledFilter._lastX = filterX;
            }
            if (pooledFilter._lastY !== filterY) {
                pooledFilter.setAttribute("y", filterY);
                pooledFilter._lastY = filterY;
            }
            if (pooledFilter._lastW !== filterW) {
                pooledFilter.setAttribute("width", filterW);
                pooledFilter._lastW = filterW;
            }
            if (pooledFilter._lastH !== filterH) {
                pooledFilter.setAttribute("height", filterH);
                pooledFilter._lastH = filterH;
            }
            if (pooledFeImage._lastHref !== combinedUrl) {
                pooledFeImage.setAttribute("href", combinedUrl);
                pooledFeImage._lastHref = combinedUrl;
            }
            if (pooledFeImage._lastW !== width) {
                pooledFeImage.setAttribute("width", String(width));
                pooledFeImage._lastW = width;
            }
            if (pooledFeImage._lastH !== height) {
                pooledFeImage.setAttribute("height", String(height));
                pooledFeImage._lastH = height;
            }
            if (pooledFeDisp._lastScale !== scale) {
                pooledFeDisp.setAttribute("scale", scale);
                pooledFeDisp._lastScale = scale;
            }
            return { filterNode: pooledFilter, feImage: pooledFeImage };
        }
    }

    if (isChromaticStandard && !hasMatrix && freeChromaFilterPool.length > 0) {
        const pooledFilter = freeChromaFilterPool.pop()!;
        const pooledFeImage = pooledFilter._feImage;
        const pooledFeDispWarm = pooledFilter._feDispWarm;
        const pooledFeDispBase = pooledFilter._feDispBase;
        const pooledFeDispCool = pooledFilter._feDispCool;
        if (pooledFeImage && pooledFeDispWarm && pooledFeDispBase && pooledFeDispCool) {
            pooledFilter.id = id;
            if (pooledFilter._lastX !== filterX) {
                pooledFilter.setAttribute("x", filterX);
                pooledFilter._lastX = filterX;
            }
            if (pooledFilter._lastY !== filterY) {
                pooledFilter.setAttribute("y", filterY);
                pooledFilter._lastY = filterY;
            }
            if (pooledFilter._lastW !== filterW) {
                pooledFilter.setAttribute("width", filterW);
                pooledFilter._lastW = filterW;
            }
            if (pooledFilter._lastH !== filterH) {
                pooledFilter.setAttribute("height", filterH);
                pooledFilter._lastH = filterH;
            }
            if (pooledFeImage._lastHref !== combinedUrl) {
                pooledFeImage.setAttribute("href", combinedUrl);
                pooledFeImage._lastHref = combinedUrl;
            }
            if (pooledFeImage._lastW !== width) {
                pooledFeImage.setAttribute("width", String(width));
                pooledFeImage._lastW = width;
            }
            if (pooledFeImage._lastH !== height) {
                pooledFeImage.setAttribute("height", String(height));
                pooledFeImage._lastH = height;
            }
            if (pooledFeDispWarm._lastScale !== warmScaleStr) {
                pooledFeDispWarm.setAttribute("scale", warmScaleStr);
                pooledFeDispWarm._lastScale = warmScaleStr;
            }
            if (pooledFeDispBase._lastScale !== scale) {
                pooledFeDispBase.setAttribute("scale", scale);
                pooledFeDispBase._lastScale = scale;
            }
            if (pooledFeDispCool._lastScale !== coolScaleStr) {
                pooledFeDispCool.setAttribute("scale", coolScaleStr);
                pooledFeDispCool._lastScale = coolScaleStr;
            }
            return { filterNode: pooledFilter, feImage: pooledFeImage };
        }
    }

    const filterNode = document.createElementNS(SVG_NS, "filter") as PooledFilterElement;
    filterNode.id = id;
    filterNode.setAttribute("x", filterX);
    filterNode.setAttribute("y", filterY);
    filterNode.setAttribute("width", filterW);
    filterNode.setAttribute("height", filterH);
    filterNode.setAttribute("color-interpolation-filters", "sRGB");

    let dispMapIn = material ? addMaterialDetail(filterNode, material) : "SourceGraphic";
    if (PREBLUR_MODE === "svg" && numericBlur > 0) {
        const blurNode = document.createElementNS(SVG_NS, "feGaussianBlur");
        blurNode.setAttribute("in", "SourceGraphic");
        blurNode.setAttribute("stdDeviation", String(blurAmt));
        if (BLUR_EDGE_MODE !== "none") {
            blurNode.setAttribute("edgeMode", BLUR_EDGE_MODE);
        }
        const blurResult = isT1 ? "blurred_source_t1" : "blurred_source";
        blurNode.setAttribute("result", blurResult);
        filterNode.appendChild(blurNode);
        dispMapIn = blurResult;
    }

    const feImage = document.createElementNS(SVG_NS, "feImage") as PooledFeImageElement;
    feImage.setAttribute("href", combinedUrl);
    feImage.setAttribute("preserveAspectRatio", "none");
    feImage.setAttribute("x", "0");
    feImage.setAttribute("y", "0");
    feImage.setAttribute("width", String(width));
    feImage.setAttribute("height", String(height));
    const dispMapResult = isT1 ? "disp_map_t1" : "disp_map";
    feImage.setAttribute("result", dispMapResult);
    filterNode.appendChild(feImage);
    if (material) addMaterialMaps(filterNode, feImage, height, material.config.highlight !== 0);

    let dispMapSource = dispMapResult;
    if (!isT1 && dispSmooth > 0) {
        const mapBlurNode = document.createElementNS(SVG_NS, "feGaussianBlur");
        mapBlurNode.setAttribute("in", dispMapResult);
        mapBlurNode.setAttribute("stdDeviation", dispSmooth.toFixed(2));
        mapBlurNode.setAttribute("edgeMode", "duplicate");
        const smoothResult = "disp_map_smooth";
        mapBlurNode.setAttribute("result", smoothResult);
        filterNode.appendChild(mapBlurNode);
        dispMapSource = smoothResult;
    }

    const xChannel = material ? "A" : "R";
    const dispResult = isT1 ? "displaced_t1" : "displaced";
    let feDisp: PooledFeDisplacementElement | undefined;
    let feDispWarm: PooledFeDisplacementElement | undefined;
    let feDispBase: PooledFeDisplacementElement | undefined;
    let feDispCool: PooledFeDisplacementElement | undefined;

    if (useChromatic) {
        const suffix = isT1 ? "_t1" : "";
        const warmDispId = `disp_warm${suffix}`;
        const baseDispId = `disp_base${suffix}`;
        const coolDispId = `disp_cool${suffix}`;
        const redChannelId = `red_ch${suffix}`;
        const greenChannelId = `green_ch${suffix}`;
        const blueChannelId = `blue_ch${suffix}`;
        const redGreenMixId = `rg_mix${suffix}`;
        const rgbMixId = `rgb_mix${suffix}`;

        feDispWarm = createDisplacementNode(dispMapIn, dispMapSource, warmScaleStr, warmDispId, xChannel);
        feDispBase = createDisplacementNode(dispMapIn, dispMapSource, scale, baseDispId, xChannel);
        feDispCool = createDisplacementNode(dispMapIn, dispMapSource, coolScaleStr, coolDispId, xChannel);
        filterNode.appendChild(feDispWarm);
        filterNode.appendChild(feDispBase);
        filterNode.appendChild(feDispCool);
        filterNode.appendChild(
            createChannelMatrixNode(
                warmDispId,
                "1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 0 1",
                redChannelId,
            ),
        );
        filterNode.appendChild(
            createChannelMatrixNode(
                baseDispId,
                "0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 0 1",
                greenChannelId,
            ),
        );
        filterNode.appendChild(
            createChannelMatrixNode(
                coolDispId,
                "0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 0 1",
                blueChannelId,
            ),
        );

        const feCombineRedGreen = document.createElementNS(SVG_NS, "feComposite");
        feCombineRedGreen.setAttribute("in", redChannelId);
        feCombineRedGreen.setAttribute("in2", greenChannelId);
        feCombineRedGreen.setAttribute("operator", "arithmetic");
        feCombineRedGreen.setAttribute("k1", "-1");
        feCombineRedGreen.setAttribute("k2", "1");
        feCombineRedGreen.setAttribute("k3", "1");
        feCombineRedGreen.setAttribute("k4", "0");
        feCombineRedGreen.setAttribute("result", redGreenMixId);
        filterNode.appendChild(feCombineRedGreen);

        const feCombineRgb = document.createElementNS(SVG_NS, "feComposite");
        feCombineRgb.setAttribute("in", redGreenMixId);
        feCombineRgb.setAttribute("in2", blueChannelId);
        feCombineRgb.setAttribute("operator", "arithmetic");
        feCombineRgb.setAttribute("k1", "-1");
        feCombineRgb.setAttribute("k2", "1");
        feCombineRgb.setAttribute("k3", "1");
        feCombineRgb.setAttribute("k4", "0");
        feCombineRgb.setAttribute("result", rgbMixId);
        filterNode.appendChild(feCombineRgb);

        const feRestoreAlpha = document.createElementNS(SVG_NS, "feComposite");
        feRestoreAlpha.setAttribute("in", rgbMixId);
        feRestoreAlpha.setAttribute("in2", baseDispId);
        feRestoreAlpha.setAttribute("operator", "in");
        feRestoreAlpha.setAttribute("result", dispResult);
        filterNode.appendChild(feRestoreAlpha);
    } else {
        feDisp = createDisplacementNode(dispMapIn, dispMapSource, scale, dispResult, xChannel);
        filterNode.appendChild(feDisp);
    }

    if (material) {
        filterNode._feDisp = feDisp;
        filterNode._feDispWarm = feDispWarm;
        filterNode._feDispBase = feDispBase;
        filterNode._feDispCool = feDispCool;
        filterNode._material = finishMaterialFilter(filterNode, material, addMaterialDetail(filterNode, material, dispResult), scale);
    }

    if (colorMatrix && !isT1 && !USE_CSS_SATURATION) {
        const feColor = document.createElementNS(SVG_NS, "feColorMatrix");
        feColor.setAttribute("in", dispResult);
        feColor.setAttribute("type", "matrix");
        feColor.setAttribute("values", colorMatrix);
        filterNode.appendChild(feColor);
    }

    if (isStandard && feDisp) {
        filterNode._isStd = true;
        filterNode._hasMatrix = hasMatrix;
        filterNode._lastX = filterX;
        filterNode._lastY = filterY;
        filterNode._lastW = filterW;
        filterNode._lastH = filterH;
        filterNode._feImage = feImage;
        filterNode._feDisp = feDisp;
        feImage._lastHref = combinedUrl;
        feImage._lastW = width;
        feImage._lastH = height;
    } else if (isChromaticStandard && feDispWarm && feDispBase && feDispCool) {
        filterNode._isChroma = true;
        filterNode._hasMatrix = hasMatrix;
        filterNode._lastX = filterX;
        filterNode._lastY = filterY;
        filterNode._lastW = filterW;
        filterNode._lastH = filterH;
        filterNode._feImage = feImage;
        filterNode._feDispWarm = feDispWarm;
        filterNode._feDispBase = feDispBase;
        filterNode._feDispCool = feDispCool;
        feImage._lastHref = combinedUrl;
        feImage._lastW = width;
        feImage._lastH = height;
    }

    return { filterNode, feImage };
}

export function startMapPreload(
    record: SharedFilterRecord,
    archetype: FilterArchetype | null = null,
): Promise<void> {
    if (record.ready) return RESOLVED_VOID_PROMISE;
    if (record.readyPromise) return record.readyPromise;
    if (archetype && archetype.preloadPromise) {
        record.readyPromise = archetype.preloadPromise.then(() => {
            if (archetype.decoded) {
                record.ready = true;
            }
        });
        return record.readyPromise;
    }

    const blobUrl = record.blobUrl;
    if (typeof Image === "undefined" || !blobUrl) {
        record.ready = true;
        if (archetype) {
            archetype.decoded = true;
            archetype.preloadPromise = RESOLVED_VOID_PROMISE;
        }
        record.readyPromise = RESOLVED_VOID_PROMISE;
        return RESOLVED_VOID_PROMISE;
    }

    const img = freePreloadImages.pop() ?? new Image();
    img.decoding = "async";
    record.preloadImage = img;
    const preloadPromise = new Promise<void>((resolve) => {
        const finish = (completed: boolean, reuseImage: boolean) => {
            if (record.finishPreload !== finish && (!archetype || archetype.finishPreload !== finish)) return;
            if (record.finishPreload === finish) record.finishPreload = undefined;
            if (archetype && archetype.finishPreload === finish) archetype.finishPreload = undefined;
            if (record.preloadTimerId !== null) clearTimeout(record.preloadTimerId);
            img.onload = null;
            img.onerror = null;
            img.removeAttribute("src");
            if (reuseImage && freePreloadImages.length < MAX_POOLED_PRELOAD_IMAGES) {
                freePreloadImages.push(img);
            }
            record.preloadTimerId = null;
            if (completed && !archetype?.decodeFailed) {
                record.ready = true;
                if (archetype) archetype.decoded = true;
                markDisplacementBlobUrlDecoded(blobUrl);
            } else {
                record.readyPromise = null;
                if (archetype) archetype.preloadPromise = null;
            }
            record.preloadImage = null;
            resolve();
        };

        const settle = () => finish(true, true);
        const fail = () => {
            if (archetype && (record.finishPreload === finish || archetype.finishPreload === finish)) {
                archetype.decodeFailed = true;
            }
            finish(false, false);
        };
        record.finishPreload = finish;
        if (archetype) archetype.finishPreload = finish;
        record.preloadTimerId = setTimeout(settle, MAP_PRELOAD_TIMEOUT_MS);
        try {
            if (typeof img.decode === "function") {
                img.src = blobUrl;
                img.decode().then(settle, fail);
            } else {
                img.onload = settle;
                img.onerror = fail;
                img.src = blobUrl;
            }
        } catch {
            // A synchronous failure needs the same timer and owner cleanup as a rejection.
            fail();
        }
    });

    record.readyPromise = preloadPromise;
    if (archetype) archetype.preloadPromise = preloadPromise;
    return preloadPromise;
}

export interface ResolvedSvgFilterScales {
    scaleValue: string;
    warmScale: string;
    coolScale: string;
    useChromatic: boolean;
}

export function resolveSvgFilterScales(
    archetype: FilterArchetype,
    config: GlassConfig,
    actualW: number,
    actualH: number,
    tier: number,
): ResolvedSvgFilterScales {
    if (config.variant) {
        const { travel, dispersion } = resolveMaterialLens(config, Math.min(actualW, actualH), archetype.clampedBezel, tier);
        const scale = travel * 2;
        const split = dispersion;
        return {
            scaleValue: scale.toFixed(3),
            warmScale: Math.max(0, scale - split).toFixed(3),
            coolScale: (scale + split).toFixed(3),
            useChromatic: split >= 0.01,
        };
    }
    const effectiveChroma = resolveEffectiveChromaticAberration(
        config.chromaticAberration, config.abbeNumber, config.ior,
    );
    const span = getRefractionSpan(
        actualW,
        actualH,
        config.axis === "x" ? "horizontal" : config.refractionDirection,
    );
    const adaptiveTravel =
        config.adaptiveRefraction === true
            ? resolveRefractionTravel(span, archetype.clampedBezel)
            : Infinity;
    const maxDisplacementScale = Math.min(
        2 * adaptiveTravel,
        2 * (config.maxRefractionPx ?? Infinity),
        config.maxScaleMultiplier * archetype.clampedBezel,
    );
    const { blueMultiplier } = resolveChromaticChannelScales(1, effectiveChroma);
    const scale = Math.max(
        0,
        Math.min(
            archetype.maxDisplacement * config.scaleRatio,
            maxDisplacementScale / blueMultiplier,
        ),
    );
    const scaleValue = (Math.floor(scale * 100) / 100).toFixed(2);
    const numericScale = parseFloat(scaleValue) || 0;
    const { redScale, blueScale } = resolveChromaticChannelScales(numericScale, effectiveChroma);
    const useChromatic = effectiveChroma > 0 && blueScale - redScale >= MIN_CHROMATIC_SCALE_DELTA;
    return {
        scaleValue,
        warmScale: redScale.toFixed(2),
        coolScale: formatBoundedDisplacementScale(blueScale),
        useChromatic,
    };
}

function updateScale(ray: PooledFeDisplacementElement, scale: string): void {
    if (ray._lastScale !== scale) {
        ray.setAttribute("scale", scale);
        ray._lastScale = scale;
    }
}

// Call only for a record keyed to this scope. A connected SVG can have
// migrated independently of its consumer, including during image preload.
export function ensureLocalFilter(record: SharedFilterRecord, scope: Document | ShadowRoot): boolean {
    const { node, nodeT1 } = record;
    if (!node) return false;
    if (!node.isConnected) {
        // An exact DOM snapshot can replace our defs while decoding. Recover
        // the live subtree before cancelling the pending owner's only lease.
        if (!scope.getElementById(record.filterId)) return false;
        ensureSvgDefs(scope);
        if (!node.isConnected) return false;
    }
    const move = node.getRootNode() !== scope;
    const moveT1 = nodeT1 && nodeT1.getRootNode() !== scope;
    if (!move && !moveT1) return true;
    const defs = ensureSvgDefs(scope);
    if (!defs) return false;
    reattachFilters(defs, move ? node : null, moveT1 ? nodeT1 : null);
    return true;
}

export function tryUpdateFilterScalesInPlace(
    oldKey: string,
    newKey: string,
    baseKey: string,
    config: GlassConfig,
    actualW: number,
    actualH: number,
    tier: number,
    scope?: Document | ShadowRoot,
): SharedFilterRecord | null {
    if (oldKey === newKey || sharedFilters.has(newKey)) return null;
    const record = sharedFilters.get(oldKey);
    if (
        !record ||
        !record.ready ||
        record.refCount !== 1 ||
        record.baseKey !== baseKey ||
        record.actualW !== actualW ||
        record.actualH !== actualH ||
        !record.archetype ||
        !record.node?.isConnected ||
        record.nodeT1 !== null ||
        (scope && !ensureLocalFilter(record, scope))
    ) {
        return null;
    }

    const filterNode = record.node;
    const resolved = resolveSvgFilterScales(record.archetype, config, actualW, actualH, tier);
    const { _material: material, _feDisp, _feDispWarm, _feDispBase, _feDispCool } = filterNode;
    if (Boolean(material) !== Boolean(config.variant)) return null;
    const center = resolved.useChromatic ? _feDispBase : _feDisp;
    if (!center) return null;
    if (resolved.useChromatic) {
        if (!_feDispWarm || !_feDispCool) return null;
        updateScale(_feDispWarm, resolved.warmScale);
        updateScale(_feDispCool, resolved.coolScale);
    }
    if (material?.haze && center._lastScale !== resolved.scaleValue) {
        const blur = Math.min(60, config.blur) * (tier === 0 ? 1 : 0.5);
        material.haze.setAttribute("scale", hazeScale(blur, config.variant === "clear", resolved.scaleValue));
    }
    updateScale(center, resolved.scaleValue);
    if (material?.reflection) {
        const gain = reflectionGain(config);
        if (material.gain !== gain) {
            material.reflection.setAttribute("k1", String(gain));
            material.gain = gain;
        }
    }

    sharedFilters.delete(oldKey);
    lruUnusedFilterKeys.delete(oldKey);
    record.key = newKey;
    record.lastUsed = getNowMs();
    sharedFilters.set(newKey, record);
    return record;
}

export function resolveSvgMapScale(
    config: GlassConfig, w: number, h: number, radius: number,
    bezel: number, rasterScale: number, tier: number,
): number {
    if (config.variant) {
        const budget = Math.sqrt(MAX_DISPLACEMENT_TEXELS / Math.max(1, w * h));
        return Math.min(budget, tier === 0 ? 2 : 1);
    }
    const isAxisX = config.axis === "x";
    const base = pickMapScale(w, h, bezel, radius, config.blur, isAxisX);
    if (radius <= 0) return base;
    const maxTexelScale = isAxisX
        ? Math.min(4, MAX_DISPLACEMENT_TEXELS / Math.max(1, w))
        : Math.sqrt(MAX_DISPLACEMENT_TEXELS / Math.max(1, w * h));
    let scale: number;
    if (tier === 2) {
        scale = Math.max(MAP_MIN_SCALE, base * 0.5);
    } else if (tier === 1 && resolveGlassSharpness(config.sharpness, config.blur) <= 0) {
        const chroma = resolveEffectiveChromaticAberration(config.chromaticAberration, config.abbeNumber, config.ior);
        scale = chroma > 0 ? Math.max(MAP_MIN_SCALE, base * 0.5) : base;
    } else if (isAxisX) {
        scale = base;
    } else if (config.blur > 8 && resolveGlassSharpness(config.sharpness, config.blur) <= 0) {
        scale = base;
    } else {
        scale = Math.max(base, Math.min(rasterScale, maxTexelScale));
    }
    return isAxisX ? scale : Math.min(scale, maxTexelScale);
}

function reattachFilters(defs: SVGDefsElement, node: PooledFilterElement | null, t1: PooledFilterElement | null): void {
    const parent = node?.parentNode;
    const next = node?.nextSibling ?? null;
    const parentT1 = t1?.parentNode;
    let nextT1: ChildNode | null = null;
    try {
        if (node) defs.appendChild(node);
        if (t1) {
            nextT1 = t1.nextSibling;
            defs.appendChild(t1);
        }
    } catch (error) {
        // Undo moves in reverse order, including an append that inserted before throwing.
        if (t1?.parentNode === defs) {
            if (parentT1) parentT1.insertBefore(t1, nextT1);
            else t1.remove();
        }
        if (node?.parentNode === defs) {
            if (parent) parent.insertBefore(node, next);
            else node.remove();
        }
        releaseEmptyDefs(defs);
        throw error;
    }
}

export function acquireSharedFilter(
    options: AcquireFilterOptions,
    tier = 0,
): SharedFilterRecord | null {
    const {
        sharedKey,
        config,
        w,
        h,
        actualW = w,
        actualH = h,
        radius,
        surface,
        rasterScale,
        svgDefs,
    } = options;

    const now = getNowMs();

    let resolvedSharedKey = sharedKey;
    while (true) {
        const existingRecord = sharedFilters.get(resolvedSharedKey);
        if (existingRecord === undefined) {
            break;
        }
        if (
            existingRecord.actualW !== actualW || existingRecord.actualH !== actualH
        ) {
            const exactKey = `${resolvedSharedKey}_${actualW}x${actualH}`;
            if (exactKey === resolvedSharedKey) {
                break;
            }
            resolvedSharedKey = exactKey;
            continue;
        }
        if (existingRecord.archetype?.decodeFailed) return null;
        const { node, nodeT1 } = existingRecord;
        const move = node && node.parentNode !== svgDefs;
        const moveT1 = nodeT1 && nodeT1.parentNode !== svgDefs;
        if (svgDefs && (move || moveT1)) {
            reattachFilters(svgDefs, move ? node : null, moveT1 ? nodeT1 : null);
        }
        lruUnusedFilterKeys.delete(resolvedSharedKey);
        existingRecord.refCount++;
        existingRecord.lastUsed = now;
        return existingRecord;
    }

    const blurAmt = config.blur;
    const ior = config.ior;
    const cornerStyle = config.cornerStyle === "squircle" ? "squircle" : "circular";
    const isAxisX = config.axis === "x";
    const clampedBezel = config.variant
        ? resolveMaterialLens(config, Math.min(w, h), radius, tier).depth
        : resolveRefractionBezel(isAxisX ? w : Math.min(w, h), config.bezel, config.adaptiveRefraction === true);
    const activeScale = options.mapScale ?? resolveSvgMapScale(config, w, h, radius, clampedBezel, rasterScale, tier);
    const svgBlur = PREBLUR_MODE === "svg" ? blurAmt : 0;
    const glassThickness = config.thickness;
    const fullPill = config.pill && (!config.variant || radius >= Math.min(w, h) / 2);
    const canonicalRadius = fullPill && !config.variant ? 0 : radius;
    const canonicalH = isAxisX ? 1 : h;
    const canonicalEdgeFade =
        isAxisX || config.refractionDirection === "all" ? 0 : config.refractionEdgeFade;
    const archetypeKey = config.variant
        ? [config.variant, w, h, canonicalRadius, clampedBezel, activeScale, isAxisX, fullPill].join("|")
        : [w, canonicalH, canonicalRadius, clampedBezel, glassThickness, Math.fround(ior), surface, cornerStyle,
            config.pill ? 1 : 0, isAxisX ? 1 : 0, config.refractionDirection, canonicalEdgeFade, svgBlur, activeScale].join("|");
    let archetype: FilterArchetype | null = null;
    if (lastArchVal1 && !lastArchVal1.evicted && archetypeKey === lastArchKey1) {
        archetype = lastArchVal1;
    } else if (lastArchVal2 && !lastArchVal2.evicted && archetypeKey === lastArchKey2) {
        archetype = lastArchVal2;
        lastArchKey2 = lastArchKey1;
        lastArchVal2 = lastArchVal1;
        lastArchKey1 = archetypeKey;
        lastArchVal1 = archetype;
    } else {
        archetype = filterArchetypeCache.get(archetypeKey) ?? null;
        if (archetype) {
            filterArchetypeCache.delete(archetypeKey);
            filterArchetypeCache.set(archetypeKey, archetype);
        }

        if (!archetype) {
            let targetW: number;
            let targetH: number;
            let effectiveScale: number;
            if (isAxisX) {
                targetH = 1;
                targetW = Math.min(MAX_DISPLACEMENT_TEXELS, Math.max(4, Math.round(w * activeScale)));
                effectiveScale = targetW / w;
            } else if (w >= h) {
                targetH = Math.max(2, Math.round(h * activeScale));
                effectiveScale = targetH / h;
                targetW = Math.max(4, Math.round(w * effectiveScale));
            } else {
                targetW = Math.max(4, Math.round(w * activeScale));
                effectiveScale = targetW / w;
                targetH = Math.max(2, Math.round(h * effectiveScale));
            }
            if (targetW * targetH > MAX_DISPLACEMENT_TEXELS) {
                const shrink = Math.sqrt(MAX_DISPLACEMENT_TEXELS / (targetW * targetH));
                targetW = Math.max(4, Math.floor(targetW * shrink));
                targetH = Math.max(2, Math.floor(targetH * shrink));
                targetW = Math.min(targetW, Math.floor(MAX_DISPLACEMENT_TEXELS / 2));
                targetH = Math.min(targetH, Math.floor(MAX_DISPLACEMENT_TEXELS / targetW));
                effectiveScale = Math.min(targetW / w, targetH / h);
            }

            const wasmRes = getWasmDisplacementBmp(
                targetW,
                targetH,
                radius,
                clampedBezel,
                glassThickness,
                effectiveScale,
                ior,
                surface,
                fullPill,
                isAxisX,
                cornerStyle,
                config,
            );

            if (!wasmRes) {
                return null;
            }

            const { blobUrl, createdNew, decoded: blobDecoded } = acquireCachedDisplacementBlobUrl(wasmRes.blob);
            if (createdNew) {
                activeBlobUrlCount++;
            }

            const needsSeparateT1Filter = PREBLUR_MODE === "svg" && blurAmt > 0;
            const padPx = needsSeparateT1Filter ? Math.ceil(3 * blurAmt) : 0;
            const filterX = padPx === 0 ? "0%" : `-${((padPx / w) * 100).toFixed(2)}%`;
            const filterY = padPx === 0 ? "0%" : `-${((padPx / h) * 100).toFixed(2)}%`;
            const filterW = padPx === 0 ? "100%" : `${(100 + ((2 * padPx) / w) * 100).toFixed(2)}%`;
            const filterH = padPx === 0 ? "100%" : `${(100 + ((2 * padPx) / h) * 100).toFixed(2)}%`;

            archetype = {
                cacheKey: archetypeKey,
                targetW,
                targetH,
                effectiveScale,
                clampedBezel,
                blob: wasmRes.blob,
                blobUrl,
                maxDisplacement: wasmRes.maxDisplacement,
                needsSeparateT1Filter,
                filterX,
                filterY,
                filterW,
                filterH,
                debugStr: `${targetW}x${targetH} @${effectiveScale.toFixed(2)}x (element ${w}x${h})`,
                decoded: !createdNew && blobDecoded,
                preloadPromise: null,
                refCount: 0,
                evicted: false,
            };

            if (filterArchetypeCache.size >= MAX_FILTER_ARCHETYPES) {
                let oldest: FilterArchetype | undefined;
                for (const candidate of filterArchetypeCache.values()) {
                    oldest ??= candidate;
                    if (candidate.refCount === 0) {
                        oldest = candidate;
                        break;
                    }
                }
                if (oldest) evictArchetype(oldest);
            }
            filterArchetypeCache.set(archetypeKey, archetype);
        }

        lastArchKey2 = lastArchKey1;
        lastArchVal2 = lastArchVal1;

        lastArchKey1 = archetypeKey;
        lastArchVal1 = archetype;
    }

    if (!archetype) {
        return null;
    }

    if (archetype.decodeFailed) return null;
    // Pin the bitmap through construction, but publish only after both nodes and preload succeed.
    archetype.refCount++;
    let record: SharedFilterRecord | undefined;
    try {
        record = buildSharedFilterRecord(options, resolvedSharedKey, archetype, tier, now);
        svgDefs.appendChild(record.node!);
        if (record.nodeT1) svgDefs.appendChild(record.nodeT1);
        if (!record.ready) startMapPreload(record, archetype);
        sharedFilters.set(resolvedSharedKey, record);
        return record;
    } catch (error) {
        record?.finishPreload?.(false, false);
        record?.nodeT1?.remove();
        record?.node?.remove();
        releaseEmptyDefs(svgDefs);
        releaseArchetype(archetype);
        throw error;
    }
}

function buildSharedFilterRecord(
    options: AcquireFilterOptions,
    resolvedSharedKey: string,
    archetype: FilterArchetype,
    tier: number,
    now: number,
): SharedFilterRecord {
    const { baseKey, config, w, h, actualW = w, actualH = h } = options;
    const { blur: blurAmt, ior } = config;
    const combinedUrl = archetype.blobUrl ?? "";
    const resolvedScales = resolveSvgFilterScales(archetype, config, actualW, actualH, tier);
    const scaleValue = resolvedScales.scaleValue;
    const filterChromaticAberration = config.chromaticAberration;
    const filterAbbeNumber = config.abbeNumber;
    filterIdCounter++;
    const filterId = `lg-${filterIdCounter}`;
    const needsSeparateT1Filter = archetype.needsSeparateT1Filter;
    const filterIdT1 = needsSeparateT1Filter ? `lg-${filterIdCounter}-t1` : filterId;

    const { filterNode, feImage } = buildFilterElement(
        filterId,
        archetype.filterX,
        archetype.filterY,
        archetype.filterW,
        archetype.filterH,
        combinedUrl,
        actualW,
        actualH,
        scaleValue,
        config.colorMatrix,
        blurAmt,
        false,
        0,
        filterChromaticAberration,
        filterAbbeNumber,
        ior,
        config.variant ? { config, tier, ...resolvedScales } : undefined,
    );

    let filterNodeT1: PooledFilterElement | null = null;
    let feImageT1: PooledFeImageElement | null = null;
    if (needsSeparateT1Filter) {
        const blurAmtT1 = (blurAmt * 0.5).toFixed(2);
        const padPxT1 = Math.ceil(1.5 * blurAmt);
        const filterXT1 = padPxT1 === 0 ? "0%" : `-${((padPxT1 / w) * 100).toFixed(2)}%`;
        const filterYT1 = padPxT1 === 0 ? "0%" : `-${((padPxT1 / h) * 100).toFixed(2)}%`;
        const filterWT1 = padPxT1 === 0 ? "100%" : `${(100 + ((2 * padPxT1) / w) * 100).toFixed(2)}%`;
        const filterHT1 = padPxT1 === 0 ? "100%" : `${(100 + ((2 * padPxT1) / h) * 100).toFixed(2)}%`;
        const t1Result = buildFilterElement(
            filterIdT1,
            filterXT1,
            filterYT1,
            filterWT1,
            filterHT1,
            combinedUrl,
            actualW,
            actualH,
            scaleValue,
            config.colorMatrix,
            blurAmtT1,
            true,
            0,
            filterChromaticAberration,
            filterAbbeNumber,
            ior,
        );
        filterNodeT1 = t1Result.filterNode;
        feImageT1 = t1Result.feImage;
    }

    const isReady = archetype.decoded;
    return {
        key: resolvedSharedKey,
        scoped: options.svgDefs.ownerDocument !== document || "host" in options.svgDefs.getRootNode(),
        baseKey,
        filterId,
        filterIdT1,
        node: filterNode,
        nodeT1: filterNodeT1,
        feImage,
        feImageT1,
        refCount: 1,
        blobUrl: combinedUrl,
        lastUsed: now,
        ready: isReady,
        readyPromise: isReady ? RESOLVED_VOID_PROMISE : null,
        preloadImage: null,
        preloadTimerId: null,
        actualW,
        actualH,
        lastFeW: actualW,
        lastFeH: actualH,
        archetype,
    };
}

export function disposeSharedFilter(key: string, immediate = false): void {
    if (!key) return;
    const record = sharedFilters.get(key);
    if (!record) return;

    if (!record.archetype) {
        record.finishPreload?.(false, !immediate);
    } else if (record.archetype.refCount <= 1) {
        (record.archetype.finishPreload ?? record.finishPreload)?.(false, !immediate);
    }

    const node = record.node;
    const defs = node?.parentElement ?? null;
    if (node) {
        // A document filter can be adopted while waiting for idle eviction.
        const poolable = !immediate && !record.scoped && node.ownerDocument === document &&
            !("host" in node.getRootNode());
        if (node.parentNode) {
            node.remove();
        }
        if (
            poolable &&
            node._isStd &&
            !node._hasMatrix &&
            node._feImage &&
            node._feDisp &&
            freeStdFilterPool.length < MAX_POOLED_STD_FILTERS
        ) {
            freeStdFilterPool.push(node);
        } else if (
            poolable &&
            node._isChroma &&
            !node._hasMatrix &&
            node._feImage &&
            node._feDispWarm &&
            node._feDispCool &&
            freeChromaFilterPool.length < MAX_POOLED_CHROMA_FILTERS
        ) {
            freeChromaFilterPool.push(node);
        }
    }
    if (record.nodeT1 && record.nodeT1.parentNode) {
        record.nodeT1.remove();
    }
    releaseEmptyDefs(defs);
    record.node = null;
    record.nodeT1 = null;
    record.feImage = null;
    record.feImageT1 = null;
    const archetype = record.archetype;
    record.archetype = null;
    if (archetype) releaseArchetype(archetype);

    sharedFilters.delete(key);
    lruUnusedFilterKeys.delete(key);
}

export function resetActiveBlobUrlCount(): void {
    activeBlobUrlCount = 0;
}

export function releaseSharedFilter(
    key: string | null,
    expectedRecord: SharedFilterRecord | null = null,
): void {
    if (!key) return;
    const record = sharedFilters.get(key);
    if (!record) return;
    if (expectedRecord && record !== expectedRecord) return;
    record.refCount--;
    if (record.refCount <= 0) {
        record.refCount = 0;
        // The global LRU and element pools must not retain an iframe or shadow tree.
        if (record.scoped || (record.node && (record.node.ownerDocument !== document || "host" in record.node.getRootNode()))) {
            disposeSharedFilter(key, true);
            return;
        }
        record.lastUsed = getNowMs();
        lruUnusedFilterKeys.delete(key);
        lruUnusedFilterKeys.add(key);
        while (lruUnusedFilterKeys.size > MAX_LRU_FILTERS) {
            const evictKey = lruUnusedFilterKeys.keys().next().value;
            if (evictKey !== undefined) {
                disposeSharedFilter(evictKey, false);
            } else {
                break;
            }
        }
        scheduleLruEviction();
    }
}

export function decrementActiveBlobUrlCount(): void {
    if (activeBlobUrlCount > 0) activeBlobUrlCount--;
}

setOnBlobUrlEvicted(decrementActiveBlobUrlCount);
