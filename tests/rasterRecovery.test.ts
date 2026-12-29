import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
    acquireSharedSceneCapture,
    createSceneCaptureController,
    getSharedSceneCaptureStats,
    subscribeSceneCanvas,
} from "../src/core/sceneCapture.js";

const controllers: ReturnType<typeof createSceneCaptureController>[] = [];
const bounds = new DOMRect(0, 0, 120, 60);
const fillRect = vi.fn();

beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
        fillRect, setTransform() {},
    } as unknown as CanvasRenderingContext2D);
});

afterEach(() => {
    for (const controller of controllers.splice(0)) controller.destroy();
    document.body.replaceChildren();
    vi.restoreAllMocks();
    vi.clearAllMocks();
    vi.useRealTimers();
});

function setup(create = acquireSharedSceneCapture) {
    const source = document.body.appendChild(document.createElement("section"));
    const measure = vi.spyOn(source, "getBoundingClientRect").mockReturnValue(bounds);
    const capture = create(source, () => 1);
    controllers.push(capture);
    const widths: number[] = [];
    capture.subscribe(canvas => widths.push(canvas.width));
    vi.advanceTimersByTime(32);
    expect(widths).toEqual([120]);
    return { source, measure, capture, canvas: capture.canvas!, widths };
}

it("invalidates a failed raster once, isolates throwing listeners and recovers on the next request", () => {
    const { source, measure, capture, canvas, widths } = setup();
    const paused = acquireSharedSceneCapture(source, () => 1);
    controllers.push(paused);
    const replay: number[] = [];
    paused.subscribe(frame => replay.push(frame.width));
    paused.setActive?.(false);
    capture.subscribe(frame => { if (!frame.width) throw new Error("listener"); });
    const sibling = vi.fn();
    capture.subscribe(sibling);

    const failure = new Error("layout");
    measure.mockImplementation(() => { throw failure; });
    for (let i = 0; i < 2; i++) {
        capture.scheduleCapture();
        vi.advanceTimersByTime(500);
    }
    expect(measure).toHaveBeenCalledTimes(3);
    expect(console.error).toHaveBeenCalledWith(expect.any(String), failure);
    expect(capture.canvas).toBeNull();
    expect([canvas.width, canvas.height]).toEqual([0, 0]);
    expect(widths).toEqual([120, 0]);
    expect(sibling).toHaveBeenCalledTimes(2);
    expect(replay).toEqual([120]);
    paused.setActive?.(true);
    expect(replay).toEqual(widths);

    measure.mockReturnValue(bounds);
    capture.scheduleCapture();
    vi.advanceTimersByTime(32);
    expect(capture.canvas).toBe(canvas);
    expect(widths).toEqual([120, 0, 120]);
    expect(replay).toEqual(widths);
});

it("never replays a partly drawn canvas to a subscriber added during rasterization", () => {
    const { source, capture, canvas, widths } = setup(createSceneCaptureController);
    const child = source.appendChild(document.createElement("div"));
    child.style.backgroundColor = "red";
    const late: number[] = [];
    vi.spyOn(child, "getBoundingClientRect").mockReturnValue(bounds).mockImplementationOnce(() => {
        capture.subscribe(frame => late.push(frame.width));
        throw new Error("child measurement");
    });
    capture.scheduleCapture();
    vi.advanceTimersByTime(32);
    expect(late).not.toContain(120);
    expect(canvas.width).toBe(0);
    expect(widths).toEqual([120, 0]);
    capture.scheduleCapture();
    vi.advanceTimersByTime(32);
    expect(late.filter(Boolean)).toEqual([120]);
    expect(capture.canvas).toBe(canvas);
});

it("does not resurrect a borrowed canvas when measurement releases the last lease", () => {
    const { source, measure, capture, canvas, widths } = setup();
    const listener = vi.fn();
    subscribeSceneCanvas(canvas, listener);
    measure.mockImplementationOnce(() => {
        capture.destroy();
        return bounds;
    });
    capture.scheduleCapture();
    vi.advanceTimersByTime(160);
    expect(getSharedSceneCaptureStats(source)).toBeNull();
    expect([canvas.width, canvas.height]).toEqual([0, 0]);
    expect(widths).toEqual([120]);
    expect(listener).not.toHaveBeenCalled();
    expect(subscribeSceneCanvas(canvas, listener)).toBeNull();
    expect(fillRect).toHaveBeenCalledOnce();
});

it("defers a paint interrupted by the last lease pausing until it resumes", () => {
    const { source, measure, capture, canvas, widths } = setup();
    const listener = vi.fn();
    subscribeSceneCanvas(canvas, listener);
    fillRect.mockImplementationOnce(() => capture.setActive?.(false));
    measure.mockReturnValueOnce(new DOMRect(0, 0, 150, 60)).mockReturnValue(new DOMRect(0, 0, 180, 60));
    capture.scheduleCapture();
    vi.advanceTimersByTime(160);
    expect(getSharedSceneCaptureStats(source)?.frames).toBe(1);
    expect(listener).not.toHaveBeenCalled();
    capture.setActive?.(true);
    expect(widths).toEqual([120]);
    vi.advanceTimersByTime(160);
    expect(widths).toEqual([120, 180]);
    expect(capture.canvas).toBe(canvas);
    expect(listener).toHaveBeenCalledOnce();
});

it("discards a scene that disconnects during measurement", () => {
    const { source, measure, capture, canvas, widths } = setup();
    measure.mockImplementationOnce(() => {
        source.remove();
        return bounds;
    });
    capture.scheduleCapture();
    vi.advanceTimersByTime(32);
    expect(widths).toEqual([120, 0]);
    expect(capture.canvas).toBeNull();
    document.body.appendChild(source);
    capture.scheduleCapture();
    vi.advanceTimersByTime(32);
    expect(capture.canvas).toBe(canvas);
    expect(widths).toEqual([120, 0, 120]);
});

it("isolates throwing quality accessors without losing a peer's request", () => {
    const source = document.body.appendChild(document.createElement("div"));
    source.getBoundingClientRect = () => bounds;
    const broken = acquireSharedSceneCapture(source, () => ({
        get pixelRatio(): number { throw new Error("quality"); },
    }));
    const peer = acquireSharedSceneCapture(source, () => 4);
    controllers.push(broken, peer);
    vi.advanceTimersByTime(32);
    expect(peer.canvas?.width).toBe(480);
    expect(console.error).toHaveBeenCalledOnce();
});
