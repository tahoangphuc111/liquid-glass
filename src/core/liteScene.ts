import { observeElementVisibility, observeSharedElementResize, subscribeSharedWindowScroll } from "./observer.js";
import { acquireSharedSceneCapture, drawBackgroundImageLayers, drawMediaElementFitted, subscribeSceneCanvas } from "./sceneCapture.js";
import { resizeCanvas } from "./renderBudget.js";
import { inSpringTick } from "./spring.js";

type Prepare = () => (() => void) | undefined;
let pending = new Set<Prepare>();
let preparing = new Set<Prepare>();
const draws: Array<() => void> = [];
const bounds = new Map<Element, DOMRect>();
const styles = new Map<Element, CSSStyleDeclaration>();
let frame: number | null = null;
let afterSpring = false;

function flush() {
    frame = null;
    afterSpring = false;
    // A resize during measurement belongs to the next frame.
    const batch = pending;
    pending = preparing;
    preparing = batch;
    try {
        for (const prepare of batch) {
            try {
                const draw = prepare();
                if (draw) draws.push(draw);
            } catch (error) {
                console.error("[LiquidGlass] Lite scene measurement failed", error);
            }
        }
        for (const draw of draws) {
            try {
                draw();
            } catch (error) {
                console.error("[LiquidGlass] Lite scene drawing failed", error);
            }
        }
    } finally {
        batch.clear();
        draws.length = 0;
        bounds.clear();
        styles.clear();
    }
}

function cancel(prepare: Prepare) {
    preparing.delete(prepare);
    pending.delete(prepare);
    if (frame !== null && !pending.size) {
        cancelAnimationFrame(frame);
        frame = null;
    }
}

function measure(target: Element) {
    let rect = bounds.get(target);
    if (!rect) {
        rect = target.getBoundingClientRect();
        bounds.set(target, rect);
    }
    return rect;
}

function sceneStyle(element: Element) {
    let style = styles.get(element);
    if (!style) {
        style = getComputedStyle(element);
        styles.set(element, style);
    }
    return style;
}

export function findLiteBackground(element: HTMLElement): HTMLElement | null {
    let parent = element.parentElement;
    for (let i = 0; parent && i < 4; i++, parent = parent.parentElement) {
        if (parent.classList.contains("lg-surface")) break;
        const style = getComputedStyle(parent);
        if (/gradient\(|url\(/.test(style.backgroundImage)) return parent;
        if (style.backgroundColor && style.backgroundColor !== "transparent" && style.backgroundColor !== "rgba(0, 0, 0, 0)") break;
    }
    return null;
}

// Adopted nodes keep the prototypes of their original window.
function isMedia<K extends "img" | "canvas">(source: HTMLElement | null, name: K): source is HTMLElementTagNameMap[K] {
    return source?.localName === name && source.namespaceURI === "http://www.w3.org/1999/xhtml";
}

export function createLiteScene(
    element: HTMLElement, canvas: HTMLCanvasElement | null, source: HTMLElement | null, background: HTMLElement | null,
) {
    const doc = element.ownerDocument;
    const view = doc.defaultView ?? window;
    const layer = doc.createElement("canvas");
    const context = layer.getContext("2d");
    if (!context) return;
    layer.className = "lg-lite-scene";
    layer.setAttribute("aria-hidden", "true");
    element.prepend(layer);
    element.toggleAttribute("data-lg-scene", true);
    const target = source ?? canvas ?? background;
    const image = !canvas && isMedia(source, "img") ? source : null;
    let bitmap = canvas ?? (isMedia(source, "canvas") ? source : null);
    let visible = true, disposed = false, dirty = true, contextLost = false;
    let x = 0, y = 0, width = 0, height = 0;
    let cropWidth = 0, cropHeight = 0;
    let sourceWidth = 0, sourceHeight = 0, imageWidth = 0, imageHeight = 0;

    function prepare() {
        if ((!image && !bitmap && !background) || !element.isConnected || doc.hidden || !visible) return;
        const rect = measure(element);
        if (!rect.width || !rect.height) return;
        const scene = target?.isConnected ? measure(target) : null;
        const sceneWidth = scene?.width || view.innerWidth;
        const sceneHeight = scene?.height || view.innerHeight;
        const left = rect.left - (scene?.left ?? 0);
        const top = rect.top - (scene?.top ?? 0);
        const nextWidth = image?.naturalWidth ?? bitmap?.width ?? sceneWidth;
        const nextHeight = image?.naturalHeight ?? bitmap?.height ?? sceneHeight;
        if (!dirty && left === x && top === y && width === rect.width && height === rect.height &&
            sceneWidth === sourceWidth && sceneHeight === sourceHeight &&
            nextWidth === imageWidth && nextHeight === imageHeight) return;
        imageWidth = nextWidth;
        imageHeight = nextHeight;
        if (!imageWidth || !imageHeight || !sceneWidth || !sceneHeight) {
            dirty = true;
            return cropWidth ? clearCrop : undefined;
        }
        x = left;
        y = top;
        if (width !== rect.width || height !== rect.height) {
            width = rect.width;
            height = rect.height;
            const ratio = Math.min(1, Math.sqrt(32768 / (width * height)), 1024 / Math.max(width, height));
            cropWidth = Math.max(1, Math.floor(width * ratio));
            cropHeight = Math.max(1, Math.floor(height * ratio));
        }
        sourceWidth = sceneWidth;
        sourceHeight = sceneHeight;
        return draw;
    }

    function clearCrop() {
        if (!disposed && visible && !contextLost) context?.clearRect(0, 0, cropWidth, cropHeight);
    }

    function draw() {
        if (!context || disposed || !visible || contextLost) return;
        // A failed draw must remain dirty even if its geometry is unchanged.
        dirty = true;
        if (layer.width !== cropWidth || layer.height !== cropHeight) {
            resizeCanvas(layer, cropWidth, cropHeight);
        } else {
            context.clearRect(0, 0, cropWidth, cropHeight);
        }
        if (background || image) {
            const sx = cropWidth / width, sy = cropHeight / height;
            context.save();
            try {
                context.setTransform(sx, 0, 0, sy, -x * sx, -y * sy);
                if (background) {
                    const style = sceneStyle(background);
                    context.fillStyle = style.backgroundColor;
                    context.fillRect(0, 0, sourceWidth, sourceHeight);
                    drawBackgroundImageLayers(context, style.backgroundImage, 0, 0, sourceWidth, sourceHeight, 0, style, invalidate);
                } else if (image) {
                    context.translate(sourceWidth / 2, sourceHeight / 2);
                    drawMediaElementFitted(context, image, imageWidth, imageHeight, sceneStyle(image), sourceWidth, sourceHeight);
                }
            } finally {
                context.restore();
            }
        } else if (bitmap) {
            context.drawImage(bitmap, x * imageWidth / sourceWidth, y * imageHeight / sourceHeight,
                width * imageWidth / sourceWidth, height * imageHeight / sourceHeight, 0, 0, cropWidth, cropHeight);
        }
        dirty = false;
    }

    function schedule() {
        if (disposed || contextLost || (!image && !bitmap && !background) || !visible || doc.hidden) return;
        pending.add(prepare);
        if (afterSpring) return;
        if (inSpringTick) {
            if (frame !== null) cancelAnimationFrame(frame);
            frame = null;
            afterSpring = true;
            queueMicrotask(flush);
        } else {
            frame ??= requestAnimationFrame(flush);
        }
    }

    function invalidate() {
        dirty = true;
        schedule();
    }

    // The capture scheduler watches the source document, which can differ
    // from the crop's document. Pause only this lease while it cannot draw.
    function syncActivity() {
        const active = visible && !doc.hidden && !contextLost;
        capture?.setActive?.(active);
        if (active) invalidate();
        else cancel(prepare);
    }

    function onContextLost() {
        contextLost = true;
        syncActivity();
    }

    function onContextRestored() {
        contextLost = false;
        syncActivity();
    }

    let capture: ReturnType<typeof acquireSharedSceneCapture> | undefined;
    let unsubscribe: (() => void) | null | undefined;
    let stopVisibility: (() => void) | undefined;
    let stopScroll: (() => void) | undefined;
    let stopSize: (() => void) | undefined;
    let stopSceneSize: (() => void) | undefined;

    function destroy() {
        if (disposed) return;
        disposed = true;
        cancel(prepare);
        unsubscribe?.();
        capture?.destroy();
        stopVisibility?.();
        stopScroll?.();
        stopSize?.();
        stopSceneSize?.();
        target?.removeEventListener("load", invalidate);
        image?.removeEventListener("error", invalidate);
        doc.removeEventListener("visibilitychange", syncActivity);
        layer.removeEventListener("contextlost", onContextLost);
        layer.removeEventListener("contextrestored", onContextRestored);
        layer.remove();
        resizeCanvas(layer, 0, 0);
        element.removeAttribute("data-lg-scene");
    }

    try {
        layer.addEventListener("contextlost", onContextLost);
        layer.addEventListener("contextrestored", onContextRestored);
        if (!image && !bitmap && source) {
            capture = acquireSharedSceneCapture(source, () => ({ pixelRatio: 0.75 }));
            if (doc.hidden) capture.setActive?.(false);
        }
        unsubscribe = capture?.subscribe(next => {
            bitmap = next;
            invalidate();
        }) ?? (bitmap ? subscribeSceneCanvas(bitmap, invalidate) : null);
        stopVisibility = observeElementVisibility(element, next => {
            if (visible === next) return;
            visible = next;
            syncActivity();
        });
        stopScroll = subscribeSharedWindowScroll(schedule, view);
        stopSize = observeSharedElementResize(element, schedule);
        if (target && target !== element) stopSceneSize = observeSharedElementResize(target, invalidate);
        target?.addEventListener("load", invalidate);
        image?.addEventListener("error", invalidate);
        doc.addEventListener("visibilitychange", syncActivity);
        schedule();
    } catch (error) {
        destroy();
        throw error;
    }
    return {
        ownerDocument: doc, source, canvas, background, schedule, invalidate, destroy,
        refresh() {
            if (disposed) return;
            capture?.scheduleCapture();
            invalidate();
        },
    };
}
