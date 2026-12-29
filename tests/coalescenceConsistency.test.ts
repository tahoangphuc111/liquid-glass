import { afterEach, describe, expect, it, vi } from "vitest";
import {
    clearCoalescenceGeometry, collectCoalescenceSnapshot, registerCoalescenceParticipant,
    resetCoalescenceForTesting, syncCoalescenceGeometry,
} from "../src/core/coalescence.js";

function surface(left: number) {
    const element = document.createElement("div");
    const notify = vi.fn();
    const release = registerCoalescenceParticipant({ element, notifyPeerUpdate: notify, readBounds: () => null });
    const sync = (x: number, notifyPeers = true) =>
        syncCoalescenceGeometry(element, x, 0, 40, 40, 10, 10, 0, notifyPeers);
    sync(left, false);
    const peers = () => collectCoalescenceSnapshot(element).peers.map(peer => peer.relCenterX);
    return { element, notify, release, sync, peers };
}

function pendingRead(onRead: () => void) {
    const readBounds = vi.fn(() => {
        onRead();
        return null;
    });
    registerCoalescenceParticipant({ element: document.createElement("div"), notifyPeerUpdate() {}, readBounds });
    return readBounds;
}

afterEach(resetCoalescenceForTesting);

describe.each([0, 16])("coalescence notifications with %i distant surfaces", extra => {
    function setup() {
        const subject = surface(0);
        const mover = surface(600);
        for (let i = 0; i < extra; i++) surface(4000 + 256 * i);
        return { subject, mover };
    }

    it("publishes an incoming top-four peer before a pending layout read reenters collection", () => {
        const { subject, mover } = setup();
        for (const x of [50, 55, 60, 65]) surface(x);
        expect(subject.peers()).toEqual([50, 55, 60, 65]);
        let observed: number[] | undefined;
        const read = pendingRead(() => { observed = subject.peers(); });

        mover.sync(45);

        expect(observed).toEqual([45, 50, 55, 60]);
        expect(subject.peers()).toEqual(observed);
        expect(subject.notify).toHaveBeenCalledOnce();
        expect(read).toHaveBeenCalledOnce();
    });

    it("does not strand a cached empty result when an unrelated layout read throws", () => {
        const { subject, mover } = setup();
        expect(subject.peers()).toEqual([]);
        const read = pendingRead(() => {});
        read.mockImplementationOnce(() => { throw new Error("layout"); });

        expect(() => mover.sync(45)).toThrow("layout");
        expect(subject.peers()).toEqual([45]);
        expect(read).toHaveBeenCalledTimes(2);
        mover.sync(45);
        expect(subject.notify).toHaveBeenCalledOnce();
    });

    it("retries a radius-only change after layout fails even with identical bounds", () => {
        const { subject, mover } = setup();
        mover.sync(45, false);
        const radius = () => collectCoalescenceSnapshot(subject.element).peers[0]?.radius;
        expect(radius()).toBe(10);
        const read = pendingRead(() => {});
        read.mockImplementationOnce(() => { throw new Error("layout"); });
        const update = () => syncCoalescenceGeometry(mover.element, 45, 0, 40, 40, 15, 10);

        expect(update).toThrow("layout");
        expect(radius()).toBe(15);
        update();
        update();
        expect(subject.notify).toHaveBeenCalledOnce();
    });

    it("uses only the final destination when a nested sync supersedes a move", () => {
        const { subject, mover } = setup();
        const destination = surface(240);
        pendingRead(() => mover.sync(285));

        mover.sync(45);

        expect(subject.notify).not.toHaveBeenCalled();
        expect(destination.notify).toHaveBeenCalledOnce();
        expect(destination.peers()).toEqual([45]);
        expect(mover.notify).not.toHaveBeenCalled();
    });

    it("does not send an arrival for geometry cleared during layout", () => {
        const { subject, mover } = setup();
        pendingRead(() => clearCoalescenceGeometry(mover.element));

        mover.sync(45);

        expect(subject.notify).not.toHaveBeenCalled();
        expect(subject.peers()).toEqual([]);
    });
});

it("notifies peers registered during a layout read that retired the spatial grid", () => {
    const mover = surface(600);
    const retiring = surface(1000);
    for (let i = 0; i < 13; i++) surface(4000 + 256 * i);
    let added: ReturnType<typeof surface> | undefined;
    pendingRead(() => {
        retiring.release();
        added = surface(0);
    });

    mover.sync(45);

    expect(added?.notify).toHaveBeenCalledOnce();
    expect(added?.peers()).toEqual([45]);
});
