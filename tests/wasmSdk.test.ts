import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetWasmModuleForTesting } from "../src/core/wasm.js";
import {
    createDisplacementMap, getDisplacementCacheStats, getWasmDisplacementBmp, initWasmSimdModule,
    isWasmReady, MAX_DISPLACEMENT_TEXELS, onWasmReady, preloadGlassWasm,
} from "../src/wasm/index.js";

describe("standalone WASM maps", () => {
    beforeEach(resetWasmModuleForTesting);
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
        resetWasmModuleForTesting();
    });

    it("coalesces preloads, synchronous requests and readiness subscribers", async () => {
        const instantiate = vi.spyOn(WebAssembly, "instantiate");
        const notify = vi.fn();
        onWasmReady(notify);
        const first = preloadGlassWasm();
        expect(preloadGlassWasm()).toBe(first);
        initWasmSimdModule();
        expect(createDisplacementMap(32, 16)).toBeNull();
        expect(await first).toBe(true);
        expect(isWasmReady()).toBe(true);
        expect(notify).toHaveBeenCalledOnce();
        expect(await preloadGlassWasm()).toBe(true);
        expect(instantiate).toHaveBeenCalledOnce();
        const map = createDisplacementMap(32, 16, { preset: "regular" });
        expect(map).toMatchObject({ layout: "material", bitmapWidth: 32, bitmapHeight: 48 });
        expect(map?.blob.size).toBe(1078 + 32 * 16 * 3);
        expect(map?.blob).toBe(createDisplacementMap(32, 16, { preset: "regular" })?.blob);
        expect(getDisplacementCacheStats().entries).toBe(1);
    });

    it("can join a synchronous caller's async fallback", async () => {
        const instantiate = vi.spyOn(WebAssembly, "instantiate");
        vi.spyOn(WebAssembly, "Module").mockImplementation(() => { throw new Error("use async"); });
        initWasmSimdModule();
        expect(isWasmReady()).toBe(false);
        expect(await preloadGlassWasm()).toBe(true);
        expect(instantiate).toHaveBeenCalledOnce();
    });

    it("ignores completion after reset and settles failure without leaking callbacks", async () => {
        const notify = vi.fn();
        onWasmReady(notify);
        const stale = preloadGlassWasm();
        resetWasmModuleForTesting();
        expect(await stale).toBe(false);
        expect(isWasmReady()).toBe(false);
        vi.stubGlobal("WebAssembly", undefined);
        onWasmReady(notify);
        expect(await preloadGlassWasm()).toBe(false);
        expect(createDisplacementMap(32, 16)).toBeNull();
        expect(notify).not.toHaveBeenCalled();
    });

    it("rejects invalid sizes without starting WASM and shares the raster cache", async () => {
        expect(createDisplacementMap(MAX_DISPLACEMENT_TEXELS + 1, 1)).toBeNull();
        expect(createDisplacementMap(12.5, 30)).toBeNull();
        expect(isWasmReady()).toBe(false);
        const map = createDisplacementMap(96, 32, {
            radius: 60, bezel: 30, thickness: 34, ior: 1.8, surface: "linear", refractionDirection: "vertical",
        });
        expect(map).toMatchObject({ layout: "rgba", bitmapWidth: 96, bitmapHeight: 32 });
        expect(map?.blob.size).toBe(64 + 96 * 32 * 4);
        expect(map?.blob).toBe(getWasmDisplacementBmp(96, 32, 16, 15, 34, 1, 1.8, "linear", false,
            false, "circular", { refractionDirection: "vertical" })?.blob);
        expect(await preloadGlassWasm()).toBe(true);
    });
});
