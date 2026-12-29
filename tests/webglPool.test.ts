import { afterEach, describe, expect, it } from "vitest";
import * as pool from "../src/core/webglPool.js";
import type { WebglPoolEntry } from "../src/core/webglPool.js";

afterEach(pool.resetWebglPoolForTesting);

describe("WebGL standby priority", () => {
    it("retains original recency across evictions and moves a reappearing slot to the front", () => {
        pool.setMaxActiveWebglContextsForTesting(1);
        const restored: string[] = [];
        function join(name: string, evict = false) {
            const slot: WebglPoolEntry = {
                token: Symbol(name), lastUsedOrder: 0, isVisible: true, evictToCss() {},
                restoreWebgl() {
                    restored.push(name);
                    pool.acquireWebglSlot(slot, false);
                },
            };
            pool.acquireWebglSlot(slot, evict);
            return slot;
        }
        const first = join("first");
        const second = join("second");
        const third = join("third");
        const fourth = join("fourth", true);
        const fifth = join("fifth");
        pool.updateWebglSlotVisibility(second, false);
        pool.updateWebglSlotVisibility(second, true);
        pool.releaseWebglSlot(third);
        pool.releaseWebglSlot(fourth);
        pool.releaseWebglSlot(second);
        pool.releaseWebglSlot(fifth);
        expect(restored).toEqual(["second", "fifth", "first"]);
        pool.releaseWebglSlot(first);
        expect(pool.getWebglPoolStats()).toMatchObject({ activeCount: 0, standbyCount: 0 });
    });

    it("does not re-read all the waiting entries on every failed restoration", () => {
        pool.setMaxActiveWebglContextsForTesting(1);
        let reads = 0;
        const entries = Array.from({ length: 257 }, () => ({
            token: Symbol(), lastUsedOrder: 0, get isVisible() { ++reads; return true; },
            restoreWebgl() {}, evictToCss() {},
        }));
        for (const entry of entries) pool.acquireWebglSlot(entry, false);
        reads = 0;
        pool.releaseWebglSlot(entries[0]!);
        expect(pool.getWebglPoolStats().standbyCount).toBe(0);
        expect(reads).toBeLessThan(3 * entries.length);
    });
});

describe("reentrant context changes", () => {
    const slot = (): WebglPoolEntry => ({
        token: Symbol(), lastUsedOrder: 0, isVisible: true, evictToCss() {}, restoreWebgl() {},
    });

    it("keeps a restored slot exclusively active after a nested acquisition", () => {
        pool.setMaxActiveWebglContextsForTesting(1);
        const old = slot(), next = slot();
        old.evictToCss = () => { expect(pool.acquireWebglSlot(next)).toBe(true); };
        pool.acquireWebglSlot(old);
        expect(pool.acquireWebglSlot(next, true)).toBe(true);
        expect(pool.isWebglSlotOnStandby(next)).toBe(false);
        expect(pool.getWebglPoolStats()).toMatchObject({ activeCount: 1, standbyCount: 1 });
    });

    it("cancels an unrecorded acquisition released by the evicted peer", () => {
        pool.setMaxActiveWebglContextsForTesting(1);
        const current = slot(), next = slot();
        current.evictToCss = () => pool.releaseWebglSlot(next);
        current.restoreWebgl = () => { pool.acquireWebglSlot(current); };
        pool.acquireWebglSlot(current);
        expect(pool.acquireWebglSlot(next, true)).toBe(false);
        expect(pool.getWebglPoolStats()).toMatchObject({ activeCount: 1, standbyCount: 0 });
        pool.releaseWebglSlot(current);
        expect(pool.getWebglPoolStats().activeCount).toBe(0);
    });

    it("continues promoting when a peer's restore callback fails", () => {
        pool.setMaxActiveWebglContextsForTesting(1);
        const current = slot(), waiting = slot(), broken = slot();
        broken.restoreWebgl = () => { throw new Error("restore"); };
        waiting.restoreWebgl = () => { pool.acquireWebglSlot(waiting); };
        for (const item of [current, waiting, broken]) pool.acquireWebglSlot(item, false);
        expect(() => pool.releaseWebglSlot(current)).toThrow("restore");
        expect(pool.getWebglPoolStats()).toMatchObject({ activeCount: 1, standbyCount: 0 });
        expect(pool.isWebglSlotOnStandby(waiting)).toBe(false);
    });

    it("rolls back a failed eviction and propagates the callback error", () => {
        pool.setMaxActiveWebglContextsForTesting(1);
        const current = slot(), next = slot();
        current.evictToCss = () => { throw new Error("onEngineChange"); };
        current.restoreWebgl = () => { pool.acquireWebglSlot(current); };
        pool.acquireWebglSlot(current);
        expect(() => pool.acquireWebglSlot(next, true)).toThrow("onEngineChange");
        expect(pool.getWebglPoolStats()).toMatchObject({ activeCount: 1, standbyCount: 0 });
        expect(pool.isWebglSlotOnStandby(current)).toBe(false);
        pool.releaseWebglSlot(current);
        expect(pool.getWebglPoolStats()).toMatchObject({ activeCount: 0, standbyCount: 0 });
    });
});
