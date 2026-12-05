interface SceneCaptureSubscriber {
    source: HTMLElement;
    scheduleCapture: () => void;
    scheduleObserverCapture: () => void;
    handleVisibilityChange: () => void;
}

interface SceneCaptureSignals {
    subscribers: Set<SceneCaptureSubscriber>;
    disconnect: () => void;
}

const documentSignals = new WeakMap<Document, SceneCaptureSignals>();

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
    const subscribers = new Set<SceneCaptureSubscriber>();
    const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());
    let lastFontCaptureAt = -Infinity;
    let lastRootThemeClassSig = getThemeClassSignature(doc.documentElement);
    let lastBodyThemeClassSig = getThemeClassSignature(doc.body);

    const scheduleCapture = () => {
        for (const subscriber of subscribers) subscriber.scheduleCapture();
    };
    const scheduleThemeCapture = () => {
        sceneThemeEpoch += 1;
        scheduleCapture();
    };
    const scheduleObserverCapture = () => {
        for (const subscriber of subscribers) subscriber.scheduleObserverCapture();
    };
    const handleVisibilityChange = () => {
        for (const subscriber of subscribers) subscriber.handleVisibilityChange();
    };

    const themeObserver = typeof MutationObserver === "function" ? new MutationObserver((records) => {
        let rootChanged = false;
        let bodyChanged = false;
        let rootThemeChanged = false;
        let bodyThemeChanged = false;
        const root = doc.documentElement;
        for (const { target, attributeName } of records) {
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
            } else {
                bodyChanged = true;
                if (isExplicitThemeAttr) {
                    bodyThemeChanged = true;
                } else if (attributeName === "class") {
                    const nextSig = getThemeClassSignature(doc.body);
                    if (nextSig !== lastBodyThemeClassSig) {
                        lastBodyThemeClassSig = nextSig;
                        bodyThemeChanged = true;
                    }
                }
            }
        }
        if (rootThemeChanged || bodyThemeChanged) {
            sceneThemeEpoch += 1;
        }
        for (const subscriber of subscribers) {
            const source = subscriber.source;
            if ((rootThemeChanged && source !== root) || (bodyThemeChanged && source !== doc.body)) {
                subscriber.scheduleCapture();
            } else if ((rootChanged && source !== root) || (bodyChanged && source !== doc.body)) {
                subscriber.scheduleObserverCapture();
            }
        }
    }) : null;
    const themeAttributes = {
        attributes: true,
        attributeFilter: ["class", "style", "data-theme", "data-color-scheme"],
    };
    if (doc.documentElement) themeObserver?.observe(doc.documentElement, themeAttributes);
    if (doc.body) themeObserver?.observe(doc.body, themeAttributes);

    const colorScheme = view?.matchMedia?.("(prefers-color-scheme: dark)");
    colorScheme?.addEventListener?.("change", scheduleThemeCapture);
    view?.addEventListener("resize", scheduleObserverCapture, { passive: true });
    doc.addEventListener("visibilitychange", handleVisibilityChange, { passive: true });
    const fonts = doc.fonts;
    const handleFontsLoadingDone = () => {
        const currentTime = now();
        if (currentTime - lastFontCaptureAt < 50) {
            return;
        }
        lastFontCaptureAt = currentTime;
        scheduleObserverCapture();
    };
    fonts?.addEventListener?.("loadingdone", handleFontsLoadingDone);
    if (fonts?.status === "loading") {
        void fonts.ready.then(() => {
            lastFontCaptureAt = now();
            scheduleCapture();
        });
    }

    return {
        subscribers,
        disconnect() {
            themeObserver?.disconnect();
            colorScheme?.removeEventListener?.("change", scheduleThemeCapture);
            view?.removeEventListener("resize", scheduleObserverCapture);
            doc.removeEventListener("visibilitychange", handleVisibilityChange);
            fonts?.removeEventListener?.("loadingdone", handleFontsLoadingDone);
        },
    };
}

export function subscribeSceneCaptureSignals(subscriber: SceneCaptureSubscriber): () => void {
    const doc = subscriber.source.ownerDocument;
    let signals = documentSignals.get(doc);
    if (!signals) {
        signals = createDocumentSignals(doc);
        documentSignals.set(doc, signals);
    }
    const { subscribers, disconnect } = signals;
    subscribers.add(subscriber);

    return () => {
        if (subscribers.delete(subscriber) && subscribers.size === 0) {
            documentSignals.delete(doc);
            disconnect();
        }
    };
}
