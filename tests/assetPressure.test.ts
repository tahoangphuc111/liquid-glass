import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getSharedSceneCaptureStats, acquireSharedSceneCapture } from "../src/capture/index.js";
import { getSharedSceneCaptureStats as diagnostics } from "../src/diagnostics/index.js";
import { captureDomToCanvas, createSceneCaptureController, drawBackgroundImageLayers } from "../src/core/sceneCapture.js";

const count = 160;
const requests: TestImage[] = [];
const draws: string[] = [];
const captures: ReturnType<typeof createSceneCaptureController>[] = [];

class TestImage {
    complete = false;
    naturalWidth = 32;
    naturalHeight = 32;
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    crossOrigin = "";
    url = "";
    cancelled = false;
    set src(url: string) {
        this.url = url;
        requests.push(this);
    }
    removeAttribute(name: string) {
        if (name === "src") this.cancelled = true;
    }
    succeed() {
        this.complete = true;
        this.onload?.();
    }
}

function layers(id: string, length = count) {
    return Array.from({ length }, (_, i) => `url("/${id}-${i}.png")`).join(", ");
}

function scene(id: string) {
    const root = document.body.appendChild(document.createElement("div"));
    root.getBoundingClientRect = () => new DOMRect(0, 0, 64, 64);
    root.style.backgroundImage = layers(id);
    return root;
}

function watch(root: HTMLElement) {
    const capture = createSceneCaptureController(root);
    captures.push(capture);
    return capture;
}

beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("Image", TestImage);
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
        drawImage(image: TestImage) { draws.push(image.url); },
        setTransform() {}, fillRect() {}, save() {}, restore() {}, translate() {},
        clip() {}, beginPath() {}, rect() {}, closePath() {},
    } as unknown as CanvasRenderingContext2D);
});

afterEach(() => {
    for (const capture of captures.splice(0)) capture.destroy();
    requests.length = draws.length = 0;
    document.body.replaceChildren();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

it("paints all backgrounds and stops scheduling after the loads settle", () => {
    const frames = vi.fn();
    watch(scene("settle")).subscribe(frames);
    vi.advanceTimersByTime(32);
    const work = [];
    for (let round = 0; round < 3; round++) {
        for (const image of requests.slice()) image.succeed();
        vi.advanceTimersByTime(600);
        work.push({ requests: requests.length, draws: draws.length, frames: frames.mock.calls.length });
    }
    expect(work).toEqual(Array(3).fill({ requests: count, draws: count, frames: 2 }));
    expect(draws).toEqual(requests.map(image => image.url));
});

it("shares pending backgrounds across captures and cancels only obsolete loads", () => {
    const root = scene("shared");
    const a = watch(root);
    const b = watch(root);
    vi.advanceTimersByTime(32);
    a.destroy();
    b.scheduleCapture();
    vi.advanceTimersByTime(32);
    expect(requests).toHaveLength(count);
    expect(requests.some(image => image.cancelled)).toBe(false);
    root.style.backgroundImage = layers("shared", 1);
    b.scheduleCapture();
    vi.advanceTimersByTime(32);
    expect(requests.filter(image => !image.cancelled)).toEqual([requests[count - 1]]);
    b.destroy();
    expect(requests.every(image => image.cancelled && !image.onload && !image.onerror)).toBe(true);
});

it("reuses the latest direct capture's backgrounds and anonymous image loads", () => {
    const root = scene("direct");
    const img = root.appendChild(document.createElement("img"));
    img.src = "https://other.example/direct.png";
    img.getBoundingClientRect = root.getBoundingClientRect;
    Object.defineProperties(img, {
        complete: { value: true }, naturalWidth: { value: 32 }, naturalHeight: { value: 32 },
    });
    const canvas = document.createElement("canvas");
    const range = document.createRange();
    const paint = () => captureDomToCanvas(root, canvas, range, 1);
    paint();
    for (const image of requests) image.succeed();
    paint();
    expect(requests).toHaveLength(count + 1);
    expect(requests[count].crossOrigin).toBe("anonymous");
    expect(draws).toEqual(requests.map(image => image.url));
});

it("drops old ready sets after replacement and teardown, even with repeated layers", () => {
    const root = scene("old");
    root.style.backgroundImage += ', url("/old-0.png")';
    const capture = watch(root);
    vi.advanceTimersByTime(32);
    expect(requests).toHaveLength(count);
    for (const image of requests) image.succeed();
    vi.advanceTimersByTime(600);
    expect(draws).toHaveLength(count + 1);

    root.style.backgroundImage = layers("new");
    capture.scheduleCapture();
    vi.advanceTimersByTime(32);
    for (const image of requests.slice(count)) image.succeed();
    vi.advanceTimersByTime(600);
    expect(requests).toHaveLength(2 * count);

    // More than a full cache of fresh keys has displaced the first set.
    root.style.backgroundImage = layers("old");
    capture.scheduleCapture();
    vi.advanceTimersByTime(32);
    expect(requests).toHaveLength(3 * count);
    for (const image of requests.slice(2 * count)) image.succeed();
    capture.destroy();

    // A new owner cannot find the destroyed controller's first (evicted) URL.
    root.style.backgroundImage = `url("/old-${count - 1}.png")`;
    watch(root);
    vi.advanceTimersByTime(32);
    expect(requests).toHaveLength(3 * count + 1);
});

it("keeps failed URLs on cooldown while other images finish in batches", () => {
    const capture = watch(scene("partial"));
    vi.advanceTimersByTime(32);
    requests[0].onerror!();
    for (const image of requests.slice(1, 81)) image.succeed();
    vi.advanceTimersByTime(200);
    expect(requests).toHaveLength(count);
    expect(draws).toHaveLength(80);
    for (const image of requests.slice(81)) image.succeed();
    vi.advanceTimersByTime(1200);
    expect(requests).toHaveLength(count);
    expect(draws).toHaveLength(80 + count - 1);
    capture.scheduleCapture();
    vi.advanceTimersByTime(32);
    expect(requests).toHaveLength(count + 1);
    expect(requests[count].url).toBe(requests[0].url);
});

it("retains only the last standalone layer set per context", () => {
    const context = document.createElement("canvas").getContext("2d")!;
    const paint = (id: string) => drawBackgroundImageLayers(context, layers(id), 0, 0, 64, 64, 0);
    paint("standalone");
    for (const image of requests) image.succeed();
    paint("standalone");
    expect(draws).toHaveLength(count);
    expect(requests).toHaveLength(count);
    paint("replacement");
    for (const image of requests.slice(count)) image.succeed();
    paint("standalone");
    expect(requests).toHaveLength(3 * count);
});

it("reads each layer list once and preserves independent CSS list repetition", () => {
    const ctx = document.createElement("canvas").getContext("2d")!;
    const draw = vi.spyOn(ctx, "drawImage");
    const size = vi.fn(() => "10px 12px, 3px 4px");
    const position = vi.fn(() => "0% 0%, 25% 0%, 100% 100%");
    const style = {
        get backgroundSize() { return size(); },
        get backgroundPosition() { return position(); },
    } as CSSStyleDeclaration;
    const paint = () => drawBackgroundImageLayers(ctx, layers("lists", 4), 0, 0, 100, 50, 0, style);
    paint();
    requests.forEach(image => image.succeed());
    size.mockClear();
    position.mockClear();
    paint();
    expect(draw.mock.calls.map(call => call.slice(1))).toEqual([
        [0, 0, 3, 4], [90, 38, 10, 12], [24.25, 0, 3, 4], [0, 0, 10, 12],
    ]);
    expect([size.mock.calls.length, position.mock.calls.length]).toEqual([1, 1]);
});

it("does not split quoted URLs at a parenthesis followed by a comma", () => {
    const ctx = document.createElement("canvas").getContext("2d")!;
    const layers = 'url("first.png"), url("tile),large.png"), url("other.png")';
    drawBackgroundImageLayers(ctx, layers, 0, 0, 100, 50, 0);
    expect(requests.map(image => new URL(image.url).pathname)).toEqual(["/other.png", "/tile),large.png", "/first.png"]);
});

it("reports shared ownership, pending loads and releases without creating another capture", () => {
    const root = scene("stats");
    expect(getSharedSceneCaptureStats(root)).toBeNull();
    const first = acquireSharedSceneCapture(root, () => 1);
    const other = acquireSharedSceneCapture(root, () => 2);
    try {
        const stop = first.subscribe(() => {});
        other.subscribe(() => {});
        const initial = diagnostics(root)!;
        expect(initial).toEqual({
            leases: 2, activeLeases: 2, activeSubscriptions: 2, frames: 0,
            width: 0, height: 0, urlCount: 0, pendingImages: 0,
        });
        vi.advanceTimersByTime(32);
        expect(getSharedSceneCaptureStats(root)).toMatchObject({
            frames: 1, width: 128, height: 128, urlCount: count, pendingImages: count,
        });
        expect(initial.frames).toBe(0);
        first.setActive?.(false);
        expect(diagnostics(root)).toMatchObject({ leases: 2, activeLeases: 1, activeSubscriptions: 1 });
        for (const image of requests) image.succeed();
        stop();
        other.destroy();
        expect(diagnostics(root)).toMatchObject({ leases: 1, activeLeases: 0, activeSubscriptions: 0, pendingImages: 0 });
    } finally {
        first.destroy();
        other.destroy();
    }
    expect(diagnostics(root)).toBeNull();
});
