import { afterEach, describe, expect, it, vi } from "vitest";
import {
    clearCoalescenceGeometry, collectCoalescenceSnapshot, registerCoalescenceParticipant,
    resetCoalescenceForTesting, syncCoalescenceGeometry,
} from "../src/core/coalescence.js";

const bounds = (left: number) => ({ left, top: 64, width: 40, height: 40, radius: 10, bezel: 10 });
function surface(left: number, lazy = false) {
    const element = document.createElement("div");
    const notify = vi.fn();
    const readBounds = vi.fn(() => bounds(left));
    const release = registerCoalescenceParticipant({ element, notifyPeerUpdate: notify, readBounds });
    const sync = (x: number, notify = true) => syncCoalescenceGeometry(element, x, 64, 40, 40, 10, 10, 0, notify);
    if (!lazy) sync(left, false);
    const peers = () => collectCoalescenceSnapshot(element).peers.map(p => p.relCenterX);
    return { element, notify, readBounds, release, sync, peers };
}

describe("coalescence membership", () => {
    afterEach(() => {
        resetCoalescenceForTesting();
        vi.restoreAllMocks();
    });

    it("keeps distant pairs cached during insert, first measurement, collapse and release", () => {
        const near = surface(100);
        const far = surface(8292);
        far.element.appendChild(document.createElement("span"));
        const contains = vi.spyOn(far.element, "contains");
        surface(8340);
        for (let i = 0; i < 20; i++) surface(12000 + i * 256);
        expect(near.peers()).toEqual([]);
        expect(far.peers()).toEqual([48]);
        for (const lazy of [false, true]) {
            const added = surface(142, lazy);
            expect(near.peers()).toEqual([42]);
            expect(far.peers()).toEqual([48]);
            clearCoalescenceGeometry(added.element);
            expect(near.peers()).toEqual([]);
            expect(far.peers()).toEqual([48]);
            added.sync(137);
            expect(near.peers()).toEqual([37]);
            added.release();
            expect(near.peers()).toEqual([]);
            expect(far.peers()).toEqual([48]);
        }
        expect(contains).toHaveBeenCalledOnce();
    });

    it.each([0, 20])("publishes all new memberships before calling a peer (%i extra surfaces)", n => {
        const left = surface(0);
        const right = surface(120);
        const moving = surface(600);
        for (let i = 0; i < n; i++) surface(4000 + i * 200);
        expect(left.peers()).toEqual([]);
        expect(right.peers()).toEqual([]);
        let observed: number[] | undefined;
        left.notify.mockImplementation(() => { observed = right.peers(); });
        moving.sync(60);
        expect(observed).toEqual([-60]);
        expect(left.peers()).toEqual([60]);
        moving.release();
        expect(observed).toEqual([]);
    });

    it("does not deliver queued notifications to a participant removed by an earlier callback", () => {
        const left = surface(0);
        const right = surface(120);
        const moving = surface(600);
        left.notify.mockImplementation(right.release);
        moving.sync(60);
        expect(left.notify).toHaveBeenCalledOnce();
        expect(right.notify).not.toHaveBeenCalled();
    });

    it("keeps unmeasured grid entries available after a transient layout exception", () => {
        const target = surface(100);
        for (let i = 0; i < 16; i++) surface(4000 + i * 200);
        const a = surface(145, true);
        const b = surface(153, true);
        a.readBounds.mockImplementationOnce(() => { throw new Error("layout"); });
        expect(target.peers).toThrow("layout");
        expect(target.peers()).toEqual([45, 53]);
        expect(a.readBounds).toHaveBeenCalledTimes(2);
        expect(b.readBounds).toHaveBeenCalledOnce();
    });

    it("does not put an unregistered participant back into the grid after measuring it", () => {
        const target = surface(100);
        for (let i = 0; i < 16; i++) surface(4000 + i * 200);
        const a = surface(145, true);
        a.readBounds.mockImplementationOnce(() => {
            a.release();
            return bounds(145);
        });
        expect(target.peers()).toEqual([]);
        target.sync(101);
        expect(target.peers()).toEqual([]);
    });
});
