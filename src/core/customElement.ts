import {
    computeMergedOptionPatch,
    parseElementGlassAttributes,
} from "./config.js";
import { createLiquidGlass } from "./controller.js";
import type { LiquidGlassInstance, LiquidGlassOptions } from "./types.js";

const SHORT_TO_DATA_ATTR: ReadonlyArray<readonly [string, string]> = [
    ["preset", "data-lg-preset"],
    ["theme", "data-lg-theme-mode"],
    ["surface", "data-lg-surface-profile"],
    ["engine", "data-lg-engine-mode"],
    ["thickness", "data-lg-thickness"],
    ["bezel", "data-lg-bezel"],
    ["adaptive-refraction", "data-lg-adaptive-refraction"],
    ["refraction-direction", "data-lg-refraction-direction"],
    ["refraction-edge-fade", "data-lg-refraction-edge-fade"],
    ["max-refraction-px", "data-lg-max-refraction-px"],
    ["scale-ratio", "data-lg-scale-ratio"],
    ["max-scale-multiplier", "data-lg-max-scale-multiplier"],
    ["blur", "data-lg-blur"],
    ["sharpness", "data-lg-sharpness"],
    ["saturation", "data-lg-saturation"],
    ["ior", "data-lg-ior"],
    ["radius", "data-lg-radius"],
    ["corner-style", "data-lg-corner-style"],
    ["pill", "data-lg-pill"],
    ["hollow", "data-lg-hollow"],
    ["always-on", "data-lg-always-on"],
    ["tint-color", "data-lg-tint-color"],
    ["tint-opacity", "data-lg-tint-opacity"],
    ["highlight", "data-lg-highlight"],
    ["light-tilt", "data-lg-light-tilt"],
    ["pixel-ratio", "data-lg-pixel-ratio"],
    ["chromatic-aberration", "data-lg-chromatic-aberration"],
    ["abbe-number", "data-lg-abbe-number"],
    ["interactive", "data-lg-interactive"],
    ["draggable", "data-lg-draggable"],
    ["drag-bounds", "data-lg-drag-bounds"],
    ["coalesce", "data-lg-coalesce"],
    ["inject-styles", "data-lg-inject-styles"],
    ["style-nonce", "data-lg-style-nonce"],
];

const CONTROLLER_RUNTIME_ATTRS = new Set([
    "data-lg-surface",
    "data-lg-engine",
    "data-lg-theme",
    "data-lg-pill",
    "data-lg-corner-style",
    "data-lg-draggable",
    "data-lg-dragging",
    "data-lg-offset",
    "data-lg-coalescing",
    "data-lg-webgl-scene",
]);

const AUTHOR_SNAPSHOT_RUNTIME_ATTRS: ReadonlyArray<string> = [
    "data-lg-pill",
    "data-lg-corner-style",
    "data-lg-draggable",
    "data-lg-theme",
    "data-lg-engine",
    "data-lg-surface",
];

const VALID_CUSTOM_ELEMENT_NAME_RE = /^[a-z][a-z0-9._-]*-[a-z0-9._-]*$/;
const RESERVED_CUSTOM_ELEMENT_NAMES = new Set([
    "annotation-xml",
    "color-profile",
    "font-face",
    "font-face-src",
    "font-face-uri",
    "font-face-format",
    "font-face-name",
    "missing-glyph",
]);

const OBSERVED_ATTRIBUTES: string[] = [];
const DATA_TO_SHORT_ATTR = new Map<string, string>();
for (let index = 0; index < SHORT_TO_DATA_ATTR.length; index++) {
    const [shortName, dataName] = SHORT_TO_DATA_ATTR[index]!;
    DATA_TO_SHORT_ATTR.set(dataName, shortName);
    OBSERVED_ATTRIBUTES.push(shortName);
    if (!CONTROLLER_RUNTIME_ATTRS.has(dataName)) {
        OBSERVED_ATTRIBUTES.push(dataName);
    }
}

function readCustomElementGlassOptions(
    element: HTMLElement,
    authorRuntimeAttrs?: ReadonlyMap<string, string>,
): LiquidGlassOptions {
    const attributeReader: Pick<Element, "getAttribute"> = {
        getAttribute(dataName: string): string | null {
            const shortName = DATA_TO_SHORT_ATTR.get(dataName);
            if (shortName !== undefined) {
                const shortVal = element.getAttribute(shortName);
                if (shortVal !== null) return shortVal;
            }
            if (CONTROLLER_RUNTIME_ATTRS.has(dataName)) {
                return authorRuntimeAttrs?.get(dataName) ?? null;
            }
            return element.getAttribute(dataName);
        },
    };
    const parsed = parseElementGlassAttributes(attributeReader);
    const options: LiquidGlassOptions = parsed ? { ...parsed } : {};

    const themeMode = element.getAttribute("theme") ?? element.getAttribute("data-lg-theme-mode");
    if (themeMode) {
        const normalized = themeMode.trim().toLowerCase();
        if (normalized === "auto" || normalized === "light" || normalized === "dark") {
            options.theme = normalized;
        }
    }

    const engineMode = element.getAttribute("engine") ?? element.getAttribute("data-lg-engine-mode");
    if (engineMode) {
        const normalized = engineMode.trim().toLowerCase();
        if (
            normalized === "auto" ||
            normalized === "wasm-svg" ||
            normalized === "webgl" ||
            normalized === "css" ||
            normalized === "lite"
        ) {
            options.engine = normalized;
        }
    }

    const surfaceProfile =
        element.getAttribute("surface") ?? element.getAttribute("data-lg-surface-profile");
    if (surfaceProfile) {
        const normalized = surfaceProfile.trim().toLowerCase();
        if (
            normalized === "convex_squircle" ||
            normalized === "convex_circle" ||
            normalized === "linear" ||
            normalized === "lip" ||
            normalized === "concave"
        ) {
            options.surface = normalized;
        }
    }

    return options;
}

export interface LiquidGlassCustomElement extends HTMLElement {
    readonly glassInstance: LiquidGlassInstance | null;
    refresh(): void;
    setLightTilt(horizontal: number, vertical: number): void;
    setDragOffset(offsetX: number, offsetY: number, animate?: boolean): void;
}

export function registerLiquidGlassElement(tagName = "liquid-glass"): boolean {
    if (
        typeof window === "undefined" ||
        typeof HTMLElement === "undefined" ||
        typeof customElements === "undefined" ||
        typeof tagName !== "string" ||
        !VALID_CUSTOM_ELEMENT_NAME_RE.test(tagName) ||
        RESERVED_CUSTOM_ELEMENT_NAMES.has(tagName)
    ) {
        return false;
    }

    if (customElements.get(tagName)) {
        return true;
    }

    class LiquidGlassElementImpl extends HTMLElement implements LiquidGlassCustomElement {
        private instance: LiquidGlassInstance | null = null;
        private lastOptions: LiquidGlassOptions = {};
        private isSyncing = false;
        private pendingConnection: boolean | null = null;
        private pendingOptions = false;
        private appliedInlineDisplay = false;
        private initialAuthorRuntimeAttrs = new Map<string, string>();

        static get observedAttributes(): string[] {
            return OBSERVED_ATTRIBUTES;
        }

        get glassInstance(): LiquidGlassInstance | null {
            return this.instance;
        }

        connectedCallback(): void {
            if (!this.isConnected) return;
            this.pendingConnection = true;
            this.sync();
        }

        disconnectedCallback(): void {
            this.pendingConnection = false;
            this.sync();
        }

        attributeChangedCallback(
            _name: string,
            oldValue: string | null,
            newValue: string | null,
        ): void {
            if (oldValue === newValue || (!this.instance && !this.isSyncing)) return;
            this.pendingOptions = true;
            this.sync();
        }

        private sync(): void {
            // Controller writes can synchronously trigger DOM moves or author edits.
            // Finish the current operation before a replacement reads restored attributes.
            if (this.isSyncing) return;
            this.isSyncing = true;
            try {
                while (this.pendingConnection !== null || this.pendingOptions) {
                    const connect = this.pendingConnection;
                    this.pendingConnection = null;
                    this.pendingOptions = false;
                    if (connect !== null) {
                        this.unmount();
                        if (connect && this.pendingConnection === null && this.isConnected) {
                            this.mount();
                        }
                    } else if (this.instance) {
                        const nextOptions = readCustomElementGlassOptions(
                            this,
                            this.initialAuthorRuntimeAttrs,
                        );
                        const patch = computeMergedOptionPatch(this.lastOptions, nextOptions);
                        if (Object.keys(patch).length) this.instance.update(patch);
                        this.lastOptions = nextOptions;
                    }
                }
            } finally {
                this.isSyncing = false;
            }
        }

        private mount(): void {
            this.initialAuthorRuntimeAttrs.clear();
            for (const attrName of AUTHOR_SNAPSHOT_RUNTIME_ATTRS) {
                const attrValue = this.getAttribute(attrName);
                if (attrValue !== null) this.initialAuthorRuntimeAttrs.set(attrName, attrValue);
            }
            const hostWindow =
                this.ownerDocument?.defaultView ?? (typeof window !== "undefined" ? window : null);
            if (
                this.tagName.toUpperCase() !== "LIQUID-GLASS" &&
                !this.hidden &&
                !this.style.display &&
                hostWindow?.getComputedStyle?.(this).display === "inline"
            ) {
                this.style.display = "block";
                this.appliedInlineDisplay = true;
            }
            if (this.pendingConnection !== null || !this.isConnected) return;
            const nextOptions = readCustomElementGlassOptions(this, this.initialAuthorRuntimeAttrs);
            this.instance = createLiquidGlass(this, nextOptions);
            this.lastOptions = nextOptions;
        }

        private unmount(): void {
            const previousInstance = this.instance;
            this.instance = null;
            this.lastOptions = {};
            try {
                previousInstance?.destroy();
            } finally {
                if (this.appliedInlineDisplay) {
                    if (this.style.display === "block") {
                        this.style.removeProperty("display");
                    }
                    this.appliedInlineDisplay = false;
                }
            }
        }

        refresh(): void {
            this.instance?.refresh();
        }

        setLightTilt(horizontal: number, vertical: number): void {
            this.instance?.setLightTilt?.(horizontal, vertical);
        }

        setDragOffset(offsetX: number, offsetY: number, animate = true): void {
            this.instance?.setDragOffset?.(offsetX, offsetY, animate);
        }
    }

    customElements.define(tagName, LiquidGlassElementImpl);
    return true;
}
