import { shareElementObserver } from "./subscriptions.js";

const sizes = shareElementObserver(
    (Ctor: typeof ResizeObserver, callback: (entries: ResizeObserverEntry[]) => void) => new Ctor(callback),
    (observer, target) => observer.observe(target, { box: "border-box" }),
    (entry) => entry,
);

export const resetResizeForTesting = sizes.reset;

export function observeSharedElementResize(
    targetElement: Element,
    onResize: (entry: ResizeObserverEntry) => void,
    replaySize = false,
): () => void {
    if (typeof ResizeObserver !== "function") return () => {};
    return sizes.subscribe(ResizeObserver, targetElement, onResize, replaySize);
}

// ResizeObserver reports logical axes. Infer the writing direction from the
// physical content rect unless a square box makes the comparison ambiguous.
export function physicalBorderSize(entry: ResizeObserverEntry) {
    const boxes = entry.borderBoxSize;
    const box = Array.isArray(boxes) ? boxes[0] : boxes;
    if (!box) return;
    const { inlineSize, blockSize } = box;
    const content = entry.contentBoxSize?.[0];
    let vertical = false;
    if (inlineSize !== blockSize) {
        if (content && content.inlineSize !== content.blockSize && entry.contentRect.width !== entry.contentRect.height) {
            vertical = (content.inlineSize > content.blockSize) !== (entry.contentRect.width > entry.contentRect.height);
        } else if (entry.contentRect) {
            const writingMode = entry.target.ownerDocument.defaultView?.getComputedStyle(entry.target).writingMode;
            vertical = Boolean(writingMode && !writingMode.startsWith("horizontal"));
        }
    }
    return vertical ? { width: blockSize, height: inlineSize } : { width: inlineSize, height: blockSize };
}
