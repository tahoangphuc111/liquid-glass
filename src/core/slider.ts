import { resolveGlassConfig, resolveGlassSharpness } from "./config.js";
import { createLiquidGlassController } from "./controller.js";
import { getMediaQueries, observeSharedElementResize, shouldUseLiteGlass, subscribeSharedWindowScroll } from "./observer.js";
import {
    acquireSharedSceneCapture,
    captureDomToCanvas,
    subscribeSceneCanvas,
    type CaptureBackdropSource,
} from "./sceneCapture.js";
import {
    getCachedSpringPropagator,
    quantizeSpringDtSeconds,
    stepSpringInPlace,
    type DampedSpringParams,
} from "./spring.js";
import { ensureGlassStyles } from "./styles.js";
import type {
    GlassOrientation,
    LiquidGlassOptions,
    LiquidGlassSliderInstance,
    LiquidGlassSliderOptions,
    SceneCaptureController,
} from "./types.js";

const POSITION_GLIDE_SPRING: DampedSpringParams = {
    stiffness: 560,
    gamma: 22,
    settleDisplacement: 0.0005,
    settleVelocity: 0.004,
};
const POSITION_DRAG_SPRING: DampedSpringParams = {
    stiffness: 2000,
    gamma: 40,
    settleDisplacement: 0.0005,
    settleVelocity: 0.004,
};
const PRESS_DOWN_SPRING: DampedSpringParams = {
    stiffness: 680,
    gamma: 21,
    settleDisplacement: 0.002,
    settleVelocity: 0.02,
};
const PRESS_RELEASE_SPRING: DampedSpringParams = {
    stiffness: 470,
    gamma: 10,
    settleDisplacement: 0.002,
    settleVelocity: 0.02,
};
const BOUNCE_SPRING: DampedSpringParams = {
    stiffness: 440,
    gamma: 16,
    settleDisplacement: 0.04,
    settleVelocity: 0.4,
};
const DRAG_THRESHOLD_PX = 3;

function parseFiniteRangeNumber(raw: string, fallback: number): number {
    const trimmed = raw.trim();
    if (trimmed === "") return fallback;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : fallback;
}

function computeRangeProgress(input: HTMLInputElement): number {
    const min = parseFiniteRangeNumber(input.min, 0);
    const max = parseFiniteRangeNumber(input.max, 100);
    const value = parseFiniteRangeNumber(input.value, min);
    const span = max - min;
    if (!Number.isFinite(span) || span <= 0) return 0;
    const progress = (value - min) / span;
    return Number.isFinite(progress) ? Math.min(1, Math.max(0, progress)) : 0;
}

const SLIDER_OWN_OPTION_KEYS = new Set(["orientation", "onChange", "onEngineChange", "sceneElement", "sceneCanvas"]);

function stripSliderOwnOptions(
    options: Partial<LiquidGlassSliderOptions>,
): Partial<LiquidGlassOptions> {
    const patch: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(options)) {
        if (!SLIDER_OWN_OPTION_KEYS.has(key)) {
            patch[key] = value;
        }
    }
    return patch as Partial<LiquidGlassOptions>;
}

function readNumericInputValue(input: HTMLInputElement): number {
    const min = parseFiniteRangeNumber(input.min, 0);
    return parseFiniteRangeNumber(input.value, min);
}

export function createGlassSlider(
    input: HTMLInputElement,
    options: LiquidGlassSliderOptions = {},
): LiquidGlassSliderInstance {
    if (options.injectStyles !== false) {
        ensureGlassStyles(input, { nonce: options.styleNonce });
    }
    const parent = input.parentNode;
    const ownerDoc = input.ownerDocument;
    const originalAriaOrientation = input.getAttribute("aria-orientation");
    const hadNativeClass = input.classList.contains("lg-slider-native");

    const wrapper = ownerDoc.createElement("div");
    wrapper.className = "lg-slider";

    const track = ownerDoc.createElement("div");
    track.className = "lg-slider-track";

    const fill = ownerDoc.createElement("div");
    fill.className = "lg-slider-fill";
    track.appendChild(fill);

    const thumb = ownerDoc.createElement("div");
    thumb.className = "lg-slider-thumb";

    wrapper.appendChild(track);
    wrapper.appendChild(thumb);

    let requestedSceneElement: HTMLElement | null = options.sceneElement ?? null;
    let requestedSceneCanvas: HTMLCanvasElement | null = options.sceneCanvas ?? null;
    let requestedPixelRatio: number | undefined = options.pixelRatio;
    let interactiveEnabled = options.interactive !== false;
    let orientation: GlassOrientation = options.orientation === "vertical" ? "vertical" : "horizontal";
    let onChangeCallback = options.onChange;
    let onEngineChangeCallback = options.onEngineChange;
    let syncCaptureOnEngineChange: (() => void) | null = null;
    let compositeCanvas: HTMLCanvasElement | null = null;
    let compositeRange: Range | null = null;
    let externalCapture: SceneCaptureController | null = null;
    let unsubscribeExternal: (() => void) | null = null;
    let observedSceneCanvas: HTMLCanvasElement | null = null;
    let observedSceneSource: HTMLElement | null = null;
    let unobserveSceneSource: (() => void) | null = null;
    let externalCapturedCanvas: HTMLCanvasElement | null = null;
    let externalCapturedSource: HTMLElement | null = null;
    let sliderDestroyed = false;

    const restoreAriaOrientation = (): void => {
        if (originalAriaOrientation === null) input.removeAttribute("aria-orientation");
        else input.setAttribute("aria-orientation", originalAriaOrientation);
    };

    const syncOrientationAttr = (): void => {
        if (orientation === "vertical") {
            wrapper.setAttribute("data-lg-slider-orientation", "vertical");
            input.setAttribute("aria-orientation", "vertical");
        } else {
            wrapper.removeAttribute("data-lg-slider-orientation");
            restoreAriaOrientation();
        }
    };

    let glassOptions = stripSliderOwnOptions(options);
    const needsCompositeScene = (): boolean =>
        Boolean(requestedSceneCanvas || requestedSceneElement) &&
        glassOptions.engine !== "css" && !shouldUseLiteGlass(glassOptions.engine);

    const ensureCompositeCanvas = (): HTMLCanvasElement => {
        if (!compositeCanvas) {
            compositeRange = wrapper.ownerDocument.createRange();
            compositeCanvas = wrapper.ownerDocument.createElement("canvas");
            compositeCanvas.width = 0;
            compositeCanvas.height = 0;
        }
        return compositeCanvas;
    };

    const initialComposite = needsCompositeScene();
    const resolveThumbDefaults = () => {
        const useSliderDefaults = glassOptions.preset === undefined;
        return {
            pill: glassOptions.pill ?? true,
            blur: glassOptions.blur ?? (useSliderDefaults ? 0 : undefined),
            bezel: glassOptions.bezel ?? (useSliderDefaults ? 10 : undefined),
            thickness: glassOptions.thickness ?? (useSliderDefaults ? 36 : undefined),
        };
    };
    const resolveSliderSharpness = (): number => {
        const resolvedBlur = resolveGlassConfig({
            ...glassOptions,
            ...resolveThumbDefaults(),
        }).blur;
        return resolveGlassSharpness(glassOptions.sharpness, resolvedBlur);
    };
    let cachedSliderSharpness = resolveSliderSharpness();
    const thumbOptions: LiquidGlassOptions = {
        ...glassOptions,
        ...resolveThumbDefaults(),
        interactive: false,
        sceneElement: initialComposite ? wrapper : (requestedSceneElement ?? wrapper),
        sceneCanvas: initialComposite ? ensureCompositeCanvas() : requestedSceneCanvas,
        onEngineChange(engine) {
            syncCaptureOnEngineChange?.();
            onEngineChangeCallback?.(engine);
        },
    };

    let thumbGlass: ReturnType<typeof createLiquidGlassController>;
    let thumbRefreshRaf: number | null = null;
    let forceThumbRefresh = false;
    let motionRaf: number | null = null;
    let lastMotionTime = 0;
    const motionSpringState = new Float64Array(6);
    let targetProgress: number;
    let visualProgress: number;
    let visualVelocity = 0;
    let pressAmount = 0;
    let pressVelocity = 0;
    let isPressed = false;
    let pressTarget = 0;
    let hasPointerDragged = false;
    let pointerDownX: number | null = null;
    let activePointerId: number | null = null;
    let isHorizontalRtl = false;
    let rtlMeasured = false;
    let hasWrittenProgress = false;
    let bouncePos = 0;
    let bounceVel = 0;
    let lastBounceEdge: -1 | 0 | 1 = 0;
    let lastVisualQuant = -999999;
    let lastBounceQuant = -999999;
    let lastBounceIsVert = false;
    let lastScaleXQuant = -999999;
    let lastScaleYQuant = -999999;
    let lastGlowQuant = -999999;
    let lastCompositeVisualProgress = -999999;
    let hasLastBackdropMapping = false;
    let lastBackdropRelX = 0;
    let lastBackdropRelY = 0;
    let lastBackdropWidth = 0;
    let lastBackdropHeight = 0;
    let lastBackdropSourceWidth = 0;
    let lastBackdropSourceHeight = 0;

    const { reducedMotionQuery } = getMediaQueries();
    const isLite = (): boolean => thumb.hasAttribute("data-lg-lite");
    const isMotionReduced = (): boolean => isLite() || Boolean(reducedMotionQuery?.matches);
    const syncDisabledState = (): void => {
        const disabled = input.matches(":disabled");
        wrapper.classList.toggle("is-disabled", disabled);
        if (disabled && isPressed) onPointerUp();
    };

    const applyMotionVars = (): boolean => {
        const clampedVisual = Math.min(1, Math.max(0, visualProgress));
        const visualQuant = Math.round(clampedVisual * 10000);
        const positionChanged = visualQuant !== lastVisualQuant;
        if (positionChanged) {
            lastVisualQuant = visualQuant;
            wrapper.style.setProperty("--lg-slider-visual-progress", clampedVisual.toFixed(4));
        }
        const isVert = orientation === "vertical";
        const bounceQuant = Math.round(bouncePos * 100);
        const bounceChanged = bounceQuant !== lastBounceQuant || isVert !== lastBounceIsVert;
        if (bounceChanged) {
            lastBounceQuant = bounceQuant;
            if (isVert !== lastBounceIsVert) {
                lastBounceIsVert = isVert;
                wrapper.style.removeProperty(isVert ? "--lg-slider-bounce-x" : "--lg-slider-bounce-y");
            }
            if (isVert) {
                wrapper.style.setProperty("--lg-slider-bounce-y", `${(-bouncePos).toFixed(2)}px`);
            } else {
                wrapper.style.setProperty("--lg-slider-bounce-x", `${bouncePos.toFixed(2)}px`);
            }
        }

        const pressScaleX = 1 + pressAmount * 0.08;
        const pressScaleY = 1 + pressAmount * 0.025;
        const bounceStretch = Math.min(0.025, Math.abs(bouncePos) * 0.008);
        const glideStretch = Math.min(0.03, Math.abs(visualVelocity) * 0.008);
        const totalStretch = bounceStretch + glideStretch;
        const scaleX = Math.max(0.85, Math.min(1.18, pressScaleX + totalStretch));
        const scaleY = Math.max(0.85, Math.min(1.18, pressScaleY - totalStretch * 0.6));
        const outScaleX = isVert ? scaleY : scaleX;
        const outScaleY = isVert ? scaleX : scaleY;
        const sxQuant = Math.round(outScaleX * 10000);
        const syQuant = Math.round(outScaleY * 10000);

        const scaleXChanged = sxQuant !== lastScaleXQuant;
        const scaleYChanged = syQuant !== lastScaleYQuant;
        if (scaleXChanged) {
            lastScaleXQuant = sxQuant;
            wrapper.style.setProperty("--lg-slider-bounce-scale-x", outScaleX.toFixed(4));
        }
        if (scaleYChanged) {
            lastScaleYQuant = syQuant;
            wrapper.style.setProperty("--lg-slider-bounce-scale-y", outScaleY.toFixed(4));
        }

        const pressGlow = Math.min(0.18, Math.max(0, pressAmount) * 0.12 + totalStretch * 0.8);
        const glowQuant = pressGlow > 0.002 ? Math.round(pressGlow * 1000) : 0;
        if (glowQuant !== lastGlowQuant) {
            lastGlowQuant = glowQuant;
            if (glowQuant > 0) {
                thumb.style.setProperty("--lg-press-glow", pressGlow.toFixed(3));
            } else {
                thumb.style.removeProperty("--lg-press-glow");
            }
        }
        return positionChanged || bounceChanged || scaleXChanged || scaleYChanged;
    };

    const stopMotionLoop = (): void => {
        if (motionRaf !== null && typeof cancelAnimationFrame === "function") {
            cancelAnimationFrame(motionRaf);
        }
        motionRaf = null;
        lastMotionTime = 0;
    };

    const snapMotion = (): void => {
        stopMotionLoop();
        visualProgress = targetProgress;
        visualVelocity = 0;
        pressAmount = 0;
        pressVelocity = 0;
        bouncePos = 0;
        bounceVel = 0;
        motionSpringState[0] = visualProgress;
        motionSpringState[1] = 0;
        motionSpringState[2] = 0;
        motionSpringState[3] = 0;
        motionSpringState[4] = 0;
        motionSpringState[5] = 0;
        applyMotionVars();
    };

    const tickMotion = (now: number): void => {
        motionRaf = null;
        if (sliderDestroyed) return;

        if (isMotionReduced()) {
            snapMotion();
            scheduleThumbRefresh();
            return;
        }

        const dtMs = Math.max(1, now - lastMotionTime);
        lastMotionTime = now;
        const dt = quantizeSpringDtSeconds(dtMs);

        motionSpringState[0] = visualProgress;
        motionSpringState[1] = visualVelocity;
        motionSpringState[2] = pressAmount;
        motionSpringState[3] = pressVelocity;
        motionSpringState[4] = bouncePos;
        motionSpringState[5] = bounceVel;

        const posSettled = stepSpringInPlace(
            motionSpringState,
            0,
            targetProgress,
            getCachedSpringPropagator(
                dt,
                hasPointerDragged ? POSITION_DRAG_SPRING : POSITION_GLIDE_SPRING,
            ),
        );
        const pressSettled = stepSpringInPlace(
            motionSpringState,
            1,
            interactiveEnabled && isPressed ? pressTarget : 0,
            getCachedSpringPropagator(dt, isPressed ? PRESS_DOWN_SPRING : PRESS_RELEASE_SPRING),
        );
        const bounceSettled = stepSpringInPlace(
            motionSpringState,
            2,
            0,
            getCachedSpringPropagator(dt, BOUNCE_SPRING),
        );

        visualProgress = motionSpringState[0]!;
        visualVelocity = motionSpringState[1]!;
        pressAmount = motionSpringState[2]!;
        pressVelocity = motionSpringState[3]!;
        bouncePos = motionSpringState[4]!;
        bounceVel = motionSpringState[5]!;

        const allSettled = posSettled && pressSettled && bounceSettled;
        const compositeThreshold = allSettled ? 0.0001 : 0.004;
        const shouldPaintComposite =
            needsCompositeScene() &&
            Math.abs(visualProgress - lastCompositeVisualProgress) >= compositeThreshold;
        const premeasuredRects = shouldPaintComposite ? measureCompositeRects() : undefined;
        if (applyMotionVars() && (thumbGlass.engine === "webgl" || isLite())) thumbGlass.refreshMotion();
        if (shouldPaintComposite) {
            paintCompositeScene(false, premeasuredRects);
        }

        if (!allSettled && typeof requestAnimationFrame === "function") {
            motionRaf = requestAnimationFrame(tickMotion);
        } else {
            lastMotionTime = 0;
        }
    };

    const ensureMotionLoop = (): void => {
        if (sliderDestroyed || isMotionReduced() || typeof requestAnimationFrame !== "function") return;
        if (motionRaf === null) {
            lastMotionTime = performance.now();
            motionRaf = requestAnimationFrame(tickMotion);
        }
    };

    const triggerEdgeBounce = (direction: -1 | 1): void => {
        if (!interactiveEnabled || isMotionReduced() || lastBounceEdge === direction) return;
        lastBounceEdge = direction;
        bounceVel = direction * 104;
        ensureMotionLoop();
    };

    const detachExternalCapture = (): void => {
        unsubscribeExternal?.();
        unsubscribeExternal = null;
        observedSceneCanvas = null;
        unobserveSceneSource?.();
        unobserveSceneSource = null;
        observedSceneSource = null;
        externalCapture?.destroy();
        externalCapture = null;
        externalCapturedCanvas = null;
        externalCapturedSource = null;
    };

    const measureCompositeRects = ():
        | {
              backdropSource: CaptureBackdropSource | null;
              hasBackdropMapping: boolean;
              nextRelX: number;
              nextRelY: number;
              nextWidth: number;
              nextHeight: number;
              nextSourceWidth: number;
              nextSourceHeight: number;
          }
        | undefined => {
        if (
            sliderDestroyed ||
            !needsCompositeScene() ||
            thumbGlass.engine !== "webgl" ||
            !compositeCanvas ||
            !compositeRange ||
            !wrapper.isConnected
        ) {
            return undefined;
        }
        const backdropSource: CaptureBackdropSource | null = requestedSceneCanvas
            ? { canvas: requestedSceneCanvas, element: requestedSceneElement }
            : externalCapturedCanvas
              ? {
                    canvas: externalCapturedCanvas,
                    element: externalCapturedSource ?? requestedSceneElement,
                }
              : null;
        const source = backdropSource?.element;
        let hasBackdropMapping = false;
        let nextRelX = 0;
        let nextRelY = 0;
        let nextWidth = 0;
        let nextHeight = 0;
        let nextSourceWidth = 0;
        let nextSourceHeight = 0;
        if (
            source &&
            source !== wrapper &&
            source.isConnected &&
            backdropSource.canvas.width > 0 &&
            backdropSource.canvas.height > 0
        ) {
            const wrapperRect = wrapper.getBoundingClientRect();
            const sourceRect = source.getBoundingClientRect();
            hasBackdropMapping = true;
            nextRelX = wrapperRect.left - sourceRect.left;
            nextRelY = wrapperRect.top - sourceRect.top;
            nextWidth = wrapperRect.width;
            nextHeight = wrapperRect.height;
            nextSourceWidth = sourceRect.width;
            nextSourceHeight = sourceRect.height;
        }
        return {
            backdropSource,
            hasBackdropMapping,
            nextRelX,
            nextRelY,
            nextWidth,
            nextHeight,
            nextSourceWidth,
            nextSourceHeight,
        };
    };

    const paintCompositeScene = (
        onlyIfBackdropMoved = false,
        premeasured = measureCompositeRects(),
    ): void => {
        if (!premeasured || !compositeCanvas || !compositeRange) {
            return;
        }
        const {
            backdropSource,
            hasBackdropMapping,
            nextRelX,
            nextRelY,
            nextWidth,
            nextHeight,
            nextSourceWidth,
            nextSourceHeight,
        } = premeasured;
        if (onlyIfBackdropMoved) {
            if (!hasBackdropMapping && !hasLastBackdropMapping) return;
            if (
                hasBackdropMapping &&
                hasLastBackdropMapping &&
                Math.abs(nextRelX - lastBackdropRelX) < 0.01 &&
                Math.abs(nextRelY - lastBackdropRelY) < 0.01 &&
                Math.abs(nextWidth - lastBackdropWidth) < 0.01 &&
                Math.abs(nextHeight - lastBackdropHeight) < 0.01 &&
                Math.abs(nextSourceWidth - lastBackdropSourceWidth) < 0.01 &&
                Math.abs(nextSourceHeight - lastBackdropSourceHeight) < 0.01
            ) {
                return;
            }
        }

        const sliderSharpness = cachedSliderSharpness;
        if (
            captureDomToCanvas(
                wrapper,
                compositeCanvas,
                compositeRange,
                requestedPixelRatio,
                9999,
                backdropSource,
                scheduleThumbRefresh,
                sliderSharpness > 0 ? sliderSharpness : undefined,
            )
        ) {
            hasLastBackdropMapping = hasBackdropMapping;
            lastBackdropRelX = nextRelX;
            lastBackdropRelY = nextRelY;
            lastBackdropWidth = nextWidth;
            lastBackdropHeight = nextHeight;
            lastBackdropSourceWidth = nextSourceWidth;
            lastBackdropSourceHeight = nextSourceHeight;
            lastCompositeVisualProgress = visualProgress;
            thumbGlass.refreshMotion(true);
        }
    };

    const syncExternalCapture = (): void => {
        if (sliderDestroyed || !needsCompositeScene() || thumbGlass.engine !== "webgl") {
            detachExternalCapture();
            if (compositeCanvas && thumbGlass.engine !== "webgl") {
                compositeCanvas.width = 0;
                compositeCanvas.height = 0;
            }
            return;
        }
        if (!compositeCanvas) thumbGlass.setSceneCanvas(ensureCompositeCanvas(), wrapper);
        if (requestedSceneCanvas) {
            if (observedSceneCanvas !== requestedSceneCanvas) {
                detachExternalCapture();
                observedSceneCanvas = requestedSceneCanvas;
                unsubscribeExternal = subscribeSceneCanvas(requestedSceneCanvas, () => paintCompositeScene());
            }
            if (observedSceneSource !== requestedSceneElement) {
                unobserveSceneSource?.();
                observedSceneSource = requestedSceneElement;
                unobserveSceneSource = observedSceneSource && observeSharedElementResize(
                    observedSceneSource,
                    () => scheduleThumbRefresh(false),
                );
            }
            paintCompositeScene();
            return;
        }
        if (!requestedSceneElement || requestedSceneElement === wrapper) {
            detachExternalCapture();
            paintCompositeScene();
            return;
        }
        if (externalCapture?.source !== requestedSceneElement) {
            detachExternalCapture();
            externalCapture = acquireSharedSceneCapture(requestedSceneElement, () => {
                const sliderSharpness = cachedSliderSharpness;
                return {
                    pixelRatio: requestedPixelRatio,
                    radius: 9999,
                    ...(sliderSharpness > 0 ? { sharpness: sliderSharpness } : {}),
                };
            });
            unsubscribeExternal = externalCapture.subscribe((canvas, source) => {
                externalCapturedCanvas = canvas;
                externalCapturedSource = source;
                paintCompositeScene();
            });
            if (externalCapturedCanvas) return;
        }
        paintCompositeScene();
    };

    const scheduleThumbRefresh = (force = true): void => {
        if (sliderDestroyed || isLite() || typeof requestAnimationFrame !== "function") return;
        forceThumbRefresh ||= force;
        if (thumbRefreshRaf !== null) return;
        thumbRefreshRaf = requestAnimationFrame(() => {
            thumbRefreshRaf = null;
            const force = forceThumbRefresh;
            forceThumbRefresh = false;
            if (sliderDestroyed) return;
            paintCompositeScene(!force);
            if (force) thumbGlass.refresh();
        });
    };

    const syncProgress = (animate = true): void => {
        syncDisabledState();
        const progress = computeRangeProgress(input);
        const needsProgressWrite = !hasWrittenProgress || progress !== targetProgress;
        targetProgress = progress;
        if (needsProgressWrite) {
            hasWrittenProgress = true;
            wrapper.style.setProperty("--lg-slider-progress", progress.toFixed(4));
        }

        if (progress > 0 && progress < 1) {
            lastBounceEdge = 0;
        }

        if (!animate || isMotionReduced() || typeof requestAnimationFrame !== "function") {
            snapMotion();
            if (animate) scheduleThumbRefresh();
            return;
        }

        if (Math.abs(targetProgress - visualProgress) > 0.0005 || Math.abs(visualVelocity) > 0.004) {
            ensureMotionLoop();
        } else if (motionRaf === null && visualProgress !== targetProgress) {
            visualProgress = targetProgress;
            visualVelocity = 0;
            motionSpringState[0] = visualProgress;
            motionSpringState[1] = 0;
            if (applyMotionVars() && (thumbGlass.engine === "webgl" || isLite())) {
                thumbGlass.refreshMotion();
            }
        }
    };

    let lastEmittedValue: number;
    let lastEventWasInput = false;
    let inputEventCount = 0;

    const onInput = (event: Event): void => {
        if (sliderDestroyed) return;
        inputEventCount++;
        syncProgress();
        const numericValue = readNumericInputValue(input);
        const isChangeEvent = event.type === "change";
        if (!isChangeEvent || !lastEventWasInput || numericValue !== lastEmittedValue) {
            lastEmittedValue = numericValue;
            onChangeCallback?.(numericValue, input);
        }
        lastEventWasInput = !isChangeEvent;
        if (motionRaf === null) scheduleThumbRefresh();
    };

    let cachedDragRect: DOMRect | null = null;
    let activeDragWindow: Window | null = null;

    const getHostWindow = (): Window | null =>
        input.ownerDocument?.defaultView ?? (typeof window !== "undefined" ? window : null);

    const attachDragWindowListeners = (): void => {
        if (activeDragWindow) return;
        const hostWindow = getHostWindow();
        if (!hostWindow) return;
        activeDragWindow = hostWindow;
        hostWindow.addEventListener("pointermove", onPointerMove, { passive: true });
        hostWindow.addEventListener("pointerup", onPointerUp);
        hostWindow.addEventListener("pointercancel", onPointerUp);
        hostWindow.addEventListener("blur", onPointerUp);
    };

    const detachDragWindowListeners = (): void => {
        const dragWindow = activeDragWindow;
        if (!dragWindow) return;
        activeDragWindow = null;
        dragWindow.removeEventListener("pointermove", onPointerMove);
        dragWindow.removeEventListener("pointerup", onPointerUp);
        dragWindow.removeEventListener("pointercancel", onPointerUp);
        dragWindow.removeEventListener("blur", onPointerUp);
    };

    const onPointerDown = (event: PointerEvent): void => {
        if (sliderDestroyed || !interactiveEnabled || input.matches(":disabled")) return;
        if ("pointerType" in event && event.pointerType === "mouse" && event.button !== 0) return;
        if (isPressed || activePointerId !== null) return;
        if ("pointerId" in event && typeof event.pointerId === "number") {
            activePointerId = event.pointerId;
        }
        isPressed = true;
        pressTarget = event.pointerType === "touch" || event.pointerType === "pen" ? 1 : 0.7;
        hasPointerDragged = false;
        lastBounceEdge = 0;
        cachedDragRect = null;
        attachDragWindowListeners();
        if (orientation === "vertical") {
            isHorizontalRtl = false;
        } else if (!rtlMeasured) {
            const hostWindow = getHostWindow();
            isHorizontalRtl = (hostWindow?.getComputedStyle?.(input)?.direction ?? "") === "rtl";
            rtlMeasured = true;
        }
        const coord =
            orientation === "vertical"
                ? ("clientY" in event && typeof event.clientY === "number" ? event.clientY : null)
                : ("clientX" in event && typeof event.clientX === "number" ? event.clientX : null);
        pointerDownX = coord;
        wrapper.classList.add("is-active");
        ensureMotionLoop();
        scheduleThumbRefresh();
    };

    const onPointerMove = (event: PointerEvent): void => {
        if (sliderDestroyed || !isPressed) return;
        if (activePointerId !== null && "pointerId" in event && event.pointerId !== activePointerId) {
            return;
        }
        const coord =
            orientation === "vertical"
                ? ("clientY" in event && typeof event.clientY === "number" ? event.clientY : null)
                : ("clientX" in event && typeof event.clientX === "number" ? event.clientX : null);
        if (coord === null) return;
        if (pointerDownX !== null && Math.abs(coord - pointerDownX) > DRAG_THRESHOLD_PX) {
            hasPointerDragged = true;
        }
        if (!hasPointerDragged || (targetProgress > 0 && targetProgress < 1)) {
            return;
        }
        const rect = cachedDragRect ?? (cachedDragRect = wrapper.getBoundingClientRect());
        if (orientation === "vertical") {
            if (rect.height <= 0) return;
            if (coord >= rect.bottom && targetProgress <= 0) {
                triggerEdgeBounce(-1);
            } else if (coord <= rect.top && targetProgress >= 1) {
                triggerEdgeBounce(1);
            }
            return;
        }
        if (rect.width <= 0) return;
        const beyondStart = isHorizontalRtl ? coord >= rect.right : coord <= rect.left;
        const beyondEnd = isHorizontalRtl ? coord <= rect.left : coord >= rect.right;
        if (beyondStart && targetProgress <= 0) {
            triggerEdgeBounce(-1);
        } else if (beyondEnd && targetProgress >= 1) {
            triggerEdgeBounce(1);
        }
    };

    const onPointerUp = (event?: Event): void => {
        if (sliderDestroyed) return;
        if (event && "pointerId" in event) {
            const pointerEvent = event as PointerEvent;
            if (
                typeof pointerEvent.pointerId === "number" &&
                activePointerId !== null &&
                pointerEvent.pointerId !== activePointerId
            ) {
                return;
            }
        }
        activePointerId = null;
        cachedDragRect = null;
        detachDragWindowListeners();
        if (!isPressed && !wrapper.classList.contains("is-active")) return;
        const wasPressed = isPressed;
        isPressed = false;
        hasPointerDragged = false;
        pointerDownX = null;
        wrapper.classList.remove("is-active");
        if (interactiveEnabled && wasPressed && !isMotionReduced()) {
            if (event?.type === "pointerup" && pressAmount < pressTarget * 0.4) {
                pressVelocity = Math.max(pressVelocity, pressTarget * 9);
            }
            ensureMotionLoop();
        }
        scheduleThumbRefresh();
    };

    const onLayoutChange = (): void => {
        cachedDragRect = null;
        rtlMeasured = false;
        scheduleThumbRefresh();
    };
    const onReducedMotionChange = (): void => {
        if (isMotionReduced()) syncProgress();
    };
    const onScroll = (): void => {
        cachedDragRect = null;
        if (thumbGlass.engine === "webgl" && requestedSceneElement && requestedSceneElement !== wrapper) {
            scheduleThumbRefresh(false);
        }
    };
    const syncInputAttributes = (): void => {
        rtlMeasured = false;
        if (input.dir) wrapper.dir = input.dir;
        else wrapper.removeAttribute("dir");
        syncProgress();
    };
    const onFormReset = (event: Event): void => {
        if (event.target !== input.form) return;
        const beforeReset = inputEventCount;
        queueMicrotask(() => {
            if (sliderDestroyed || event.defaultPrevented) return;
            // An input dispatched after reset can already be awaiting its change.
            if (inputEventCount === beforeReset) lastEventWasInput = false;
            syncProgress();
        });
    };
    let unobserveWrapperResize: (() => void) | undefined;
    let inputObserver: MutationObserver | null = null;
    let resetTarget: EventTarget | undefined;
    let unsubSharedScroll: (() => void) | undefined;

    const observeInputAttributes = (): void => {
        if (!inputObserver) return;
        inputObserver.disconnect();
        inputObserver.observe(input, { attributes: true, attributeFilter: ["min", "max", "step", "value", "disabled", "dir"] });
        // Fieldset disabling exempts descendants of its first legend.
        for (let parent = wrapper.parentElement; parent; parent = parent.parentElement) {
            if (parent.localName === "fieldset") {
                inputObserver.observe(parent, { attributeFilter: ["disabled"], childList: true });
            }
        }
    };

    try {
        if (parent) {
            parent.insertBefore(wrapper, input);
        }
        input.classList.add("lg-slider-native");
        wrapper.appendChild(input);

        syncOrientationAttr();
        thumbGlass = createLiquidGlassController(thumb, thumbOptions);
        syncCaptureOnEngineChange = syncExternalCapture;
        targetProgress = computeRangeProgress(input);
        motionSpringState[0] = targetProgress;
        visualProgress = targetProgress;
        lastEmittedValue = readNumericInputValue(input);

        unobserveWrapperResize = observeSharedElementResize(wrapper, onLayoutChange);
        inputObserver = typeof MutationObserver === "function" ? new MutationObserver(() => {
            if (!sliderDestroyed) {
                syncInputAttributes();
                scheduleThumbRefresh();
            }
        }) : null;
        observeInputAttributes();

        const rootNode = input.getRootNode();
        const isShadowRoot = Boolean(
            rootNode &&
                typeof rootNode === "object" &&
                (rootNode as Node).nodeType === 11 &&
                "host" in rootNode,
        );
        resetTarget = isShadowRoot ? rootNode : input.ownerDocument;
        applyMotionVars();
        syncInputAttributes();
        syncExternalCapture();
        input.addEventListener("input", onInput);
        input.addEventListener("change", onInput);
        input.addEventListener("pointerdown", onPointerDown);
        input.addEventListener("lostpointercapture", onPointerUp);
        reducedMotionQuery?.addEventListener?.("change", onReducedMotionChange);
        resetTarget.addEventListener("reset", onFormReset, true);
        unsubSharedScroll = subscribeSharedWindowScroll(onScroll);
    } catch (error) {
        try {
            destroy();
        } catch (cleanupError) {
            console.error("[LiquidGlass] Slider rollback failed", cleanupError);
        }
        throw error;
    }

    return {
        get element() {
            return input;
        },
        get engine() {
            return thumbGlass.engine;
        },
        get value() {
            return readNumericInputValue(input);
        },
        setValue(value: number, animate = true) {
            if (sliderDestroyed || !Number.isFinite(value)) return;
            const previousValue = readNumericInputValue(input);
            input.value = String(value);
            const animateProgress = animate && !isMotionReduced();
            syncProgress(animateProgress);
            if (!animateProgress && !isLite()) {
                paintCompositeScene();
                thumbGlass.refresh();
            }
            const nextValue = readNumericInputValue(input);
            lastEmittedValue = nextValue;
            lastEventWasInput = false;
            if (nextValue !== previousValue) {
                onChangeCallback?.(nextValue, input);
            }
        },
        update(nextOptions: Partial<LiquidGlassSliderOptions>) {
            if (sliderDestroyed || Object.keys(nextOptions).length === 0) return;
            const hadComposite = compositeCanvas !== null && needsCompositeScene();
            let orientationChanged = false;
            if ("onChange" in nextOptions) {
                onChangeCallback = nextOptions.onChange;
            }
            if ("onEngineChange" in nextOptions) {
                onEngineChangeCallback = nextOptions.onEngineChange;
            }
            if ("orientation" in nextOptions) {
                const nextOrientation: GlassOrientation =
                    nextOptions.orientation === "vertical" ? "vertical" : "horizontal";
                if (nextOrientation !== orientation) {
                    orientationChanged = true;
                    rtlMeasured = false;
                    onPointerUp();
                    orientation = nextOrientation;
                    syncOrientationAttr();
                    applyMotionVars();
                }
            }
            const prevRequestedScene = requestedSceneElement;
            const prevRequestedCanvas = requestedSceneCanvas;
            const prevPixelRatio = requestedPixelRatio;
            if ("sceneElement" in nextOptions) {
                requestedSceneElement = nextOptions.sceneElement ?? null;
                if (requestedSceneElement !== prevRequestedScene && !("sceneCanvas" in nextOptions)) {
                    requestedSceneCanvas = null;
                }
            }
            if ("sceneCanvas" in nextOptions) {
                requestedSceneCanvas = nextOptions.sceneCanvas ?? null;
            }
            if ("pixelRatio" in nextOptions) {
                requestedPixelRatio = nextOptions.pixelRatio;
            }
            if ("interactive" in nextOptions) {
                interactiveEnabled = nextOptions.interactive !== false;
                if (!interactiveEnabled) {
                    onPointerUp();
                    pressAmount = 0;
                    pressVelocity = 0;
                    bouncePos = 0;
                    bounceVel = 0;
                    lastBounceEdge = 0;
                    if (applyMotionVars() && (thumbGlass.engine === "webgl" || isLite())) {
                        thumbGlass.refreshMotion();
                    }
                }
            }

            const prevEffectiveSharpness = cachedSliderSharpness;
            const thumbPatch = stripSliderOwnOptions(nextOptions);
            glassOptions = { ...glassOptions, ...thumbPatch };
            const useComposite = needsCompositeScene();
            const defaults = resolveThumbDefaults();
            const nextEffectiveSharpness = resolveSliderSharpness();
            cachedSliderSharpness = nextEffectiveSharpness;
            if ("preset" in thumbPatch || "blur" in thumbPatch) thumbPatch.blur = defaults.blur;
            if ("preset" in thumbPatch || "bezel" in thumbPatch) thumbPatch.bezel = defaults.bezel;
            if ("preset" in thumbPatch || "thickness" in thumbPatch) thumbPatch.thickness = defaults.thickness;
            if ("pill" in thumbPatch) thumbPatch.pill = defaults.pill;
            delete thumbPatch.interactive;
            // Lite and CSS thumbs consume the source directly, without a composite canvas.
            const directSceneUpdate = !useComposite && ("sceneCanvas" in nextOptions || "sceneElement" in nextOptions);
            if (useComposite !== hadComposite || "engine" in thumbPatch || directSceneUpdate) {
                thumbPatch.sceneElement = useComposite ? wrapper : (requestedSceneElement ?? wrapper);
                thumbPatch.sceneCanvas = useComposite ? ensureCompositeCanvas() : requestedSceneCanvas;
            }
            if (Object.keys(thumbPatch).length > 0) thumbGlass.update(thumbPatch);
            syncProgress();
            const sceneCanvasChanged =
                requestedSceneCanvas !== prevRequestedCanvas ||
                ("sceneCanvas" in nextOptions && requestedSceneCanvas !== null);
            const sharpnessChanged = nextEffectiveSharpness !== prevEffectiveSharpness;
            if (
                sceneCanvasChanged ||
                requestedSceneElement !== prevRequestedScene ||
                requestedPixelRatio !== prevPixelRatio ||
                sharpnessChanged ||
                orientationChanged
            ) {
                syncExternalCapture();
                if ((requestedPixelRatio !== prevPixelRatio || sharpnessChanged) && externalCapture) {
                    externalCapture.scheduleCapture();
                }
            }
        },
        refresh() {
            if (sliderDestroyed) return;
            observeInputAttributes();
            syncInputAttributes();
            if (thumbGlass.engine === "webgl" && needsCompositeScene()) {
                externalCapture?.scheduleCapture();
                paintCompositeScene();
            }
            thumbGlass.refresh();
        },
        setLightTilt(horizontal: number, vertical: number) {
            if (sliderDestroyed) return;
            thumbGlass.setLightTilt?.(horizontal, vertical);
        },
        setSceneCanvas(canvas: HTMLCanvasElement | null, sceneElement?: HTMLElement | null) {
            if (sliderDestroyed) return;
            requestedSceneCanvas = canvas;
            if (sceneElement !== undefined) {
                requestedSceneElement = sceneElement ?? null;
            }
            const useComposite = needsCompositeScene();
            thumbGlass.setSceneCanvas(
                useComposite ? ensureCompositeCanvas() : requestedSceneCanvas,
                useComposite ? wrapper : (requestedSceneElement ?? wrapper),
            );
            syncExternalCapture();
        },
        destroy,
    };

    function destroy(): void {
        if (sliderDestroyed) return;
        sliderDestroyed = true;
        if (thumbRefreshRaf !== null && typeof cancelAnimationFrame === "function") {
            cancelAnimationFrame(thumbRefreshRaf);
            thumbRefreshRaf = null;
        }
        stopMotionLoop();
        detachExternalCapture();
        unobserveWrapperResize?.();
        inputObserver?.disconnect();
        input.removeEventListener("input", onInput);
        input.removeEventListener("change", onInput);
        input.removeEventListener("pointerdown", onPointerDown);
        input.removeEventListener("lostpointercapture", onPointerUp);
        reducedMotionQuery?.removeEventListener?.("change", onReducedMotionChange);
        resetTarget?.removeEventListener("reset", onFormReset, true);
        activePointerId = null;
        detachDragWindowListeners();
        unsubSharedScroll?.();

        try {
            thumbGlass?.destroy();
        } finally {
            // Restore the input even if releasing WebGL triggers a throwing peer.
            compositeRange?.collapse(true);
            if (compositeCanvas) {
                compositeCanvas.width = 0;
                compositeCanvas.height = 0;
                compositeCanvas = null;
            }
            thumb.style.removeProperty("--lg-press-glow");
            wrapper.classList.remove("is-active", "is-disabled");
            wrapper.removeAttribute("data-lg-slider-orientation");
            restoreAriaOrientation();
            if (!hadNativeClass) input.classList.remove("lg-slider-native");

            if (wrapper.parentNode) {
                // Frameworks can replace the input or insert a sibling before
                // teardown. Only the generated track and thumb belong to us.
                for (const child of Array.from(wrapper.childNodes)) {
                    if (child !== track && child !== thumb && child.parentNode === wrapper) {
                        wrapper.before(child);
                    }
                }
                wrapper.remove();
            } else if (input.parentElement === wrapper) {
                wrapper.removeChild(input);
            }
        }
    }
}
