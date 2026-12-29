import { afterEach, expect, it, vi } from "vitest";
import { DEFAULT_GLASS_CONFIG as config } from "../src/core/config.js";
import { liteStats, releaseLiteSurface, updateLiteSurface } from "../src/core/lite.js";
import { createLiteScene } from "../src/core/liteScene.js";
import { observeSharedElementResize, resetObserverForTesting } from "../src/core/observer.js";
import { acquireSharedSceneCapture, getSharedSceneCaptureStats } from "../src/core/sceneCapture.js";

afterEach(() => {
    resetObserverForTesting();
    document.body.replaceChildren();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

function card() {
    const el = document.body.appendChild(document.createElement("div"));
    Object.defineProperties(el, { offsetWidth: { value: 120 }, offsetHeight: { value: 40 } });
    vi.spyOn(el, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 120, 40));
    return el;
}

it("unsubscribes a surface released by a custom element during synchronous size replay", () => {
    let report!: ResizeObserverCallback;
    const disconnect = vi.fn();
    vi.stubGlobal("ResizeObserver", class {
        constructor(callback: ResizeObserverCallback) { report = callback; }
        observe() {}
        unobserve() {}
        disconnect = disconnect;
    });
    customElements.define("releasing-card", class extends HTMLElement {
        static observedAttributes = ["data-lg-refracting"];
        attributeChangedCallback() {
            if (this.hasAttribute("data-lg-refracting")) releaseLiteSurface(this);
        }
    });
    const el = document.body.appendChild(document.createElement("releasing-card"));
    const stopPeer = observeSharedElementResize(el, () => {});
    report([{ target: el, borderBoxSize: [{ inlineSize: 120, blockSize: 40 }] } as unknown as ResizeObserverEntry],
        {} as ResizeObserver);
    try {
        updateLiteSurface(el, config);
        expect(liteStats().active).toBe(0);
        stopPeer();
        expect(disconnect).toHaveBeenCalledOnce();
    } finally {
        stopPeer();
        releaseLiteSurface(el);
    }
});

it("keeps a peer's filter when a style write releases the surface being repainted", async () => {
    vi.stubGlobal("ResizeObserver", undefined);
    const a = card(), b = card();
    const baseline = liteStats();
    try {
        updateLiteSurface(a, config);
        updateLiteSurface(b, config);
        const shared = document.querySelector("filter")!;
        const write = a.style.setProperty.bind(a.style);
        vi.spyOn(a.style, "setProperty").mockImplementationOnce((name, value) => {
            write(name, value);
            releaseLiteSurface(a);
        });
        updateLiteSurface(a, { ...config, radius: 7 });
        await Promise.resolve();
        expect(shared.isConnected).toBe(true);
        expect(a.hasAttribute("data-lg-refracting")).toBe(false);
        expect(b.style.getPropertyValue("--_lg-filter")).toContain(shared.id);
    } finally {
        releaseLiteSurface(a);
        releaseLiteSurface(b);
    }
    expect(liteStats()).toEqual(baseline);
});

it("does not leave pooled resources behind when a paint option throws", () => {
    vi.stubGlobal("ResizeObserver", undefined);
    const el = card();
    const baseline = liteStats();
    expect(() => updateLiteSurface(el, {
        ...config, get blur(): number { throw new Error("blur"); },
    })).toThrow("blur");
    expect(liteStats()).toEqual(baseline);
    expect(el.hasAttribute("data-lg-refracting")).toBe(false);
});

function cropContext() {
    vi.useFakeTimers();
    const context = {
        drawImage: vi.fn(), clearRect: vi.fn(), fillRect() {}, save() {}, restore() {}, setTransform() {}, translate() {},
    };
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as unknown as CanvasRenderingContext2D);
    return context;
}

it.each(["img", "canvas"] as const)("crops an adopted %s directly without acquiring a DOM capture", kind => {
    const context = cropContext();
    const frame = document.body.appendChild(document.createElement("iframe"));
    const media = document.body.appendChild(frame.contentDocument!.createElement(kind));
    Object.defineProperties(media, { naturalWidth: { value: 300 }, naturalHeight: { value: 150 } });
    const scene = createLiteScene(card(), null, media, null)!;
    try {
        expect(getSharedSceneCaptureStats(media)).toBeNull();
        vi.advanceTimersByTime(32);
        expect(context.drawImage.mock.calls[0]?.[0]).toBe(media);
    } finally {
        scene.destroy();
    }
});

it("keeps following an adopted borrowed canvas until the crop is destroyed", () => {
    const context = cropContext();
    const source = card();
    const owner = acquireSharedSceneCapture(source);
    try {
        vi.advanceTimersByTime(32);
        const frame = document.body.appendChild(document.createElement("iframe"));
        const canvas = frame.contentDocument!.adoptNode(owner.canvas!);
        const scene = createLiteScene(card(), canvas, null, null)!;
        try {
            vi.advanceTimersByTime(32);
            expect(context.drawImage).toHaveBeenCalledOnce();
            owner.scheduleCapture();
            vi.advanceTimersByTime(48);
            expect(context.drawImage).toHaveBeenCalledTimes(2);
        } finally {
            scene.destroy();
        }
        owner.scheduleCapture();
        vi.advanceTimersByTime(48);
        expect(context.drawImage).toHaveBeenCalledTimes(2);
    } finally {
        owner.destroy();
    }
    expect(getSharedSceneCaptureStats(source)).toBeNull();
});

it("clears a failed replacement image at fixed layout size and repaints on recovery", () => {
    const context = cropContext();
    const image = document.body.appendChild(document.createElement("img"));
    let size = 200;
    Object.defineProperties(image, { naturalWidth: { get: () => size }, naturalHeight: { get: () => size } });
    const scene = createLiteScene(card(), null, image, null)!;
    try {
        vi.advanceTimersByTime(32);
        expect(context.drawImage).toHaveBeenCalledOnce();
        size = 0;
        image.dispatchEvent(new Event("error"));
        vi.advanceTimersByTime(32);
        expect(context.clearRect).toHaveBeenCalledWith(0, 0, 120, 40);
        size = 200;
        image.dispatchEvent(new Event("load"));
        vi.advanceTimersByTime(32);
        expect(context.drawImage).toHaveBeenCalledTimes(2);
    } finally {
        scene.destroy();
    }
});

it("pauses a cross-document capture until the crop is visible and its context is usable", () => {
    const context = cropContext();
    const frame = document.body.appendChild(document.createElement("iframe"));
    const doc = frame.contentDocument!;
    const hidden = vi.spyOn(doc, "hidden", "get").mockReturnValue(true);
    vi.spyOn(Object.getPrototypeOf(doc.createElement("canvas")), "getContext").mockReturnValue(context);
    const host = doc.body.appendChild(card());
    const source = card();
    const scene = createLiteScene(host, null, source, null)!;
    const layer = host.querySelector("canvas")!;
    const publications: number[] = [];
    const sample = () => {
        scene.refresh();
        vi.advanceTimersByTime(48);
        publications.push(getSharedSceneCaptureStats(source)!.frames);
    };
    try {
        sample();
        hidden.mockReturnValue(false);
        doc.dispatchEvent(new Event("visibilitychange"));
        sample();
        layer.dispatchEvent(new Event("contextlost"));
        sample();
        hidden.mockReturnValue(true);
        doc.dispatchEvent(new Event("visibilitychange"));
        layer.dispatchEvent(new Event("contextrestored"));
        sample();
        hidden.mockReturnValue(false);
        doc.dispatchEvent(new Event("visibilitychange"));
        sample();
        expect(publications).toEqual([0, 1, 1, 1, 2]);
        expect(context.drawImage).toHaveBeenCalledTimes(2);

        const peer = acquireSharedSceneCapture(source);
        try {
            layer.dispatchEvent(new Event("contextlost"));
            expect(getSharedSceneCaptureStats(source)).toMatchObject({ leases: 2, activeLeases: 1, activeSubscriptions: 0 });
            peer.scheduleCapture();
            vi.advanceTimersByTime(48);
            expect(getSharedSceneCaptureStats(source)?.frames).toBe(3);
            expect(context.drawImage).toHaveBeenCalledTimes(2);
            layer.dispatchEvent(new Event("contextrestored"));
            vi.advanceTimersByTime(48);
            expect(context.drawImage).toHaveBeenCalledTimes(3);
        } finally {
            peer.destroy();
        }
    } finally {
        scene.destroy();
    }
    expect(getSharedSceneCaptureStats(source)).toBeNull();
});
