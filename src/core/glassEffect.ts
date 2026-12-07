import {
    mergeGlassOptions,
    parseCssCornerRadiusPx,
    parseElementGlassAttributes,
} from "./config.js";
import { createLiquidGlass } from "./controller.js";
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

const GLASS_EFFECT_OWN_KEYS = new Set(["css", "className", "observe", "root", "selector"]);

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

interface AppliedCssDeclaration extends StoredCssDeclaration {
    normalizedValue: string;
    normalizedPriority: string;
    touchedProps: Set<string>;
}

interface ElementStyleOverrideManager {
    prepareUpdate(options: Partial<AnyGlassEffectOptions>): void;
    apply(options: Partial<AnyGlassEffectOptions>): void;
    reapply(): void;
    destroy(): void;
}

const activeGlassInstances = new WeakMap<HTMLElement, AnyGlassInstance>();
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

function isDocumentNode(value: unknown): value is Document {
    return Boolean(value && typeof value === "object" && (value as Node).nodeType === 9);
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
    const importantMatch = /\s*!important\s*$/i.exec(trimmed);
    if (importantMatch) {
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
    let parenDepth = 0;
    let quoteChar: string | null = null;

    const commitSegment = (segment: string) => {
        const colonIndex = segment.indexOf(":");
        if (colonIndex <= 0) return;
        const property = toKebabCssProperty(segment.slice(0, colonIndex));
        if (!property) return;
        const parsed = splitImportantValue(segment.slice(colonIndex + 1));
        if (!parsed.value) return;
        declarations.set(property, parsed);
    };

    for (let index = 0; index < rawCss.length; index += 1) {
        const char = rawCss[index]!;
        if (quoteChar) {
            if (char === "\\" && index + 1 < rawCss.length) {
                index += 1;
            } else if (char === quoteChar) {
                quoteChar = null;
            }
            continue;
        }
        if (char === '"' || char === "'") {
            quoteChar = char;
        } else if (char === "(") {
            parenDepth += 1;
        } else if (char === ")" && parenDepth > 0) {
            parenDepth -= 1;
        } else if (char === ";" && parenDepth === 0) {
            commitSegment(rawCss.slice(segmentStart, index));
            segmentStart = index + 1;
        }
    }

    if (segmentStart < rawCss.length) {
        commitSegment(rawCss.slice(segmentStart));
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
    for (const [rawKey, rawValue] of Object.entries(input)) {
        if (rawValue === undefined || rawValue === null) continue;
        const property = toKebabCssProperty(rawKey);
        if (!property) continue;

        if (typeof rawValue === "number") {
            if (!Number.isFinite(rawValue)) continue;
            const formatted =
                property.startsWith("--") || rawValue === 0 || UNITLESS_CSS_PROPERTIES.has(property)
                    ? String(rawValue)
                    : `${rawValue}px`;
            declarations.set(property, { value: formatted, priority: "" });
            continue;
        }

        const parsed = splitImportantValue(String(rawValue));
        if (!parsed.value) continue;
        declarations.set(property, parsed);
    }

    return declarations;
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
        if (!property) continue;
        snapshot.set(property, {
            value: style.getPropertyValue(property),
            priority: style.getPropertyPriority(property),
        });
    }
    return snapshot;
}

function createElementStyleOverrideManager(
    target: HTMLElement,
    preMountCssText: string,
    hadPreMountStyleAttr: boolean,
): ElementStyleOverrideManager {
    const liveBaselines = new Map<string, StoredCssDeclaration>();
    const appliedDeclarations = new Map<string, AppliedCssDeclaration>();
    const addedClasses = new Set<string>();

    const removePropertiesAndRestore = (
        propsToRemove: string[],
        restoreBaselines: boolean,
    ): void => {
        if (propsToRemove.length === 0) return;
        const allPropsToRemove = new Set<string>();
        for (let index = 0; index < propsToRemove.length; index += 1) {
            const primaryProp = propsToRemove[index]!;
            allPropsToRemove.add(primaryProp);
            const applied = appliedDeclarations.get(primaryProp);
            if (applied) {
                for (const touchedProp of applied.touchedProps) {
                    allPropsToRemove.add(touchedProp);
                }
            }
            appliedDeclarations.delete(primaryProp);
        }

        const currentSnapshot = snapshotInlineDeclarations(target);
        const preservedCurrent = new Map<string, StoredCssDeclaration>();
        for (const [prop, decl] of currentSnapshot.entries()) {
            if (!allPropsToRemove.has(prop)) {
                preservedCurrent.set(prop, decl);
            }
        }

        const baselinesToRestore = new Map<string, StoredCssDeclaration>();
        for (const prop of allPropsToRemove) {
            const baseline = liveBaselines.get(prop);
            liveBaselines.delete(prop);
            if (restoreBaselines && baseline && baseline.value) {
                baselinesToRestore.set(prop, baseline);
            }
        }

        target.style.cssText = preMountCssText;
        for (const [prop, decl] of preservedCurrent.entries()) {
            target.style.setProperty(prop, decl.value, decl.priority);
        }
        for (const [prop, decl] of baselinesToRestore.entries()) {
            target.style.setProperty(prop, decl.value, decl.priority);
        }
        for (const [prop, applied] of appliedDeclarations.entries()) {
            target.style.setProperty(prop, applied.value, applied.priority);
            applied.normalizedValue = target.style.getPropertyValue(prop);
            applied.normalizedPriority = target.style.getPropertyPriority(prop);
        }
        if (!hadPreMountStyleAttr && target.style.length === 0) {
            target.removeAttribute("style");
        }
    };

    const dropRemovedCssProps = (nextDeclarations: ReadonlyMap<string, StoredCssDeclaration>): void => {
        const droppedProps: string[] = [];
        for (const previousProp of appliedDeclarations.keys()) {
            if (!nextDeclarations.has(previousProp)) {
                droppedProps.push(previousProp);
            }
        }
        removePropertiesAndRestore(droppedProps, true);
    };

    const applyCss = (input: GlassCssInput | undefined): void => {
        const nextDeclarations = normalizeCssInput(input);
        dropRemovedCssProps(nextDeclarations);
        for (const [property, declaration] of nextDeclarations.entries()) {
            const beforeSet = snapshotInlineDeclarations(target);
            const currentValue = target.style.getPropertyValue(property);
            const currentPriority = target.style.getPropertyPriority(property);
            const previousApplied = appliedDeclarations.get(property);
            if (!liveBaselines.has(property)) {
                liveBaselines.set(property, {
                    value: currentValue,
                    priority: currentPriority,
                });
            } else if (
                previousApplied &&
                (currentValue !== previousApplied.normalizedValue ||
                    currentPriority !== previousApplied.normalizedPriority)
            ) {
                liveBaselines.set(property, {
                    value: currentValue,
                    priority: currentPriority,
                });
            }
            target.style.setProperty(property, declaration.value, declaration.priority);
            const afterSet = snapshotInlineDeclarations(target);
            const touchedProps = previousApplied
                ? new Set<string>(previousApplied.touchedProps)
                : new Set<string>();
            touchedProps.add(property);
            for (const [propName, afterDecl] of afterSet.entries()) {
                const beforeDecl = beforeSet.get(propName);
                if (
                    !beforeDecl ||
                    beforeDecl.value !== afterDecl.value ||
                    beforeDecl.priority !== afterDecl.priority
                ) {
                    touchedProps.add(propName);
                    if (!liveBaselines.has(propName)) {
                        liveBaselines.set(propName, beforeDecl ?? { value: "", priority: "" });
                    }
                }
            }
            for (const [propName, beforeDecl] of beforeSet.entries()) {
                if (!afterSet.has(propName)) {
                    touchedProps.add(propName);
                    if (!liveBaselines.has(propName)) {
                        liveBaselines.set(propName, beforeDecl);
                    }
                }
            }
            appliedDeclarations.set(property, {
                value: declaration.value,
                priority: declaration.priority,
                normalizedValue: target.style.getPropertyValue(property),
                normalizedPriority: target.style.getPropertyPriority(property),
                touchedProps,
            });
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
                applyCss(options.css);
            }
            if ("className" in options) {
                applyClassName(options.className);
            }
        },
        reapply(): void {
            for (const [property, applied] of appliedDeclarations.entries()) {
                const currentValue = target.style.getPropertyValue(property);
                const currentPriority = target.style.getPropertyPriority(property);
                if (
                    currentValue !== applied.normalizedValue ||
                    currentPriority !== applied.normalizedPriority
                ) {
                    liveBaselines.set(property, {
                        value: currentValue,
                        priority: currentPriority,
                    });
                    target.style.setProperty(property, applied.value, applied.priority);
                    applied.normalizedValue = target.style.getPropertyValue(property);
                    applied.normalizedPriority = target.style.getPropertyPriority(property);
                }
            }
        },
        destroy(): void {
            removePropertiesAndRestore(Array.from(appliedDeclarations.keys()), false);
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
    const cleaned: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(options)) {
        if (!GLASS_EFFECT_OWN_KEYS.has(key)) {
            cleaned[key] = value;
        }
    }
    return cleaned as Partial<LiquidGlassOptions | LiquidGlassSwitchOptions | LiquidGlassSliderOptions>;
}

function inferMinimalOptions(
    element: HTMLElement,
    options: LiquidGlassOptions,
): LiquidGlassOptions {
    const resolved: LiquidGlassOptions = { ...options };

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

    const preMountCssText = isRangeInput ? "" : element.style.cssText;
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
        preMountCssText,
        hadPreMountStyleAttr,
    );
    styleOverrides.apply(options);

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
            }
            styleOverrides.apply(nextOptions);
            if (hasControllerPatch && !("css" in nextOptions)) {
                styleOverrides.reapply();
            }
        },
        refresh() {
            if (destroyed) return;
            baseInstance.refresh();
            styleOverrides.reapply();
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
            baseInstance.destroy();
            styleOverrides.destroy();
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

    const attachElements = (elements: HTMLElement[]): void => {
        if (destroyed || elements.length === 0) return;
        const prepared: PreparedGlassApplication[] = [];
        for (let index = 0; index < elements.length; index += 1) {
            const element = elements[index]!;
            if (trackedByElement.has(element)) continue;
            prepared.push(prepareGlassApplication(element, currentOptions));
        }
        for (let index = 0; index < prepared.length; index += 1) {
            if (destroyed) break;
            const item = prepared[index]!;
            const instance = commitGlassApplication(item, currentOptions);
            if (destroyed) {
                instance.destroy();
                break;
            }
            trackedByElement.set(item.element, instance);
            instances.push(instance);
        }
    };

    if (queryRoot) {
        attachElements(queryMatchingElements(selector, queryRoot));
    }

    const pruneDisconnectedElements = (): void => {
        disconnectCheckQueued = false;
        if (destroyed) return;
        for (const [element, instance] of Array.from(trackedByElement.entries())) {
            if (!element.isConnected) {
                trackedByElement.delete(element);
                const idx = instances.indexOf(instance);
                if (idx >= 0) {
                    instances.splice(idx, 1);
                }
                instance.destroy();
            }
        }
    };

    if (currentOptions.observe && queryRoot && typeof MutationObserver === "function") {
        const observeTarget: Node | null = isDocumentNode(queryRoot)
            ? queryRoot.body ?? queryRoot.documentElement
            : queryRoot;

        if (observeTarget) {
            observer = new MutationObserver((records) => {
                if (destroyed) return;
                const newlyAdded: HTMLElement[] = [];
                const seenAdded = new Set<HTMLElement>();
                let hadRemovals = false;

                for (let recordIndex = 0; recordIndex < records.length; recordIndex += 1) {
                    const record = records[recordIndex]!;
                    if (record.removedNodes.length > 0) {
                        hadRemovals = true;
                    }
                    for (let nodeIndex = 0; nodeIndex < record.addedNodes.length; nodeIndex += 1) {
                        const addedNode = record.addedNodes[nodeIndex];
                        if (!isHtmlElement(addedNode) || isInternalGlassSubElement(addedNode)) {
                            continue;
                        }
                        if (
                            !seenAdded.has(addedNode) &&
                            !trackedByElement.has(addedNode) &&
                            addedNode.matches(selector)
                        ) {
                            seenAdded.add(addedNode);
                            newlyAdded.push(addedNode);
                        }
                        const descendants = addedNode.querySelectorAll(selector);
                        for (let descIndex = 0; descIndex < descendants.length; descIndex += 1) {
                            const descendant = descendants[descIndex];
                            if (
                                isHtmlElement(descendant) &&
                                !isInternalGlassSubElement(descendant) &&
                                !seenAdded.has(descendant) &&
                                !trackedByElement.has(descendant)
                            ) {
                                seenAdded.add(descendant);
                                newlyAdded.push(descendant);
                            }
                        }
                    }
                }

                if (newlyAdded.length > 0) {
                    attachElements(newlyAdded);
                }
                if (hadRemovals && !disconnectCheckQueued && trackedByElement.size > 0) {
                    disconnectCheckQueued = true;
                    if (typeof queueMicrotask === "function") {
                        queueMicrotask(pruneDisconnectedElements);
                    } else {
                        void Promise.resolve().then(pruneDisconnectedElements);
                    }
                }
            });
            observer.observe(observeTarget, { childList: true, subtree: true });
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
            observer?.disconnect();
            observer = null;
            forEachInstance((inst) => inst.destroy());
            trackedByElement.clear();
            instances.length = 0;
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

    const instances: AnyGlassInstance[] = new Array(prepared.length);
    for (let index = 0; index < prepared.length; index += 1) {
        instances[index] = commitGlassApplication(prepared[index]!, options);
    }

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
            forEachInstance((inst) => inst.destroy());
            instances.length = 0;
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
    if (target === undefined) {
        return createSelectorGlassGroup(DEFAULT_GLASS_EFFECT_SELECTOR, options);
    }

    if (target === null) {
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
