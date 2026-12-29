// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { resetWasmModuleForTesting } from "../src/core/wasm.js";
import {
    createDisplacementMap, getDisplacementCacheStats, getWasmDisplacementBmp, initWasmSimdModule,
    isWasmReady, MAX_DISPLACEMENT_TEXELS, onWasmReady, preloadGlassWasm,
} from "../src/wasm/index.js";

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    resetWasmModuleForTesting();
});

it("retries a failed preload explicitly without retrying on every capability check or map", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const instantiate = vi.spyOn(WebAssembly, "instantiate").mockRejectedValueOnce(new Error("unavailable"));
    const failed = vi.fn();
    onWasmReady(failed);
    const first = preloadGlassWasm();
    expect(preloadGlassWasm()).toBe(first);
    expect(await first).toBe(false);
    initWasmSimdModule();
    expect(createDisplacementMap(32, 16)).toBeNull();
    expect(instantiate).toHaveBeenCalledOnce();

    const retry = preloadGlassWasm();
    const ready = vi.fn();
    onWasmReady(ready);
    expect(preloadGlassWasm()).toBe(retry);
    expect(createDisplacementMap(32, 16)).toBeNull();
    expect(await retry).toBe(true);
    expect(instantiate).toHaveBeenCalledTimes(2);
    expect(failed).not.toHaveBeenCalled();
    expect(ready).toHaveBeenCalledOnce();
    expect(createDisplacementMap(32, 16)?.layout).toBe("rgba");
});

it("coalesces synchronous instantiate faults and recovers after the fault clears", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    let nested: Promise<boolean> | undefined;
    const instantiate = vi.spyOn(WebAssembly, "instantiate").mockImplementationOnce(() => {
        nested = preloadGlassWasm();
        throw new Error("busy");
    });
    const first = preloadGlassWasm();
    expect(preloadGlassWasm()).toBe(first);
    expect(nested).toBe(first);
    expect(await first).toBe(false);
    expect(await preloadGlassWasm()).toBe(true);
    expect(instantiate).toHaveBeenCalledTimes(2);
});

it("joins an async-only runtime from a synchronous map request", async () => {
    const instantiate = vi.fn(WebAssembly.instantiate);
    vi.stubGlobal("WebAssembly", { instantiate });
    expect(createDisplacementMap(24, 12)).toBeNull();
    expect(await preloadGlassWasm()).toBe(true);
    expect(instantiate).toHaveBeenCalledOnce();
    expect(createDisplacementMap(24, 12)?.blob.size).toBe(64 + 24 * 12 * 4);
});

it("does not dispatch the next generation's listeners when reset inside a ready callback", async () => {
    const next = vi.fn();
    onWasmReady(() => {
        resetWasmModuleForTesting();
        onWasmReady(next);
    });
    expect(await preloadGlassWasm()).toBe(false);
    expect(next).not.toHaveBeenCalled();
    initWasmSimdModule();
    expect(next).toHaveBeenCalledOnce();
});

it("rejects invalid worker dimensions before coercion or option reads", () => {
    for (const size of [1n, Symbol(), null, {}, -1, NaN, Infinity, 0.1, MAX_DISPLACEMENT_TEXELS + 1]) {
        expect(createDisplacementMap(size as number, 1)).toBeNull();
        expect(createDisplacementMap(1, size as number)).toBeNull();
    }
    expect(createDisplacementMap(0, 1, { get radius(): number { throw Error("unexpected read"); } })).toBeNull();
    expect(isWasmReady()).toBe(false);
});

it("reads only map options once and preserves inherited preset overrides", async () => {
    class Options {
        get preset() { return "regular" as const; }
        get refractionDirection() { return "horizontal" as const; }
    }
    const map = createDisplacementMap(32, 16, new Options())!;
    expect(map.layout).toBe("rgba");
    expect(map.blob).toBe(createDisplacementMap(32, 16, {
        preset: "regular", refractionDirection: "horizontal",
    })?.blob);
    expect(new DataView(await map.blob.arrayBuffer()).getUint16(28, true)).toBe(32);
    const preset = vi.fn(() => "regular" as const);
    const options = { get preset() { return preset(); }, get unrelated() { throw Error("unrelated"); } };
    expect(createDisplacementMap(32, 16, options)?.layout).toBe("material");
    expect(preset).toHaveBeenCalledOnce();
});

it("does not coerce object geometry into a cache key and a different kernel argument", () => {
    const render = (radius: number) =>
        getWasmDisplacementBmp(64, 32, radius, 8, 48, 1, 2.15, "linear", false, false);
    let reads = 0;
    expect(render({ valueOf: () => reads++ ? 16 : 0 } as unknown as number)).toBeNull();
    expect(getDisplacementCacheStats().entries).toBe(0);
    expect(render(0)?.blob).not.toBe(render(16)?.blob);
});

it("rejects a null options bag and missing Blob support without starting the kernel", () => {
    // @ts-expect-error A worker can receive null instead of an options object.
    expect(createDisplacementMap(32, 16, null)).toBeNull();
    vi.stubGlobal("Blob", undefined);
    expect(createDisplacementMap(32, 16)).toBeNull();
    expect(isWasmReady()).toBe(false);
    vi.unstubAllGlobals();
    expect(createDisplacementMap(32, 16)?.layout).toBe("rgba");
});
