import { notifySubscribers } from "./subscriptions.js";

interface SceneCaptureSubscriber {
    source: HTMLElement;
    scheduleCapture: () => void;
    scheduleObserverCapture: () => void;
    handleVisibilityChange: () => void;
}

type SceneSignal = (subscriber: SceneCaptureSubscriber) => void;

interface SceneCaptureSignals {
    subscribers: Set<(signal: SceneSignal) => void>;
    disconnect: () => void;
}

const documentSignals = new WeakMap<Document, SceneCaptureSignals>();
const pendingFontLoads = new WeakMap<Promise<FontFaceSet>, Set<() => void>>();

// A promise reaction cannot be removed. Keep just one per load, outside the
// document closure, so the last unsubscribe can release everything it owns.
function fontWaiters(ready: Promise<FontFaceSet>): Set<() => void> {
    const existing = pendingFontLoads.get(ready);
    if (existing) return existing;
    const waiters = new Set<() => void>();
    function clear() {
        pendingFontLoads.delete(ready);
        waiters.clear();
    }
    void ready.then(() => {
        notifySubscribers(waiters, undefined);
        clear();
    }, clear);
    pendingFontLoads.set(ready, waiters);
    return waiters;
}

let sceneThemeEpoch = 0;

export function getSceneThemeEpoch(): number {
    return sceneThemeEpoch;
}

function getThemeClassSignature(element: Element | null): string {
    if (!element) return "";
    const classList = element.classList;
    let sig = "";
    for (let index = 0; index < classList.length; index++) {
        const cls = classList[index]!;
        if (cls === "dark" || cls === "light" || cls.includes("theme")) {
            sig = sig ? `${sig} ${cls}` : cls;
        }
    }
    return sig;
}

function createDocumentSignals(doc: Document): SceneCaptureSignals {
    const view = doc.defaultView;
    const subscribers: SceneCaptureSignals["subscribers"] = new Set();
    let observedRoot: Element | null = null;
    let observedBody: Element | null = null;
    let lastRootThemeClassSig = "";
    let lastBodyThemeClassSig = "";

    const scheduleCapture = () => notifySubscribers(subscribers, subscriber => subscriber.scheduleCapture());
    const scheduleThemeCapture = () => {
        if (!subscribers.size) return;
        sceneThemeEpoch += 1;
        scheduleCapture();
    };
    const scheduleObserverCapture = () => notifySubscribers(subscribers, subscriber => subscriber.scheduleObserverCapture());
    const handleVisibilityChange = () => notifySubscribers(subscribers, subscriber => subscriber.handleVisibilityChange());

    const themeObserver = typeof MutationObserver === "function" ? new MutationObserver((records) => {
        if (!subscribers.size) return;
        const root = doc.documentElement;
        const body = doc.body;
        if (root !== observedRoot || body !== observedBody) {
            themeObserver?.disconnect();
            observeTheme();
            // The replacement may already have a different theme when inserted.
            scheduleThemeCapture();
            return;
        }
        let rootChanged = false;
        let bodyChanged = false;
        let rootThemeChanged = false;
        let bodyThemeChanged = false;
        for (const { target, attributeName } of records) {
            if (attributeName === null) continue;
            const isExplicitThemeAttr =
                attributeName === "data-theme" || attributeName === "data-color-scheme";
            if (target === root) {
                rootChanged = true;
                if (isExplicitThemeAttr) {
                    rootThemeChanged = true;
                } else if (attributeName === "class") {
                    const nextSig = getThemeClassSignature(root);
                    if (nextSig !== lastRootThemeClassSig) {
                        lastRootThemeClassSig = nextSig;
                        rootThemeChanged = true;
                    }
                }
            } else if (target === body) {
                bodyChanged = true;
                if (isExplicitThemeAttr) {
                    bodyThemeChanged = true;
                } else if (attributeName === "class") {
                    const nextSig = getThemeClassSignature(body);
                    if (nextSig !== lastBodyThemeClassSig) {
                        lastBodyThemeClassSig = nextSig;
                        bodyThemeChanged = true;
                    }
                }
            }
        }
        if (!rootChanged && !bodyChanged) return;
        if (rootThemeChanged || bodyThemeChanged) {
            sceneThemeEpoch += 1;
        }
        notifySubscribers(subscribers, subscriber => {
            const source = subscriber.source;
            if ((rootThemeChanged && source !== root) || (bodyThemeChanged && source !== body)) {
                subscriber.scheduleCapture();
            } else if ((rootChanged && source !== root) || (bodyChanged && source !== body)) {
                subscriber.scheduleObserverCapture();
            }
        });
    }) : null;
    const themeAttributes = {
        attributes: true,
        attributeFilter: ["class", "style", "data-theme", "data-color-scheme"],
    };
    function observeTheme() {
        if (!themeObserver) return;
        observedRoot = doc.documentElement;
        observedBody = doc.body;
        lastRootThemeClassSig = getThemeClassSignature(observedRoot);
        lastBodyThemeClassSig = getThemeClassSignature(observedBody);
        // Watch only direct children for root/body replacement, never the scene subtree.
        themeObserver.observe(doc, { childList: true });
        if (observedRoot) themeObserver.observe(observedRoot, { ...themeAttributes, childList: true });
        if (observedBody) themeObserver.observe(observedBody, themeAttributes);
    }
    const colorScheme = view?.matchMedia?.("(prefers-color-scheme: dark)");
    const fonts = doc.fonts;
    let waiters: Set<() => void> | undefined;
    function disconnect() {
        waiters?.delete(scheduleCapture);
        themeObserver?.disconnect();
        observedRoot = observedBody = null;
        colorScheme?.removeEventListener?.("change", scheduleThemeCapture);
        view?.removeEventListener("resize", scheduleObserverCapture);
        doc.removeEventListener("visibilitychange", handleVisibilityChange);
        fonts?.removeEventListener?.("loadingdone", scheduleObserverCapture);
    }

    try {
        observeTheme();
        colorScheme?.addEventListener?.("change", scheduleThemeCapture);
        view?.addEventListener("resize", scheduleObserverCapture, { passive: true });
        doc.addEventListener("visibilitychange", handleVisibilityChange, { passive: true });
        // Each scheduler already coalesces bursts and keeps a trailing capture.
        fonts?.addEventListener?.("loadingdone", scheduleObserverCapture);
        if (fonts?.status === "loading") {
            waiters = fontWaiters(fonts.ready);
            waiters.add(scheduleCapture);
        }
    } catch (error) {
        disconnect();
        throw error;
    }

    return { subscribers, disconnect };
}

export function subscribeSceneCaptureSignals(subscriber: SceneCaptureSubscriber): () => void {
    const doc = subscriber.source.ownerDocument;
    let signals = documentSignals.get(doc);
    if (!signals) {
        signals = createDocumentSignals(doc);
        documentSignals.set(doc, signals);
    }
    const { subscribers, disconnect } = signals;
    const listener = (signal: SceneSignal) => signal(subscriber);
    subscribers.add(listener);

    return () => {
        if (subscribers.delete(listener) && subscribers.size === 0) {
            documentSignals.delete(doc);
            disconnect();
        }
    };
}
