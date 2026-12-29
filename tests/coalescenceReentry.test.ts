import { afterEach, describe, expect, it, vi } from "vitest";
import {
    clearCoalescenceGeometry, collectCoalescenceSnapshot, registerCoalescenceParticipant,
    resetCoalescenceForTesting, syncCoalescenceGeometry,
} from "../src/core/coalescence.js";

function surface(left: number, onRead?: () => void) {
    const element = document.createElement("div");
    const readBounds = vi.fn(() => {
        onRead?.();
        return { left, top: 64, width: 40, height: 40, radius: 10, bezel: 10 };
    });
    const release = registerCoalescenceParticipant({ element, readBounds, notifyPeerUpdate() {} });
    const sync = (x: number) => syncCoalescenceGeometry(element, x, 64, 40, 40, 10, 10, 0, false);
    if (!onRead) sync(left);
    const peers = () => collectCoalescenceSnapshot(element).peers.map(peer => peer.relCenterX);
    return { element, readBounds, release, sync, peers };
}

describe("coalescence snapshot reentry during layout", () => {
    afterEach(resetCoalescenceForTesting);

    it("keeps the outer selection intact when a lazy peer collects another cluster", () => {
        const subject = surface(0);
        surface(50);
        const distant = surface(500);
        surface(565);
        const lazy = surface(45, () => {
            expect(distant.peers()).toEqual([65]);
        });

        expect(subject.peers()).toEqual([45, 50]);
        expect(subject.peers()).toEqual([45, 50]);
        expect(lazy.readBounds).toHaveBeenCalledOnce();
    });

    it("reranks earlier candidates after a silent move during layout", () => {
        const subject = surface(0);
        const leaving = surface(45);
        const entering = surface(500);
        for (const x of [50, 55, 60, 65]) surface(x);
        surface(800, () => {
            leaving.sync(500);
            entering.sync(48);
        });

        expect(subject.peers()).toEqual([48, 50, 55, 60]);
        expect(subject.peers()).toEqual([48, 50, 55, 60]);
    });

    it("does not keep a peer released during a later measurement", () => {
        const subject = surface(0);
        const retired = surface(45);
        surface(55, retired.release);

        expect(subject.peers()).toEqual([55]);
        expect(subject.peers()).toEqual([55]);
    });

    it("switches to the live participants if a read retires the grid", () => {
        const subject = surface(0);
        const moving = surface(500);
        const retired = surface(4000);
        for (let i = 0; i < 12; i++) surface(5000 + i * 256);
        surface(800, () => {
            retired.release();
            moving.sync(45);
        });

        expect(subject.peers()).toEqual([45]);
    });

    describe.each([0, 16])("with %i extra surfaces", extra => {
        function setup() {
            const subject = surface(0);
            surface(45);
            for (let i = 0; i < extra; i++) surface(4000 + i * 256);
            return subject;
        }

        it("uses the subject's new position for selection and the cached result", () => {
            const subject = setup();
            surface(550, () => subject.sync(500));

            expect(subject.peers()).toEqual([50]);
            expect(subject.peers()).toEqual([50]);
        });

        it("does not attach peers to a subject released during measurement", () => {
            const subject = setup();
            surface(50, subject.release);

            expect(subject.peers()).toEqual([]);
        });

        it("respects a clear during the peer's own bounds read", () => {
            const subject = setup();
            const lazy = surface(50, () => clearCoalescenceGeometry(lazy.element));

            expect(subject.peers()).toEqual([45]);
            lazy.sync(50);
            expect(subject.peers()).toEqual([45, 50]);
            expect(lazy.readBounds).toHaveBeenCalledOnce();
        });

        it("does not overwrite an explicit collapse with the pending measurement", () => {
            const subject = setup();
            const lazy = surface(50, () => {
                syncCoalescenceGeometry(lazy.element, 50, 64, 0, 0, 10, 10, 0, false);
            });

            expect(subject.peers()).toEqual([45]);
        });
    });
});
