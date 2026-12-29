export type GlassSurface = "convex_squircle" | "convex_circle" | "linear" | "lip" | "concave";

export type LegacyPreset = "apple_liquid" | "apple_clear";

export type GlassPreset =
    | LegacyPreset
    | "regular"
    | "clear"
    | "frosted"
    | "crystal"
    | "water"
    | "obsidian"
    | "subtle"
    | "prism"
    | "diamond"
    | "smoke"
    | "ice";

export type GlassCornerStyle = "circular" | "squircle";

export type GlassTheme = "auto" | "light" | "dark";

export type GlassOrientation = "horizontal" | "vertical";

export type GlassRefractionDirection = "all" | GlassOrientation;

export type GlassSwitchOrientation = GlassOrientation;

export type GlassDragMode = boolean | "elastic" | "free";

export type GlassDragBounds =
    | "viewport"
    | "parent"
    | HTMLElement
    | {
          readonly minX?: number;
          readonly maxX?: number;
          readonly minY?: number;
          readonly maxY?: number;
      };

export interface GlassLightTilt {
    horizontal: number;
    vertical: number;
}

export type GlassLightTiltMode = GlassLightTilt | "pointer" | "gyro";

export type GlassEngineMode = "auto" | "wasm-svg" | "webgl" | "css" | "lite";

export type GlassEngine = Exclude<GlassEngineMode, "auto">;

export interface GlassConfig {
    variant?: "regular" | "clear";
    dark?: boolean;
    highlight?: number;
    id: string;
    selector?: string;
    surface: GlassSurface;
    thickness: number;
    bezel: number;
    adaptiveRefraction?: boolean;
    refractionDirection?: GlassRefractionDirection;
    refractionEdgeFade?: number;
    maxRefractionPx?: number;
    scaleRatio: number;
    maxScaleMultiplier: number;
    blur: number;
    sharpness?: number;
    saturation?: number;
    ior: number;
    colorMatrix?: string;
    coreFilter?: string;
    radius: number;
    cornerStyle?: GlassCornerStyle;
    pill: boolean;
    alwaysOn: boolean;
    hollow: boolean;
    axis?: "x" | null;
    chromaticAberration?: boolean | number;
    abbeNumber?: number;
}

export interface LiquidGlassOptions {
    preset?: GlassPreset;
    theme?: GlassTheme;
    surface?: GlassSurface;
    engine?: GlassEngineMode;
    thickness?: number;
    bezel?: number;
    adaptiveRefraction?: boolean;
    refractionDirection?: GlassRefractionDirection;
    refractionEdgeFade?: number;
    maxRefractionPx?: number;
    scaleRatio?: number;
    maxScaleMultiplier?: number;
    blur?: number;
    sharpness?: number;
    saturation?: number;
    ior?: number;
    radius?: number;
    cornerStyle?: GlassCornerStyle;
    pill?: boolean;
    hollow?: boolean;
    alwaysOn?: boolean;
    coreFilter?: string;
    tintColor?: string;
    tintOpacity?: number;
    highlight?: number;
    lightTilt?: GlassLightTiltMode;
    pixelRatio?: number;
    chromaticAberration?: boolean | number;
    abbeNumber?: number;
    interactive?: boolean;
    draggable?: GlassDragMode;
    dragBounds?: GlassDragBounds;
    onDragChange?: (offsetX: number, offsetY: number, isDragging: boolean) => void;
    coalesce?: boolean;
    sceneElement?: HTMLElement | null;
    sceneCanvas?: HTMLCanvasElement | null;
    injectStyles?: boolean;
    styleNonce?: string;
    onEngineChange?: (engine: GlassEngine) => void;
}

export interface LiquidGlassInstance {
    readonly element: HTMLElement;
    readonly engine: GlassEngine;
    update(options: Partial<LiquidGlassOptions>): void;
    refresh(): void;
    refreshMotion?(sceneChanged?: boolean): void;
    setLightTilt?(horizontal: number, vertical: number): void;
    setDragOffset?(offsetX: number, offsetY: number, animate?: boolean): void;
    setSceneCanvas(canvas: HTMLCanvasElement | null, sceneElement?: HTMLElement | null): void;
    destroy(): void;
}

export type LiquidGlassSwitchLayerOptions = Omit<
    LiquidGlassOptions,
    "interactive" | "draggable" | "dragBounds" | "onDragChange" | "coalesce" | "onEngineChange"
>;

export interface LiquidGlassSwitchOptions extends LiquidGlassOptions {
    value?: string;
    defaultValue?: string;
    orientation?: GlassSwitchOrientation;
    itemSelector?: string;
    gliderElement?: HTMLElement | null;
    trackOptions?: LiquidGlassSwitchLayerOptions;
    gliderOptions?: LiquidGlassSwitchLayerOptions;
    onChange?: (value: string, index: number, itemElement: HTMLElement) => void;
}

export interface LiquidGlassSwitchInstance extends LiquidGlassInstance {
    readonly value: string;
    readonly activeIndex: number;
    setValue(value: string, animate?: boolean): void;
    setActiveIndex(index: number, animate?: boolean): void;
    update(options: Partial<LiquidGlassSwitchOptions>): void;
}

export interface LiquidGlassSliderOptions extends LiquidGlassOptions {
    orientation?: GlassOrientation;
    onChange?: (value: number, input: HTMLInputElement) => void;
}

export interface LiquidGlassSliderInstance extends LiquidGlassInstance {
    readonly value: number;
    setValue(value: number, animate?: boolean): void;
    update(options: Partial<LiquidGlassSliderOptions>): void;
}

export interface LiquidGlassStats {
    liveFilters: number;
    filterNodeCount: number;
    activeBlobUrls: number;
    poolConsistent: boolean;
    qualityTier: "T0" | "T1" | "T2" | "Lite" | "CSS fallback";
    downgrades: number;
    upgrades: number;
    activeElements: number;
    wasmReady: boolean;
}

export interface GlassStyleOptions {
    autoInject?: boolean;
    nonce?: string;
}

export interface EnsureGlassStylesOptions {
    force?: boolean;
    nonce?: string;
}

export type GlassCssCustomProperties = Record<`--${string}`, string | number | undefined | null>;

export type GlassCssStyleObject = Record<string, string | number | undefined | null>;

export type GlassCssInput = string | GlassCssStyleObject | null;

export interface GlassCssProperties {
    position: "relative";
    overflow: "hidden";
    isolation: "isolate";
    backgroundClip: "padding-box";
    WebkitBackgroundClip: "padding-box";
    borderRadius: string;
    backgroundColor: string;
    backgroundImage: string;
    backdropFilter: string;
    WebkitBackdropFilter: string;
    boxShadow: string;
    "--lg-radius": string;
    "--lg-filter": string;
    "--lg-tint": string;
    "--lg-rim-opacity": string;
    "--lg-light-angle"?: string;
    [property: `--${string}`]: string | undefined;
}

export interface GlassEffectStyleExtras {
    css?: GlassCssInput;
    className?: string | readonly string[] | null;
}

export interface GlassEffectOptions extends LiquidGlassOptions, GlassEffectStyleExtras {}

export interface GlassEffectSwitchOptions extends LiquidGlassSwitchOptions, GlassEffectStyleExtras {}

export interface GlassEffectSliderOptions extends LiquidGlassSliderOptions, GlassEffectStyleExtras {}

export interface GlassEffectInstance extends LiquidGlassInstance {
    update(options: Partial<GlassEffectOptions>): void;
}

export interface GlassEffectSwitchInstance extends LiquidGlassSwitchInstance {
    update(options: Partial<GlassEffectSwitchOptions>): void;
}

export interface GlassEffectSliderInstance extends LiquidGlassSliderInstance {
    update(options: Partial<GlassEffectSliderOptions>): void;
}

export interface GlassEffectGroupOptions extends GlassEffectOptions {
    observe?: boolean;
    root?: Document | ShadowRoot | HTMLElement | null;
}

export interface GlassEffectAutoOptions extends GlassEffectGroupOptions {
    selector?: string;
}

export interface SceneCaptureController {
    readonly canvas: HTMLCanvasElement | null;
    readonly source: HTMLElement | null;
    subscribe(listener: (canvas: HTMLCanvasElement, source: HTMLElement) => void): () => void;
    scheduleCapture(): void;
    setActive?(active: boolean): void;
    destroy(): void;
}
