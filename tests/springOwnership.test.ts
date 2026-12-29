import { afterEach, expect, it, vi } from "vitest";
import { createInteractiveSpring, type SpringController, type SpringFrame } from "../src/core/spring.js";
import { buildSpringPropagator, quantizeSpringDtSeconds, stepSpring, stepSpringInPlace } from "../src/motion/index.js";

const controllers: SpringController[] = [];

function spring(frame: (frame: SpringFrame) => void, rest = () => {}) {
    const controller = createInteractiveSpring(frame, rest);
    controllers.push(controller);
    return controller;
}

afterEach(() => {
    for (const controller of controllers.splice(0)) controller.destroy();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

function clock() {
    const pending = new Map<number, FrameRequestCallback>();
    let id = 0;
    vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => {
        pending.set(++id, fn);
        return id;
    });
    vi.stubGlobal("cancelAnimationFrame", (key: number) => pending.delete(key));
    return {
        pending,
        advance(now: number) {
            const batch = [...pending.values()];
            pending.clear();
            for (const fn of batch) fn(now);
        },
    };
}

it("reschedules a running controller on a replacement clock and ignores late frames", () => {
    const old = clock();
    const frames: number[] = [];
    const controller = spring(f => frames.push(f.dragX));
    controller.press();
    const late = old.pending.get(1)!;
    const current = clock();
    const unrelated = vi.fn();
    requestAnimationFrame(unrelated);
    controller.setDrag(10, 0, true);
    expect(current.pending.size).toBe(2);
    expect(old.pending.size).toBe(0);
    late(10);
    expect(frames).toEqual([]);
    current.advance(20);
    expect(unrelated).toHaveBeenCalledOnce();
    expect(frames).toEqual([10]);
    expect(current.pending.size).toBe(1);
});

it("leaves other clocks' matching request IDs alone when the last controller stops", () => {
    const old = clock();
    const controller = spring(() => {});
    controller.press();
    const current = clock();
    requestAnimationFrame(() => {});
    controller.destroy();
    expect(current.pending.size).toBe(1);
    expect(old.pending.size).toBe(0);
});

it("uses elapsed time from a zero clock origin consistently with both motion APIs", () => {
    const raf = clock();
    vi.spyOn(performance, "now").mockReturnValue(0);
    const scales: number[] = [];
    spring(f => scales.push(f.scaleX)).press();
    raf.advance(8);
    const params = { stiffness: 720, gamma: 21.5 };
    const step = stepSpring(0, 0, -0.024, 0.008, params);
    const state = new Float64Array(2);
    stepSpringInPlace(state, 0, -0.024, buildSpringPropagator(0.008, params));
    expect(state[0]).toBe(step.value);
    expect(scales[0]).toBeCloseTo(1 + step.value * 1.04, 12);
});

it("delivers one rest after a reduced-motion subscriber retargets drag", () => {
    const rest = vi.fn();
    const frames: number[] = [];
    const controller = spring(f => {
        frames.push(f.dragX);
        if (f.dragX === 10) controller.setDrag(20, 0);
    }, rest);
    controller.setReducedMotion(true);
    rest.mockClear();
    controller.setDrag(10, 0);
    expect(frames).toEqual([10, 20]);
    expect(rest).toHaveBeenCalledOnce();
});

it("does not recursively emit a reduced-motion release echoed by a subscriber", () => {
    let frames = 0;
    const controller = spring(() => {
        if (++frames < 5) controller.release();
    });
    controller.setReducedMotion(true);
    controller.setDrag(10, 0);
    expect(frames).toBe(1);
});

it("does not notify the rest subscriber again when it disposes its own controller", () => {
    const raf = clock();
    let controller: SpringController;
    const rest = vi.fn(() => controller.destroy());
    controller = spring(() => {}, rest);
    controller.setDrag(10, 0, true);
    raf.advance(16);
    expect(rest).toHaveBeenCalledOnce();
    expect(raf.pending.size).toBe(0);
});

it("preserves the animated frame while a subscriber switches to reduced motion", () => {
    const raf = clock();
    const before: number[] = [];
    const after: number[] = [];
    const controller = spring(frame => {
        before.push(frame.scaleX);
        if (before.length === 1) controller.setReducedMotion(true);
        after.push(frame.scaleX);
    });
    controller.press();
    raf.advance(performance.now() + 16);
    expect(before).toHaveLength(2);
    expect(before[0]).toBeLessThan(1);
    expect(after).toEqual(before);
    expect(raf.pending.size).toBe(0);
});

it("finishes a pending drag and release if the frame clock disappears", () => {
    const raf = clock();
    const frames: number[] = [];
    const rest = vi.fn();
    const controller = spring(frame => frames.push(frame.dragX), rest);
    controller.press();
    controller.setDrag(35, 0);
    raf.advance(performance.now() + 16);
    vi.stubGlobal("requestAnimationFrame", undefined);
    controller.release();
    expect(frames[frames.length - 1]).toBe(35);
    expect(rest).toHaveBeenCalledOnce();
    expect(raf.pending.size).toBe(0);
});

it("takes one capped step after a suspended clock and stops scheduling at rest", () => {
    const raf = clock();
    vi.spyOn(performance, "now").mockReturnValue(100);
    const frames: number[] = [];
    const rest = vi.fn();
    const controller = spring(frame => frames.push(frame.dragX), rest);
    controller.setDrag(50, 0);
    raf.advance(60_100);
    const dt = quantizeSpringDtSeconds(60_000);
    expect(dt).toBe(0.032);
    const expected = stepSpring(0, 0, 50, dt, { stiffness: 920, gamma: 28 });
    expect(frames).toEqual([expected.value]);
    for (let i = 1; i <= 100 && raf.pending.size; i++) {
        expect(raf.pending.size).toBe(1);
        raf.advance(60_100 + i * 16);
    }
    expect(frames[frames.length - 1]).toBe(50);
    expect(rest).toHaveBeenCalledOnce();
    expect(raf.pending.size).toBe(0);
});
