import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createInteractiveSpring, inSpringTick, type SpringController, type SpringFrame } from "../src/core/spring.js";

describe("shared spring scheduler", () => {
    const callbacks = new Map<number, FrameRequestCallback>();
    const springs: SpringController[] = [];
    let requests: number;
    let now: number;

    beforeEach(() => {
        requests = 0;
        now = 1000;
        vi.spyOn(performance, "now").mockImplementation(() => now);
        vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation((callback) => {
            callbacks.set(++requests, callback);
            return requests;
        });
        vi.spyOn(globalThis, "cancelAnimationFrame").mockImplementation((id) => {
            callbacks.delete(id);
        });
    });

    afterEach(() => {
        for (const spring of springs) spring.destroy();
        springs.length = 0;
        callbacks.clear();
        vi.restoreAllMocks();
    });

    function spring(onFrame: (frame: SpringFrame) => void, onRest: () => void = () => {}) {
        const controller = createInteractiveSpring(onFrame, onRest);
        springs.push(controller);
        return controller;
    }

    function advance() {
        expect(callbacks.size).toBe(1);
        const [id, callback] = callbacks.entries().next().value!;
        callbacks.delete(id);
        now += 16;
        callback(now);
    }

    it("delivers an immediate drag retargeted by its own settling frame before resting", () => {
        const offsets: number[] = [];
        const rest = vi.fn();
        const controller = spring(({ dragX }) => {
            offsets.push(dragX);
            if (dragX === 10) controller.setDrag(20, 0, true);
        }, rest);
        controller.setDrag(10, 0, true);
        advance();
        expect(rest).not.toHaveBeenCalled();
        advance();
        expect(offsets).toEqual([10, 20]);
        expect(rest).toHaveBeenCalledOnce();
        expect(callbacks.size).toBe(0);
    });

    it("keeps an animated press requested by the last frame of a drag", () => {
        const glow: number[] = [];
        const controller = spring((frame) => {
            glow.push(frame.glow);
            controller.press();
        });
        controller.setDrag(10, 0, true);
        advance();
        advance();
        expect(glow[1]).toBeGreaterThan(0);
        for (let i = 0; i < 100 && callbacks.size; i++) advance();
        expect(callbacks.size).toBe(0);
    });

    it.each(["frame", "rest"])("continues the batch after a %s callback throws", (phase) => {
        const failure = new Error("render failed");
        const failOnce = vi.fn().mockImplementationOnce(() => { throw failure; });
        const failed = spring(phase === "frame" ? failOnce : () => {}, phase === "rest" ? failOnce : undefined);
        const peerFrame = vi.fn();
        const peer = spring(peerFrame);
        if (phase === "frame") failed.press();
        else failed.setDrag(1, 0, true);
        peer.press();

        expect(advance).toThrow(failure);
        expect(inSpringTick).toBe(false);
        expect(peerFrame).toHaveBeenCalledOnce();
        advance();
        expect(peerFrame).toHaveBeenCalledTimes(2);
        expect(failOnce).toHaveBeenCalledOnce();
        peer.destroy();
        expect(callbacks.size).toBe(0);
        failed.setDrag(2, 0, true);
        advance();
        expect(failOnce).toHaveBeenCalledTimes(2);
    });

    it("does not deliver rest twice when the last frame destroys its own controller", () => {
        const rest = vi.fn();
        const controller = spring(() => controller.destroy(), rest);
        controller.setDrag(1, 0, true);
        advance();
        expect(rest).toHaveBeenCalledOnce();
        controller.setReducedMotion(true);
        expect(rest).toHaveBeenCalledOnce();
        expect(callbacks.size).toBe(0);
    });

    it("defers a stopped and restarted peer and skips cancelled additions", () => {
        const order: string[] = [];
        const peer = spring(() => order.push("peer"));
        const cancelled = spring(() => order.push("cancelled"));
        const first = spring(() => {
            order.push("first");
            peer.setReducedMotion(true);
            peer.setReducedMotion(false);
            peer.press();
            cancelled.press();
            cancelled.destroy();
        });
        first.setDrag(1, 0, true);
        peer.setTilt(0.5, 0);
        advance();
        expect(order).toEqual(["first"]);
        advance();
        expect(order).toEqual(["first", "peer"]);
        peer.destroy();
        expect(callbacks.size).toBe(0);
    });

    it("steps a large batch once per frame and defers new drivers until the next frame", () => {
        const count = 2048;
        const visits = new Uint8Array(count);
        const added = vi.fn();
        const late = spring(added);
        for (let i = 0; i < count; i++) {
            spring(() => {
                visits[i]++;
                if (i === 0) late.setDrag(5, 0, true);
            }).setDrag(1, 0, true);
        }
        expect(requests).toBe(1);
        advance();
        expect(visits.every((value) => value === 1)).toBe(true);
        expect(added).not.toHaveBeenCalled();
        advance();
        expect(added).toHaveBeenCalledOnce();
        expect(requests).toBe(2);
        expect(callbacks.size).toBe(0);
    });
});
