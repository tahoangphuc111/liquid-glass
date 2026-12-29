// Measure text layout separately from browser range measurement and glyph shaping.
import { build } from "esbuild";
import { resolve } from "node:path";
import assert from "node:assert/strict";

const result = await build({
    entryPoints: [resolve(process.argv[2] ?? ".", "src/core/sceneTextLayout.ts")],
    bundle: true, write: false, format: "esm",
});
const { resolveWrappedTextLines } = await import("data:text/javascript;base64," +
    Buffer.from(result.outputFiles[0].contents).toString("base64"));
const ctx = { font: "16px Arial", measureText: text => ({ width: text.length * 10 }) };
const median = values => values.sort((a, b) => a - b)[values.length >> 1];
for (const [lines, visible, mode] of [
    [50, 50, "normal"], [1000, 1000, "normal"], [1000, 4, "normal"], [10000, 4, "normal"], [50000, 4, "normal"],
    [1000, 1000, "pre"], [1000, 4, "pre"], [10000, 4, "pre"], [50000, 4, "pre"],
]) {
    const text = ("word ".repeat(8).trimEnd() + (mode === "pre" ? "\n" : " ")).repeat(lines).trimEnd();
    const rects = Array(lines).fill({ width: 386 });
    const times = [];
    const heap = [];
    for (let i = -5; i < 15; ++i) {
        const memory = process.memoryUsage().heapUsed;
        const start = performance.now();
        const output = resolveWrappedTextLines(null, ctx, {}, text, mode, rects, undefined, undefined, visible);
        const elapsed = performance.now() - start;
        const delta = process.memoryUsage().heapUsed - memory;
        assert.equal(output.length, visible);
        assert.ok(output.every(line => line === "word ".repeat(8).trimEnd()));
        if (i >= 0) {
            times.push(elapsed);
            heap.push(delta);
        }
    }
    console.log(mode, lines, "lines,", visible, "visible, median ms", median(times).toFixed(4),
        "median heap delta (bytes, includes GC)", median(heap));
}
