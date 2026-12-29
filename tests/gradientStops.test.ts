import { describe, expect, it } from "vitest";
import { drawBackgroundImageLayers } from "../src/core/sceneCapture.js";

type Stop = [number, string];

function paint(css: string, size = 100, maxStops = Infinity): Stop[] {
    const stops: Stop[] = [];
    let filled = false;
    const create = () => ({
        addColorStop(offset: number, color: string) {
            if (!Number.isFinite(offset) || offset < 0 || offset > 1) throw new RangeError();
            if (stops.length >= maxStops) throw new Error("Too many stops");
            stops.push([offset, color]);
        },
    });
    const ctx = {
        createLinearGradient: create,
        createRadialGradient: create,
        createConicGradient: create,
        fillRect() { filled = true; },
    } as unknown as CanvasRenderingContext2D;
    drawBackgroundImageLayers(ctx, css, 0, 0, size, size, 0);
    return filled ? stops : [];
}

describe("scene gradient stops", () => {
    it.each([
        "linear-gradient(red 0 25%, blue 0 50%, yellow 0)",
        "conic-gradient(red 0 90deg, blue 0 .5turn, yellow 0)",
    ])("expands both positions before fixing descending stops in %s", (css) => {
        expect(paint(css)).toEqual([[0, "red"], [0.25, "red"], [0.25, "blue"], [0.5, "blue"], [0.5, "yellow"]]);
    });

    it("spaces implicit stops before clipping and preserves coincident hard edges", () => {
        expect(paint("linear-gradient(black -50%, red, blue, white 100%)")).toEqual([
            [0, "red"], [0.5, "blue"], [1, "white"],
        ]);
        expect(paint("linear-gradient(black -10%, red 0%, blue 0%, white 100%)")).toEqual([
            [0, "red"], [0, "blue"], [1, "white"],
        ]);
    });

    it.each([
        "linear-gradient(black -50%, white 150%)",
        "conic-gradient(black -180deg, white 1.5turn)",
    ])("samples both ends of a segment crossing the whole box in %s", (css) => {
        expect(paint(css)).toEqual([[0, "rgb(64, 64, 64)"], [1, "rgb(191, 191, 191)"]]);
    });

    it("extends a circle beyond the closest side when stops cross the visible corners", () => {
        const stops = paint("radial-gradient(circle closest-side, black -25px, white 75px)");
        // At the corner of a 100px square, t = (sqrt(50² + 50²) + 25) / 100.
        expect(stops).toEqual([[0, "rgb(64, 64, 64)"], [1, "rgb(244, 244, 244)"]]);
    });

    it("keeps percentages tied to the requested circle radius through the last repeat", () => {
        const stops = paint("repeating-radial-gradient(25px, red 0 50%, blue 50% 100%)");
        const red = stops.filter(([, color]) => color === "red");
        expect(red.map(([p]) => p)).toEqual([0, 12.5, 25, 37.5, 50, 62.5]
            .map(distance => expect.closeTo(distance / Math.hypot(50, 50), 10)));
        expect(stops.at(-1)).toEqual([1, "rgb(0, 0, 255)"]);
    });

    it("scales an ellipse around its center and restores the transform on a failed draw", () => {
        const calls: unknown[] = [];
        const ctx = {
            createRadialGradient: () => ({ addColorStop() {} }),
            save() { calls.push("save"); },
            transform(...args: number[]) { calls.push(args); },
            fillRect() { throw new Error("paint"); },
            restore() { calls.push("restore"); },
        } as unknown as CanvasRenderingContext2D;
        expect(() => drawBackgroundImageLayers(ctx,
            "radial-gradient(40px 20px at 50% 50%, red, blue)", 5, 10, 120, 60, 0)).toThrow("paint");
        expect(calls).toEqual(["save", [1, 0, 0, 0.5, 0, 20], "restore"]);
    });

    it("extends the nearest color when all stops lie on one side", () => {
        expect(paint("linear-gradient(red -80%, blue -10%)")).toEqual([[0, "blue"]]);
        expect(paint("linear-gradient(red 110%, blue 120%)")).toEqual([[1, "red"]]);
    });

    it("recomputes pixel offsets between implicit stops when a cached layer resizes", () => {
        const css = "linear-gradient(black, red, blue 40px, white, yellow)";
        expect(paint(css, 100).map(([pos]) => pos)).toEqual([0, 0.2, 0.4, 0.7, 1]);
        expect(paint(css, 200).map(([pos]) => pos)).toEqual([0, 0.1, 0.2, expect.closeTo(0.6, 12), 1]);
    });

    it("interpolates clipped colors with premultiplied alpha", () => {
        expect(paint("linear-gradient(red -50px, transparent 50%)")).toEqual([
            [0, "rgba(255, 0, 0, 0.5)"], [0.5, "transparent"],
        ]);
        const stops = paint("repeating-linear-gradient(red 25px, rgba(0, 0, 255, 0.5) 75px)");
        expect(stops[0]).toEqual([0, "rgba(170, 0, 85, 0.75)"]);
        expect(stops.at(-1)).toEqual([1, "rgba(170, 0, 85, 0.75)"]);
    });

    it("keeps a two-pixel repeating period and its hard transitions", () => {
        const stops = paint("repeating-linear-gradient(red 0px 1px, blue 1px 2px)", 8);
        expect(stops.filter(([, color]) => color === "blue").map(([offset]) => offset))
            .toEqual([0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875, 1]);
    });

    it("uses a solid average for a zero-length repeat", () => {
        expect(paint("repeating-linear-gradient(red 20px, blue 10px)")).toEqual([[0, "rgb(128, 0, 128)"]]);
    });

    it("handles an origin too large for an absolute cycle counter to advance", () => {
        // Limit calls so a regression cannot hang the test on the first cycle.
        expect(paint("repeating-linear-gradient(red 1e20px, transparent 1e20px)", 100, 1))
            .toEqual([[0, "rgba(255, 0, 0, 0.5)"]]);
    });

    it("retains the rendering budget for dense nonzero repeats", () => {
        const stops = paint("repeating-linear-gradient(red 0, blue 1px)", 1000);
        expect(stops).toHaveLength(96 * 2);
    });

    it("discards a trailing empty stop without affecting a valid background layer", () => {
        expect(paint("linear-gradient(red, blue, ), linear-gradient(black, white)"))
            .toEqual([[0, "black"], [1, "white"]]);
    });

    it.each(["red 10%oops", "red 20% 40% 50%", "red 10deg", "red 1e999px", "red,, green", "red 12"])(
        "does not paint a partially parsed stop list containing %s", (bad) => {
            expect(paint(`linear-gradient(${bad}, blue)`)).toEqual([]);
        },
    );
});

it("reuses a dense pixel repeat across resizes but rebuilds percentage stops and isolates documents", () => {
    const transforms: DOMMatrix2DInit[] = [];
    let allocations = 0;
    const pattern = { setTransform(matrix: DOMMatrix2DInit) { transforms.push(matrix); } };
    const tileContext = { createLinearGradient: () => ({ addColorStop() {} }), fillRect() {} };
    const makeDocument = () => ({
        createElement() {
            allocations++;
            return { getContext: () => tileContext };
        },
    });
    const canvas = { ownerDocument: makeDocument() };
    const ctx = { ...tileContext, canvas, createPattern: () => pattern } as unknown as CanvasRenderingContext2D;
    const paint = (width: number, css: string) => drawBackgroundImageLayers(ctx, css, 3, 4, width, 8, 0);
    const stripe = "repeating-linear-gradient(to right, red 1px 3px, blue 3px 5px)";
    paint(512, stripe);
    paint(1024, stripe);
    paint(80, stripe);
    expect(allocations).toBe(1);
    expect(transforms).toHaveLength(2);
    expect(transforms[0]).toMatchObject({ a: 0.125, b: 0, e: 0, f: 8 });
    canvas.ownerDocument = makeDocument();
    paint(512, stripe);
    expect(allocations).toBe(2);
    const relative = "repeating-linear-gradient(to right, red 0, blue 0.5%)";
    paint(512, relative);
    paint(1024, relative);
    paint(1024, relative);
    expect(allocations).toBe(4);
});

describe("dense polar repeats", () => {
    const cone = "repeating-conic-gradient(from 10deg, red 0 1deg, blue 1deg 2deg)";
    function setup(denyRead = false) {
        const sizes: number[][] = [];
        const transforms: DOMMatrix2DInit[] = [];
        const paint = {
            createLinearGradient: () => ({ addColorStop() {} }),
            fillRect() {},
            getImageData() {
                if (denyRead) throw Error("blocked");
                return { data: new Uint8ClampedArray(4096) };
            },
            createImageData(width: number, height: number) {
                sizes.push([width, height]);
                return { data: new Uint8ClampedArray(width * height * 4) };
            },
            putImageData() {},
        };
        const native: number[] = [];
        const ctx = {
            createConicGradient: () => ({ addColorStop(offset: number) { native.push(offset); } }),
            canvas: { ownerDocument: { createElement: () => ({ getContext: () => paint }) } },
            getTransform: () => ({ a: 1, d: 1 }),
            createPattern: () => ({ setTransform(t: DOMMatrix2DInit) { transforms.push(t); } }),
            fillRect() {},
        } as unknown as CanvasRenderingContext2D;
        return {
            draw: (width: number, height: number, rule = cone) =>
                drawBackgroundImageLayers(ctx, rule, 5, 7, width, height, 0),
            sizes, transforms, native,
        };
    }

    it("reuses pixel-aligned conic crops and rejects half-pixel shifts", () => {
        const { draw, sizes, transforms } = setup();
        draw(128, 96);
        draw(126, 90);
        draw(125, 90);
        expect(sizes).toEqual([[128, 96], [125, 90]]);
        expect(transforms[1]).toMatchObject({ a: 1, d: 1, e: 4, f: 4 });
        expect(transforms[2]).toMatchObject({ a: 1, d: 1, e: 5, f: 7 });
    });

    it("rebuilds resized ellipses and evicts patterns exceeding the combined area budget", () => {
        const { draw, sizes } = setup();
        const ellipse = "repeating-radial-gradient(closest-side, red 0 0.2%, blue 0.2% 0.4%)";
        draw(128, 96, ellipse);
        draw(126, 90, ellipse);
        draw(2048, 2048);
        draw(128, 96, ellipse);
        expect(sizes).toEqual([[128, 96], [126, 90], [512, 512], [128, 96]]);
    });

    it("can still use native stops when canvas readback is unavailable", () => {
        const { draw, sizes, transforms, native } = setup(true);
        draw(256, 256);
        expect(native).toHaveLength(96 * 4);
        expect(sizes).toHaveLength(0);
        expect(transforms).toHaveLength(0);
    });
});
