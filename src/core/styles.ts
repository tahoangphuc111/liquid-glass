import { materialFallback, materialFallbackShadow } from "./material.js";
import rawLiquidGlassStyles from "../styles.css?raw";
import liteStyles from "../lite.css?raw";
import {
    formatCssFallbackFilter,
    formatGlassCoreFilter,
    resolveGlassConfigFromEffective,
    resolveGlassTheme,
    resolvePresetOptions,
} from "./config.js";
import { shouldUseLiteGlass } from "./renderBudget.js";
import { parseCssColorToRgb } from "./cssColor.js";
import type {
    EnsureGlassStylesOptions,
    GlassCssProperties,
    GlassLightTiltMode,
    GlassStyleOptions,
    LiquidGlassOptions,
} from "./types.js";

export const STYLE_ELEMENT_ATTRIBUTE = "data-lg-styles";
export const STYLE_ELEMENT_VALUE = "core";
export const LIQUID_GLASS_STYLES = rawLiquidGlassStyles + liteStyles;

const STYLE_ELEMENT_SELECTOR = `style[${STYLE_ELEMENT_ATTRIBUTE}="${STYLE_ELEMENT_VALUE}"]`;

let autoInjectStylesEnabled = true;
let configuredStyleNonce: string | undefined;

const injectedStylesByRoot = new WeakMap<Document | ShadowRoot, HTMLStyleElement>();

export function configureGlassStyles(options: GlassStyleOptions): void {
    if (typeof options.autoInject === "boolean") {
        autoInjectStylesEnabled = options.autoInject;
    }
    if ("nonce" in options) {
        const trimmed = options.nonce?.trim();
        configuredStyleNonce = trimmed ? trimmed : undefined;
    }
}

export function getGlassStylesConfig(): Readonly<{
    autoInject: boolean;
    nonce: string | undefined;
}> {
    return {
        autoInject: autoInjectStylesEnabled,
        nonce: configuredStyleNonce,
    };
}

function isShadowRootNode(node: unknown): node is ShadowRoot {
    return Boolean(
        node &&
            typeof node === "object" &&
            (node as Node).nodeType === 11 &&
            "host" in node &&
            (node as ShadowRoot).host != null,
    );
}

function isDocumentNode(node: unknown): node is Document {
    return Boolean(node && typeof node === "object" && (node as Node).nodeType === 9);
}

export function resolveGlassStyleRoot(
    target?: Node | Document | ShadowRoot | null,
): Document | ShadowRoot | null {
    if (target) {
        if (isShadowRootNode(target)) return target;
        if (isDocumentNode(target)) return target;
        if (typeof target.getRootNode === "function") {
            const root = target.getRootNode();
            if (isShadowRootNode(root)) return root;
            if (isDocumentNode(root)) return root;
        }
        if (target.ownerDocument) {
            return target.ownerDocument;
        }
    }
    return typeof document !== "undefined" ? document : null;
}

function hasExternalGlassStylesheet(doc: Document): boolean {
    const root = doc.documentElement;
    if (!root || (!doc.styleSheets?.length && !doc.adoptedStyleSheets?.length)) return false;
    const view = doc.defaultView ?? (typeof window !== "undefined" ? window : null);
    if (!view || typeof view.getComputedStyle !== "function") return false;
    // CSSOM edits, disabled sheets and media changes can all preserve sheet
    // identity and count. Ask the cascade directly, without walking every sheet.
    try {
        return view.getComputedStyle(root).getPropertyValue("--lg-styles-loaded").trim() === "1";
    } catch {
        return false;
    }
}

function resolveStyleNonce(doc: Document, explicitNonce?: string): string | undefined {
    const direct = explicitNonce?.trim();
    if (direct) return direct;
    if (configuredStyleNonce) return configuredStyleNonce;

    const metaNonce = doc
        .querySelector('meta[name="csp-nonce"]')
        ?.getAttribute("content")
        ?.trim();
    if (metaNonce) return metaNonce;

    const currentScript = doc.currentScript as (HTMLScriptElement & { nonce?: string }) | null;
    const scriptNonce = currentScript?.nonce?.trim() || currentScript?.getAttribute?.("nonce")?.trim();
    if (scriptNonce) return scriptNonce;

    return undefined;
}

function findFirstStylesheetChild(container: ParentNode): ChildNode | null {
    const children = container.childNodes;
    for (let index = 0; index < children.length; index += 1) {
        const node = children[index];
        if (!node || node.nodeType !== 1) continue;
        const element = node as Element;
        const tagName = element.tagName;
        if (tagName === "STYLE") {
            return node;
        }
        if (
            tagName === "LINK" &&
            (element.getAttribute("rel") ?? "").toLowerCase().split(/\s+/).includes("stylesheet")
        ) {
            return node;
        }
    }
    return null;
}

function insertStyleAtCascadeStart(container: ParentNode, styleElement: HTMLStyleElement): void {
    const firstSheet = findFirstStylesheetChild(container);
    if (firstSheet) {
        container.insertBefore(styleElement, firstSheet);
    } else {
        container.appendChild(styleElement);
    }
}

export function ensureGlassStyles(
    target?: Node | Document | ShadowRoot | null,
    options?: EnsureGlassStylesOptions,
): HTMLStyleElement | null {
    if (!options?.force && !autoInjectStylesEnabled) {
        return null;
    }

    const root = resolveGlassStyleRoot(target);
    if (!root) {
        return null;
    }

    const ownerDoc = isDocumentNode(root) ? root : root.ownerDocument;
    if (!ownerDoc) {
        return null;
    }

    const cached = injectedStylesByRoot.get(root);
    if (cached) {
        if (
            cached.getRootNode() === root &&
            cached.getAttribute(STYLE_ELEMENT_ATTRIBUTE) === STYLE_ELEMENT_VALUE
        ) {
            const explicitNonce = options?.nonce?.trim();
            if (explicitNonce && cached.getAttribute("nonce") !== explicitNonce) {
                cached.setAttribute("nonce", explicitNonce);
            }
            if (isDocumentNode(root) && cached.parentNode === root.documentElement && root.head) {
                insertStyleAtCascadeStart(root.head, cached);
            }
            return cached;
        }
        injectedStylesByRoot.delete(root);
    }

    const existing = root.querySelector<HTMLStyleElement>(STYLE_ELEMENT_SELECTOR);
    if (existing) {
        injectedStylesByRoot.set(root, existing);
        return existing;
    }

    if (!options?.force && isDocumentNode(root) && hasExternalGlassStylesheet(root)) {
        return null;
    }

    const container = isDocumentNode(root) ? root.head ?? root.documentElement : root;
    if (!container) return null;
    const styleElement = ownerDoc.createElement("style");
    styleElement.setAttribute(STYLE_ELEMENT_ATTRIBUTE, STYLE_ELEMENT_VALUE);
    const nonce = resolveStyleNonce(ownerDoc, options?.nonce);
    if (nonce) {
        styleElement.setAttribute("nonce", nonce);
    }
    styleElement.textContent = LIQUID_GLASS_STYLES;
    if (container === ownerDoc.documentElement) {
        // Until a head exists, stay ahead of any styles in the body.
        container.prepend(styleElement);
    } else {
        insertStyleAtCascadeStart(container, styleElement);
    }
    injectedStylesByRoot.set(root, styleElement);
    return styleElement;
}

export function removeGlassStyles(target?: Node | Document | ShadowRoot | null): boolean {
    const root = resolveGlassStyleRoot(target);
    if (!root) return false;

    // A cached node may now belong to another root or have lost its marker.
    injectedStylesByRoot.delete(root);
    const existingNodes = root.querySelectorAll<HTMLStyleElement>(STYLE_ELEMENT_SELECTOR);
    for (let index = 0; index < existingNodes.length; index += 1) {
        existingNodes[index]!.remove();
    }
    return existingNodes.length > 0;
}

export function resetGlassStylesForTesting(): void {
    autoInjectStylesEnabled = true;
    configuredStyleNonce = undefined;
    if (typeof document !== "undefined") {
        removeGlassStyles(document);
    }
}

function formatStaticTintColor(
    tintColor: string | undefined,
    tintOpacity: number | undefined,
): string | null {
    if (tintColor !== undefined) {
        if (tintOpacity === undefined || !Number.isFinite(tintOpacity)) {
            return tintColor;
        }
        const [red, green, blue] = parseCssColorToRgb(tintColor);
        const alpha = Math.min(1, Math.max(0, tintOpacity));
        return `rgba(${Math.round(red * 255)}, ${Math.round(green * 255)}, ${Math.round(blue * 255)}, ${Number(alpha.toFixed(4))})`;
    }
    if (tintOpacity !== undefined && Number.isFinite(tintOpacity)) {
        const alpha = Math.min(1, Math.max(0, tintOpacity));
        return `rgba(255, 255, 255, ${Number(alpha.toFixed(4))})`;
    }
    return null;
}

export function computeLightTiltAngleDeg(horizontal: number, vertical: number): number {
    const clampedHorizontal = Number.isFinite(horizontal)
        ? Math.max(-1, Math.min(1, horizontal))
        : 0;
    const clampedVertical = Number.isFinite(vertical)
        ? Math.max(-1, Math.min(1, vertical))
        : 0;
    return (
        180 +
        Math.atan2(
            clampedHorizontal * 0.42,
            Math.max(0.6, 1.0 + clampedVertical * 0.25),
        ) *
            (180 / Math.PI)
    );
}

function resolveStaticLightAngle(lightTilt: GlassLightTiltMode | undefined): string | undefined {
    if (!lightTilt || typeof lightTilt !== "object") return undefined;
    const horizontal = Number.isFinite(lightTilt.horizontal)
        ? Math.max(-1, Math.min(1, lightTilt.horizontal))
        : 0;
    const vertical = Number.isFinite(lightTilt.vertical)
        ? Math.max(-1, Math.min(1, lightTilt.vertical))
        : 0;
    if (Math.abs(horizontal) < 0.001 && Math.abs(vertical) < 0.001) {
        return undefined;
    }
    const angleDeg = computeLightTiltAngleDeg(horizontal, vertical);
    return `${angleDeg.toFixed(1)}deg`;
}

export function buildGlassCssStyle(options: LiquidGlassOptions = {}): GlassCssProperties {
    const effective = resolvePresetOptions(options);
    const config = resolveGlassConfigFromEffective(effective);
    const resolvedTheme = resolveGlassTheme(effective.theme);
    const isDark = resolvedTheme === "dark";
    const lite = shouldUseLiteGlass(effective.engine);
    const clear = config.variant === "clear";

    const radiusCss = config.pill ? "9999px" : `${config.radius}px`;
    const filterCss = lite ? "none" :
        effective.coreFilter !== undefined
            ? formatGlassCoreFilter(effective.coreFilter, config.saturation)
            : config.variant ? materialFallback(config, isDark) : formatCssFallbackFilter(
                  config.saturation,
                  effective.blur === undefined ? undefined : config.blur,
              );

    const customTint = formatStaticTintColor(effective.tintColor, effective.tintOpacity);
    const liteTint = isDark ? (clear ? "rgba(20, 21, 27, 0.55)" : "rgba(30, 31, 37, 0.74)")
        : clear ? "rgba(255, 255, 255, 0.48)" : "rgba(250, 251, 255, 0.72)";
    const backgroundColor =
        customTint ?? (lite ? liteTint : config.variant ? "transparent" : isDark ? "rgba(28, 28, 30, 0.42)" : "rgba(255, 255, 255, 0.09)");

    const rawHighlight = config.highlight ?? (
        typeof effective.highlight === "number" && Number.isFinite(effective.highlight)
            ? Math.max(0, Math.min(1.5, effective.highlight))
            : 0.44);
    const rimOpacity = String(Number(rawHighlight.toFixed(3)));
    const lightAngle = lite || config.variant ? undefined : resolveStaticLightAngle(effective.lightTilt);
    const gradientAngle = lightAngle ?? "180deg";

    const line = `rgb(255 255 255 / ${rawHighlight * (config.variant === "clear" ? 0.58 : isDark ? 0.53 : 0.96)})`;
    const backgroundImage = lite
        ? `linear-gradient(180deg, var(--lg-rim-top-color, ${line}), rgb(255 255 255 / .09) 1.5px, transparent 48%, rgb(0 0 0 / .04) calc(100% - 1.5px), var(--lg-rim-bottom-color, ${line}))`
        : config.variant
        ? `linear-gradient(to bottom, var(--lg-rim-top-color, ${line}), transparent 1.5px), linear-gradient(to top, var(--lg-rim-bottom-color, ${line}), transparent 1.5px)`
        : isDark
        ? `linear-gradient(${gradientAngle}, rgba(255, 255, 255, 0.10) 0%, rgba(255, 255, 255, 0.015) 34%, rgba(0, 0, 0, 0.08) 78%, rgba(255, 255, 255, 0.045) 100%)`
        : `linear-gradient(${gradientAngle}, rgba(255, 255, 255, 0.16) 0%, rgba(255, 255, 255, 0.025) 28%, rgba(0, 0, 0, 0.025) 76%, rgba(255, 255, 255, 0.07) 100%)`;

    const boxShadow = lite ? "0 1px 3px rgb(0 0 0 / .08)" : config.variant ? materialFallbackShadow(config.variant === "clear", isDark, rawHighlight) : isDark
        ? "inset 0 0 0 0.5px rgba(255, 255, 255, 0.10), inset 0 1.5px 6px -2px rgba(255, 255, 255, 0.16), inset 0 -2.5px 7px -3px rgba(0, 0, 0, 0.42), 0 1px 2px rgba(0, 0, 0, 0.28), 0 10px 24px -8px rgba(0, 0, 0, 0.46), 0 24px 48px -14px rgba(0, 0, 0, 0.56)"
        : "inset 0 0 0 0.25px rgba(0, 0, 0, 0.36), inset 0 1.5px 6px -2px rgba(255, 255, 255, 0.36), inset 0 -2.5px 7px -3px rgba(0, 0, 0, 0.14), 0 1px 2px rgba(0, 0, 0, 0.07), 0 8px 20px -6px rgba(0, 0, 0, 0.12), 0 20px 40px -14px rgba(0, 0, 0, 0.17)";

    const result: GlassCssProperties = {
        position: "relative",
        overflow: "hidden",
        isolation: "isolate",
        backgroundClip: "padding-box",
        WebkitBackgroundClip: "padding-box",
        borderRadius: radiusCss,
        backgroundColor,
        backgroundImage,
        backdropFilter: filterCss,
        WebkitBackdropFilter: filterCss,
        boxShadow,
        "--lg-radius": radiusCss,
        "--lg-filter": filterCss,
        "--lg-tint": backgroundColor,
        "--lg-rim-opacity": rimOpacity,
    };

    if (lightAngle !== undefined) {
        result["--lg-light-angle"] = lightAngle;
    }

    return result;
}
