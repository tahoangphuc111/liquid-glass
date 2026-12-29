import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createLiquidGlassController } from "../src/core/controller.js";
import { acquireSharedSceneCapture } from "../src/core/sceneCapture.js";
import * as spring from "../src/core/spring.js";
import type { LiquidGlassOptions } from "../src/core/types.js";
import { GlassWebglRenderer, type GlassFrameParams } from "../src/core/webglRenderer.js";

const controllers: ReturnType<typeof createLiquidGlassController>[] = [];
let intersection: IntersectionObserverCallback;
let resize: ResizeObserverCallback;

beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("IntersectionObserver", class {
        constructor(callback: IntersectionObserverCallback) { intersection = callback; }
        observe() {}
        unobserve() {}
        disconnect() {}
    });
    vi.stubGlobal("ResizeObserver", class {
        constructor(callback: ResizeObserverCallback) { resize = callback; }
        observe() {}
        unobserve() {}
        disconnect() {}
    });
});

afterEach(() => {
    for (const glass of controllers.splice(0).reverse()) glass.destroy();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    document.body.replaceChildren();
});

function intersect(target: Element, isIntersecting: boolean) {
    intersection([{ target, isIntersecting } as IntersectionObserverEntry], {} as IntersectionObserver);
}

function resized(target: Element) {
    resize([{ target } as ResizeObserverEntry], {} as ResizeObserver);
}

function frame() {
    vi.advanceTimersByTime(16);
}

function box(left: number, width: number, parent: Node = document.body) {
    const element = parent.appendChild(document.createElement("div"));
    const rect = new DOMRect(left, 0, width, 40);
    const read = vi.spyOn(element, "getBoundingClientRect").mockImplementation(() => DOMRect.fromRect(rect));
    return { element, rect, read };
}

function mount(element: HTMLElement, options: LiquidGlassOptions = {}) {
    const uploads: (HTMLCanvasElement | null)[] = [];
    const frames: GlassFrameParams[] = [];
    vi.spyOn(GlassWebglRenderer, "create").mockImplementation(() => ({
        get hasSceneTexture() { return !!uploads.at(-1); },
        setSceneCanvas(canvas: HTMLCanvasElement | null) { uploads.push(canvas); },
        // The controller and coalescence index both reuse frame data.
        render(params: GlassFrameParams) { frames.push(structuredClone(params)); },
        dispose() {},
    }) as unknown as GlassWebglRenderer);
    const glass = createLiquidGlassController(element, { engine: "webgl", injectStyles: false, ...options });
    controllers.push(glass);
    expect(glass.engine).toBe("webgl");
    return { glass, frames, uploads };
}

it("updates a stationary neighbor in the same frame when a panel expands and collapses", () => {
    const panel = box(0, 40);
    const button = box(140, 40);
    const a = mount(panel.element);
    const b = mount(button.element);
    frame();
    expect(b.frames.at(-1)?.coalescePeers).toHaveLength(0);

    panel.rect.width = 132;
    resized(panel.element);
    resized(panel.element);
    frame();
    expect(a.frames.at(-1)?.coalescePeers).toHaveLength(1);
    expect(b.frames.at(-1)?.coalescePeers?.[0]?.halfWidth).toBe(66);
    expect(button.element.hasAttribute("data-lg-coalescing")).toBe(true);
    resized(panel.element);
    frame();
    expect([a.frames.length, b.frames.length]).toEqual([2, 2]);

    panel.rect.width = 40;
    resized(panel.element);
    frame();
    expect(b.frames.at(-1)?.coalescePeers).toHaveLength(0);
    expect(button.element.hasAttribute("data-lg-coalescing")).toBe(false);
});

it("keeps a clipped panel out of the cluster through an option update, then rejoins once", () => {
    const panel = box(0, 40);
    const button = box(46, 40);
    const a = mount(panel.element);
    const b = mount(button.element);
    frame();
    expect(b.frames.at(-1)?.coalescePeers).toHaveLength(1);
    intersect(panel.element, false);
    frame();
    expect(b.frames.at(-1)?.coalescePeers).toHaveLength(0);

    panel.read.mockClear();
    a.glass.update({ radius: 12 });
    frame();
    expect(b.frames.at(-1)?.coalescePeers).toHaveLength(0);
    expect(panel.read).not.toHaveBeenCalled();
    intersect(panel.element, true);
    frame();
    expect(b.frames.at(-1)?.coalescePeers).toHaveLength(1);
    expect([a.frames.length, b.frames.length]).toEqual([2, 3]);
});

it("restores the crop when intersection returns before tab visibility without an intervening refresh", () => {
    const source = box(0, 400);
    const surface = box(20, 40);
    const { frames, uploads } = mount(surface.element, {
        sceneElement: source.element, sceneCanvas: document.createElement("canvas"),
    });
    frame();
    expect(frames.at(-1)?.sceneRect?.relX).toBe(0.05);
    intersect(surface.element, false);
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    document.dispatchEvent(new Event("visibilitychange"));
    surface.rect.x = 100;
    intersect(surface.element, true);
    frame();
    expect(frames).toHaveLength(1);
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event("visibilitychange"));
    frame();
    expect(frames.at(-1)?.sceneRect?.relX).toBe(0.25);
    expect(uploads).toHaveLength(1);
});

it("tracks a surface in a closed shadow root when an outer container scrolls", () => {
    const source = box(0, 400);
    const scroller = document.body.appendChild(document.createElement("section"));
    const host = scroller.appendChild(document.createElement("div"));
    const surface = box(100, 40, host.attachShadow({ mode: "closed" }));
    const { frames, uploads } = mount(surface.element, {
        sceneElement: source.element, sceneCanvas: document.createElement("canvas"),
    });
    frame();
    surface.rect.x = 60;
    scroller.dispatchEvent(new Event("scroll"));
    frame();
    expect(frames.at(-1)?.sceneRect?.relX).toBe(0.15);
    expect(uploads).toHaveLength(1);
});

it("keeps the new DOM scene when an old capture repaints during context loss", () => {
    const first = box(0, 200);
    const second = box(0, 400);
    const surface = box(100, 40);
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
        setTransform() {}, fillRect() {}, save() {}, restore() {}, drawImage() {},
    } as unknown as CanvasRenderingContext2D);
    const { glass, frames } = mount(surface.element, { sceneElement: first.element });
    frame();
    frame();
    expect(frames.at(-1)?.sceneRect?.relX).toBe(0.5);
    const canvas = surface.element.querySelector("canvas")!;
    canvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
    glass.update({ sceneElement: second.element });
    first.rect.width = 250;
    const capture = acquireSharedSceneCapture(first.element);
    try {
        capture.scheduleCapture();
        frame();
        frame();
    } finally {
        capture.destroy();
    }
    canvas.dispatchEvent(new Event("webglcontextrestored"));
    frame();
    frame();
    expect(frames.at(-1)?.sceneRect?.relX).toBe(0.25);
});

it("does not let an earlier spring callback consume the scroll correction during a drag", () => {
    let move!: Parameters<typeof spring.createInteractiveSpring>[0];
    vi.spyOn(spring, "createInteractiveSpring").mockImplementation(onFrame => {
        move = onFrame;
        return {
            press() {}, release() {}, setTilt() {}, setDrag() {}, impulseDrag() {}, setReducedMotion() {}, destroy() {},
        };
    });
    const source = box(0, 400);
    const surface = box(100, 40);
    const { frames, uploads } = mount(surface.element, {
        sceneElement: source.element, sceneCanvas: document.createElement("canvas"), interactive: true, pill: true, draggable: true,
    });
    frame();
    surface.element.dispatchEvent(new MouseEvent("pointerdown"));
    requestAnimationFrame(() => {
        surface.rect.x += 8;
        move({ scaleX: 1, scaleY: 1, glow: 0, tiltHorizontal: 0, tiltVertical: 0,
            dragX: 8, dragY: 0, velocityX: 1, velocityY: 0, stretchMatrix: [1, 0, 0, 1] });
    });
    source.rect.x = -40;
    window.dispatchEvent(new Event("scroll"));
    frame();
    expect(frames.at(-1)?.sceneRect?.relX).toBe(0.37);
    expect(frames).toHaveLength(2);
    expect(uploads).toHaveLength(1);
});
