import { afterEach, expect, it, vi } from "vitest";
import { createInteractiveSpring, type SpringController, type SpringFrame } from "../src/core/spring.js";
import { buildSpringPropagator, stepSpring, stepSpringInPlace } from "../src/motion/index.js";

const controllers: SpringController[] = [];

function spring(onFrame: (frame: SpringFrame) => void, onRest = () => {}) {
    const controller = createInteractiveSpring(onFrame, onRest);
    controllers.push(controller);
    return controller;
}

afterEach(() => {
    for (const controller of controllers.splice(0)) controller.destroy();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

function clock() {
    let now = 0;
    let requests = 0;
    const pending = new Map<number, FrameRequestCallback>();
    vi.spyOn(performance, "now").mockImplementation(() => now);
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
        pending.set(++requests, callback);
        return requests;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => pending.delete(id));
    return {
        pending,
        at(time: number) { now = time; },
        frame(time: number) {
            expect(pending.size).toBe(1);
            const [id, callback] = pending.entries().next().value!;
            pending.delete(id);
            now = time;
            callback(now);
        },
    };
}

const drag = { stiffness: 920, gamma: 28 };

it("only advances a new spring for time since it joined an active frame loop", () => {
    const raf = clock();
    const first: number[] = [];
    const second: number[] = [];
    spring(f => first.push(f.dragX)).setDrag(100, 0);
    raf.frame(16);
    raf.at(46);
    spring(f => second.push(f.dragX)).setDrag(100, 0);
    raf.frame(48);
    expect(first[1]).toBeCloseTo(stepSpring(0, 0, 100, 0.048, drag).value, 10);
    expect(second[0]).toBeCloseTo(stepSpring(0, 0, 100, 0.002, drag).value, 10);
    raf.frame(64);
    expect(second[1]).toBeCloseTo(stepSpring(0, 0, 100, 0.018, drag).value, 10);
});

it.each([60, 120, 240])("preserves 100 ms of motion at %i Hz across half-millisecond buckets", hz => {
    const raf = clock();
    const positions: number[] = [];
    spring(f => positions.push(f.dragX)).setDrag(100, 0);
    for (let i = 1; i <= hz / 10; i++) raf.frame(i * 1000 / hz);
    expect(positions).toHaveLength(hz / 10);
    expect(positions.at(-1)).toBeCloseTo(stepSpring(0, 0, 100, 0.1, drag).value, 9);
});

it("restores a held press and tilt when reduced motion ends without another pointer event", () => {
    const raf = clock();
    const frames: number[][] = [];
    const controller = spring(f => frames.push([f.scaleX, f.tiltHorizontal, f.dragX]));
    controller.setFreeDragMode?.(true);
    controller.setReducedMotion(true);
    controller.press();
    controller.setTilt(0.5, 0);
    controller.setDrag(20, 0);
    expect(frames.at(-1)).toEqual([1, 0, 20]);
    expect(raf.pending.size).toBe(0);
    controller.setReducedMotion(false);
    for (let i = 1; i <= 100 && raf.pending.size; i++) raf.frame(i * 16);
    expect(frames.at(-1)).toEqual([1 - 0.024 * 1.04, 0.5, 20]);
    expect(raf.pending.size).toBe(0);
});

it("finishes active drivers if the last scheduled frame runs after the clock disappears", () => {
    const raf = clock();
    const rest = vi.fn();
    const positions: number[] = [];
    const controller = spring(f => positions.push(f.dragX), rest);
    controller.setDrag(100, 0);
    vi.stubGlobal("requestAnimationFrame", undefined);
    raf.frame(16);
    expect(positions).toEqual([100]);
    expect(rest).toHaveBeenCalledOnce();
    expect(raf.pending.size).toBe(0);
});

it("lets a rest callback restore the clock and start a fresh animation", () => {
    const raf = clock();
    const request = requestAnimationFrame;
    const positions: number[] = [];
    const controller = spring(f => positions.push(f.dragX), () => {
        vi.stubGlobal("requestAnimationFrame", request);
        controller.setDrag(200, 0);
    });
    controller.setDrag(100, 0);
    vi.stubGlobal("requestAnimationFrame", undefined);
    raf.frame(16);
    expect(positions).toEqual([100]);
    raf.frame(32);
    expect(positions[1]).toBeCloseTo(stepSpring(100, 0, 200, 0.016, drag).value, 10);
});

it.each([0, 2])("keeps free drag independent of a distant target at gamma %i", gamma => {
    const params = { stiffness: 0, gamma };
    const dt = 0.125;
    const prop = buildSpringPropagator(dt, params);
    const expected = stepSpring(1, 4, 0, dt, params);
    const state = new Float64Array([1, 4]);
    const target = 1e18;
    const scalar = stepSpring(1, 4, target, dt, params);
    const settled = stepSpringInPlace(state, 0, target, prop);
    expect([scalar, { value: state[0], velocity: state[1], settled }]).toEqual([expected, expected]);
});
