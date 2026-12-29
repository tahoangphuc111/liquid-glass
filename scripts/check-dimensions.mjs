// Sweep the public, built SDK without allocating the textures under test.
import assert from "node:assert/strict";
import { resolveCaptureDimensions } from "../dist/capture/index.js";

const sizes = [
    [0, 0], [0.25, 0.125], [15, 37], [256, 128], [4096, 4096],
    [Number.MAX_SAFE_INTEGER, 1], [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
];
let seed = 0x89abcdef;
function random() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
}
for (let i = 0; i < 256; i++) {
    const w = random() * 10000;
    // Include almost-square inputs where both axes can round up at the area cap.
    sizes.push([w, i % 2 ? w * (0.93 + random() * 0.14) : random() * 10000]);
}

for (const bad of [-1, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => resolveCaptureDimensions(bad, 8), RangeError);
    assert.throws(() => resolveCaptureDimensions(8, bad), RangeError);
}

let count = 0;
function check(memory, dpr, ratio, radius, sharpness) {
    const small = memory === undefined || memory <= 4;
    const explicit = ratio > 0 && Number.isFinite(ratio);
    const sharp = Math.min(1, Math.max(0, sharpness));
    const flat = !explicit && !sharp && radius === 0;
    const maxSide = flat ? 256 : small ? Math.round(1024 + 3072 * sharp) : explicit || sharp ? 4096 : 3072;
    const maxArea = explicit && !sharp ? 16_000_000 : Math.round(8388608 + 7611392 * sharp);
    for (const [w, h] of sizes) {
        const { texWidth: x, texHeight: y } = resolveCaptureDimensions(w, h, ratio, radius, sharpness);
        const flipped = resolveCaptureDimensions(h, w, ratio, radius, sharpness);
        if (!Number.isInteger(x) || !Number.isInteger(y) || x < 2 || y < 2 ||
            x > maxSide || y > maxSide || x * y > maxArea ||
            x !== flipped.texHeight || y !== flipped.texWidth) {
            assert.fail(JSON.stringify({ memory, dpr, ratio, radius, sharpness, w, h, x, y, flipped, maxSide, maxArea }));
        }
        count++;
    }
}

// This check runs in a dedicated Node process. The SDK reads both globals at call time.
for (const memory of [undefined, 2, 4, 8]) {
    Object.defineProperty(globalThis, "navigator", {
        configurable: true, value: { deviceMemory: memory, hardwareConcurrency: 8 },
    });
    for (const dpr of [0.5, 1, 2, 3, 4, NaN]) {
        globalThis.window = { devicePixelRatio: dpr };
        for (const ratio of [undefined, NaN, 0, 0.1, 1, 1.75, 4, 10]) {
            for (const radius of [0, 20]) {
                for (const sharpness of [-1, 0, 0.001, 0.35, 0.85, 1, 2]) {
                    check(memory, dpr, ratio, radius, sharpness);
                }
            }
        }
    }
}
console.log(count, "capture dimension pairs passed area, side and symmetry checks");
