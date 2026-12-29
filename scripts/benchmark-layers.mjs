// Isolate CSS layer parsing and drawing commands from DOM layout and image decode.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { build } from "esbuild";

const { outputFiles } = await build({
    entryPoints: [resolve(process.argv[2] ?? ".", "src/core/sceneCapture.ts")],
    bundle: true, write: false, format: "esm",
});
const { drawBackgroundImageLayers } = await import("data:text/javascript;base64," +
    Buffer.from(outputFiles[0].contents).toString("base64"));
globalThis.Image = class {
    complete = true;
    naturalWidth = 64;
    naturalHeight = 64;
};
const median = xs => xs.sort((a, b) => a - b)[xs.length >> 1];
for (const n of [1, 16, 64, 256, 1024]) {
    const image = Array(n).fill('url("tile.png")').join(", ");
    const sizes = Array.from({ length: n }, (_, i) => (i % 20 + 10) + "px 20px").join(", ");
    const positions = Array.from({ length: n }, (_, i) => (i % 8) + "px 4px").join(", ");
    let reads = 0, draws = 0, sum = 0;
    const ctx = {
        canvas: { ownerDocument: { baseURI: "https://example.test/" } },
        drawImage(_img, x, y, w, h) { draws++; sum += x + y + w + h; },
    };
    const style = {
        get backgroundSize() { reads++; return sizes; },
        get backgroundPosition() { reads++; return positions; },
    };
    const iterations = Math.max(1, Math.ceil(256 / n));
    const times = [], cpus = [];
    for (let sample = -5; sample < 15; sample++) {
        reads = draws = sum = 0;
        const startCPU = process.cpuUsage();
        const start = performance.now();
        for (let i = 0; i < iterations; i++) {
            drawBackgroundImageLayers(ctx, image, 0, 0, 80, 80, 0, style);
        }
        const elapsed = performance.now() - start;
        const cpu = process.cpuUsage(startCPU);
        assert.equal(draws, n * iterations);
        let expected = 0;
        for (let i = 0; i < n; i++) expected += i % 8 + 4 + i % 20 + 10 + 20;
        assert.equal(sum, expected * iterations);
        if (sample >= 0) {
            times.push(elapsed / iterations);
            cpus.push((cpu.user + cpu.system) / 1000 / iterations);
        }
    }
    console.log(n, "layers, median ms", median(times).toFixed(4), "CPU ms", median(cpus).toFixed(4),
        "style reads", reads / iterations, "checksum", sum / iterations);
}
