import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
    captureDomToCanvas,
    createSceneCaptureController,
    drawBackgroundImageLayers,
} from "../src/core/sceneCapture.js";

class PendingImage {
    src = "";
    complete = false;
    naturalWidth = 32;
    naturalHeight = 32;
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    removeAttribute = vi.fn();

    constructor() {
        images.push(this);
    }

    succeed() {
        this.complete = true;
        this.onload?.();
    }
}

const images: PendingImage[] = [];
const controllers: ReturnType<typeof createSceneCaptureController>[] = [];
const revoke = vi.fn();
const drawImage = vi.fn();
const context = {
    drawImage, setTransform() {}, fillRect() {}, save() {}, restore() {},
    clip() {}, beginPath() {}, rect() {}, closePath() {},
} as unknown as CanvasRenderingContext2D;

function scene(kind: "background" | "svg", id: string) {
    const root = document.body.appendChild(document.createElement("div"));
    const rect = new DOMRect(0, 0, 64, 64);
    root.getBoundingClientRect = () => rect;
    if (kind === "background") {
        root.style.backgroundImage = `url("/${id}.png")`;
    } else {
        const svg = root.appendChild(document.createElementNS("http://www.w3.org/2000/svg", "svg"));
        svg.id = id;
        svg.getBoundingClientRect = () => rect;
    }
    return root;
}

function watch(root: HTMLElement) {
    const capture = createSceneCaptureController(root);
    controllers.push(capture);
    return capture;
}

beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("Image", PendingImage);
    let serial = 0;
    vi.stubGlobal("URL", class extends URL {
        static createObjectURL = () => `blob:scene-${++serial}`;
        static revokeObjectURL = revoke;
    });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context);
});

afterEach(() => {
    for (const controller of controllers.splice(0)) controller.destroy();
    images.length = 0;
    document.body.replaceChildren();
    vi.restoreAllMocks();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

it.each(["background", "svg"] as const)("retries a failed %s on a later capture without a retry loop", (kind) => {
    const capture = watch(scene(kind, "retry"));
    vi.advanceTimersByTime(32);
    images[0]!.onerror!();
    capture.scheduleCapture();
    vi.advanceTimersByTime(5000);
    expect(images).toHaveLength(1);
    expect(drawImage).not.toHaveBeenCalled();
    capture.scheduleCapture();
    vi.advanceTimersByTime(32);
    expect(images).toHaveLength(2);
    images[1]!.succeed();
    vi.advanceTimersByTime(600);
    expect(drawImage.mock.calls.map(([image]) => image)).toEqual([images[1]]);
    if (kind === "svg") expect(revoke.mock.calls).toEqual([["blob:scene-1"], ["blob:scene-2"]]);
});

it.each(["background", "svg"] as const)("releases a pending %s only after its last controller leaves", (kind) => {
    const root = scene(kind, "cancel");
    const first = watch(root);
    const second = watch(root);
    vi.advanceTimersByTime(32);
    expect(images).toHaveLength(1);
    const image = images[0]!;
    const lateLoad = image.onload!;
    first.destroy();
    second.scheduleCapture();
    vi.advanceTimersByTime(32);
    expect(images).toHaveLength(1);
    expect(image.onload).toBe(lateLoad);
    expect(revoke).not.toHaveBeenCalled();
    second.destroy();
    expect(image.onload).toBeNull();
    expect(image.onerror).toBeNull();
    expect(image.removeAttribute).toHaveBeenCalledWith("src");
    watch(root);
    vi.advanceTimersByTime(32);
    expect(images).toHaveLength(2);
    lateLoad();
    images[1]!.succeed();
    vi.advanceTimersByTime(600);
    expect(drawImage.mock.calls.map(([image]) => image)).toEqual([images[1]]);
    if (kind === "svg") expect(revoke.mock.calls).toEqual([["blob:scene-1"], ["blob:scene-2"]]);
});

it("drops obsolete loads when the next frame no longer uses them", () => {
    const root = scene("svg", "gone");
    root.style.backgroundImage = 'url("/gone.png")';
    const capture = watch(root);
    vi.advanceTimersByTime(32);
    expect(images).toHaveLength(2);
    root.replaceChildren();
    root.style.backgroundImage = "none";
    capture.scheduleCapture();
    vi.advanceTimersByTime(32);
    expect(images.map(image => image.onload)).toEqual([null, null]);
    expect(revoke).toHaveBeenCalledOnce();
});

it.each(["background", "svg"] as const)("isolates throwing listeners on shared %s completion", (kind) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const root = scene(kind, "throw");
    const paint = (ready: () => void) => {
        if (kind === "background") {
            drawBackgroundImageLayers(context, root.style.backgroundImage, 0, 0, 64, 64, 0, null, ready);
        } else {
            captureDomToCanvas(root, document.createElement("canvas"), document.createRange(), 1, 0, null, ready);
        }
    };
    const next = vi.fn();
    paint(() => { throw new Error("listener"); });
    paint(next);
    paint(next);
    expect(images).toHaveLength(1);
    images[0]!.succeed();
    expect(next).toHaveBeenCalledOnce();
    expect(log).toHaveBeenCalledOnce();
});

it("detaches the shared font listener and ignores late readiness after final destroy", async () => {
    let finish!: () => void;
    const ready = new Promise<void>(resolve => { finish = resolve; });
    const fonts = Object.assign(new EventTarget(), { ready, status: "loading" });
    const remove = vi.spyOn(fonts, "removeEventListener");
    const previous = Object.getOwnPropertyDescriptor(document, "fonts");
    Object.defineProperty(document, "fonts", { value: fonts, configurable: true });
    try {
        const root = scene("background", "fonts");
        const a = watch(root);
        const b = watch(root);
        vi.advanceTimersByTime(32);
        a.destroy();
        expect(remove).not.toHaveBeenCalled();
        b.destroy();
        expect(remove).toHaveBeenCalledWith("loadingdone", expect.any(Function));
        const request = vi.spyOn(window, "requestAnimationFrame");
        finish();
        await ready;
        fonts.dispatchEvent(new Event("loadingdone"));
        expect(request).not.toHaveBeenCalled();
    } finally {
        if (previous) Object.defineProperty(document, "fonts", previous);
        else Reflect.deleteProperty(document, "fonts");
    }
});

it("preserves a background requested by a polling caller after a controller leaves", () => {
    const root = scene("background", "poll");
    const capture = watch(root);
    vi.advanceTimersByTime(32);
    const poll = () => drawBackgroundImageLayers(context, root.style.backgroundImage, 0, 0, 64, 64, 0);
    poll();
    capture.destroy();
    images[0]!.succeed();
    poll();
    expect(images).toHaveLength(1);
    expect(drawImage.mock.calls[0]?.[0]).toBe(images[0]);
});

it("revokes a superseded SVG immediately and ignores its late completion", () => {
    const root = scene("svg", "superseded");
    const canvas = document.createElement("canvas");
    const ready = vi.fn();
    const paint = () => captureDomToCanvas(root, canvas, document.createRange(), 1, 0, null, ready);
    paint();
    const late = images[0]!.onload!;
    root.querySelector("svg")!.setAttribute("fill", "red");
    paint();
    expect(revoke.mock.calls).toEqual([["blob:scene-1"]]);
    late();
    expect(ready).not.toHaveBeenCalled();
    images[1]!.succeed();
    expect(ready).toHaveBeenCalledOnce();
    paint();
    expect(drawImage.mock.calls[0]?.[0]).toBe(images[1]);
    expect(revoke.mock.calls).toEqual([["blob:scene-1"], ["blob:scene-2"]]);
});
