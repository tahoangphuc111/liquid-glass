import { afterEach, expect, it, vi } from "vitest";
import { createLiteScene } from "../src/core/liteScene.js";
import {
    observeElementVisibility, observeSharedElementResize, resetObserverForTesting,
} from "../src/core/observer.js";

afterEach(() => {
    resetObserverForTesting();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    document.body.replaceChildren();
});

function mockVisibility() {
    let emit!: IntersectionObserverCallback;
    const observe = vi.fn();
    const disconnect = vi.fn();
    vi.stubGlobal("IntersectionObserver", class {
        constructor(callback: IntersectionObserverCallback) { emit = callback; }
        observe = observe;
        unobserve() {}
        disconnect = disconnect;
    });
    return {
        observe, disconnect,
        report(target: Element, isIntersecting: boolean) {
            emit([{ target, isIntersecting } as IntersectionObserverEntry], {} as IntersectionObserver);
        },
    };
}

it("keeps a rebound Lite scene paused while a peer still observes the offscreen element", async () => {
    vi.useFakeTimers();
    const observer = mockVisibility();
    const target = document.body.appendChild(document.createElement("button"));
    const canvas = document.createElement("canvas");
    const context = { drawImage: vi.fn(), clearRect: vi.fn() };
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as unknown as CanvasRenderingContext2D);
    vi.spyOn(target, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 120, 40));
    const stopPeer = observeElementVisibility(target, () => {});
    const first = createLiteScene(target, canvas, null, null)!;
    observer.report(target, false);
    first.destroy();
    const scene = createLiteScene(target, canvas, null, null)!;
    try {
        expect(observer.observe).toHaveBeenCalledOnce();
        await vi.advanceTimersByTimeAsync(32);
        scene.invalidate();
        await vi.advanceTimersByTimeAsync(32);
        expect(context.drawImage).not.toHaveBeenCalled();
        observer.report(target, true);
        await vi.advanceTimersByTimeAsync(32);
        expect(context.drawImage).toHaveBeenCalledOnce();
    } finally {
        scene.destroy();
        stopPeer();
    }
    expect(observer.disconnect).toHaveBeenCalledOnce();
});

it("isolates failures and skips canceled or superseded visibility replays", async () => {
    const observer = mockVisibility();
    const target = document.createElement("div");
    const error = new Error("visibility");
    const report = vi.spyOn(console, "error").mockImplementation(() => {});
    const canceled = vi.fn();
    const active = vi.fn();
    const first = observeElementVisibility(target, () => {});
    observer.report(target, false);
    observeElementVisibility(target, canceled)();
    const stopFailed = observeElementVisibility(target, () => { throw error; });
    const stopActive = observeElementVisibility(target, active);
    await Promise.resolve();
    expect(canceled).not.toHaveBeenCalled();
    expect(report).toHaveBeenCalledExactlyOnceWith(expect.any(String), error);
    expect(active).toHaveBeenCalledExactlyOnceWith(false);
    stopFailed();
    const late = vi.fn();
    const stopLate = observeElementVisibility(target, late);
    observer.report(target, true);
    await Promise.resolve();
    expect(late).toHaveBeenCalledExactlyOnceWith(true);
    expect(active.mock.calls).toEqual([[false], [true]]);
    stopActive();
    stopLate();
    first();
    expect(observer.disconnect).toHaveBeenCalledOnce();
});

it.each(["resize", "visibility"])("rolls back a partially registered %s target without disconnecting live peers", kind => {
    const observed = new Set<Element>();
    const a = document.createElement("div");
    const b = document.createElement("div");
    const error = new Error("observe failed");
    let emit!: (entries: { target: Element; isIntersecting: boolean }[]) => void;
    let fail = true;
    const subscribe = kind === "resize" ? observeSharedElementResize : observeElementVisibility;
    vi.stubGlobal(kind === "resize" ? "ResizeObserver" : "IntersectionObserver", class {
        constructor(callback: typeof emit) { emit = callback; }
        observe(target: Element) {
            observed.add(target);
            if (target === b && fail) throw error;
        }
        unobserve(target: Element) { observed.delete(target); }
        disconnect() { observed.clear(); }
    });
    const peer = vi.fn();
    const stop = subscribe(a, peer);
    expect(() => subscribe(b, () => {})).toThrow(error);
    expect(observed.has(b)).toBe(false);
    expect(observed.has(a)).toBe(true);
    fail = false;
    const retry = vi.fn();
    const stopRetry = subscribe(b, retry);
    emit([{ target: a, isIntersecting: true }, { target: b, isIntersecting: true }]);
    expect(peer).toHaveBeenCalledOnce();
    expect(retry).toHaveBeenCalledOnce();
    stop();
    stopRetry();
    expect(observed.size).toBe(0);
});
