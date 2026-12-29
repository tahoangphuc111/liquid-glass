import { describe, expect, it, vi } from "vitest";
import { prepareSceneTextLayouts, reconcileClippedTextLines, resolveWrappedTextLines } from "../src/core/sceneTextLayout.js";

function rects(count: number, width: number): DOMRectList {
    return Array.from({ length: count }, (_, i) => new DOMRect(0, i * 20, width, 20)) as unknown as DOMRectList;
}

function setup() {
    const canvas = document.createElement("canvas");
    const node = document.createTextNode("");
    const measureText = vi.fn(function (this: CanvasRenderingContext2D, text: string) {
        return { width: Array.from(text).length * (10 + parseFloat(this.letterSpacing)) };
    });
    const ctx = { canvas, font: "16px Arial", letterSpacing: "0px", measureText } as unknown as CanvasRenderingContext2D;
    const wrap = (text: string, bounds: DOMRectList, limit?: number) =>
        resolveWrappedTextLines(prepareSceneTextLayouts(canvas, ctx), ctx, node, text, "normal", bounds,
            undefined, undefined, limit);
    return { ctx, measureText, wrap };
}

describe("scene text layout", () => {
    it.each(["👩🏽‍💻", "🇻🇳", "a\u0301", "✈️"])("keeps %s intact even on an undersized line", (cluster) => {
        const { wrap } = setup();
        expect(wrap(cluster + "xyz", rects(2, 6))).toEqual([cluster, "xyz"]);
    });

    it("keeps surrogate pairs intact without Intl.Segmenter", () => {
        const { wrap, measureText } = setup();
        vi.stubGlobal("Intl", {});
        try {
            expect(wrap("😀😀😀", rects(3, 6))).toEqual(["😀", "😀", "😀"]);
            for (const [probe] of measureText.mock.calls) {
                expect(probe).not.toMatch(/[\uD800-\uDFFF]/u);
            }
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it("only measures whole graphemes during interpolation and expansion", () => {
        const { wrap, measureText } = setup();
        expect(wrap("A😀B", rects(2, 16))).toEqual(["A😀", "B"]);
        expect(wrap("A😀😀😀😀", rects(3, 16))).toEqual(["A😀", "😀😀", "😀"]);
        for (const [probe] of measureText.mock.calls) {
            expect(probe).not.toMatch(/[\uD800-\uDFFF]/u);
        }
    });

    it("collapses ordinary whitespace without replacing nonbreaking spaces", () => {
        const { wrap } = setup();
        expect(wrap("A\u00a0B  \tC\u202fD", rects(2, 26))).toEqual(["A\u00a0B", "C\u202fD"]);
    });

    it.each([
        [86, "word word ".repeat(50).trim(), "word word"],
        [156, "液態玻璃".repeat(200), "液態玻璃".repeat(4)],
    ] as const)("reuses repeated measurements within one layout (width %i)", (width, text, line) => {
        const { wrap, measureText } = setup();
        expect(wrap(text, rects(50, width))).toEqual(Array(50).fill(line));
        const probes = measureText.mock.calls.map(([probe]) => probe);
        expect(probes.length).toBe(new Set(probes).size);
    });

    it("caches a clipped prefix of a long paragraph and refits on reveal or canvas changes", () => {
        const { wrap, ctx, measureText } = setup();
        const text = "word word ".repeat(50).trim();
        const bounds = rects(50, 86);
        expect(wrap(text, bounds, 4)).toEqual(Array(4).fill("word word"));
        measureText.mockClear();
        expect(wrap(text, bounds, 4)).toEqual(Array(4).fill("word word"));
        expect(measureText).not.toHaveBeenCalled();
        expect(wrap(text, bounds, 5)).toEqual(Array(5).fill("word word"));
        ctx.letterSpacing = "2px";
        expect(wrap(text, bounds, 5)).toEqual(Array(5).fill("word"));
        expect(ctx.letterSpacing).toBe("2px");
        measureText.mockClear();
        ctx.fontKerning = "none";
        wrap(text, bounds, 5);
        expect(measureText).toHaveBeenCalled();
    });
});

describe("clipped text layout", () => {
    it.each([
        "longword short a b  c    d ",
        "Xin chào 👩🏽‍💻 bạn a\u0301 \t🇻🇳 ",
        "abc\u00a0def  ghi\u202fjkl\r\n xyz ",
        "液態玻璃".repeat(128) + " ",
    ])("matches the visible part of a full layout for %s", (sample) => {
        const { wrap } = setup();
        const content = sample.repeat(500);
        const bounds = rects(300, 186);
        const full = wrap(content, bounds);
        for (const limit of [1, 4, 17, 65]) {
            expect(wrap(content, bounds, limit)).toEqual(full.slice(0, limit));
        }
    });

    it("expands the prefix when whitespace collapses or a line fits more than estimated", () => {
        const { wrap } = setup();
        const content = " ".repeat(5000) + "x ".repeat(20000);
        const bounds = rects(40, 9986);
        expect(wrap(content, bounds, 3)).toEqual(Array(3).fill("x ".repeat(500).trimEnd()));
    });

    it("does not normalize the invisible tail when a complete clipped prefix fits", () => {
        const { wrap } = setup();
        const content = "one two ".repeat(12500);
        const bounds = rects(12500, 66);
        const replace = String.prototype.replace;
        let longest = 0;
        const spy = vi.spyOn(String.prototype, "replace").mockImplementation(function (this: string, ...args) {
            longest = Math.max(longest, this.length);
            return Reflect.apply(replace, this, args);
        });
        let lines;
        try {
            lines = wrap(content, bounds, 4);
        } finally {
            spy.mockRestore();
        }
        expect(lines).toEqual(Array(4).fill("one two"));
        expect(longest).toBeLessThan(2048);
    });
});

describe("clipped browser rows", () => {
    it("can break inside a CJK word without displacing the next label", () => {
        const { ctx } = setup();
        const rows = rects(3, 40);
        const original = ["hi", "日本語"];
        expect(reconcileClippedTextLines(ctx, "hi   日本語 7 next", rows, original, 2))
            .toEqual(["hi 日", "本語 7"]);
    });

    it("keeps the final partial line even when dropping a glyph would fit better", () => {
        const { ctx } = setup();
        const original = ["a", "bc"];
        expect(reconcileClippedTextLines(ctx, "abc", rects(2, 10), original, 2)).toBe(original);
    });

    it("skips the second fit on large spans and tall viewports", () => {
        const { ctx, measureText } = setup();
        const original = ["a", "bc"];
        expect(reconcileClippedTextLines(ctx, "a".repeat(16385), rects(3, 10), original, 2)).toBe(original);
        expect(reconcileClippedTextLines(ctx, "abc", rects(32, 10), original, 25)).toBe(original);
        expect(measureText).not.toHaveBeenCalled();
    });
});
