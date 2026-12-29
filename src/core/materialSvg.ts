import { SVG_NS } from "./config.js";
import type { GlassConfig } from "./types.js";

export interface MaterialFilter {
    config: GlassConfig;
    tier: number;
    warmScale: string;
    coolScale: string;
    useChromatic: boolean;
}

export interface MaterialNodes {
    haze?: SVGFEDisplacementMapElement;
    reflection?: SVGFECompositeElement;
    gain: number;
}

function add<K extends keyof SVGElementTagNameMap>(filter: SVGFilterElement, name: K, attrs: Record<string, string | number>) {
    const node = filter.ownerDocument.createElementNS(SVG_NS, name);
    for (const key in attrs) node.setAttribute(key, String(attrs[key]));
    return filter.appendChild(node);
}

export function addMaterialMaps(filter: SVGFilterElement, image: SVGFEImageElement, height: number, lit: boolean): void {
    image.setAttribute("height", String(height * 3));
    image.setAttribute("result", "xMap");
    const planes = lit ? ["yMap", "illumination"] : ["yMap"];
    for (const [index, result] of planes.entries()) {
        const plane = image.cloneNode(false) as SVGFEImageElement;
        plane.setAttribute("y", String(-height * (index + 1)));
        plane.setAttribute("result", result);
        filter.appendChild(plane);
    }
    add(filter, "feColorMatrix", {
        in: "xMap", result: "x", type: "matrix",
        values: "0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  1 0 0 0 0",
    });
    add(filter, "feComposite", {
        in: "yMap", in2: "x", operator: "in", result: "disp_map",
    });
}

export function addMaterialDetail(filter: SVGFilterElement, { config, tier, useChromatic }: MaterialFilter, source = "SourceGraphic"): string {
    const clear = config.variant === "clear";
    const afterMerge = clear && useChromatic;
    if (tier > 0 || afterMerge !== (source !== "SourceGraphic")) return source;
    const blur = Math.min(60, config.blur);
    const kernel = afterMerge ? Math.max(blur * 0.282, Math.min(0.31, blur * 0.415))
        : blur * (clear ? 0.282 : 0.031);
    const sigma = kernel * (1 - (config.sharpness ?? 0));
    if (sigma < 0.1) return source;
    add(filter, "feGaussianBlur", {
        in: source, stdDeviation: sigma, edgeMode: "duplicate", result: "detail",
    });
    return "detail";
}

export function hazeScale(blur: number, clear: boolean, scale: string): string {
    if (clear) return scale;
    const t = Math.min(1, blur / 11);
    return (Number(scale) * (1 - 0.87 * t * t * (3 - 2 * t))).toFixed(3);
}

export function reflectionGain(config: GlassConfig): number {
    return config.variant === "clear"
        ? (config.highlight ?? 0.95) * (0.48 / 0.95) * 1.55
        : (config.highlight ?? 0.5) * (0.246 / 0.5) * 1.8;
}

export function finishMaterialFilter(
    filter: SVGFilterElement, { config, tier }: MaterialFilter, sharp: string, scale: string,
): MaterialNodes {
    const nodes: MaterialNodes = { gain: reflectionGain(config) };
    const clear = config.variant === "clear";
    const dark = config.dark;
    const blur = Math.min(60, config.blur) * (tier === 0 ? 1 : tier === 1 ? 0.5 : 0);
    let input = sharp;
    let reflectionSource = "SourceGraphic";
    if (blur > 0.1 && config.sharpness !== 1) {
        add(filter, "feGaussianBlur", {
            in: "SourceGraphic", stdDeviation: blur * (clear ? 1.50 : dark ? 1.15 : 1.04),
            edgeMode: "duplicate", result: "diffuse",
        });
        const t = Math.min(1, blur / (clear ? 1.5 : 11));
        const ramp = t * t * (3 - 2 * t);
        const baseDetail = clear ? 0.76 - 0.26 * ramp : dark ? 0.20 : 0.224;
        const detail = baseDetail + (1 - baseDetail) * (config.sharpness ?? 0);
        nodes.haze = add(filter, "feDisplacementMap", {
            in: "diffuse", in2: "disp_map", xChannelSelector: "A", yChannelSelector: "G",
            scale: hazeScale(blur, clear, scale), result: "haze",
        });
        add(filter, "feComposite", {
            in: sharp, in2: "haze", operator: "arithmetic", k2: detail, k3: 1 - detail, result: "body",
        });
        input = "body";
        reflectionSource = "diffuse";
    }
    const matrix = (gain: number, color: number, offset: number, result: string, source = input) => {
        const luma = [0.213, 0.715, 0.072];
        const rows = luma.map((_, i) =>
            [...luma.map((v, j) => v * (gain - color) + (i === j ? color : 0)), 0, offset].join(" "),
        );
        add(filter, "feColorMatrix", {
            in: source, type: "matrix", values: rows.join(" ") + " 0 0 0 1 0", result,
        });
    };
    if (clear) {
        const clarity = Math.max(0, 1 - config.blur / 1.5);
        matrix(0.955, 1.061 + 0.105 * clarity, 0.125 - 0.045 * clarity, "surface");
    } else if (!dark) {
        matrix(0.474, 0.897, 0.524, "surface");
    } else {
        matrix(1, 0, 0, "gray");
        matrix(0.4925, 0.563, 0.25, "pale");
        add(filter, "feComposite", {
            in: "gray", in2: "gray", operator: "arithmetic", k1: -0.487, k4: 0.5, result: "curve",
        });
        add(filter, "feComposite", {
            in: "pale", in2: "curve", operator: "arithmetic", k2: 2, k3: 1, k4: -0.876, result: "surface",
        });
    }
    if (nodes.gain > 0) {
        const peak = clear ? 1.55 : 1.8;
        if (clear) {
            matrix(0, 0.52 / peak, 0.715 / peak, "rimHue", reflectionSource);
            add(filter, "feComposite", {
                in: "surface", in2: "rimHue", operator: "arithmetic", k2: 1.21 / peak, k3: 1, result: "rimColor",
            });
        } else {
            matrix(0, 0.85 / peak, 1 / peak, "rimColor", reflectionSource);
        }
        nodes.reflection = add(filter, "feComposite", {
            in: "rimColor", in2: "illumination", operator: "arithmetic", k1: nodes.gain, result: "reflection",
        });
        add(filter, "feComposite", {
            in: "surface", in2: "reflection", operator: "arithmetic", k2: 1, k3: 1,
        });
    }
    return nodes;
}
