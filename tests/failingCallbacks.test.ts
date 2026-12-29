import { afterEach, expect, it, vi } from "vitest";
import { onQualityTierChange } from "../src/diagnostics/index.js";
import {
    observeSharedElementResize, resetObserverForTesting, subscribeBatteryChanges,
} from "../src/core/observer.js";
import {
    addTierChangeListener, applyQualityTier, disconnectLoafTelemetry, initLoafTelemetry, notifyRenderPressure,
    qualityTier, recordJankFrame, removeTierChangeListener, resetTelemetryForTesting, setTierChangeCallback,
    subscribeRenderPressure,
} from "../src/core/telemetry.js";

afterEach(() => {
    resetObserverForTesting();
    setTierChangeCallback(null);
    resetTelemetryForTesting();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

it("never replays a queued tier change to a listener registered after the change", () => {
    const error = new Error("tier");
    const report = vi.spyOn(console, "error").mockImplementation(() => {});
    const persistent = vi.fn();
    const peer = vi.fn();
    onQualityTierChange(tier => {
        if (tier !== 1) return;
        applyQualityTier(2);
        stop();
        onQualityTierChange(peer);
        applyQualityTier(0);
        throw error;
    });
    const stop = onQualityTierChange(peer);
    onQualityTierChange(persistent);
    applyQualityTier(1);
    expect(report).toHaveBeenCalledWith(expect.any(String), error);
    expect(persistent.mock.calls).toEqual([[1, 0], [2, 1], [0, 2]]);
    expect(peer.mock.calls).toEqual([[0, 2]]);
});

it("does not let a removed tier registration deliver or cancel its replacement", () => {
    const peer = vi.fn();
    setTierChangeCallback(() => {
        removeTierChangeListener(peer);
        addTierChangeListener(peer);
        setTierChangeCallback(null);
    });
    const stop = addTierChangeListener(peer);
    applyQualityTier(1);
    stop();
    applyQualityTier(2);
    expect(peer.mock.calls).toEqual([[2, 1]]);
});

it("does not send a past transition to a reinstalled engine callback", () => {
    const replacement = vi.fn();
    setTierChangeCallback(replacement);
    onQualityTierChange(tier => {
        if (tier !== 1) return;
        applyQualityTier(2);
        setTierChangeCallback(null);
        setTierChangeCallback(replacement);
    });
    applyQualityTier(1);
    applyQualityTier(0);
    expect(replacement.mock.calls).toEqual([[1, 0], [0, 2]]);
});

it("ignores the rest of a disconnected frame batch and late records after restart", () => {
    vi.useFakeTimers();
    const emit: (() => void)[] = [];
    vi.stubGlobal("PerformanceObserver", class {
        static supportedEntryTypes = ["long-animation-frame"];
        constructor(callback: PerformanceObserverCallback) {
            emit.push(() => callback({
                getEntries: () => Array.from({ length: 6 }, (_, i) => ({ startTime: i * 100, duration: 96 })),
            } as PerformanceObserverEntryList, this as unknown as PerformanceObserver));
        }
        observe() {}
        disconnect() {}
    });
    initLoafTelemetry();
    const stop = onQualityTierChange(() => disconnectLoafTelemetry());
    emit[0]!();
    stop();
    expect(qualityTier).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
    initLoafTelemetry();
    emit[0]!();
    expect(qualityTier).toBe(1);
    emit[1]!();
    expect(qualityTier).toBe(2);
});

it.each(["jank", "recovery"])("keeps recovery paused after disconnect during %s", phase => {
    vi.useFakeTimers();
    initLoafTelemetry();
    if (phase === "recovery") [0, 100, 200, 300, 400, 500].forEach(recordJankFrame);
    const stop = onQualityTierChange(() => disconnectLoafTelemetry());
    if (phase === "recovery") vi.advanceTimersByTime(3000);
    else [0, 100, 200].forEach(recordJankFrame);
    stop();
    expect(qualityTier).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(4000);
    expect(qualityTier).toBe(1);
    initLoafTelemetry();
    vi.advanceTimersByTime(3000);
    expect(qualityTier).toBe(0);
});

it("keeps a replacement pressure subscription out of the current dispatch and safe from old stops", () => {
    const peer = vi.fn();
    const first = subscribeRenderPressure(() => {
        stop();
        subscribeRenderPressure(peer);
    });
    const stop = subscribeRenderPressure(peer);
    notifyRenderPressure();
    expect(peer).not.toHaveBeenCalled();
    first();
    stop();
    notifyRenderPressure();
    expect(peer).toHaveBeenCalledOnce();
});

it("reports failed pressure and battery callbacks while continuing to notify peers", async () => {
    const report = vi.spyOn(console, "error").mockImplementation(() => {});
    const error = new Error("listener");
    const fail = () => { throw error; };
    const peer = vi.fn();
    subscribeRenderPressure(fail);
    subscribeRenderPressure(peer);
    notifyRenderPressure();
    const battery = Object.assign(new EventTarget(), { level: 0.1, charging: false });
    vi.stubGlobal("navigator", { getBattery: async () => battery });
    const stop = subscribeBatteryChanges(fail);
    const stopPeer = subscribeBatteryChanges(peer);
    await Promise.resolve();
    stop();
    stopPeer();
    expect(peer).toHaveBeenCalledTimes(2);
    expect(report.mock.calls.map(call => call[1])).toEqual([error, error]);
});

it("does not cache or deliver an old resize after a peer removes and reobserves the target", () => {
    let emit!: ResizeObserverCallback;
    vi.stubGlobal("ResizeObserver", class {
        constructor(callback: ResizeObserverCallback) { emit = callback; }
        observe() {}
        unobserve() {}
        disconnect() {}
    });
    const a = document.createElement("div");
    const b = document.createElement("div");
    const peer = vi.fn();
    const emitSizes = (...targets: Element[]) => emit(
        targets.map(target => ({ target }) as ResizeObserverEntry), {} as ResizeObserver,
    );
    observeSharedElementResize(a, () => {
        stop();
        observeSharedElementResize(b, peer);
    });
    const stop = observeSharedElementResize(b, peer);
    emitSizes(a, b);
    const replay = vi.fn();
    observeSharedElementResize(b, replay, true);
    expect(peer).not.toHaveBeenCalled();
    expect(replay).not.toHaveBeenCalled();
    emitSizes(b);
    expect(peer).toHaveBeenCalledOnce();
    expect(replay).toHaveBeenCalledOnce();
});
