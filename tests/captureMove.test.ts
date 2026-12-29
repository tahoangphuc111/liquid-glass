import { afterEach, describe, expect, it, vi } from "vitest";
import {
    acquireSharedSceneCapture, captureDomToCanvas, createSceneCaptureController, getSharedSceneCaptureStats, subscribeSceneCanvas,
} from "../src/core/sceneCapture.js";

afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
});

function iframe() {
    const frame = document.body.appendChild(document.createElement("iframe"));
    const doc = frame.contentDocument!;
    const view = doc.defaultView!;
    const frames = new Map<number, FrameRequestCallback>();
    let id = 0;
    vi.spyOn(view, "requestAnimationFrame").mockImplementation(cb => {
        frames.set(++id, cb);
        return id;
    });
    vi.spyOn(view, "cancelAnimationFrame").mockImplementation(key => { frames.delete(key); });
    const hidden = vi.spyOn(doc, "hidden", "get").mockReturnValue(false);
    const removeView = vi.spyOn(view, "removeEventListener");
    const removeDoc = vi.spyOn(doc, "removeEventListener");
    const createRange = vi.spyOn(doc, "createRange");
    return {
        doc, view, frames, hidden, createRange,
        flush() {
            const callbacks = Array.from(frames.values());
            frames.clear();
            for (const cb of callbacks) cb(performance.now());
        },
        expectReleased() {
            expect(frames.size).toBe(0);
            expect(removeView).toHaveBeenCalledWith("resize", expect.any(Function));
            expect(removeDoc).toHaveBeenCalledWith("visibilitychange", expect.any(Function));
        },
    };
}

function scene(doc = document) {
    const source = doc.body.appendChild(doc.createElement("section"));
    source.getBoundingClientRect = () => new DOMRect(0, 0, 100, 60);
    const drawImage = vi.fn();
    const context = { setTransform() {}, fillRect() {}, save() {}, restore() {}, drawImage };
    vi.spyOn(doc.defaultView!.HTMLCanvasElement.prototype, "getContext")
        .mockReturnValue(context as unknown as CanvasRenderingContext2D);
    return { source, drawImage };
}

it.each([
    ["private", createSceneCaptureController],
    ["shared", acquireSharedSceneCapture],
] as const)(
    "moves %s on manual refresh even if the original document is hidden", async (_, create) => {
        vi.useFakeTimers();
        const from = iframe(), to = iframe();
        const { source } = scene(from.doc);
        const capture = create(source);
        const paint = vi.fn();
        capture.subscribe(paint);
        try {
            from.flush();
            vi.advanceTimersByTime(32);
            expect(paint).toHaveBeenCalledOnce();
            const canvas = capture.canvas!;
            const borrowed = vi.fn();
            subscribeSceneCanvas(canvas, borrowed);
            capture.scheduleCapture();
            to.doc.body.append(source);
            from.hidden.mockReturnValue(true);
            capture.scheduleCapture();
            capture.scheduleCapture();
            expect(to.frames.size).toBe(1);
            from.expectReleased();
            to.flush();
            expect(capture.canvas).toBe(canvas);
            expect(canvas.ownerDocument === to.doc).toBe(true);
            expect(to.createRange).toHaveBeenCalledOnce();
            expect(borrowed).toHaveBeenCalledOnce();

            from.hidden.mockReturnValue(false);
            from.doc.dispatchEvent(new Event("visibilitychange"));
            from.view.dispatchEvent(new Event("resize"));
            from.doc.body.setAttribute("data-theme", "dark");
            await vi.advanceTimersByTimeAsync(600);
            expect(from.frames.size + to.frames.size).toBe(0);
            expect(paint).toHaveBeenCalledTimes(2);

            to.view.dispatchEvent(new Event("resize"));
            to.flush();
            expect(paint).toHaveBeenCalledTimes(3);
            to.hidden.mockReturnValue(true);
            to.doc.body.setAttribute("data-theme", "dark");
            await Promise.resolve();
            expect(to.frames.size).toBe(0);
            to.hidden.mockReturnValue(false);
            to.doc.dispatchEvent(new Event("visibilitychange"));
            to.flush();
            expect(paint).toHaveBeenCalledTimes(4);
            source.setAttribute("data-theme", "light");
            await Promise.resolve();
            expect(to.frames.size).toBe(1);
            capture.destroy();
            to.expectReleased();
            expect(canvas.width).toBe(0);
            expect(subscribeSceneCanvas(canvas, borrowed)).toBeNull();
        } finally {
            capture.destroy();
        }
    },
);

it("refreshes on a same-quality shared join without replaying the old document", () => {
    vi.useFakeTimers();
    const to = iframe();
    const { source } = scene();
    const first = acquireSharedSceneCapture(source);
    vi.advanceTimersByTime(32);
    const canvas = first.canvas;
    to.doc.body.append(source);
    const second = acquireSharedSceneCapture(source);
    const joined = vi.fn();
    second.subscribe(joined);
    try {
        expect(joined).not.toHaveBeenCalled();
        expect(to.frames.size).toBe(1);
        to.flush();
        expect(joined).toHaveBeenCalledOnce();
        expect(second.canvas).toBe(canvas);
        expect(getSharedSceneCaptureStats(source)).toMatchObject({ leases: 2, frames: 2 });
        first.destroy();
        to.doc.body.setAttribute("data-theme", "dark");
        second.scheduleCapture();
        to.flush();
        expect(joined).toHaveBeenCalledTimes(2);
        second.destroy();
        to.expectReleased();
        expect(getSharedSceneCaptureStats(source)).toBeNull();
    } finally {
        first.destroy();
        second.destroy();
    }
});

it("keeps drawing an adopted descendant canvas after refresh", () => {
    vi.useFakeTimers();
    const to = iframe();
    const { source, drawImage } = scene();
    const child = source.appendChild(document.createElement("canvas"));
    child.getBoundingClientRect = source.getBoundingClientRect;
    const capture = createSceneCaptureController(source);
    try {
        vi.advanceTimersByTime(32);
        expect(drawImage).toHaveBeenCalledOnce();
        to.doc.body.append(source);
        capture.scheduleCapture();
        to.flush();
        vi.advanceTimersByTime(32);
        expect(drawImage).toHaveBeenCalledTimes(2);
    } finally {
        capture.destroy();
    }
});

it("redirects a queued paint, keeps one element observation and releases it with the last lease", async () => {
    vi.useFakeTimers();
    const from = iframe(), to = iframe();
    const { source } = scene(from.doc);
    const observe = vi.fn(), unobserve = vi.fn(), disconnect = vi.fn();
    let resize!: ResizeObserverCallback;
    vi.stubGlobal("ResizeObserver", class {
        constructor(cb: ResizeObserverCallback) { resize = cb; }
        observe = observe;
        unobserve = unobserve;
        disconnect = disconnect;
    });
    const emitResize = () => resize([{
        target: source, contentRect: source.getBoundingClientRect(),
        borderBoxSize: [], contentBoxSize: [], devicePixelContentBoxSize: [],
    }], {} as ResizeObserver);
    const remove = vi.spyOn(source, "removeEventListener");
    const a = acquireSharedSceneCapture(source);
    const b = acquireSharedSceneCapture(source);
    const paint = vi.fn();
    b.subscribe(paint);
    try {
        to.doc.body.append(source);
        from.flush();
        expect(paint).not.toHaveBeenCalled();
        from.expectReleased();
        expect(to.frames.size).toBe(1);
        to.flush();
        expect(paint).toHaveBeenCalledOnce();
        a.destroy();
        to.flush();
        expect(unobserve).not.toHaveBeenCalled();
        expect(observe).toHaveBeenCalledOnce();
        await vi.advanceTimersByTimeAsync(600);
        emitResize();
        to.flush();
        expect(paint).toHaveBeenCalledTimes(2);
        source.dispatchEvent(new Event("scroll"));
        b.destroy();
        expect(unobserve).toHaveBeenCalledWith(source);
        expect(disconnect).toHaveBeenCalledOnce();
        for (const type of ["load", "loadeddata", "seeked", "scroll"]) {
            expect(remove).toHaveBeenCalledWith(type, expect.any(Function), true);
        }
        emitResize();
        source.setAttribute("data-theme", "dark");
        await vi.advanceTimersByTimeAsync(600);
        to.expectReleased();
        expect(paint).toHaveBeenCalledTimes(2);
    } finally {
        a.destroy();
        b.destroy();
    }
});

it("clears a trailing resize when migrating to a hidden document and waits for visibility", async () => {
    vi.useFakeTimers();
    const from = iframe(), to = iframe();
    const { source } = scene(from.doc);
    const capture = createSceneCaptureController(source);
    const paint = vi.fn();
    capture.subscribe(paint);
    try {
        from.flush();
        from.view.dispatchEvent(new Event("resize"));
        to.hidden.mockReturnValue(true);
        to.doc.body.append(source);
        capture.scheduleCapture();
        from.expectReleased();
        await vi.advanceTimersByTimeAsync(600);
        expect(to.frames.size).toBe(0);
        to.hidden.mockReturnValue(false);
        to.doc.dispatchEvent(new Event("visibilitychange"));
        to.flush();
        expect(paint).toHaveBeenCalledTimes(2);
        await vi.advanceTimersByTimeAsync(600);
        expect(to.frames.size).toBe(0);
    } finally {
        capture.destroy();
    }
});

it("reuses a probe per document, checks every frame and discards only a failed probe", () => {
    function setup() {
        const { doc } = iframe();
        const source = doc.body.appendChild(doc.createElement("canvas"));
        source.getBoundingClientRect = () => new DOMRect(0, 0, 24, 24);
        const output = doc.createElement("canvas");
        const drawImage = vi.fn(), read = vi.fn();
        const target = { setTransform() {}, fillRect() {}, save() {}, restore() {}, drawImage, getImageData() {} };
        const allocated = vi.fn();
        vi.spyOn(doc.defaultView!.HTMLCanvasElement.prototype, "getContext").mockImplementation(
            function (this: HTMLCanvasElement) {
                if (this === output) return target as unknown as CanvasRenderingContext2D;
                allocated();
                return { drawImage() {}, getImageData: read } as unknown as CanvasRenderingContext2D;
            },
        );
        const range = doc.createRange();
        return { allocated, read, drawImage, paint: () => captureDomToCanvas(source, output, range, 1) };
    }
    const a = setup(), b = setup();
    for (let i = 0; i < 4; i++) {
        expect(a.paint()).toBe(true);
        expect(b.paint()).toBe(true);
    }
    for (const frame of [a, b]) {
        expect(frame.allocated).toHaveBeenCalledOnce();
        expect(frame.read).toHaveBeenCalledTimes(4);
        expect(frame.drawImage).toHaveBeenCalledTimes(4);
    }
    a.read.mockImplementationOnce(() => { throw new Error("read failed"); });
    a.paint();
    expect(a.drawImage).toHaveBeenCalledTimes(4);
    b.paint();
    a.paint();
    expect(a.drawImage).toHaveBeenCalledTimes(5);
    expect(a.allocated).toHaveBeenCalledTimes(2);
    expect(b.allocated).toHaveBeenCalledOnce();
});

it("uses the source window density for private and shared automatic capture", () => {
    vi.stubGlobal("navigator", { hardwareConcurrency: 8, deviceMemory: 8 });
    vi.stubGlobal("devicePixelRatio", 1);
    const child = iframe();
    Object.defineProperty(child.view, "devicePixelRatio", { value: 3 });
    const { source } = scene(child.doc);
    const single = createSceneCaptureController(source);
    const shared = acquireSharedSceneCapture(source);
    const fixed = acquireSharedSceneCapture(source, () => ({ pixelRatio: 2.75 }));
    try {
        child.flush();
        expect([single.canvas?.width, shared.canvas?.width]).toEqual([300, 300]);
    } finally {
        single.destroy();
        shared.destroy();
        fixed.destroy();
    }
});

it("does not retain an unreachable lease when a shared join fails during migration", () => {
    const from = iframe(), to = iframe();
    const { source } = scene(from.doc);
    const first = acquireSharedSceneCapture(source);
    const quality = vi.fn(() => 2);
    try {
        from.flush();
        to.doc.body.append(source);
        to.createRange.mockImplementationOnce(() => { throw new Error("cannot create range"); });
        expect(() => acquireSharedSceneCapture(source, quality)).toThrow("cannot create range");
        expect(getSharedSceneCaptureStats(source)).toMatchObject({ leases: 1, activeLeases: 1 });
        first.scheduleCapture();
        to.flush();
        expect(quality).not.toHaveBeenCalled();
    } finally {
        first.destroy();
    }
    expect(getSharedSceneCaptureStats(source)).toBeNull();
    to.expectReleased();
});

it("retries failed canvas adoption with no stale frame replay or destination listeners", () => {
    const from = iframe(), to = iframe();
    const { source } = scene(from.doc);
    const capture = createSceneCaptureController(source);
    try {
        from.flush();
        const borrowed = capture.canvas!;
        to.doc.body.append(source);
        const adopt = vi.spyOn(to.doc, "adoptNode").mockImplementationOnce(() => { throw new Error("adopt failed"); });
        expect(() => capture.scheduleCapture()).toThrow("adopt failed");
        const paint = vi.fn();
        capture.subscribe(paint);
        expect(paint).not.toHaveBeenCalled();
        to.expectReleased();
        capture.scheduleCapture();
        to.flush();
        expect(adopt).toHaveBeenCalledTimes(2);
        expect(paint).toHaveBeenCalledOnce();
        expect(capture.canvas).toBe(borrowed);
        expect(borrowed.ownerDocument === to.doc).toBe(true);
        from.expectReleased();
    } finally {
        capture.destroy();
    }
    to.expectReleased();
});

it("ignores a retired frame even when both documents issue the same request id", () => {
    const from = iframe(), to = iframe();
    const { source } = scene(from.doc);
    const capture = acquireSharedSceneCapture(source);
    const listener = vi.fn();
    capture.subscribe(listener);
    const late = Array.from(from.frames.values())[0]!;
    try {
        to.doc.body.append(source);
        capture.scheduleCapture();
        late(0);
        expect(listener).not.toHaveBeenCalled();
        capture.scheduleCapture();
        expect(to.frames.size).toBe(1);
        to.flush();
        expect(listener).toHaveBeenCalledOnce();
    } finally {
        capture.destroy();
    }
});

it("can resume a paused lease after a failed move without losing its subscribers", () => {
    const from = iframe(), to = iframe();
    const { source } = scene(from.doc);
    const capture = acquireSharedSceneCapture(source);
    const listener = vi.fn();
    capture.subscribe(listener);
    try {
        from.flush();
        capture.setActive!(false);
        to.doc.body.append(source);
        to.createRange.mockImplementationOnce(() => { throw new Error("no range"); });
        expect(() => capture.setActive!(true)).toThrow("no range");
        expect(getSharedSceneCaptureStats(source)).toMatchObject({ activeLeases: 0, activeSubscriptions: 0 });
        capture.setActive!(true);
        expect(to.frames.size).toBe(1);
        to.flush();
        expect(listener).toHaveBeenCalledTimes(2);
    } finally {
        capture.destroy();
    }
});

it("negotiates the joining and resuming lease even when the clock runs inline", () => {
    const frame = iframe();
    const { source } = scene(frame.doc);
    vi.mocked(frame.view.requestAnimationFrame).mockImplementation(cb => { cb(0); return 0; });
    const first = acquireSharedSceneCapture(source, () => 1);
    const second = acquireSharedSceneCapture(source, () => 2);
    const widths: number[] = [];
    try {
        expect(first.canvas?.width).toBe(200);
        second.subscribe(canvas => widths.push(canvas.width));
        second.setActive!(false);
        first.scheduleCapture();
        expect(first.canvas?.width).toBe(100);
        second.setActive!(true);
        expect(first.canvas?.width).toBe(200);
        expect(widths).toEqual([200, 200]);
        first.scheduleCapture();
        expect(widths).toEqual([200, 200, 200]);
    } finally {
        first.destroy();
        second.destroy();
    }
});

it("rejects callbacks from cancelled frames with a reused id on the same clock", () => {
    const frame = iframe();
    const { source } = scene(frame.doc);
    const requests: FrameRequestCallback[] = [];
    vi.mocked(frame.view.requestAnimationFrame).mockImplementation(cb => { requests.push(cb); return 0; });
    const capture = createSceneCaptureController(source);
    const listener = vi.fn();
    try {
        capture.subscribe(listener);
        capture.setActive!(false);
        capture.setActive!(true);
        requests[0]!(0);
        expect(listener).not.toHaveBeenCalled();
        requests[1]!(0);
        expect(listener).toHaveBeenCalledOnce();
    } finally {
        capture.destroy();
    }
});

it("rolls back membership and permits retry when a shared frame cannot be requested", () => {
    const frame = iframe();
    const { source } = scene(frame.doc);
    const first = acquireSharedSceneCapture(source, () => 1);
    const second = acquireSharedSceneCapture(source, () => 2);
    const fail = () => { throw Error("clock failed"); };
    try {
        frame.flush();
        second.subscribe(() => {});
        second.setActive!(false);
        vi.mocked(frame.view.requestAnimationFrame).mockImplementationOnce(fail);
        expect(() => second.setActive!(true)).toThrow("clock failed");
        expect(getSharedSceneCaptureStats(source)).toMatchObject({ leases: 2, activeLeases: 1, activeSubscriptions: 0 });
        vi.mocked(frame.view.requestAnimationFrame).mockImplementationOnce(fail);
        expect(() => acquireSharedSceneCapture(source, () => 3)).toThrow("clock failed");
        expect(getSharedSceneCaptureStats(source)).toMatchObject({ leases: 2, activeLeases: 1 });
        second.setActive!(true);
        frame.flush();
        expect(getSharedSceneCaptureStats(source)).toMatchObject({ leases: 2, activeLeases: 2, activeSubscriptions: 1, width: 200 });
    } finally {
        first.destroy();
        second.destroy();
    }
});

it("shares the initial frame with a second lease acquired inside an inline quality callback", () => {
    const frame = iframe();
    const { source } = scene(frame.doc);
    vi.mocked(frame.view.requestAnimationFrame).mockImplementation(cb => { cb(0); return 0; });
    let peer: ReturnType<typeof acquireSharedSceneCapture> | undefined;
    const first = acquireSharedSceneCapture(source, () => {
        peer ??= acquireSharedSceneCapture(source, () => 2);
        return 1;
    });
    try {
        expect(getSharedSceneCaptureStats(source)).toMatchObject({ leases: 2, activeLeases: 2, width: 200 });
        expect(first.canvas).toBe(peer?.canvas);
        first.destroy();
        const third = acquireSharedSceneCapture(source, () => 1);
        try {
            expect(third.canvas).toBe(peer?.canvas);
            expect(getSharedSceneCaptureStats(source)?.leases).toBe(2);
        } finally {
            third.destroy();
        }
    } finally {
        first.destroy();
        peer?.destroy();
    }
    expect(getSharedSceneCaptureStats(source)).toBeNull();
    frame.expectReleased();
});

it("unpublishes a new shared owner when its first frame request fails", () => {
    const frame = iframe();
    const { source } = scene(frame.doc);
    vi.mocked(frame.view.requestAnimationFrame).mockImplementationOnce(() => { throw Error("clock unavailable"); });
    expect(() => acquireSharedSceneCapture(source)).toThrow("clock unavailable");
    expect(getSharedSceneCaptureStats(source)).toBeNull();
    frame.expectReleased();
    const retry = acquireSharedSceneCapture(source, () => 1);
    try {
        frame.flush();
        expect(retry.canvas?.width).toBe(100);
    } finally {
        retry.destroy();
    }
});

describe.each([
    ["private", createSceneCaptureController],
    ["shared", acquireSharedSceneCapture],
] as const)("%s capture publication lifecycle", (_, create) => {
    it("keeps pending content when requesting the resume frame throws", () => {
        const frame = iframe();
        const { source } = scene(frame.doc);
        const capture = create(source, () => 1);
        const widths: number[] = [];
        capture.subscribe(canvas => widths.push(canvas.width));
        try {
            frame.flush();
            capture.setActive!(false);
            source.getBoundingClientRect = () => new DOMRect(0, 0, 137, 60);
            capture.scheduleCapture();
            vi.mocked(frame.view.requestAnimationFrame).mockImplementationOnce(() => { throw Error("clock failed"); });
            expect(() => capture.setActive!(true)).toThrow("clock failed");
            capture.setActive!(true);
            frame.flush();
            expect(widths).toEqual([100, 137]);
        } finally {
            capture.destroy();
        }
    });

    it("stops delivering the old document's pixels after a listener moves the capture", () => {
        const from = iframe(), to = iframe();
        const { source } = scene(from.doc);
        const capture = create(source, () => 1);
        const widths: number[] = [];
        capture.subscribe(() => {
            if (source.ownerDocument === to.doc) return;
            to.doc.body.append(source);
            source.getBoundingClientRect = () => new DOMRect(0, 0, 144, 60);
            capture.scheduleCapture();
        });
        capture.subscribe(canvas => widths.push(canvas.width));
        try {
            from.flush();
            expect(widths).toEqual([]);
            to.flush();
            expect(widths).toEqual([144]);
        } finally {
            capture.destroy();
        }
    });

    it("does not deliver a nested inline publication twice to later listeners", () => {
        const frame = iframe();
        const { source } = scene(frame.doc);
        const capture = create(source, () => 1);
        const widths: number[] = [];
        capture.subscribe(canvas => {
            if (canvas.width !== 100) return;
            source.getBoundingClientRect = () => new DOMRect(0, 0, 138, 60);
            capture.scheduleCapture();
        });
        capture.subscribe(canvas => widths.push(canvas.width));
        vi.mocked(frame.view.requestAnimationFrame).mockImplementation(cb => { cb(0); return 0; });
        try {
            frame.flush();
            expect(widths).toEqual([138]);
        } finally {
            capture.destroy();
        }
    });
});

it("stops replaying a shared frame when a resuming listener moves its source", () => {
    const from = iframe(), to = iframe();
    const { source } = scene(from.doc);
    const owner = acquireSharedSceneCapture(source, () => 1);
    const paused = acquireSharedSceneCapture(source, () => 1);
    const widths: number[] = [];
    try {
        paused.setActive!(false);
        paused.subscribe(() => {
            if (source.ownerDocument === to.doc) return;
            to.doc.body.append(source);
            source.getBoundingClientRect = () => new DOMRect(0, 0, 140, 60);
            paused.scheduleCapture();
        });
        paused.subscribe(canvas => widths.push(canvas.width));
        from.flush();
        paused.setActive!(true);
        expect(widths).toEqual([]);
        to.flush();
        expect(widths).toEqual([140]);
    } finally {
        owner.destroy();
        paused.destroy();
    }
});

it("retries the first paint in the new document after its frame request fails during resume", () => {
    const from = iframe(), to = iframe();
    const { source } = scene(from.doc);
    const capture = createSceneCaptureController(source, () => 1);
    const widths: number[] = [];
    capture.subscribe(canvas => widths.push(canvas.width));
    try {
        from.flush();
        capture.setActive!(false);
        to.doc.body.append(source);
        source.getBoundingClientRect = () => new DOMRect(0, 0, 149, 60);
        vi.mocked(to.view.requestAnimationFrame).mockImplementationOnce(() => { throw Error("clock failed"); });
        expect(() => capture.setActive!(true)).toThrow("clock failed");
        capture.setActive!(true);
        to.flush();
        expect(widths).toEqual([100, 149]);
    } finally {
        capture.destroy();
    }
});
