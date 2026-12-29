// node scripts/benchmark-wasm.mjs before.wasm after.wasm
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

function load(path) {
    const wasm = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(path))).exports;
    wasm.initTables();
    const pixels = Buffer.from(wasm.memory.buffer, wasm.getBmpOffset());
    const peak = new Float32Array(wasm.memory.buffer, wasm.getMaxDisplacementOffset(), 1);
    return {
        generate: wasm.generateDirectionalDisplacementBmp,
        read(args, poison) {
            pixels.fill(poison, 0, 1078 + 4 * args[0] * args[1]);
            const size = this.generate(...args);
            assert(size > 0);
            return { bytes: pixels.subarray(0, size), peak: peak[0] };
        },
    };
}

const builds = process.argv.slice(2).filter(arg => arg !== "--portrait").map(load);
assert.equal(builds.length, 2, "Pass baseline and candidate wasm paths");
const cases = [
    [400, 300, 24, 20, 1, 16], [301, 399, 18, 18, 1, 32],
    [160, 624, 40, 20, 2, 33], [160, 624, 40, 20, 2, 17],
    [624, 160, 40, 20, 2, 17], [624, 160, 40, 20, 2, 33],
];
const args = ([w, h, r, depth, scale, flags]) => [w, h, r, depth, 48, scale, 2.15, 0, flags, 0, 0];
function compare(params) {
    const a = builds[0].read(params, 0x55);
    const b = builds[1].read(params, 0xaa);
    assert(a.bytes.equals(b.bytes) && a.peak === b.peak, params.join(","));
}
for (const entry of cases) compare(args(entry));
for (let i = 0; i < 2000; i++) {
    const w = 4 + (i * 113 % 321);
    const h = 2 + (i * 73 % 409);
    compare(args([w, h, i % 48 + 0.25, 1 + i % 20, [0.75, 1, 1.5, 2, 3][i % 5], [16, 32, 17, 33][i % 4]]));
}
if (process.argv.includes("--portrait")) {
    let seed = 71;
    const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
    for (let i = 0; i < 16000; i++) {
        const w = i < 1024 ? i % 16 + 1 : Math.floor(random() * 340) + 1;
        const h = Math.floor(random() * Math.min(1800, Math.floor(134000 / w) - w)) + w + 1;
        const r = random() * w;
        const depth = random() * w / 2;
        const scale = i % 7 === 0 ? 0.0625 : 0.01 + random() * 4;
        compare(args([w, h, r, depth, scale, i % 2 ? 16 : 17]));
    }
    console.log("16,000 additional portrait maps matched");
}
console.log(process.version, "BMP and peak parity passed. Median microseconds per map, baseline then candidate");
for (const entry of cases) {
    const params = args(entry);
    const samples = [[], []];
    for (let round = 0; round < 11; round++) {
        for (const index of [round % 2, 1 - round % 2]) {
            const { generate } = builds[index];
            const start = performance.now();
            for (let i = 0; i < 100; i++) generate(...params);
            if (round >= 2) samples[index].push((performance.now() - start) * 10);
        }
    }
    console.log(entry.join(","), ...samples.map(s => s.sort((a, b) => a - b)[4].toFixed(1)));
}
