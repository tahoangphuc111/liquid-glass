import { afterEach, expect, it, vi } from "vitest";
import { captureDomToCanvas } from "../src/core/sceneCapture.js";

afterEach(() => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
});

// One premultiplied grayscale sample at the common overlap of all boxes.
// Record the clip and device coordinates separately to check placement.
function scene(markup: string, scratch = true, width = 100, height = 50) {
    const source = document.body.appendChild(document.createElement("section"));
    source.style.cssText = "background:black;opacity:0.2";
    source.innerHTML = markup;
    source.getBoundingClientRect = () => new DOMRect(10, 20, width, height);
    for (const el of source.querySelectorAll("*")) {
        el.getBoundingClientRect = () => new DOMRect(20, 25, 30, 15);
    }
    const output = document.createElement("canvas");
    const composites: number[][] = [];
    const surfaces = new Map<HTMLCanvasElement, ReturnType<typeof context>>();
    function context(canvas: HTMLCanvasElement) {
        const stack: [number, string, boolean][] = [];
        return {
            canvas, globalAlpha: 1, fillStyle: "", clipped: false, gray: 0, alpha: 0,
            save() { stack.push([this.globalAlpha, this.fillStyle, this.clipped]); },
            restore() { [this.globalAlpha, this.fillStyle, this.clipped] = stack.pop()!; },
            setTransform: vi.fn(),
            beginPath() {}, rect() {}, clip() { this.clipped = true; },
            clearRect() { this.gray = this.alpha = 0; },
            over(gray: number, alpha: number) {
                const remaining = 1 - alpha * this.globalAlpha;
                this.gray = gray * this.globalAlpha + this.gray * remaining;
                this.alpha = 1 - (1 - this.alpha) * remaining;
            },
            fillRect() { this.over(this.fillStyle === "rgb(255, 255, 255)" ? 1 : 0, 1); },
            drawImage(image: HTMLCanvasElement, x: number, y: number) {
                const layer = surfaces.get(image)!;
                composites.push([this.globalAlpha, Number(this.clipped), x, y, image.width, image.height]);
                this.over(layer.gray, layer.alpha);
            },
        };
    }
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
        if (!scratch && this !== output) return null;
        const ctx = surfaces.get(this) ?? context(this);
        surfaces.set(this, ctx);
        return ctx as unknown as CanvasRenderingContext2D;
    });
    expect(captureDomToCanvas(source, output, document.createRange(), 2)).toBe(true);
    return { result: surfaces.get(output)!, surfaces, composites };
}

const pair = '<div style="opacity:0.5"><i style="background:white"></i><i style="background:white"></i></div>';

it("applies group opacity once at sibling overlap and ignores source opacity", () => {
    const { result, composites } = scene(pair);
    expect(result.gray).toBe(0.5);
    expect(composites).toHaveLength(1);
    expect(result.globalAlpha).toBe(1);
});

it("isolates overlapping grandchildren through a transparent single-child wrapper", () => {
    const { result } = scene('<div style="opacity:0.5">' + pair.replace("0.5", "1") + '</div>');
    expect(result.gray).toBe(0.5);
});

it("includes the group's own background and composites nested groups inside the ancestor clip", () => {
    const { result, composites, surfaces } = scene(
        '<div style="overflow:hidden"><div style="opacity:0.5;background:white;overflow:hidden">' +
        pair.replaceAll("white", "black") + '</div></div>',
    );
    expect(result.gray).toBe(0.25);
    expect(composites).toEqual([[0.5, 1, 0, 0, 60, 30], [0.5, 1, 20, 10, 60, 30]]);
    expect(result.clipped).toBe(false);
    for (const layer of [...surfaces.values()].slice(1)) {
        expect(layer.setTransform).toHaveBeenCalledWith(2, 0, 0, 2, -20, -10);
    }
});

it("keeps sibling groups separate and restores the destination fill after a group", () => {
    const markup = pair.repeat(16) + '<i style="background:white"></i>';
    const direct = scene(markup, false);
    expect(direct.composites).toHaveLength(0);
    expect(direct.surfaces.size).toBe(1);
    const { result, surfaces, composites } = scene(markup);
    expect(result.gray).toBe(1);
    expect(composites).toHaveLength(16);
    expect(surfaces.size).toBe(2);
    const scratch = [...surfaces.keys()][1];
    expect([scratch.width, scratch.height]).toEqual([0, 0]);
});

it("retains per-draw alpha when no scratch context is available", () => {
    expect(scene(pair, false).result.gray).toBe(0.75);
});

it("bounds active layers even for deeply nested groups", () => {
    const nested = '<div style="opacity:0.95"><i style="background:black"></i>'.repeat(10) +
        pair + '</div>'.repeat(10);
    const { surfaces, composites } = scene(nested);
    expect(surfaces.size).toBe(5);
    expect(composites).toHaveLength(4);
});

it("limits full-frame scratch to two megapixels on small-memory devices", () => {
    const nested = '<div style="opacity:0.5;background:white">'.repeat(2) + pair + '</div>'.repeat(2);
    const { surfaces, composites } = scene(nested, true, 512, 512);
    expect(surfaces.size).toBe(3);
    expect(composites).toHaveLength(2);
});

it("bounds scratch pixels by the group's own clipped axes and preserves visible overflow", () => {
    const clipped = scene(pair.replace("opacity", "overflow:hidden;opacity"));
    expect(clipped.composites).toEqual([[0.5, 0, 20, 10, 60, 30]]);
    const vertical = scene(pair.replace("opacity", "overflow-y:clip;opacity"));
    expect(vertical.composites).toEqual([[0.5, 0, 0, 10, 200, 30]]);
    expect(scene(pair).composites).toEqual([[0.5, 0, 0, 0, 200, 100]]);
});

it("isolates layered empty boxes within their bounds and skips single fills", () => {
    const layered = scene('<i style="opacity:.5;background:white;border:2px solid black"></i>');
    expect(layered.composites).toEqual([[0.5, 0, 20, 10, 60, 30]]);
    const flat = scene('<i style="opacity:.5;background:white"></i>');
    expect(flat.composites).toHaveLength(0);
    expect(flat.result.gray).toBe(0.5);
});
