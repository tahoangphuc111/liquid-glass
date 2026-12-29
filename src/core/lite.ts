import { physicalBorderSize } from "./resize.js";
import { resolveGlassStyleRoot } from "./styles.js";
import { SVG_NS } from "./config.js";
import { resolveMaterialLens } from "./material.js";
import { observeSharedElementResize } from "./observer.js";
import type { GlassConfig } from "./types.js";

const MAX_TEXELS = 8192;
const MAX_DIRECT_TEXELS = 32768;
const MAX_DENSE_TEXELS = 524288;
const MAX_MASK_TEXELS = 2048;
const HEADER = 124;
const NEUTRAL = 0x80808080;
const CHANNELS = [
    "1 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 1 0",
    "0 0 0 0 0 0 1 0 0 0 0 0 0 0 0 0 0 0 1 0",
    "0 0 0 0 0 0 0 0 0 0 0 0 1 0 0 0 0 0 1 0",
];

function bitmap(w: number, h: number) {
    const buffer = new ArrayBuffer(HEADER + w * h * 4);
    const header = new DataView(buffer);
    header.setUint16(0, 0x4d42, true);
    header.setUint32(2, buffer.byteLength, true);
    header.setUint32(10, HEADER, true);
    header.setUint32(14, 108, true);
    header.setInt32(18, w, true);
    header.setInt32(22, -h, true);
    header.setUint16(26, 1, true);
    header.setUint16(28, 32, true);
    header.setUint32(30, 3, true);
    header.setUint32(34, w * h * 4, true);
    header.setUint32(54, 0xff0000, true);
    header.setUint32(58, 0xff00, true);
    header.setUint32(62, 0xff, true);
    header.setUint32(66, 0xff000000, true);
    header.setUint32(70, 0x73524742, true);
    return buffer;
}

function canAlign(width: number, height: number, density: 1 | 2) {
    return Number.isInteger(width * density) && Number.isInteger(height * density) &&
        Math.min(width, height) >= 8 && Math.max(width, height) <= 512 && width * height <= MAX_DIRECT_TEXELS;
}

export function createLiteMap(
    width: number, height: number, radius: number, depth: number, lateral: boolean, axis: string, direct = false, density: 1 | 2 = 1,
) {
    const aligned = direct && canAlign(width, height, density);
    const scale = aligned ? density : Math.min(0.5, 512 / Math.max(width, height), Math.sqrt(MAX_TEXELS / (width * height)));
    const w = aligned ? width * density : Math.max(8, Math.floor(width * scale / 2) * 2);
    const h = aligned ? height * density : Math.max(8, Math.floor(height * scale / 2) * 2);
    const buffer = bitmap(w, h);
    const pixels = new Uint32Array(buffer, HEADER);
    pixels.fill(NEUTRAL);
    const stepX = width / w, stepY = height / h;
    const sideX = lateral && width > height ? 0.936 / width : 0;
    const sideY = lateral && height > width ? 0.936 / height : 0;
    const r = Math.min(radius, width / 2, height / 2);
    const pitch = Math.max(stepX, stepY);
    const edgeDepth = Math.max(1, depth);
    const invDepth = 1 / edgeDepth;
    const firstX = Math.min(stepX / 2, edgeDepth * 0.15);
    const firstY = Math.min(stepY / 2, edgeDepth * 0.15);
    for (let j = 0; j < h / 2; j++) {
        const top = j * w, bottom = (h - j - 1) * w;
        const y = top === bottom ? height / 2 : j * stepY + firstY, v = r - y, b = Math.max(0, v);
        for (let i = 0; i < w / 2; i++) {
            const x = 2 * i === w - 1 ? width / 2 : i * stepX + firstX, u = r - x, a = Math.max(0, u);
            const len = Math.sqrt(a * a + b * b);
            const distance = r - len - Math.min(0, Math.max(u, v));
            if (distance >= edgeDepth) break;
            if (distance < -pitch) continue;
            const nx = len ? a / len : u > v ? 1 : 0;
            const ny = len ? b / len : u > v ? 0 : 1;
            const t = 1 - Math.max(0, distance) * invDepth;
            const sag = 1 - Math.sqrt(Math.max(0, 1 - t * t));
            const dx = axis === "vertical" || x === width / 2 ? 0 : Math.round(63 * sag * (nx + sideX * (width / 2 - x) * (1 - nx))) * 2;
            const dy = axis === "horizontal" || top === bottom ? 0 : Math.round(127 * sag * (ny + sideY * (height / 2 - y) * (1 - ny)));
            const upper = (128 + dy) * 0x010101;
            const lower = (dy ? 127 - dy : 128) * 0x010101;
            const left = (128 + dx) << 24, right = (128 - dx) << 24;
            if (!a && ny === 1) {
                const strength = 63 * sag;
                let shift = dx;
                while (shift && i < (w >> 1)) {
                    const mirror = w - 1 - i;
                    const near = (128 + shift) << 24, far = (128 - shift) << 24;
                    pixels[top + i] = near | upper;
                    pixels[top + mirror] = far | upper;
                    pixels[bottom + i] = near | lower;
                    pixels[bottom + mirror] = far | lower;
                    i++;
                    shift = Math.round(strength * (sideX * (width / 2 - (i * stepX + firstX)))) * 2;
                }
                pixels.fill(0x80000000 | upper, top + i, top + w - i);
                pixels.fill(0x80000000 | lower, bottom + i, bottom + w - i);
                break;
            }
            const mirror = w - 1 - i;
            pixels[top + i] = left | upper;
            pixels[top + mirror] = right | upper;
            pixels[bottom + i] = left | lower;
            pixels[bottom + mirror] = right | lower;
        }
        if (y >= r && y >= edgeDepth && (!sideY || axis === "horizontal")) {
            const end = bottom + w;
            for (let size = w; top + size < end; size *= 2) {
                pixels.copyWithin(top + size, top, Math.min(top + size, end - size));
            }
            break;
        }
    }
    return buffer;
}

function edgeMask(width: number, height: number, radius: number, depth: number) {
    const scale = Math.min(0.25, 128 / Math.max(width, height), Math.sqrt(MAX_MASK_TEXELS / (width * height)));
    const w = Math.max(4, Math.floor(width * scale / 2) * 2);
    const h = Math.max(4, Math.floor(height * scale / 2) * 2);
    const buffer = bitmap(w, h);
    const pixels = new Uint32Array(buffer, HEADER);
    const feather = Math.max(1, 0.23 * depth);
    const end = depth + Math.min(2, feather * 0.4);
    const stepX = width / w, stepY = height / h;
    const firstX = Math.min(stepX / 2, depth * 0.15);
    const firstY = Math.min(stepY / 2, depth * 0.15);
    for (let row = 0; row < h / 2; row++) {
        const v = radius - (row * stepY + firstY);
        const b = Math.max(0, v);
        for (let col = 0; col < w / 2; col++) {
            const u = radius - (col * stepX + firstX);
            const a = Math.max(0, u);
            const distance = radius - Math.sqrt(a * a + b * b) - Math.min(0, Math.max(u, v));
            if (distance >= end) break;
            const t = Math.min(1, (end - distance) / feather);
            const alpha = Math.round(255 * t * t * (3 - 2 * t)) << 24;
            const i = row * w + col, j = (row + 1) * w - col - 1;
            pixels[i] = pixels[j] = pixels[pixels.length - i - 1] = pixels[pixels.length - j - 1] = alpha;
        }
    }
    return dataUrl(buffer);
}

interface LensMap {
    key: string;
    url: string;
    mask?: string;
    denseTexels: number;
    count: number;
}

interface LitePool {
    document: Document;
    scope: Document | ShadowRoot;
    root?: SVGSVGElement;
    filters: Map<string, LiteFilter>;
}

interface Density {
    document: Document;
    onChange: () => void;
    aligned: Set<Surface>;
    query?: MediaQueryList;
    dense: boolean;
}

interface LiteFilter {
    pool: LitePool;
    target?: string;
    key: string;
    map: LensMap;
    node: SVGFilterElement;
    rays: SVGFEDisplacementMapElement[];
    queued: number;
    count: number;
}

interface Surface {
    element: HTMLElement;
    config: GlassConfig | (() => GlassConfig);
    width: number;
    height: number;
    filter?: LiteFilter;
    density?: Density;
    stop: () => void;
}

const surfaces = new WeakMap<HTMLElement, Surface>();
const maps = new Map<string, LensMap>();
// A bitmap can serve multiple trees. Fragment URLs belong to a single
// tree while all trees in a document share a resolution listener.
const densities = new WeakMap<Document, Density>();
const pools = new WeakMap<Document | ShadowRoot, LitePool>();
const livePools = new Set<LitePool>();

function poolFor(element: HTMLElement): LitePool {
    const scope = resolveGlassStyleRoot(element)!;
    let pool = pools.get(scope);
    if (!pool) {
        pool = { document: element.ownerDocument, scope, filters: new Map() };
        pools.set(scope, pool);
    } else if (pool.document !== element.ownerDocument) {
        // A shadow root retains its identity when its host changes documents.
        pool.document = element.ownerDocument;
    }
    return pool;
}

function poolParent({ scope }: LitePool) {
    return "host" in scope ? scope : scope.body ?? scope.documentElement;
}

let serial = 0;
let active = 0;
let denseTexels = 0;

function node<K extends keyof SVGElementTagNameMap>(parent: Element | DocumentFragment, name: K, attrs: Record<string, string | number>) {
    const el = parent.ownerDocument.createElementNS(SVG_NS, name);
    for (const key in attrs) el.setAttribute(key, String(attrs[key]));
    return parent.appendChild(el);
}

function buildFilter(pool: LitePool, map: LensMap, key: string, w: number, h: number, travel: number, split: number) {
    const { document, filters } = pool;
    const filter = node(document.createDocumentFragment(), "filter", {
        id: "lg-lite-" + ++serial, x: 0, y: 0, width: "100%", height: "100%", "color-interpolation-filters": "sRGB",
    });
    node(filter, "feImage", { href: map.url, x: 0, y: 0, width: w, height: h, preserveAspectRatio: "none", result: "lens" });
    const rays: SVGFEDisplacementMapElement[] = [];
    const ray = (scale: number, result: string, input = "SourceGraphic") => rays.push(node(filter, "feDisplacementMap", {
        in: input, in2: "lens", xChannelSelector: "A", yChannelSelector: "G", scale, result,
    }));
    const scale = travel * 2;
    if (split > 0) {
        for (let i = 0; i < 3; i++) {
            const intermediate = "ray" + i;
            const channel = "c" + i;
            const distance = scale + (i - 1) * split;
            if (map.denseTexels) {
                node(filter, "feColorMatrix", { in: "SourceGraphic", type: "matrix", values: CHANNELS[i]!, result: intermediate });
                ray(distance, channel, intermediate);
            } else {
                ray(distance, intermediate);
                node(filter, "feColorMatrix", { in: intermediate, type: "matrix", values: CHANNELS[i]!, result: channel });
            }
        }
        node(filter, "feBlend", { in: "c0", in2: "c1", mode: "screen", result: "rg" });
        node(filter, "feBlend", { in: "rg", in2: "c2", mode: "screen", result: "base" });
    } else {
        ray(scale, "base");
    }
    if (map.mask) {
        node(filter, "feGaussianBlur", { in: "base", stdDeviation: 0.5, edgeMode: "duplicate", result: "soft" });
        node(filter, "feGaussianBlur", { in: "soft", stdDeviation: 0.68, edgeMode: "duplicate", result: "haze" });
        node(filter, "feComposite", { in: "soft", in2: "haze", operator: "arithmetic", k2: 2.25, k3: -1.25, result: "smooth" });
        node(filter, "feImage", { href: map.mask, x: 0, y: 0, width: w, height: h, preserveAspectRatio: "none", result: "edge" });
        node(filter, "feComposite", { in: "smooth", in2: "edge", operator: "in", result: "rim" });
        node(filter, "feComposite", { in: "rim", in2: "base", operator: "over" });
    }
    pool.root ??= node(poolParent(pool), "svg", {
        width: 0, height: 0, "aria-hidden": "true", "data-lg-defs": "", style: "position:absolute;pointer-events:none",
    });
    pool.root.appendChild(filter);
    livePools.add(pool);
    const record: LiteFilter = { pool, key, node: filter, rays, count: 0, queued: 0, map };
    map.count++;
    filters.set(key, record);
    return record;
}

function release(filter?: LiteFilter) {
    if (!filter || --filter.count) return;
    filter.node.remove();
    const { pool } = filter;
    pool.filters.delete(filter.key);
    filter.map.count--;
    cleanUnused(pool, filter.map);
}

function cleanUnused(pool: LitePool, map: LensMap) {
    if (!pool.filters.size) {
        pool.root?.remove();
        pool.root = undefined;
        livePools.delete(pool);
    }
    if (!map.count) {
        maps.delete(map.key);
        denseTexels -= map.denseTexels;
        if (map.url.startsWith("blob:")) URL.revokeObjectURL(map.url);
    }
}

function mapUrl(buffer: ArrayBuffer) {
    if (typeof URL.createObjectURL === "function") {
        return URL.createObjectURL(new Blob([buffer], { type: "image/bmp" }));
    }
    return dataUrl(buffer);
}

function dataUrl(buffer: ArrayBuffer) {
    const bytes = new Uint8Array(buffer);
    let binary = "";
    for (let i = 0; i < bytes.length; i += 8192) {
        binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    }
    return "data:image/bmp;base64," + btoa(binary);
}

function prepare(surface: Surface) {
    const { element, width: w, height: h, filter: old } = surface;
    const scene = element.hasAttribute("data-lg-scene");
    const aligned = !scene && canAlign(w, h, 2);
    const pool = poolFor(element);
    trackDensity(surface, aligned ? pool.document : undefined);
    if (!w || !h) {
        if (old) {
            release(old);
            surface.filter = undefined;
            active--;
            element.style.removeProperty("--_lg-filter");
            element.removeAttribute("data-lg-refracting");
        }
        return;
    }
    const config = typeof surface.config === "function" ? surface.config() : surface.config;
    if (surfaces.get(element) !== surface) return;
    const span = Math.min(w, h);
    const radius = config.pill ? span / 2 : Math.min(config.radius, span / 2);
    const axis = config.axis === "x" ? "horizontal" : config.refractionDirection ?? "all";
    const lateral = config.variant === "regular";
    const lens = resolveMaterialLens(config, span, radius || span / 2, 2);
    const depth = lens.depth;
    const travel = lens.travel;
    const split = lens.dispersion;
    const dense = surface.density?.dense ?? false;
    const mapKey = [w, h, radius, depth, lateral, axis, scene, dense].join("|");
    const key = mapKey + "|" + travel + "|" + split;
    // Resolve accessors before allocating or retuning a pooled filter.
    const blur = Math.min(1.25, config.blur * 0.15) * (1 - (config.sharpness ?? 0));
    const saturation = config.saturation ?? (config.variant === "clear" ? 1.14 : 1.9);
    return { surface, pool, old, w, h, scene, radius, depth, lateral, axis, dense, mapKey, key, travel, split, blur, saturation };
}

type Paint = NonNullable<ReturnType<typeof prepare>>;

function paint(plan: Paint) {
    const { surface, pool, old, w, h, scene, radius, depth, lateral, axis, dense, mapKey, key, travel, split, blur, saturation } = plan;
    const { element } = surface;
    if (surfaces.get(element) !== surface || surface.filter !== old) return;
    const { scope, root, filters } = pool;
    if (root) {
        if (!root.isConnected) {
            // A restored DOM snapshot can already contain the same fragment IDs.
            const id = root.firstElementChild?.id;
            const replacement = id && scope.getElementById(id)?.parentElement;
            if (replacement && replacement.isEqualNode(root)) replacement.replaceWith(root);
            else poolParent(pool).appendChild(root);
        }
        if (root.childElementCount < filters.size) {
            for (const entry of filters.values()) {
                if (entry.node.parentNode !== root) root.appendChild(entry.node);
            }
        }
    }
    let record = filters.get(key);
    if (!record && old && old.pool === pool && (old.count === 1 || (old.count === old.queued && old.target === key)) &&
        old.map.key === mapKey && old.rays.length === (split > 0 ? 3 : 1)) {
        const previous = old.rays.map(ray => ray.getAttribute("scale")!);
        try {
            old.rays.forEach((ray, index) => {
                const scale = String(travel * 2 + (index - 1) * split);
                if (previous[index] !== scale) ray.setAttribute("scale", scale);
            });
        } catch (error) {
            old.rays.forEach((ray, i) => {
                if (ray.getAttribute("scale") !== previous[i]) ray.setAttribute("scale", previous[i]!);
            });
            throw error;
        }
        filters.delete(old.key);
        old.key = key;
        filters.set(key, old);
        record = old;
    }
    if (!record) {
        let map = maps.get(mapKey);
        if (!map) {
            const mask = scene ? edgeMask(w, h, radius, depth) : undefined;
            const texels = dense && denseTexels + w * h * 4 <= MAX_DENSE_TEXELS ? w * h * 4 : 0;
            const url = mapUrl(createLiteMap(w, h, radius, depth, lateral, axis, !scene, texels ? 2 : 1));
            map = { key: mapKey, url, mask, denseTexels: texels, count: 0 };
            denseTexels += texels;
            maps.set(mapKey, map);
        }
        try {
            record = buildFilter(pool, map, key, w, h, travel, split);
        } catch (error) {
            cleanUnused(pool, map);
            throw error;
        }
    }
    if (record.node.parentNode !== pool.root) pool.root!.appendChild(record.node);
    const prefix = blur >= 0.5 ? "blur(" + blur.toFixed(2) + "px) " : "";
    const value = prefix + "url(#" + record.node.id + ") saturate(" + saturation + ")";
    if (record !== old) record.count++;
    try {
        if (element.style.getPropertyValue("--_lg-filter") !== value) element.style.setProperty("--_lg-filter", value);
    } catch (error) {
        if (record !== old) release(record);
        throw error;
    }
    // A style reaction can synchronously release or replace this surface.
    if (surfaces.get(element) !== surface || surface.filter !== old) {
        if (record !== old) release(record);
        return;
    }
    if (record !== old) {
        surface.filter = record;
        if (!old) active++;
        release(old);
    }
    element.toggleAttribute("data-lg-refracting", true);
}

let pending = new Set<Surface>();

function queuePaint(surface: Surface) {
    if (!pending.size) queueMicrotask(flush);
    pending.add(surface);
}

export function syncLiteDensity(doc: Document) {
    const density = densities.get(doc);
    if (!density) return;
    const dense = doc.defaultView?.devicePixelRatio === 2;
    if (density.dense === dense) return;
    density.dense = dense;
    for (const surface of density.aligned) queuePaint(surface);
}

function trackDensity(surface: Surface, doc?: Document) {
    const previous = surface.density;
    if (previous?.document === doc) return;
    if (previous && previous.aligned.delete(surface) && !previous.aligned.size) {
        previous.query?.removeEventListener?.("change", previous.onChange);
        densities.delete(previous.document);
    }
    surface.density = undefined;
    if (!doc) return;
    let density = densities.get(doc);
    if (!density) {
        const query = doc.defaultView?.matchMedia?.("(resolution: 2dppx)");
        const onChange = () => syncLiteDensity(doc);
        density = { document: doc, aligned: new Set(), query, onChange, dense: doc.defaultView?.devicePixelRatio === 2 };
        query?.addEventListener?.("change", onChange);
        densities.set(doc, density);
    } else {
        syncLiteDensity(doc);
    }
    density.aligned.add(surface);
    surface.density = density;
}

function flush() {
    const batch = pending;
    pending = new Set();
    const plans: Paint[] = [];
    // Only retune a shared filter if every owner resolved the same target.
    for (const surface of batch) {
        if (surfaces.get(surface.element) !== surface) continue;
        try {
            const plan = prepare(surface);
            if (!plan) continue;
            const { old, key } = plan;
            if (old) {
                if (!old.queued) old.target = key;
                else if (old.target !== key) old.target = undefined;
                old.queued++;
            }
            plans.push(plan);
        } catch (error) {
            console.error("[LiquidGlass] Lite paint failed", error);
        }
    }
    for (const plan of plans) {
        try {
            paint(plan);
        } catch (error) {
            console.error("[LiquidGlass] Lite paint failed", error);
        } finally {
            if (plan.old && !--plan.old.queued) plan.old.target = undefined;
        }
    }
}

export function updateLiteSurface(element: HTMLElement, config: Surface["config"], refresh = false) {
    const surface = surfaces.get(element);
    if (!surface) {
        const state: Surface = { element, config, width: 0, height: 0, stop: () => {} };
        surfaces.set(element, state);
        const resize = (entry?: ResizeObserverEntry) => {
            const size = entry && physicalBorderSize(entry);
            const width = size?.width ?? element.offsetWidth;
            const height = size?.height ?? element.offsetHeight;
            if (width === state.width && height === state.height) return;
            state.width = width;
            state.height = height;
            pending.delete(state);
            const plan = prepare(state);
            if (plan) paint(plan);
        };
        try {
            state.stop = observeSharedElementResize(element, resize, true);
            // A cached size can paint and dispose us before subscribe returns.
            if (surfaces.get(element) !== state) return state.stop();
            if (typeof ResizeObserver !== "function") resize();
        } catch (error) {
            if (surfaces.get(element) === state) releaseLiteSurface(element);
            throw error;
        }
        return;
    }
    surface.config = config;
    if (refresh) {
        syncLiteDensity(element.ownerDocument);
        const width = element.offsetWidth, height = element.offsetHeight;
        if (width !== Math.round(surface.width)) surface.width = width;
        if (height !== Math.round(surface.height)) surface.height = height;
    }
    if (!surface.filter && (!surface.width || !surface.height)) return;
    queuePaint(surface);
}

export function releaseLiteSurface(element: HTMLElement) {
    const surface = surfaces.get(element);
    if (!surface) return;
    pending.delete(surface);
    trackDensity(surface);
    surfaces.delete(element);
    surface.stop();
    if (surface.filter) active--;
    release(surface.filter);
    element.style.removeProperty("--_lg-filter");
    element.removeAttribute("data-lg-refracting");
}

export function liteStats() {
    let nodes = 0, blobs = 0, filters = 0;
    for (const pool of livePools) {
        filters += pool.filters.size;
        for (const filter of pool.filters.values()) if (filter.node.isConnected) nodes++;
    }
    for (const map of maps.values()) if (map.url.startsWith("blob:")) blobs++;
    return { filters, nodes, blobs, active };
}
