// @vitest-environment node
import { afterEach, expect, it } from "vitest";
import { clearDisplacementCache, getWasmDisplacementBmp as internalMap, resetWasmModuleForTesting } from "../src/core/wasm.js";
import { createDisplacementMap, getDisplacementCacheStats, getWasmDisplacementBmp } from "../src/wasm/index.js";

afterEach(resetWasmModuleForTesting);

it("keeps RGBA optics in the key for an unrecognized JavaScript variant", async () => {
    const reference = () => createDisplacementMap(96, 32, {
        radius: 10, bezel: 8, thickness: 80, ior: 1.5, surface: "convex_circle",
    })!;
    const expected = reference();
    clearDisplacementCache();

    const generate = (thickness: number) => getWasmDisplacementBmp(
        96, 32, 10, 8, thickness, 1, 1.5, "convex_circle", false, false, "circular",
        // @ts-expect-error JavaScript callers can pass a preset that has no material flag.
        { variant: "frosted" },
    )!;
    const first = generate(12);
    const second = generate(80);
    expect(first.maxDisplacement).not.toBe(expected.maxDisplacement);
    expect(second.maxDisplacement).toBe(expected.maxDisplacement);
    expect(await second.blob.arrayBuffer()).toEqual(await expected.blob.arrayBuffer());
    expect(second.blob).toBe(reference().blob);
    expect(getDisplacementCacheStats().entries).toBe(2);
});

it("uses a single variant snapshot for the kernel flags and cache key", () => {
    let reads = 0;
    const map = getWasmDisplacementBmp(96, 32, 10, 8, 48, 1, 2.15, "convex_squircle", false, false, "circular", {
        get variant(): "clear" | "regular" { return reads++ === 0 ? "clear" : "regular"; },
    })!;
    const clear = createDisplacementMap(96, 32, { preset: "clear", radius: 10 })!;
    expect(map.blob).toBe(clear.blob);
    expect(reads).toBe(1);
});

it("shares f32-equivalent blobs while isolating result objects and pixel reads", async () => {
    const options = { radius: 10, bezel: 8, ior: 1.50001 };
    const first = createDisplacementMap(96, 32, options)!;
    const { blob, maxDisplacement } = first;
    first.maxDisplacement = -1;
    first.blob = new Blob();
    new Uint8Array(await blob.arrayBuffer()).fill(0);

    const hit = internalMap(96, 32, 10 + 1e-8, 8, 48, 1, options.ior, "convex_squircle", false, false)!;
    expect(hit.blob).toBe(blob);
    expect(hit.maxDisplacement).toBe(maxDisplacement);
    expect(new DataView(await hit.blob.arrayBuffer()).getUint16(0)).toBe(0x424d);
    hit.maxDisplacement = -2;
    expect(createDisplacementMap(96, 32, options)!.maxDisplacement).toBe(maxDisplacement);
    expect(createDisplacementMap(96, 32, { ...options, ior: 1.50002 })!.blob).not.toBe(blob);
    expect(getDisplacementCacheStats().entries).toBe(2);
});
