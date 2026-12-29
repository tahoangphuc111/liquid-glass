import { afterEach, describe, expect, it, vi } from "vitest";
import {
    clearCoalescenceGeometry,
    collectCoalescenceSnapshot,
    registerCoalescenceParticipant,
    resetCoalescenceForTesting,
    syncCoalescenceGeometry,
} from "../src/core/coalescence.js";
import { createLiquidGlass } from "../src/core/controller.js";

function addSurface(parent: Node, left: number) {
    const element = parent.appendChild(document.createElement("div"));
    const notify = vi.fn();
    registerCoalescenceParticipant({ element, notifyPeerUpdate: notify, readBounds: () => null });
    const sync = (x = left, notifyPeers = true) =>
        syncCoalescenceGeometry(element, x, 0, 40, 40, 10, 10, 0, notifyPeers);
    sync(left, false);
    const peers = () => collectCoalescenceSnapshot(element).peers.map(peer => peer.relCenterX);
    return { element, notify, sync, peers };
}

describe("coalescence after DOM moves", () => {
    afterEach(() => {
        resetCoalescenceForTesting();
        document.body.replaceChildren();
        vi.restoreAllMocks();
    });

    it("refreshes both surfaces when a wrapper moves into and out of a peer at identical bounds", () => {
        const panel = document.body.appendChild(document.createElement("div"));
        const wrapper = document.body.appendChild(document.createElement("section"));
        const child = wrapper.appendChild(document.createElement("div"));
        vi.spyOn(panel, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 80, 48));
        vi.spyOn(child, "getBoundingClientRect").mockReturnValue(new DOMRect(8, 0, 40, 40));
        const outer = createLiquidGlass(panel, { engine: "css" });
        const inner = createLiquidGlass(child, { engine: "css" });
        const merging = () => [panel, child].map(el => el.hasAttribute("data-lg-coalescing"));
        try {
            expect(merging()).toEqual([true, true]);
            panel.append(wrapper);
            inner.refresh();
            expect(merging()).toEqual([false, false]);
            document.body.append(wrapper);
            inner.refresh();
            expect(merging()).toEqual([true, true]);
        } finally {
            inner.destroy();
            outer.destroy();
        }
    });

    it("switches peers when an unchanged shadow subtree is adopted into another viewport", () => {
        const frame = document.body.appendChild(document.createElement("iframe"));
        const destination = frame.contentDocument!.body;
        const host = document.body.appendChild(document.createElement("section"));
        const moving = addSurface(host.attachShadow({ mode: "open" }), 0);
        const old = addSurface(document.body, 45);
        const next = addSurface(destination, 55);
        expect([moving.peers(), old.peers(), next.peers()]).toEqual([[45], [-45], []]);

        destination.append(host);
        moving.sync();
        expect([old.notify.mock.calls.length, next.notify.mock.calls.length]).toEqual([1, 1]);
        // Neither peer has rendered yet. A second update must stay in the new document.
        moving.sync(1);
        expect(old.notify).toHaveBeenCalledOnce();
        expect([moving.peers(), old.peers(), next.peers()]).toEqual([[54], [], [-54]]);
    });

    it("invalidates cached exclusions when the child was initialized before its parent", () => {
        const parent = document.body.appendChild(document.createElement("div"));
        const child = addSurface(parent, 5);
        registerCoalescenceParticipant({ element: parent, notifyPeerUpdate: vi.fn(), readBounds: () => null });
        syncCoalescenceGeometry(parent, 0, 0, 40, 40, 10, 10);
        expect(child.peers()).toEqual([]);
        expect(collectCoalescenceSnapshot(parent).peers).toHaveLength(0);
        document.body.append(child.element);
        child.sync();
        expect(child.peers()).toEqual([-5]);
        expect(collectCoalescenceSnapshot(parent).peers).toHaveLength(1);
    });

    it("silently reselects the top four when a shadow host moves under a glass ancestor", () => {
        const panel = addSurface(document.body, 0);
        const host = document.body.appendChild(document.createElement("section"));
        const moving = addSurface(host.attachShadow({ mode: "closed" }), 41);
        for (let i = 0; i < 16; i++) addSurface(document.body, 42 + i);
        expect(panel.peers()).toEqual([41, 42, 43, 44]);

        panel.element.append(host);
        moving.sync(41, false);
        expect(panel.peers()).toEqual([42, 43, 44, 45]);
        document.body.append(host);
        moving.sync(41, false);
        expect(panel.peers()).toEqual([41, 42, 43, 44]);
        expect(panel.notify).not.toHaveBeenCalled();
    });

    it("retires an ineligible dependent after one departure update even if its render is deferred", () => {
        const panel = addSurface(document.body, 0);
        const child = addSurface(document.body, 5);
        expect(panel.peers()).toEqual([5]);
        panel.element.append(child.element);
        child.sync(6);
        child.sync(7);
        clearCoalescenceGeometry(child.element);
        expect(panel.notify).toHaveBeenCalledOnce();
    });
});
