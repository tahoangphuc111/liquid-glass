import { afterEach, expect, it, vi } from "vitest";
import { acquireSharedSceneCapture } from "../src/core/sceneCapture.js";
import { getSceneThemeEpoch, subscribeSceneCaptureSignals } from "../src/core/sceneCaptureSignals.js";

afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
});

function frameDocument() {
    return document.body.appendChild(document.createElement("iframe")).contentDocument!;
}

function subscriber(doc: Document) {
    return {
        source: doc.body.appendChild(doc.createElement("section")),
        scheduleCapture: vi.fn(),
        scheduleObserverCapture: vi.fn(),
        handleVisibilityChange: vi.fn(),
    };
}

function loadingFonts(doc: Document) {
    let finish!: () => void;
    const ready = new Promise<void>(resolve => { finish = resolve; });
    const then = vi.spyOn(ready, "then");
    const fonts = Object.assign(new EventTarget(), { status: "loading", ready });
    Object.defineProperty(doc, "fonts", { value: fonts, configurable: true });
    return { then, finish };
}

it("registers one reaction per pending font load across repeated mounts and document moves", async () => {
    const from = frameDocument(), to = frameDocument();
    const oldFonts = loadingFonts(from), newFonts = loadingFonts(to);
    const moved = subscriber(from);
    for (let i = 0; i < 32; i++) subscribeSceneCaptureSignals(moved)();
    const leave = subscribeSceneCaptureSignals(moved);
    to.body.append(moved.source);
    const stop = subscribeSceneCaptureSignals(moved);
    leave();
    const peer = subscriber(from);
    const stopPeer = subscribeSceneCaptureSignals(peer);
    try {
        oldFonts.finish();
        await Promise.resolve();
        expect(moved.scheduleCapture).not.toHaveBeenCalled();
        expect(peer.scheduleCapture).toHaveBeenCalledOnce();
        newFonts.finish();
        await Promise.resolve();
        expect(moved.scheduleCapture).toHaveBeenCalledOnce();
        expect(newFonts.then).toHaveBeenCalledOnce();
        expect(oldFonts.then).toHaveBeenCalledOnce();
    } finally {
        stopPeer();
        stop();
    }
});

it("keeps delivering resize to peers when a moved capture cannot attach to its new document", () => {
    const from = frameDocument(), to = frameDocument();
    const view = from.defaultView!;
    const add = vi.spyOn(view, "addEventListener");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const source = from.body.appendChild(from.createElement("section"));
    const capture = acquireSharedSceneCapture(source);
    const peer = subscriber(from);
    const stop = subscribeSceneCaptureSignals(peer);
    try {
        to.body.append(source);
        const error = new Error("destination setup failed");
        vi.spyOn(to, "createRange").mockImplementationOnce(() => { throw error; });
        const resize = add.mock.calls.find(([name]) => name === "resize")![1] as EventListener;
        resize(new Event("resize"));
        expect(peer.scheduleObserverCapture).toHaveBeenCalledOnce();
        expect(log).toHaveBeenCalledExactlyOnceWith(expect.any(String), error);
        const request = vi.spyOn(to.defaultView!, "requestAnimationFrame");
        capture.scheduleCapture();
        expect(request).toHaveBeenCalledOnce();
        resize(new Event("resize"));
        expect(peer.scheduleObserverCapture).toHaveBeenCalledTimes(2);
    } finally {
        capture.destroy();
        stop();
    }
});

it("ignores a retired color scheme callback after the same document is subscribed again", () => {
    const doc = frameDocument();
    const media = new EventTarget();
    Object.defineProperty(doc.defaultView!, "matchMedia", { value: () => media });
    const add = vi.spyOn(media, "addEventListener");
    const scene = subscriber(doc);
    subscribeSceneCaptureSignals(scene)();
    const late = add.mock.calls[0]![1] as EventListener;
    const stop = subscribeSceneCaptureSignals(scene);
    try {
        const epoch = getSceneThemeEpoch();
        late(new Event("change"));
        expect(getSceneThemeEpoch()).toBe(epoch);
        expect(scene.scheduleCapture).not.toHaveBeenCalled();
        media.dispatchEvent(new Event("change"));
        expect(getSceneThemeEpoch()).toBe(epoch + 1);
        expect(scene.scheduleCapture).toHaveBeenCalledOnce();
    } finally {
        stop();
    }
});

it("skips a replacement registration during the visibility event that created it", () => {
    const doc = frameDocument();
    const first = subscriber(doc), next = subscriber(doc);
    const stop = subscribeSceneCaptureSignals(first);
    let stopNext = subscribeSceneCaptureSignals(next);
    first.handleVisibilityChange.mockImplementationOnce(() => {
        stopNext();
        stopNext = subscribeSceneCaptureSignals(next);
    });
    try {
        doc.dispatchEvent(new Event("visibilitychange"));
        expect(next.handleVisibilityChange).not.toHaveBeenCalled();
        doc.dispatchEvent(new Event("visibilitychange"));
        expect(next.handleVisibilityChange).toHaveBeenCalledOnce();
    } finally {
        stopNext();
        stop();
    }
});

it.each(["body", "root"])("follows the source into a replacement %s and stops observing the old body", async kind => {
    const doc = frameDocument();
    const oldBody = doc.body;
    const scene = subscriber(doc);
    const stop = subscribeSceneCaptureSignals(scene);
    try {
        const body = doc.createElement("body");
        if (kind === "root") {
            const root = doc.createElement("html");
            root.append(body);
            doc.documentElement.replaceWith(root);
        } else {
            oldBody.replaceWith(body);
        }
        body.append(scene.source);
        await Promise.resolve();
        scene.scheduleCapture.mockClear();
        const epoch = getSceneThemeEpoch();
        oldBody.setAttribute("data-theme", "dark");
        await Promise.resolve();
        expect(scene.scheduleCapture).not.toHaveBeenCalled();
        expect(getSceneThemeEpoch()).toBe(epoch);
        body.classList.add("dark");
        await Promise.resolve();
        expect(scene.scheduleCapture).toHaveBeenCalledOnce();
        expect(getSceneThemeEpoch()).toBe(epoch + 1);
    } finally {
        stop();
    }
});
