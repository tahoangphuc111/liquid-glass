// Exercise the JS peak calculation used before WebGL uniform submission.
// The paths identify source trees. Compare values before measuring cold and hot calls.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { build } from "esbuild";

const surfaces = ["convex_circle", "convex_squircle", "lip", "linear", "concave"];
const roots = process.argv.slice(2);
if (!roots.length) roots.push(".");
const peaks = await Promise.all(roots.map(async root => {
    const bundle = await build({
        entryPoints: [resolve(root, "src/core/optics.ts")],
        bundle: true, write: false, platform: "node", format: "esm",
    });
    return (await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64")))
        .resolveSvgPeakDisplacement;
}));

let seed = 17;
const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
let compared = 0;
for (const surface of surfaces) {
    for (const ior of [1.01, 1.1, 1.332, 1.4896, 1.49, 1.5, 1.82, 2.15, 3, 5, 10, 100]) {
        for (let i = 0; i < 2000; i++) {
            const bezel = i % 100 === 0 ? 0 : 10 ** (random() * 10 - 7);
            const thickness = i % 101 === 0 ? 0 : (i % 23 ? 1 : -1) * 10 ** (random() * 10 - 7);
            const values = peaks.map(fn => fn(surface, bezel, thickness, ior));
            assert.ok(values[0] >= 1e-4 && Number.isFinite(values[0]));
            for (const value of values.slice(1)) assert.equal(value, values[0], JSON.stringify({ surface, bezel, thickness, ior }));
            compared++;
        }
    }
}
console.log(process.version, compared, "finite peaks checked across", roots);
function measure(name, count, workload) {
    const times = peaks.map(() => []);
    let checksum;
    for (let repeat = -4; repeat < 11; repeat++) {
        for (let j = 0; j < peaks.length; j++) {
            const index = (repeat + 4 + j) % peaks.length;
            const peak = peaks[index];
            const start = performance.now();
            let sum = 0;
            for (let i = 0; i < count; i++) sum += workload(peak, i);
            const us = (performance.now() - start) * 1000 / count;
            if (repeat >= 0) times[index].push(us);
            checksum ??= sum;
            assert.equal(sum, checksum);
        }
    }
    console.log(name, count, "median us/call", ...times.map(a => a.sort((a, b) => a - b)[5].toFixed(4)), "checksum", checksum.toFixed(3));
}
measure("vary IOR", 500, (peak, i) => peak(surfaces[i % 5], 24, 4, 1.01 + i / 500));
for (const surface of surfaces) {
    measure(surface, 50000, (peak, i) => peak(surface, 24, (i % 1000) / 10, 1.49));
}
measure("same ratio", 200000, (peak, i) => peak("convex_circle", 2 + i, 1 + 0.5 * i, 1.49));
