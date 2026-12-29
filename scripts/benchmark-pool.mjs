// Benchmark slot management independently from GPU work. Pass a source tree to compare.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { build } from "esbuild";

const result = await build({
    entryPoints: [resolve(process.argv[2] ?? ".", "src/core/webglPool.ts")],
    bundle: true, write: false, format: "esm",
});
const pool = await import("data:text/javascript;base64," + Buffer.from(result.outputFiles[0].contents).toString("base64"));
const median = values => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)];

for (const mode of ["release", "failure", "offscreen"]) {
    for (const size of [64, 512, 2048, 4096]) {
        const times = [], setup = [];
        for (let trial = -3; trial < 11; ++trial) {
            pool.resetWebglPoolForTesting();
            pool.setMaxActiveWebglContextsForTesting(1);
            let restores = 0;
            const entries = Array.from({ length: size + 1 }, (_, index) => ({
                token: Symbol(), isVisible: mode !== "offscreen" || index === 0, lastUsedOrder: 0,
                evictToCss() { assert.fail(); },
                restoreWebgl() {
                    ++restores;
                    if (mode === "release") pool.acquireWebglSlot(this, false);
                },
            }));
            const start = performance.now();
            for (const entry of entries) pool.acquireWebglSlot(entry, false);
            const middle = performance.now();
            if (mode === "offscreen") {
                for (let i = 0; i < size; i++) pool.updateWebglSlotVisibility(entries[0], i % 2 === 1);
            } else {
                pool.releaseWebglSlot(entries[0]);
                if (mode === "release") {
                    for (let i = size; i > 0; --i) pool.releaseWebglSlot(entries[i]);
                }
            }
            const end = performance.now();
            assert.equal(restores, mode === "offscreen" ? 0 : size);
            assert.equal(pool.getWebglPoolStats().standbyCount, mode === "offscreen" ? size : 0);
            if (trial >= 0) {
                setup.push(middle - start);
                times.push(end - middle);
            }
        }
        console.log(mode, size, "acquire ms", median(setup).toFixed(3), "work ms", median(times).toFixed(3));
    }
}
