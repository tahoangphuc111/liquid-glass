import { afterEach, describe, expect, it, vi } from "vitest";
import {
    observeElementVisibility, observeSharedElementResize, resetObserverForTesting,
    subscribeBatteryChanges, subscribeSharedWindowScroll,
} from "../src/core/observer.js";

afterEach(() => {
    resetObserverForTesting();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

function mockResize() {
    const callbacks: ResizeObserverCallback[] = [];
    const observe = vi.fn();
    const unobserve = vi.fn();
    vi.stubGlobal("ResizeObserver", class {
        constructor(callback: ResizeObserverCallback) { callbacks.push(callback); }
        observe = observe;
        unobserve = unobserve;
        disconnect() {}
    });
    return {
        emit(target: Element) {
            callbacks.at(-1)!([{ target } as ResizeObserverEntry], {} as ResizeObserver);
        },
        observe, unobserve,
    };
}

describe("shared listener ownership", () => {
    it("keeps duplicate subscriptions independent and does not pick up new subscribers mid-resize", () => {
        const observer = mockResize();
        const target: Element = document.createElement("div");
        const late = vi.fn();
        let stopLate: (() => void) | undefined;
        const first = vi.fn().mockImplementationOnce(() => { stopLate = observeSharedElementResize(target, late); });
        const stopOne = observeSharedElementResize(target, first);
        const stopTwo = observeSharedElementResize(target, first);
        stopOne();
        observer.emit(target);
        expect(first).toHaveBeenCalledOnce();
        expect(late).not.toHaveBeenCalled();
        observer.emit(target);
        expect(late).toHaveBeenCalledOnce();
        stopTwo();
        stopLate?.();
        expect(observer.unobserve).toHaveBeenCalledOnce();
    });

    it("releases the target when replay throws before returning a handle", () => {
        const observer = mockResize();
        const target: Element = document.createElement("div");
        const stop = observeSharedElementResize(target, () => {});
        observer.emit(target);
        expect(() => observeSharedElementResize(target, () => { throw new Error("replay"); }, true)).toThrow("replay");
        stop();
        expect(observer.unobserve).toHaveBeenCalledWith(target);
    });

    it("retries observation after a failed registration", () => {
        const observer = mockResize();
        const target: Element = document.createElement("div");
        observer.observe.mockImplementationOnce(() => { throw new Error("resize"); });
        expect(() => observeSharedElementResize(target, () => {})).toThrow("resize");
        observeSharedElementResize(target, () => {})();
        expect(observer.observe).toHaveBeenCalledTimes(2);
    });

    it("does not dispatch the current visibility change to new listeners", () => {
        let emit!: IntersectionObserverCallback;
        vi.stubGlobal("IntersectionObserver", class {
            constructor(cb: IntersectionObserverCallback) { emit = cb; }
            observe() {}
            unobserve() {}
            disconnect() {}
        });
        const target: Element = document.createElement("div");
        const late = vi.fn();
        let stopLate: (() => void) | undefined;
        const stop = observeElementVisibility(target, () => { stopLate = observeElementVisibility(target, late); });
        emit([{ target, isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
        stop();
        stopLate?.();
        expect(late).not.toHaveBeenCalled();
    });

    it("isolates native scroll registrations by window and releases the final one", () => {
        const frame = document.body.appendChild(document.createElement("iframe"));
        const view = frame.contentWindow!;
        const add = vi.spyOn(view, "addEventListener");
        const remove = vi.spyOn(view, "removeEventListener");
        const listener = vi.fn();
        const a = subscribeSharedWindowScroll(listener, view);
        const b = subscribeSharedWindowScroll(listener, view);
        try {
            window.dispatchEvent(new Event("scroll"));
            expect(listener).not.toHaveBeenCalled();
            view.dispatchEvent(new Event("scroll"));
            expect(listener).toHaveBeenCalledTimes(2);
            expect(add).toHaveBeenCalledOnce();
            a();
            expect(remove).not.toHaveBeenCalled();
            b();
            expect(remove).toHaveBeenCalledWith("scroll", add.mock.calls[0]![1], true);
        } finally {
            a();
            b();
            frame.remove();
        }
    });

    it("isolates scroll listeners and removes only the requested registration", () => {
        vi.spyOn(console, "error").mockImplementation(() => {});
        const listener = vi.fn();
        const first = subscribeSharedWindowScroll(listener);
        const second = subscribeSharedWindowScroll(listener);
        first();
        window.dispatchEvent(new Event("scroll"));
        second();
        expect(listener).toHaveBeenCalledOnce();
    });

    it("recovers from synchronous battery access failures", async () => {
        const getBattery = vi.fn().mockImplementationOnce(() => { throw new Error("unavailable"); })
            .mockResolvedValue(Object.assign(new EventTarget(), { level: 0.9, charging: true }));
        vi.stubGlobal("navigator", { getBattery });
        const stop = subscribeBatteryChanges(() => {});
        const stopRetry = subscribeBatteryChanges(() => {});
        await Promise.resolve();
        stop();
        stopRetry();
        expect(getBattery).toHaveBeenCalledTimes(2);
    });
});

describe("observer replacement", () => {
    it("keeps the previous observer live until all targets migrate and retries a failed migration", () => {
        const a = document.createElement("div");
        const b = document.createElement("div");
        const original = mockResize();
        const onResize = vi.fn();
        const stop = observeSharedElementResize(a, onResize);
        const replacement = mockResize();
        replacement.observe.mockImplementationOnce(() => { throw new Error("bad polyfill"); });
        expect(() => observeSharedElementResize(b, () => {})).toThrow("bad polyfill");
        original.emit(a);
        expect(onResize).toHaveBeenCalledOnce();
        const stopB = observeSharedElementResize(b, () => {});
        expect(replacement.observe).toHaveBeenCalledTimes(3);
        original.emit(a);
        expect(onResize).toHaveBeenCalledOnce();
        replacement.emit(a);
        expect(onResize).toHaveBeenCalledTimes(2);
        stopB();
        stop();
    });

    it("drops late visibility records and skips a peer cancelled during dispatch", () => {
        const callbacks: IntersectionObserverCallback[] = [];
        const install = () => vi.stubGlobal("IntersectionObserver", class {
            constructor(callback: IntersectionObserverCallback) { callbacks.push(callback); }
            observe() {}
            unobserve() {}
            disconnect() {}
        });
        install();
        const target: Element = document.createElement("button");
        const first = vi.fn(() => stopPeer());
        const peer = vi.fn();
        const stop = observeElementVisibility(target, first);
        const stopPeer = observeElementVisibility(target, peer);
        install();
        const stopNew = observeElementVisibility(target, peer);
        const record = { target, isIntersecting: true } as IntersectionObserverEntry;
        callbacks[0]!([record], {} as IntersectionObserver);
        expect(first).not.toHaveBeenCalled();
        callbacks[1]!([record], {} as IntersectionObserver);
        expect(first).toHaveBeenCalledOnce();
        expect(peer).toHaveBeenCalledOnce();
        stopNew();
        stop();
    });
});
