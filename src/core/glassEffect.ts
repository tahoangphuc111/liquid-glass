import {
    mergeGlassOptions,
    parseCssCornerRadiusPx,
    parseElementGlassAttributes,
} from "./config.js";
import { createLiquidGlass } from "./controller.js";
import { shouldUseLiteGlass } from "./observer.js";
import { createGlassSlider } from "./slider.js";
import {
    LIQUID_GLASS_STYLES,
    buildGlassCssStyle,
    configureGlassStyles,
    ensureGlassStyles,
    removeGlassStyles,
} from "./styles.js";
import { createGlassSwitch } from "./switch.js";
import type {
    GlassCssInput,
    GlassEffectAutoOptions,
    GlassEffectGroupOptions,
    GlassEffectInstance,
    GlassEffectOptions,
    GlassEffectSliderInstance,
    GlassEffectSliderOptions,
    GlassEffectSwitchInstance,
    GlassEffectSwitchOptions,
    LiquidGlassInstance,
    LiquidGlassOptions,
    LiquidGlassSliderInstance,
    LiquidGlassSliderOptions,
    LiquidGlassSwitchInstance,
    LiquidGlassSwitchOptions,
} from "./types.js";

export type AnyGlassInstance =
    | GlassEffectInstance
    | GlassEffectSwitchInstance
    | GlassEffectSliderInstance;

export type AnyGlassEffectOptions =
    | GlassEffectOptions
    | GlassEffectSwitchOptions
    | GlassEffectSliderOptions
    | GlassEffectGroupOptions
    | GlassEffectAutoOptions;

export interface LiquidGlassGroup {
    readonly instances: AnyGlassInstance[];
    update(options: Partial<AnyGlassEffectOptions>): void;
    refresh(): void;
    setLightTilt(horizontal: number, vertical: number): void;
    setSceneCanvas(canvas: HTMLCanvasElement | null, sceneElement?: HTMLElement | null): void;
    destroy(): void;
}

export const DEFAULT_GLASS_EFFECT_SELECTOR =
    "[data-liquid-glass], [data-glass-effect], [data-lg-switch], [data-lg-slider], .lg-surface:not(.lg-switch-glider):not(.lg-slider-thumb), .lg-switch";

const GLASS_EFFECT_OWN_KEYS = ["css", "className", "observe", "root", "selector"] as const;

const UNITLESS_CSS_PROPERTIES = new Set([
    "animation-iteration-count",
    "aspect-ratio",
    "border-image-outset",
    "border-image-slice",
    "border-image-width",
    "box-flex",
    "box-flex-group",
    "box-ordinal-group",
    "column-count",
    "columns",
    "fill-opacity",
    "flex",
    "flex-grow",
    "flex-positive",
    "flex-shrink",
    "flex-negative",
    "flex-order",
    "flood-opacity",
    "font-weight",
    "grid-area",
    "grid-column",
    "grid-column-end",
    "grid-column-span",
    "grid-column-start",
    "grid-row",
    "grid-row-end",
    "grid-row-span",
    "grid-row-start",
    "line-clamp",
    "line-height",
    "opacity",
    "order",
    "orphans",
    "scale",
    "stop-opacity",
    "stroke-dashoffset",
    "stroke-miterlimit",
    "stroke-opacity",
    "stroke-width",
    "tab-size",
    "widows",
    "z-index",
    "zoom",
]);

interface StoredCssDeclaration {
    value: string;
    priority: string;
}

interface ElementStyleOverrideManager {
    prepareUpdate(options: Partial<AnyGlassEffectOptions>): void;
    apply(options: Partial<AnyGlassEffectOptions>): void;
    reapply(): void;
    destroy(): void;
}

const activeGlassInstances = new WeakMap<HTMLElement, AnyGlassInstance>();
const sliderWrappers = new WeakMap<AnyGlassInstance, HTMLElement>();
const initialInjectStylesByInstance = new WeakMap<AnyGlassInstance, boolean>();

function isHtmlElement(value: unknown): value is HTMLElement {
    if (!value || typeof value !== "object") return false;
    if (typeof HTMLElement !== "undefined" && value instanceof HTMLElement) {
        return true;
    }
    const candidate = value as {
        nodeType?: unknown;
        style?: unknown;
        namespaceURI?: unknown;
    };
    return (
        candidate.nodeType === 1 &&
        typeof candidate.style === "object" &&
        candidate.style !== null &&
        candidate.namespaceURI === "http://www.w3.org/1999/xhtml"
    );
}

function isInternalGlassSubElement(element: Element): boolean {
    const classList = element.classList;
    return (
        classList.contains("lg-switch-glider") ||
        classList.contains("lg-switch-track") ||
        classList.contains("lg-slider") ||
        classList.contains("lg-slider-thumb") ||
        classList.contains("lg-slider-track") ||
        classList.contains("lg-slider-fill") ||
        classList.contains("lg-webgl-canvas")
    );
}

function toKebabCssProperty(rawProperty: string): string {
    const trimmed = rawProperty.trim();
    if (!trimmed) return "";
    if (trimmed.startsWith("--")) return trimmed;
    if (!/[A-Z]/.test(trimmed)) return trimmed;
    if (trimmed.includes("-")) return trimmed.toLowerCase();
    const kebab = trimmed.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
    if (
        kebab.startsWith("webkit-") ||
        kebab.startsWith("moz-") ||
        kebab.startsWith("ms-") ||
        kebab.startsWith("o-")
    ) {
        return `-${kebab}`;
    }
    return kebab;
}

function splitImportantValue(rawValue: string): StoredCssDeclaration {
    const trimmed = rawValue.trim();
    const importantMatch = /!\s*important$/i.exec(trimmed);
    if (importantMatch) {
        let start = importantMatch.index;
        while (trimmed[start - 1] === "\\") start--;
        if ((importantMatch.index - start) % 2) return { value: trimmed, priority: "" };
        return {
            value: trimmed.slice(0, importantMatch.index).trim(),
            priority: "important",
        };
    }
    return { value: trimmed, priority: "" };
}

function parseCssDeclarationString(rawCss: string): Map<string, StoredCssDeclaration> {
    const declarations = new Map<string, StoredCssDeclaration>();
    let segmentStart = 0;
    let prefix = "";
    const closers: string[] = [];
    let quoteChar: string | null = null;

    const commitSegment = (segment: string) => {
        const colonIndex = segment.indexOf(":");
        if (colonIndex <= 0) return;
        const name = segment.slice(0, colonIndex).trim();
        // CSS names are case-insensitive. Keep accepting camelCase aliases.
        const property = /^[A-Z]/.test(name) && !/^(Webkit|Moz|O)[A-Z]/.test(name)
            ? name.toLowerCase()
            : toKebabCssProperty(name);
        if (!property) return;
        const parsed = splitImportantValue(segment.slice(colonIndex + 1));
        if (!parsed.value || (!parsed.priority && declarations.get(property)?.priority)) return;
        // The last winning declaration must retain its position relative to
        // overlapping shorthands. Map.set alone keeps the first position.
        declarations.delete(property);
        declarations.set(property, parsed);
    };

    for (let index = 0; index < rawCss.length; index += 1) {
        const char = rawCss[index]!;
        if (char === "\\") {
            index++;
        } else if (quoteChar) {
            if (char === quoteChar) quoteChar = null;
        } else if (char === '"' || char === "'") {
            quoteChar = char;
        } else if (char === "/" && rawCss[index + 1] === "*") {
            // Keep tokens on opposite sides of a comment separate.
            prefix += rawCss.slice(segmentStart, index) + " ";
            const end = rawCss.indexOf("*/", index + 2);
            index = end < 0 ? rawCss.length : end + 1;
            segmentStart = index + 1;
        } else if (char === "(" || char === "[" || char === "{") {
            closers.push(char === "(" ? ")" : char === "[" ? "]" : "}");
        } else if (char === closers[closers.length - 1]) {
            closers.pop();
        } else if (char === ";" && !closers.length) {
            commitSegment(prefix + rawCss.slice(segmentStart, index));
            prefix = "";
            segmentStart = index + 1;
        }
    }

    if (prefix || segmentStart < rawCss.length) {
        commitSegment(prefix + rawCss.slice(segmentStart));
    }

    return orderCssDeclarations(declarations);
}

function orderCssDeclarations(declarations: Map<string, StoredCssDeclaration>) {
    // CSSStyleDeclaration.setProperty overwrites even an important longhand.
    // Apply important declarations last, preserving order within each group.
    const important = [];
    for (const [key, declaration] of declarations) {
        if (declaration.priority) important.push(key);
    }
    for (const key of important) {
        const value = declarations.get(key)!;
        declarations.delete(key);
        declarations.set(key, value);
    }
    return declarations;
}

function normalizeCssInput(input: GlassCssInput | undefined): Map<string, StoredCssDeclaration> {
    if (input === undefined || input === null) {
        return new Map();
    }
    if (typeof input === "string") {
        return parseCssDeclarationString(input);
    }

    const declarations = new Map<string, StoredCssDeclaration>();
    let hasImportant = false;
    for (const [rawKey, rawValue] of Object.entries(input)) {
        if (rawValue === undefined || rawValue === null) continue;
        const property = toKebabCssProperty(rawKey);
        if (!property) continue;

        let parsed: StoredCssDeclaration;
        if (typeof rawValue === "number") {
            if (!Number.isFinite(rawValue)) continue;
            const formatted =
                property.startsWith("--") || rawValue === 0 || UNITLESS_CSS_PROPERTIES.has(property)
                    ? String(rawValue)
                    : `${rawValue}px`;
            parsed = { value: formatted, priority: "" };
        } else {
            parsed = splitImportantValue(String(rawValue));
            if (!parsed.value) continue;
        }

        // Camel-case and kebab-case keys may describe the same property.
        if (hasImportant && !parsed.priority && declarations.get(property)?.priority) continue;
        if (parsed.priority) hasImportant = true;
        const size = declarations.size;
        declarations.set(property, parsed);
        if (declarations.size === size) {
            declarations.delete(property);
            declarations.set(property, parsed);
        }
    }

    return hasImportant ? orderCssDeclarations(declarations) : declarations;
}

function normalizeClassTokens(input: string | readonly string[] | null | undefined): string[] {
    if (!input) return [];
    const tokens: string[] = [];
    const seen = new Set<string>();
    const rawParts = typeof input === "string" ? [input] : input;
    for (let index = 0; index < rawParts.length; index += 1) {
        const part = rawParts[index];
        if (!part) continue;
        const words = part.trim().split(/\s+/);
        for (let wordIndex = 0; wordIndex < words.length; wordIndex += 1) {
            const token = words[wordIndex]!;
            if (token && !seen.has(token)) {
                seen.add(token);
                tokens.push(token);
            }
        }
    }
    return tokens;
}

function snapshotInlineDeclarations(target: HTMLElement): Map<string, StoredCssDeclaration> {
    const snapshot = new Map<string, StoredCssDeclaration>();
    const style = target.style;
    for (let index = 0; index < style.length; index += 1) {
        const property = style.item(index);
        if (!property || property.startsWith("--")) continue;
        // Some CSSOMs enumerate box shorthands instead of their four sides.
        // Use the same keys as a partial declaration so edits stay independent.
        if ((property === "padding" || property === "margin") &&
            style.getPropertyValue(property + "-top")) {
            const priority = style.getPropertyPriority(property);
            for (const side of ["top", "right", "bottom", "left"]) {
                const key = property + "-" + side;
                snapshot.set(key, {
                    value: style.getPropertyValue(key),
                    priority: priority || style.getPropertyPriority(key),
                });
            }
            continue;
        }
        snapshot.set(property, {
            value: style.getPropertyValue(property),
            priority: style.getPropertyPriority(property),
        });
    }
    return snapshot;
}

function createElementStyleOverrideManager(
    target: HTMLElement,
    hadPreMountStyleAttr: boolean,
): ElementStyleOverrideManager {
    const { style } = target;
    const owned = new Map<string, { baseline: StoredCssDeclaration; written: StoredCssDeclaration }>();
    let applied = new Map<string, StoredCssDeclaration>();
    let expectedRegular: Map<string, StoredCssDeclaration> | undefined;
    const addedClasses = new Set<string>();
    const read = (key: string) => ({
        value: style.getPropertyValue(key),
        priority: style.getPropertyPriority(key),
    });
    const matches = (key: string, expected: StoredCssDeclaration) => {
        if (style.getPropertyValue(key) !== expected.value) return false;
        const priority = style.getPropertyPriority(key);
        if (priority === expected.priority) return true;
        // A CSSOM enumerating the shorthand may report priority only there.
        return !priority && /^(margin|padding)-(top|right|bottom|left)$/.test(key) &&
            style.getPropertyPriority(key.slice(0, key.indexOf("-"))) === expected.priority;
    };

    const record = (key: string, before: StoredCssDeclaration, written: StoredCssDeclaration) => {
        const saved = owned.get(key);
        const unchanged = saved && before.value === saved.written.value && before.priority === saved.written.priority;
        owned.set(key, { baseline: unchanged ? saved.baseline : before, written });
    };

    const dropRemovedCssProps = (next: ReadonlyMap<string, StoredCssDeclaration>): void => {
        // Shorthands and longhands can overlap. If a regular property disappears,
        // release that layer together and let applyCss replay the remaining keys
        // in their new order. Custom properties are always independent.
        let releaseRegular = false;
        for (const key of applied.keys()) {
            if (!key.startsWith("--") && !next.has(key)) {
                releaseRegular = true;
                break;
            }
        }
        // Establish ownership before clearing anything, since writing one side
        // can change the serialized values of other declarations.
        const restore = new Map<string, StoredCssDeclaration>();
        for (const [key, saved] of owned) {
            if (key.startsWith("--") ? next.has(key) : !releaseRegular) continue;
            if (matches(key, saved.written)) restore.set(key, saved.baseline);
            owned.delete(key);
        }
        for (const [key, baseline] of restore) {
            if (!baseline.value) style.setProperty(key, "");
        }
        for (const [key, baseline] of restore) {
            if (baseline.value) style.setProperty(key, baseline.value, baseline.priority);
        }
        if (restore.size && !hadPreMountStyleAttr && style.length === 0) target.removeAttribute("style");
    };

    const applyCss = (next: Map<string, StoredCssDeclaration>): void => {
        dropRemovedCssProps(next);
        const previous = applied;
        applied = next;
        expectedRegular = undefined;
        let before: Map<string, StoredCssDeclaration> | undefined;
        try {
            for (const [key, declaration] of next) {
                const { value, priority } = declaration;
                if (key.startsWith("--")) {
                    const prior = previous.get(key);
                    const saved = owned.get(key);
                    if (prior?.value === value && prior.priority === priority && saved && matches(key, saved.written)) {
                        continue;
                    }
                    const original = read(key);
                    style.setProperty(key, value, priority);
                    record(key, original, read(key));
                } else {
                    before ??= snapshotInlineDeclarations(target);
                    style.setProperty(key, value, priority);
                }
            }
        } finally {
            // Diff actual CSSOM longhands only once, including partial writes
            // if a later setter fails. No intermediate shorthand owns a side.
            if (before) {
                // A matching initial value has no diff to undo but still needs
                // reapplying on refresh if its host subsequently changes it.
                expectedRegular = new Map();
                for (const key of next.keys()) {
                    if (!key.startsWith("--")) expectedRegular.set(key, read(key));
                }
                const after = snapshotInlineDeclarations(target);
                for (const [key, current] of after) {
                    const prior = before.get(key);
                    if (!prior || prior.value !== current.value || prior.priority !== current.priority) {
                        record(key, prior ?? { value: "", priority: "" }, current);
                    }
                }
                for (const [key, prior] of before) {
                    if (!after.has(key)) record(key, prior, read(key));
                }
            }
        }
    };

    const applyClassName = (input: string | readonly string[] | null | undefined): void => {
        const nextTokens = new Set(normalizeClassTokens(input));
        for (const previousToken of Array.from(addedClasses)) {
            if (!nextTokens.has(previousToken)) {
                target.classList.remove(previousToken);
                addedClasses.delete(previousToken);
            }
        }
        for (const token of nextTokens) {
            if (!target.classList.contains(token)) {
                target.classList.add(token);
                addedClasses.add(token);
            }
        }
    };

    return {
        prepareUpdate(options: Partial<AnyGlassEffectOptions>): void {
            if ("css" in options) {
                dropRemovedCssProps(normalizeCssInput(options.css));
            }
        },
        apply(options: Partial<AnyGlassEffectOptions>): void {
            if ("css" in options) {
                applyCss(normalizeCssInput(options.css));
            }
            if ("className" in options) {
                applyClassName(options.className);
            }
        },
        reapply(): void {
            if (expectedRegular) {
                for (const [key, expected] of expectedRegular) {
                    if (!matches(key, expected)) return applyCss(applied);
                }
            }
            for (const [key, saved] of owned) {
                if (!matches(key, saved.written)) {
                    applyCss(applied);
                    break;
                }
            }
        },
        destroy(): void {
            dropRemovedCssProps(new Map());
            for (const token of Array.from(addedClasses)) {
                target.classList.remove(token);
            }
            addedClasses.clear();
        },
    };
}

function stripGlassEffectOwnOptions<T extends Partial<AnyGlassEffectOptions>>(
    options: T,
): Partial<LiquidGlassOptions | LiquidGlassSwitchOptions | LiquidGlassSliderOptions> {
    let cleaned: Record<string, unknown> | undefined;
    for (const key of GLASS_EFFECT_OWN_KEYS) {
        if (key in options) {
            cleaned ??= { ...options };
            delete cleaned[key];
        }
    }
    return cleaned ?? options;
}

function inferMinimalOptions(
    element: HTMLElement,
    options: LiquidGlassOptions,
): LiquidGlassOptions {
    const resolved: LiquidGlassOptions = { ...options };

    if (resolved.preset === undefined && resolved.surface === undefined &&
        resolved.blur === undefined && resolved.bezel === undefined &&
        resolved.thickness === undefined && resolved.scaleRatio === undefined &&
        resolved.ior === undefined && resolved.coreFilter === undefined &&
        !resolved.hollow && !resolved.refractionDirection && !resolved.cornerStyle) {
        resolved.preset = "regular";
    }

    if (resolved.interactive === undefined) {
        const tag = element.tagName;
        const role = element.getAttribute("role");
        const inputType =
            tag === "INPUT" ? (element as HTMLInputElement).type.toLowerCase() : "";
        if (
            tag === "BUTTON" ||
            tag === "A" ||
            tag === "SUMMARY" ||
            inputType === "button" ||
            inputType === "submit" ||
            inputType === "reset" ||
            role === "button" ||
            role === "link" ||
            role === "slider" ||
            role === "switch" ||
            role === "menuitem" ||
            role === "tab" ||
            role === "checkbox" ||
            role === "radio"
        ) {
            resolved.interactive = true;
        }
    }

    const view =
        element.ownerDocument?.defaultView ?? (typeof window !== "undefined" ? window : null);
    if (
        resolved.pill === undefined &&
        resolved.radius === undefined &&
        !shouldUseLiteGlass(resolved.engine) &&
        view &&
        typeof view.getComputedStyle === "function"
    ) {
        const rect = element.getBoundingClientRect();
        const halfMin = Math.min(rect.width, rect.height) * 0.5;
        if (halfMin > 0) {
            const rawRadius = view.getComputedStyle(element).borderTopLeftRadius;
            const parsed = parseCssCornerRadiusPx(rawRadius, rect.width, rect.height);
            if (parsed !== null && Number.isFinite(parsed) && parsed >= halfMin * 0.96) {
                resolved.pill = true;
            }
        }
    }

    return resolved;
}

function isSwitchContainer(
    element: HTMLElement,
    options: LiquidGlassOptions | LiquidGlassSwitchOptions,
): boolean {
    const switchOptions = options as LiquidGlassSwitchOptions;
    return (
        element.classList.contains("lg-switch") ||
        element.getAttribute("role") === "tablist" ||
        element.hasAttribute("data-lg-switch") ||
        Boolean(
            switchOptions.itemSelector ||
            switchOptions.gliderElement ||
            switchOptions.value !== undefined ||
            switchOptions.defaultValue !== undefined ||
            typeof switchOptions.onChange === "function",
        )
    );
}

function updateInstanceOptions(
    instance: AnyGlassInstance,
    options: Partial<AnyGlassEffectOptions>,
): void {
    if ("activeIndex" in instance) {
        instance.update(options as Partial<GlassEffectSwitchOptions>);
    } else if ("value" in instance) {
        instance.update(options as Partial<GlassEffectSliderOptions>);
    } else {
        instance.update(options as Partial<GlassEffectOptions>);
    }
}

interface PreparedGlassApplication {
    element: HTMLElement;
    existing: AnyGlassInstance | undefined;
    isRangeInput: boolean;
    isSwitch: boolean;
    controllerOptions: LiquidGlassOptions | LiquidGlassSwitchOptions | LiquidGlassSliderOptions;
}

function prepareGlassApplication(
    element: HTMLElement,
    options: AnyGlassEffectOptions,
): PreparedGlassApplication {
    const existing = activeGlassInstances.get(element);
    if (existing) {
        return {
            element,
            existing,
            isRangeInput: false,
            isSwitch: false,
            controllerOptions: stripGlassEffectOwnOptions(options),
        };
    }

    const attrOverrides = parseElementGlassAttributes(element);
    const cleanedOptions = stripGlassEffectOwnOptions(options);
    const resolvedOptions = attrOverrides
        ? (mergeGlassOptions(attrOverrides, cleanedOptions as LiquidGlassOptions) as
              | LiquidGlassOptions
              | LiquidGlassSwitchOptions
              | LiquidGlassSliderOptions)
        : cleanedOptions;

    const isRangeInput =
        element.tagName === "INPUT" &&
        (element as HTMLInputElement).type === "range";

    const isSwitch = !isRangeInput && isSwitchContainer(element, resolvedOptions);
    const controllerOptions =
        isRangeInput || isSwitch ? resolvedOptions : inferMinimalOptions(element, resolvedOptions);
    return {
        element,
        existing: undefined,
        isRangeInput,
        isSwitch,
        controllerOptions,
    };
}

function commitGlassApplication(
    prepared: PreparedGlassApplication,
    options: AnyGlassEffectOptions,
): AnyGlassInstance {
    const { element, existing, isRangeInput, isSwitch, controllerOptions } = prepared;
    if (existing) {
        const initialInjectStyles = initialInjectStylesByInstance.get(existing) ?? true;
        if ((options.injectStyles ?? initialInjectStyles) !== false) {
            ensureGlassStyles(element, { nonce: options.styleNonce });
        }
        updateInstanceOptions(existing, options);
        return existing;
    }

    const initialInjectStyles = controllerOptions.injectStyles !== false;
    if (initialInjectStyles) {
        ensureGlassStyles(element, { nonce: controllerOptions.styleNonce });
    }

    const hadPreMountStyleAttr = isRangeInput ? false : element.hasAttribute("style");

    const baseInstance = isRangeInput
        ? createGlassSlider(element as HTMLInputElement, controllerOptions as LiquidGlassSliderOptions)
        : isSwitch
          ? createGlassSwitch(element, controllerOptions as LiquidGlassSwitchOptions)
          : createLiquidGlass(element, controllerOptions);

    const styleTarget = isRangeInput
        ? (element.closest<HTMLElement>(".lg-slider") ?? element)
        : element;
    const styleOverrides = createElementStyleOverrideManager(
        styleTarget,
        hadPreMountStyleAttr,
    );
    const destroyLayers = () => {
        // Unwind overrides first. A controller can restore an author value
        // identical to the override, hiding the change of ownership.
        try {
            destroyAll([styleOverrides, baseInstance]);
        } finally {
            if (!hadPreMountStyleAttr && styleTarget.style.length === 0) {
                styleTarget.removeAttribute("style");
            }
        }
    };
    try {
        styleOverrides.apply(options);
    } catch (error) {
        try {
            destroyLayers();
        } catch (cleanupError) {
            console.error("[LiquidGlass] Failed to undo style application", cleanupError);
        }
        throw error;
    }

    let destroyed = false;

    const wrappedObj: Record<string, unknown> = {
        get element() {
            return baseInstance.element;
        },
        get engine() {
            return baseInstance.engine;
        },
        update(nextOptions: Partial<AnyGlassEffectOptions>) {
            if (destroyed) return;
            if (
                (nextOptions.injectStyles ?? initialInjectStyles) !== false &&
                (nextOptions.styleNonce || nextOptions.injectStyles === true)
            ) {
                ensureGlassStyles(element, { nonce: nextOptions.styleNonce });
            }
            const controllerPatch = stripGlassEffectOwnOptions(nextOptions);
            const hasControllerPatch = Object.keys(controllerPatch).length > 0;
            if (hasControllerPatch && "css" in nextOptions) {
                styleOverrides.prepareUpdate(nextOptions);
            }
            if (hasControllerPatch) {
                baseInstance.update(controllerPatch);
                if (destroyed) return;
            }
            styleOverrides.apply(nextOptions);
            if (hasControllerPatch && !("css" in nextOptions)) {
                styleOverrides.reapply();
            }
        },
        refresh() {
            if (destroyed) return;
            baseInstance.refresh();
            if (!destroyed) styleOverrides.reapply();
        },
        refreshMotion(sceneChanged?: boolean) {
            if (destroyed) return;
            baseInstance.refreshMotion?.(sceneChanged);
        },
        setLightTilt(horizontal: number, vertical: number) {
            if (destroyed) return;
            baseInstance.setLightTilt?.(horizontal, vertical);
        },
        setSceneCanvas(canvas: HTMLCanvasElement | null, sceneElement?: HTMLElement | null) {
            if (destroyed) return;
            baseInstance.setSceneCanvas(canvas, sceneElement);
        },
        destroy() {
            if (destroyed) return;
            destroyed = true;
            if (activeGlassInstances.get(element) === wrappedInstance) {
                activeGlassInstances.delete(element);
            }
            initialInjectStylesByInstance.delete(wrappedInstance);
            destroyLayers();
        },
    };

    if (isSwitch) {
        const baseSwitch = baseInstance as LiquidGlassSwitchInstance;
        Object.defineProperties(wrappedObj, {
            value: { get: () => baseSwitch.value, enumerable: true },
            activeIndex: { get: () => baseSwitch.activeIndex, enumerable: true },
        });
        wrappedObj.setValue = (value: string, animate?: boolean) => {
            if (destroyed) return;
            baseSwitch.setValue(value, animate);
        };
        wrappedObj.setActiveIndex = (index: number, animate?: boolean) => {
            if (destroyed) return;
            baseSwitch.setActiveIndex(index, animate);
        };
    } else if (isRangeInput) {
        const baseSlider = baseInstance as LiquidGlassSliderInstance;
        Object.defineProperty(wrappedObj, "value", { get: () => baseSlider.value, enumerable: true });
        wrappedObj.setValue = (value: number, animate?: boolean) => {
            if (destroyed) return;
            baseSlider.setValue(value, animate);
        };
    } else {
        const baseGlass = baseInstance as LiquidGlassInstance;
        wrappedObj.setDragOffset = (offsetX: number, offsetY: number, animate?: boolean) => {
            if (destroyed) return;
            baseGlass.setDragOffset?.(offsetX, offsetY, animate);
        };
    }

    const wrappedInstance = wrappedObj as unknown as AnyGlassInstance;
    if (isRangeInput) sliderWrappers.set(wrappedInstance, styleTarget);
    activeGlassInstances.set(element, wrappedInstance);
    initialInjectStylesByInstance.set(wrappedInstance, initialInjectStyles);
    return wrappedInstance;
}

function applyGlassToElement(
    element: HTMLElement,
    options: AnyGlassEffectOptions = {},
): AnyGlassInstance {
    return commitGlassApplication(prepareGlassApplication(element, options), options);
}

function createEmptyGroup(): LiquidGlassGroup {
    const empty: AnyGlassInstance[] = [];
    return {
        instances: empty,
        update() {},
        refresh() {},
        setLightTilt() {},
        setSceneCanvas() {},
        destroy() {},
    };
}

function queryMatchingElements(
    selector: string,
    root: Document | ShadowRoot | HTMLElement,
): HTMLElement[] {
    const matched = root.querySelectorAll(selector);
    const elements: HTMLElement[] = [];
    for (let index = 0; index < matched.length; index += 1) {
        const candidate = matched[index];
        if (isHtmlElement(candidate) && !isInternalGlassSubElement(candidate)) {
            elements.push(candidate);
        }
    }
    return elements;
}

// The destination observer can reuse a controller before the source's queued
// removal runs. Only the last observing group should tear it down.
const watcherCounts = new WeakMap<AnyGlassInstance, number>();

function releaseWatched(instance: AnyGlassInstance): void {
    const count = watcherCounts.get(instance);
    if (count && count > 1) {
        watcherCounts.set(instance, count - 1);
        return;
    }
    watcherCounts.delete(instance);
    instance.destroy();
}

function destroyAll<T extends { destroy(): void }>(
    instances: readonly T[],
    release?: (instance: T) => void,
): void {
    let failure: { error: unknown } | undefined;
    for (const instance of instances) {
        try {
            if (release) release(instance);
            else instance.destroy();
        } catch (error) {
            failure ??= { error };
        }
    }
    if (failure) throw failure.error;
}

function commitGroup(
    prepared: PreparedGlassApplication[],
    options: AnyGlassEffectOptions,
    stopped?: () => boolean,
    observedRoot?: Document | ShadowRoot | HTMLElement | null,
): AnyGlassInstance[] {
    const committed: AnyGlassInstance[] = [];
    const rollback: AnyGlassInstance[] = [];
    const release = observedRoot ? releaseWatched : undefined;
    try {
        for (let index = 0; index < prepared.length; index++) {
            let item = prepared[index]!;
            // An earlier mount callback can remove a target or change its owner.
            if (observedRoot && !observedRoot.contains(item.element)) continue;
            if (activeGlassInstances.get(item.element) !== item.existing) {
                item = prepareGlassApplication(item.element, options);
            }
            // Reserve a shared controller before update or a later mount can
            // synchronously destroy its source group.
            if (observedRoot && item.existing) {
                const count = watcherCounts.get(item.existing);
                if (count) {
                    watcherCounts.set(item.existing, count + 1);
                    rollback.push(item.existing);
                }
            }
            const instance = commitGlassApplication(item, options);
            committed.push(instance);
            if (!item.existing) {
                if (observedRoot) watcherCounts.set(instance, 1);
                rollback.push(instance);
            }
            if (stopped?.()) break;
        }
    } catch (error) {
        try {
            destroyAll(rollback, release);
        } catch (cleanupError) {
            console.error("[LiquidGlass] Group rollback failed", cleanupError);
        }
        throw error;
    }
    if (stopped?.()) {
        destroyAll(rollback, release);
        return [];
    }
    // Previously independent instances stay independent on a failed mount.
    if (observedRoot) {
        for (const instance of committed) {
            if (!watcherCounts.has(instance)) watcherCounts.set(instance, 1);
        }
    }
    return committed;
}

function createSelectorGlassGroup(
    selector: string,
    initialOptions: GlassEffectGroupOptions = {},
): LiquidGlassGroup {
    const queryRoot =
        initialOptions.root ?? (typeof document !== "undefined" ? document : null);

    if (initialOptions.injectStyles !== false) {
        ensureGlassStyles(queryRoot, { nonce: initialOptions.styleNonce });
    }

    let currentOptions: GlassEffectGroupOptions = { ...initialOptions };
    let destroyed = false;
    let disconnectCheckQueued = false;
    let observer: MutationObserver | null = null;
    const instances: AnyGlassInstance[] = [];
    const trackedByElement = new Map<HTMLElement, AnyGlassInstance>();
    const stillTracked = (element: HTMLElement): boolean => {
        const instance = trackedByElement.get(element);
        if (!instance || activeGlassInstances.get(element) !== instance) return false;
        const wrapper = sliderWrappers.get(instance);
        return !wrapper || element.parentNode === wrapper;
    };

    // A detached wrapper may already be empty when mutation records arrive.
    // Index its previous ancestry, without retaining removed DOM subtrees.
    let memberAncestors = new WeakSet<Node>();
    const movedMembers = new Set<HTMLElement>();
    let checkAll = false;
    const markAncestors = (element: HTMLElement): void => {
        let parent = element.parentNode;
        while (parent && parent !== queryRoot && !memberAncestors.has(parent)) {
            memberAncestors.add(parent);
            parent = parent.parentNode;
        }
    };

    const attachElements = (elements: HTMLElement[]): void => {
        if (destroyed || elements.length === 0) return;
        const prepared: PreparedGlassApplication[] = [];
        const stale: AnyGlassInstance[] = [];
        for (const element of elements) {
            const previous = trackedByElement.get(element);
            if (previous) {
                trackedByElement.delete(element);
                stale.push(previous);
            }
        }
        if (stale.length) {
            let kept = 0;
            for (const instance of trackedByElement.values()) instances[kept++] = instance;
            instances.length = kept;
            destroyAll(stale, releaseWatched);
            if (destroyed) return;
        }
        for (const element of elements) {
            // Moving just the native input strands its track and listeners
            // in the old tree. Recreate them against the new parent.
            const active = activeGlassInstances.get(element);
            const wrapper = active && sliderWrappers.get(active);
            if (wrapper && element.parentNode !== wrapper) {
                active.destroy();
                if (destroyed) return;
            }
            // Record the path before a mount callback can detach the wrapper.
            if (observer) markAncestors(element);
            prepared.push(prepareGlassApplication(element, currentOptions));
        }
        const committed = commitGroup(
            prepared, currentOptions, () => destroyed, observer ? queryRoot : null,
        );
        for (const instance of committed) {
            if (observer) markAncestors(instance.element);
            trackedByElement.set(instance.element, instance);
            instances.push(instance);
        }
    };

    const pruneDisconnectedElements = (): void => {
        disconnectCheckQueued = false;
        if (destroyed) return;
        if (!checkAll) {
            for (const element of movedMembers) {
                if (!queryRoot?.contains(element)) {
                    checkAll = true;
                    break;
                }
                markAncestors(element);
            }
        }
        movedMembers.clear();
        if (!checkAll) return;
        checkAll = false;
        memberAncestors = new WeakSet();
        // Compact in insertion order without invalidating the public array.
        // Finish bookkeeping before a destroy callback can re-enter this group.
        let kept = 0;
        const removed: AnyGlassInstance[] = [];
        for (const [element, instance] of trackedByElement) {
            if (queryRoot?.contains(element)) {
                markAncestors(element);
                instances[kept++] = instance;
            } else {
                trackedByElement.delete(element);
                removed.push(instance);
            }
        }
        instances.length = kept;
        destroyAll(removed, releaseWatched);
    };

    if (currentOptions.observe && queryRoot && typeof MutationObserver === "function") {
        // A selector containing :scope must always resolve against the original root.
        const scoped = /:scope\b/i.test(selector);
        observer = new MutationObserver((records) => {
            if (destroyed) return;
            const additions = new Map<Element, number>();
            for (let recordIndex = 0; recordIndex < records.length; recordIndex += 1) {
                const record = records[recordIndex]!;
                if (!checkAll && trackedByElement.size) {
                    for (const removed of record.removedNodes) {
                        if (memberAncestors.has(removed)) {
                            checkAll = true;
                            break;
                        }
                        if (trackedByElement.has(removed as HTMLElement)) movedMembers.add(removed as HTMLElement);
                    }
                }
                for (const node of record.addedNodes) {
                    if (node.nodeType !== 1) continue;
                    const element = node as Element;
                    if (!additions.has(element) && !isInternalGlassSubElement(element)) {
                        additions.set(element, additions.size);
                    }
                }
            }

            // Queue before mounting additions so a failed mount cannot skip cleanup.
            if ((checkAll || movedMembers.size) && !disconnectCheckQueued) {
                disconnectCheckQueued = true;
                if (typeof queueMicrotask === "function") {
                    queueMicrotask(pruneDisconnectedElements);
                } else {
                    void Promise.resolve().then(pruneDisconnectedElements);
                }
            }
            if (!additions.size) return;

            // Query only outermost additions, even when children were inserted
            // first. Attribute each match to its earliest covering record so
            // inside-out moves retain discovery order. Cache shared paths.
            const coverage = new Map<Element, number>();
            const path: Element[] = [];
            const firstCover = (node: Element | null): number => {
                while (node && node !== queryRoot && !coverage.has(node)) {
                    path.push(node);
                    node = node.parentElement;
                }
                let first = (node && coverage.get(node)) ?? Infinity;
                while (path.length) {
                    const current = path.pop()!;
                    first = Math.min(first, additions.get(current) ?? Infinity);
                    coverage.set(current, first);
                }
                return first;
            };
            let scopedMatches: Set<HTMLElement> | undefined;
            const batches: HTMLElement[][] = [];
            const collect = (element: Element): void => {
                if (!isHtmlElement(element) || isInternalGlassSubElement(element) ||
                    stillTracked(element) || (scopedMatches && !scopedMatches.has(element))) return;
                const index = additions.size === 1 ? 0 : firstCover(element);
                (batches[index] ??= []).push(element);
            };
            for (const element of additions.keys()) {
                if (additions.size > 1 && firstCover(element.parentElement) !== Infinity) continue;
                if (!queryRoot.contains(element)) continue;
                if (scoped) scopedMatches ??= new Set(queryMatchingElements(selector, queryRoot));
                if (isHtmlElement(element) && !stillTracked(element) &&
                    (scoped || element.matches(selector))) collect(element);
                if (element.childElementCount) {
                    for (const child of element.querySelectorAll(scoped ? "*" : selector)) collect(child);
                }
            }
            if (batches.length) attachElements(batches.length === 1 ? batches[0]! : batches.flat());
        });
        observer.observe(queryRoot, { childList: true, subtree: true });
    }

    // Initial mount callbacks can add or remove matches before the group returns.
    if (queryRoot) {
        try {
            attachElements(queryMatchingElements(selector, queryRoot));
        } catch (error) {
            observer?.disconnect();
            throw error;
        }
    }

    const forEachInstance = (fn: (inst: AnyGlassInstance) => void) => {
        const snapshot = instances.slice();
        for (let index = 0; index < snapshot.length; index += 1) {
            fn(snapshot[index]!);
        }
    };

    return {
        instances,
        update(nextOptions: Partial<AnyGlassEffectOptions>) {
            if (destroyed) return;
            currentOptions = { ...currentOptions, ...nextOptions };
            forEachInstance((inst) => updateInstanceOptions(inst, nextOptions));
        },
        refresh() {
            if (destroyed) return;
            forEachInstance((inst) => inst.refresh());
        },
        setLightTilt(horizontal: number, vertical: number) {
            if (destroyed) return;
            const clampedHorizontal = Number.isFinite(horizontal)
                ? Math.max(-1, Math.min(1, horizontal))
                : 0;
            const clampedVertical = Number.isFinite(vertical)
                ? Math.max(-1, Math.min(1, vertical))
                : 0;
            currentOptions = {
                ...currentOptions,
                lightTilt: { horizontal: clampedHorizontal, vertical: clampedVertical },
            };
            forEachInstance((inst) => inst.setLightTilt?.(horizontal, vertical));
        },
        setSceneCanvas(canvas: HTMLCanvasElement | null, sceneElement?: HTMLElement | null) {
            if (destroyed) return;
            currentOptions = {
                ...currentOptions,
                sceneCanvas: canvas,
                ...(sceneElement !== undefined ? { sceneElement } : {}),
            };
            forEachInstance((inst) => inst.setSceneCanvas(canvas, sceneElement));
        },
        destroy() {
            if (destroyed) return;
            destroyed = true;
            const release = observer ? releaseWatched : undefined;
            observer?.disconnect();
            observer = null;
            movedMembers.clear();
            trackedByElement.clear();
            destroyAll(instances.splice(0), release);
        },
    };
}

function createIterableGlassGroup(
    target: Iterable<HTMLElement | null | undefined>,
    options: AnyGlassEffectOptions = {},
): LiquidGlassGroup {
    const prepared: PreparedGlassApplication[] = [];
    for (const el of new Set(target)) {
        if (isHtmlElement(el)) {
            prepared.push(prepareGlassApplication(el, options));
        }
    }

    if (options.injectStyles !== false && prepared.length === 0) {
        ensureGlassStyles(undefined, { nonce: options.styleNonce });
    }

    const instances = commitGroup(prepared, options);

    let destroyed = false;

    const forEachInstance = (fn: (inst: AnyGlassInstance) => void) => {
        const snapshot = instances.slice();
        for (let index = 0; index < snapshot.length; index += 1) {
            fn(snapshot[index]!);
        }
    };

    return {
        instances,
        update(nextOptions: Partial<AnyGlassEffectOptions>) {
            if (destroyed) return;
            forEachInstance((inst) => updateInstanceOptions(inst, nextOptions));
        },
        refresh() {
            if (destroyed) return;
            forEachInstance((inst) => inst.refresh());
        },
        setLightTilt(horizontal: number, vertical: number) {
            if (destroyed) return;
            forEachInstance((inst) => inst.setLightTilt?.(horizontal, vertical));
        },
        setSceneCanvas(canvas: HTMLCanvasElement | null, sceneElement?: HTMLElement | null) {
            if (destroyed) return;
            forEachInstance((inst) => inst.setSceneCanvas(canvas, sceneElement));
        },
        destroy() {
            if (destroyed) return;
            destroyed = true;
            destroyAll(instances.splice(0));
        },
    };
}

function isIterableTarget(value: unknown): value is Iterable<HTMLElement | null | undefined> {
    return (
        Boolean(value) &&
        typeof value === "object" &&
        typeof (value as Record<symbol, unknown>)[Symbol.iterator] === "function"
    );
}

type SwitchSpecificOptionKey =
    | "value"
    | "defaultValue"
    | "orientation"
    | "itemSelector"
    | "gliderElement"
    | "trackOptions"
    | "gliderOptions"
    | "onChange";

type RequireAtLeastOneKey<T, Keys extends keyof T> = {
    [K in Keys]-?: Required<Pick<T, K>> & Partial<Omit<T, K>>;
}[Keys];

export type GlassEffectSwitchExplicitOptions = GlassEffectSwitchOptions &
    RequireAtLeastOneKey<GlassEffectSwitchOptions, SwitchSpecificOptionKey>;

export interface GlassEffectFunction {
    (target: HTMLInputElement, options?: GlassEffectSliderOptions): GlassEffectSliderInstance;
    (target: HTMLElement, options: GlassEffectSwitchExplicitOptions): GlassEffectSwitchInstance;
    (target: HTMLElement, options?: GlassEffectOptions): GlassEffectInstance;
    (
        target: string | Iterable<HTMLElement | null | undefined>,
        options?: GlassEffectGroupOptions,
    ): LiquidGlassGroup;
    (options?: GlassEffectAutoOptions & { readonly nodeType?: never }): LiquidGlassGroup;
    (target: null | undefined, options?: AnyGlassEffectOptions): LiquidGlassGroup;
    (
        target: HTMLElement | HTMLInputElement | null | undefined,
        options?: AnyGlassEffectOptions,
    ): AnyGlassInstance | LiquidGlassGroup;
    readonly styles: string;
    readonly injectStyles: typeof ensureGlassStyles;
    readonly removeStyles: typeof removeGlassStyles;
    readonly configureStyles: typeof configureGlassStyles;
    readonly css: typeof buildGlassCssStyle;
}

function glassEffectImpl(
    target?:
        | HTMLElement
        | HTMLInputElement
        | string
        | Iterable<HTMLElement | null | undefined>
        | GlassEffectAutoOptions
        | null,
    options: AnyGlassEffectOptions = {},
): AnyGlassInstance | LiquidGlassGroup {
    if (arguments.length === 0) {
        return createSelectorGlassGroup(DEFAULT_GLASS_EFFECT_SELECTOR, options);
    }

    if (target == null) {
        if (options.injectStyles !== false) {
            ensureGlassStyles(undefined, { nonce: options.styleNonce });
        }
        return createEmptyGroup();
    }

    if (isHtmlElement(target)) {
        return applyGlassToElement(target, options);
    }

    if (typeof target === "string") {
        return createSelectorGlassGroup(target, options as GlassEffectGroupOptions);
    }

    if (isIterableTarget(target)) {
        return createIterableGlassGroup(target, options);
    }

    if (typeof target === "object") {
        const autoOptions = target as GlassEffectAutoOptions;
        const selector = autoOptions.selector?.trim() || DEFAULT_GLASS_EFFECT_SELECTOR;
        return createSelectorGlassGroup(selector, autoOptions);
    }

    return createEmptyGroup();
}

export const glassEffect: GlassEffectFunction = Object.assign(glassEffectImpl as GlassEffectFunction, {
    get styles(): string {
        return LIQUID_GLASS_STYLES;
    },
    injectStyles: ensureGlassStyles,
    removeStyles: removeGlassStyles,
    configureStyles: configureGlassStyles,
    css: buildGlassCssStyle,
});

declare global {
    interface HTMLElement {
        glassEffect(options: GlassEffectSwitchExplicitOptions): GlassEffectSwitchInstance;
        glassEffect(options?: GlassEffectOptions): GlassEffectInstance;
        glassEffect(options?: GlassEffectSliderOptions): GlassEffectSliderInstance;
    }

    interface HTMLInputElement {
        glassEffect(options?: GlassEffectSliderOptions): GlassEffectSliderInstance;
        glassEffect(options: GlassEffectSwitchExplicitOptions): GlassEffectSwitchInstance;
        glassEffect(options?: GlassEffectOptions): GlassEffectInstance;
    }
}

if (typeof HTMLElement !== "undefined" && !HTMLElement.prototype.glassEffect) {
    Object.defineProperty(HTMLElement.prototype, "glassEffect", {
        value(
            this: HTMLElement,
            options: AnyGlassEffectOptions = {},
        ): AnyGlassInstance {
            return applyGlassToElement(this, options);
        },
        configurable: true,
        writable: true,
    });
}
