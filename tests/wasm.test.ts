import { describe, expect, it, vi } from "vitest";
import {
    acquireCachedDisplacementBlobUrl,
    clearDisplacementCache,
    getDisplacementCacheStats,
    getWasmDisplacementBmp,
    initWasmSimdModule,
    isWasmReady,
    markDisplacementBlobUrlDecoded,
    onWasmReady,
    releaseCachedDisplacementBlobUrl,
    resetWasmModuleForTesting,
} from "../src/core/wasm.js";
import type { GlassSurface } from "../src/core/types.js";

function readBlobBytes(blob: Blob): Promise<Uint8Array> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
        reader.onerror = () => reject(reader.error);
        reader.readAsArrayBuffer(blob);
    });
}

function readBlobHeader(blob: Blob): Promise<Uint8Array> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
        reader.onerror = () => reject(reader.error);
        reader.readAsArrayBuffer(blob.slice(0, 2));
    });
}

describe("WASM displacement generator", () => {
    it("rejects dimensions that could wrap at the WASM boundary and handles extreme finite thickness", () => {
        const generate = (width: number, thickness: number, scale: number) =>
            getWasmDisplacementBmp(width, 32, 16, 12, thickness, scale, 2.05, "convex_squircle", false, false);
        expect(generate(2 ** 32 + 64, 42, 1)).toBeNull();
        expect(generate(64.5, 42, 1)).toBeNull();
        const extreme = generate(64, 3e38, 4);
        expect(extreme?.blob.size).toBe(64 + 64 * 32 * 4);
        expect(extreme!.maxDisplacement).toBeGreaterThan(0);
        expect(Number.isFinite(extreme!.maxDisplacement)).toBe(true);
    });

    it("writes a valid 64-byte BMP header and displacement pixels for every surface", async () => {
        initWasmSimdModule();

        const surfaces: GlassSurface[] = ["convex_squircle", "convex_circle", "linear", "lip"];

        for (const surface of surfaces) {
            const result = getWasmDisplacementBmp(64, 32, 16, 12, 42, 1.0, 2.05, surface, false, false);

            expect(result).not.toBeNull();
            expect(result!.maxDisplacement).toBeGreaterThan(0);
            expect(result!.blob).toBeInstanceOf(Blob);
            expect(result!.blob.size).toBe(64 + 64 * 32 * 4);

            const header = await readBlobHeader(result!.blob);
            expect(header[0]).toBe(0x42);
            expect(header[1]).toBe(0x4d);
        }
    });

    it("supports 1D horizontal strips when pill axis-X mode is enabled", async () => {
        initWasmSimdModule();

        const strip = getWasmDisplacementBmp(128, 1, 20, 18, 60, 1.0, 2.05, "convex_squircle", true, true);

        expect(strip).not.toBeNull();
        expect(strip!.blob.size).toBe(64 + 128 * 1 * 4);
        expect(strip!.maxDisplacement).toBeGreaterThan(0);

        const bytes = await readBlobBytes(strip!.blob);
        for (let x = 0; x < 18; x++) {
            const leftR = bytes[64 + x * 4 + 2]!;
            const rightR = bytes[64 + (127 - x) * 4 + 2]!;
            if (x < 15) {
                expect(leftR).toBeGreaterThan(128);
                expect(rightR).toBeLessThan(128);
            } else {
                expect(leftR).toBeGreaterThanOrEqual(128);
                expect(rightR).toBeLessThanOrEqual(128);
            }
            expect(Math.abs(leftR + rightR - 256)).toBeLessThanOrEqual(1);
            expect(bytes[64 + x * 4 + 1]).toBe(128);
            expect(bytes[64 + x * 4 + 3]).toBe(255);
        }
        const centerOffset = 64 + 64 * 4;
        expect(Array.from(bytes.slice(centerOffset, centerOffset + 4))).toEqual([128, 128, 128, 255]);
    });

    it("keeps directional refraction at the caps and neutralizes the cross-axis edges", async () => {
        const makeMap = (w: number, h: number, direction: "horizontal" | "vertical", fade: number) =>
            getWasmDisplacementBmp(w, h, 0, 8, 32, 1, 1.5, "convex_squircle", true, false, "squircle", {
                refractionDirection: direction, refractionEdgeFade: fade,
            })!.blob;

        const horizontal = await readBlobBytes(makeMap(81, 21, "horizontal", 0.75));
        const vertical = await readBlobBytes(makeMap(21, 81, "vertical", 0.75));
        const offset = (x: number, y: number, width: number) => 64 + 4 * (y * width + x);
        const distortion = (x: number, y: number) => horizontal[offset(x, y, 81) + 2]!;

        for (let y = 0; y < 21; y++) {
            for (let x = 0; x < 81; x++) {
                expect(horizontal[offset(x, y, 81) + 1]).toBe(128);
                expect(vertical[offset(y, x, 21) + 2]).toBe(128);
                expect(vertical[offset(y, x, 21) + 1]).toBe(distortion(x, y));
                if (y === 0 || y === 20 || x === 40) expect(distortion(x, y)).toBe(128);
            }
        }

        expect(distortion(1, 10)).toBeGreaterThan(152);
        expect(distortion(79, 10)).toBeLessThan(104);
        expect(distortion(4, 3)).toBeLessThan(distortion(4, 10));
        const quickFade = await readBlobBytes(makeMap(81, 21, "horizontal", 0));
        expect(quickFade[offset(4, 3, 81) + 2]).toBeGreaterThan(distortion(4, 3));

        for (const cornerStyle of ["circular", "squircle"] as const) {
            const rectHoriz = await readBlobBytes(
                getWasmDisplacementBmp(72, 40, 10, 12, 36, 1, 1.55, "convex_squircle", false, false, cornerStyle, {
                    refractionDirection: "horizontal",
                    refractionEdgeFade: 0.35,
                })!.blob,
            );
            const rectVert = await readBlobBytes(
                getWasmDisplacementBmp(40, 72, 10, 12, 36, 1, 1.55, "convex_squircle", false, false, cornerStyle, {
                    refractionDirection: "vertical",
                    refractionEdgeFade: 0.35,
                })!.blob,
            );
            for (let y = 0; y < 40; y++) {
                for (let x = 0; x < 72; x++) {
                    const horizR = rectHoriz[offset(x, y, 72) + 2]!;
                    const vertG = rectVert[offset(y, x, 40) + 1]!;
                    expect(Math.abs(horizR - vertG)).toBeLessThanOrEqual(1);
                }
            }
        }
    });

    it("reuses cached displacement blobs and ref-counted blob URLs across identical geometry", () => {
        initWasmSimdModule();
        clearDisplacementCache();

        const originalCreateObjectUrl = URL.createObjectURL;
        const originalRevokeObjectUrl = URL.revokeObjectURL;
        let urlCounter = 0;
        const createSpy = vi.fn(() => `blob:test/${++urlCounter}`);
        const revokeSpy = vi.fn();
        URL.createObjectURL = createSpy;
        URL.revokeObjectURL = revokeSpy;

        try {
            const first = getWasmDisplacementBmp(84, 36, 18, 14, 48, 1.0, 2.15, "convex_squircle", true, false);
            expect(first).not.toBeNull();
            const acquireA = acquireCachedDisplacementBlobUrl(first!.blob);
            expect(acquireA.createdNew).toBe(true);

            for (let index = 0; index < 19; index++) {
                const repeated = getWasmDisplacementBmp(84, 36, 18, 14, 48, 1.0, 2.15, "convex_squircle", true, false);
                expect(repeated?.blob).toBe(first!.blob);
                const acquired = acquireCachedDisplacementBlobUrl(repeated!.blob);
                expect(acquired.blobUrl).toBe(acquireA.blobUrl);
                expect(acquired.createdNew).toBe(false);
            }

            expect(createSpy).toHaveBeenCalledTimes(1);
            expect(getDisplacementCacheStats().entries).toBe(1);

            for (let index = 0; index < 65; index++) {
                getWasmDisplacementBmp(64 + index * 2, 32, 12, 10, 40, 1.0, 1.5, "convex_circle", false, false);
            }
            expect(getDisplacementCacheStats().entries).toBeLessThanOrEqual(64);
            expect(revokeSpy).not.toHaveBeenCalledWith(acquireA.blobUrl);

            for (let index = 0; index < 19; index++) {
                expect(releaseCachedDisplacementBlobUrl(acquireA.blobUrl)).toBe(false);
            }
            expect(releaseCachedDisplacementBlobUrl(acquireA.blobUrl)).toBe(true);
            expect(revokeSpy).toHaveBeenCalledWith(acquireA.blobUrl);
        } finally {
            clearDisplacementCache();
            URL.createObjectURL = originalCreateObjectUrl;
            URL.revokeObjectURL = originalRevokeObjectUrl;
        }
    });

    it("sanitizes NaN geometry parameters and supports concave + squircle surfaces", () => {
        initWasmSimdModule();
        const sanitized = getWasmDisplacementBmp(
            48,
            24,
            Number.NaN,
            Number.NaN,
            Number.NaN,
            Number.NaN,
            Number.NaN,
            "convex_squircle",
            false,
            false,
        );
        expect(sanitized).not.toBeNull();
        expect(Number.isFinite(sanitized!.maxDisplacement)).toBe(true);
        expect(sanitized!.maxDisplacement).toBeGreaterThan(0);
        expect(sanitized!.blob.size).toBe(64 + 48 * 24 * 4);

        const wasmConcave = getWasmDisplacementBmp(64, 32, 16, 12, 42, 1, 2.05, "concave", false, false);
        expect(wasmConcave).not.toBeNull();
        expect(wasmConcave!.maxDisplacement).toBeGreaterThan(0);

        const circBmp = getWasmDisplacementBmp(64, 64, 24, 14, 42, 1, 2.05, "convex_squircle", false, false, "circular");
        const sqBmp = getWasmDisplacementBmp(64, 64, 24, 14, 42, 1, 2.05, "convex_squircle", false, false, "squircle");
        expect(circBmp).not.toBeNull();
        expect(sqBmp).not.toBeNull();
        expect(sqBmp!.blob).not.toBe(circBmp!.blob);
    });

    it("keeps maxDisplacement invariant across raster scale factors", () => {
        initWasmSimdModule();
        const halfScale = getWasmDisplacementBmp(64, 32, 16, 12, 48, 0.5, 1.85, "convex_squircle", false, false);
        const unitScale = getWasmDisplacementBmp(128, 64, 16, 12, 48, 1.0, 1.85, "convex_squircle", false, false);
        const doubleScale = getWasmDisplacementBmp(256, 128, 16, 12, 48, 2.0, 1.85, "convex_squircle", false, false);

        expect(halfScale).not.toBeNull();
        expect(unitScale).not.toBeNull();
        expect(doubleScale).not.toBeNull();
        expect(halfScale!.maxDisplacement).toBeCloseTo(unitScale!.maxDisplacement, 3);
        expect(doubleScale!.maxDisplacement).toBeCloseTo(unitScale!.maxDisplacement, 3);
    });

    it("matches wide SIMD vertical directional maps against horizontal transpose", async () => {
        initWasmSimdModule();
        const offset = (x: number, y: number, w: number) => 64 + (y * w + x) * 4;
        for (const cornerStyle of ["circular", "squircle"] as const) {
            const horiz = await readBlobBytes(
                getWasmDisplacementBmp(65, 181, 20, 16, 42, 1, 1.75, "convex_squircle", false, false, cornerStyle, {
                    refractionDirection: "horizontal",
                    refractionEdgeFade: 0.45,
                })!.blob,
            );
            const vert = await readBlobBytes(
                getWasmDisplacementBmp(181, 65, 20, 16, 42, 1, 1.75, "convex_squircle", false, false, cornerStyle, {
                    refractionDirection: "vertical",
                    refractionEdgeFade: 0.45,
                })!.blob,
            );
            for (let y = 0; y < 65; y++) {
                for (let x = 0; x < 181; x++) {
                    const horizR = horiz[offset(y, x, 65) + 2]!;
                    const vertG = vert[offset(x, y, 181) + 1]!;
                    expect(Math.abs(horizR - vertG)).toBeLessThanOrEqual(1);
                    expect(vert[offset(x, y, 181) + 2]).toBe(128);
                }
            }
        }
    });

    it("resets WASM module cleanly and handles re-initialization", () => {
        resetWasmModuleForTesting();
        expect(isWasmReady()).toBe(false);
        initWasmSimdModule();
        expect(isWasmReady()).toBe(true);
    });

    it("resets decoded state whenever a cached blob URL is revoked and recreated", () => {
        initWasmSimdModule();
        clearDisplacementCache();

        const originalCreateObjectUrl = URL.createObjectURL;
        const originalRevokeObjectUrl = URL.revokeObjectURL;
        let urlCounter = 0;
        URL.createObjectURL = vi.fn(() => `blob:decoded-test/${++urlCounter}`);
        URL.revokeObjectURL = vi.fn();

        try {
            const releasedResult = getWasmDisplacementBmp(70, 32, 14, 10, 42, 1.0, 2.0, "convex_squircle", false, false);
            expect(releasedResult).not.toBeNull();
            const firstLease = acquireCachedDisplacementBlobUrl(releasedResult!.blob);
            expect(firstLease.createdNew).toBe(true);
            expect(firstLease.decoded).toBe(false);

            markDisplacementBlobUrlDecoded(firstLease.blobUrl);
            const secondLease = acquireCachedDisplacementBlobUrl(releasedResult!.blob);
            expect(secondLease.createdNew).toBe(false);
            expect(secondLease.decoded).toBe(true);

            for (let index = 0; index < 65; index++) {
                getWasmDisplacementBmp(72 + index * 2, 32, 12, 10, 40, 1.0, 1.5, "convex_circle", false, false);
            }
            expect(releaseCachedDisplacementBlobUrl(firstLease.blobUrl)).toBe(false);
            expect(releaseCachedDisplacementBlobUrl(secondLease.blobUrl)).toBe(true);

            const afterReleaseLease = acquireCachedDisplacementBlobUrl(releasedResult!.blob);
            expect(afterReleaseLease.createdNew).toBe(true);
            expect(afterReleaseLease.blobUrl).not.toBe(firstLease.blobUrl);
            expect(afterReleaseLease.decoded).toBe(false);
            releaseCachedDisplacementBlobUrl(afterReleaseLease.blobUrl);

            clearDisplacementCache();
            const evictedResult = getWasmDisplacementBmp(74, 34, 14, 10, 42, 1.0, 2.0, "convex_squircle", false, false);
            expect(evictedResult).not.toBeNull();
            const unreferencedLease = acquireCachedDisplacementBlobUrl(evictedResult!.blob);
            markDisplacementBlobUrlDecoded(unreferencedLease.blobUrl);
            expect(releaseCachedDisplacementBlobUrl(unreferencedLease.blobUrl)).toBe(false);

            for (let index = 0; index < 65; index++) {
                getWasmDisplacementBmp(76 + index * 2, 34, 12, 10, 40, 1.0, 1.5, "convex_circle", false, false);
            }
            const afterEvictionLease = acquireCachedDisplacementBlobUrl(evictedResult!.blob);
            expect(afterEvictionLease.createdNew).toBe(true);
            expect(afterEvictionLease.blobUrl).not.toBe(unreferencedLease.blobUrl);
            expect(afterEvictionLease.decoded).toBe(false);

            markDisplacementBlobUrlDecoded(afterEvictionLease.blobUrl);
            clearDisplacementCache();
            const afterClearLease = acquireCachedDisplacementBlobUrl(evictedResult!.blob);
            expect(afterClearLease.createdNew).toBe(true);
            expect(afterClearLease.decoded).toBe(false);
        } finally {
            clearDisplacementCache();
            URL.createObjectURL = originalCreateObjectUrl;
            URL.revokeObjectURL = originalRevokeObjectUrl;
        }
    });

    it("clears pending onWasmReady callbacks and ignores subsequent registrations after permanent sync failure", () => {
        resetWasmModuleForTesting();
        const originalWebAssembly = globalThis.WebAssembly;

        try {
            Object.defineProperty(globalThis, "WebAssembly", {
                configurable: true,
                writable: true,
                value: undefined,
            });

            const beforeFailure = vi.fn();
            const afterFailure = vi.fn();

            onWasmReady(beforeFailure);
            initWasmSimdModule();
            const unsubscribeAfterFailure = onWasmReady(afterFailure);
            unsubscribeAfterFailure();

            expect(isWasmReady()).toBe(false);
            expect(beforeFailure).not.toHaveBeenCalled();
            expect(afterFailure).not.toHaveBeenCalled();
        } finally {
            Object.defineProperty(globalThis, "WebAssembly", {
                configurable: true,
                writable: true,
                value: originalWebAssembly,
            });
            resetWasmModuleForTesting();
        }
    });

    it("clears pending callbacks on async rejection and guards async resolution/rejection across resets", async () => {
        resetWasmModuleForTesting();
        const originalWebAssembly = globalThis.WebAssembly;
        const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

        try {
            const createDeferred = () => {
                let resolvePromise!: (value: WebAssembly.WebAssemblyInstantiatedSource) => void;
                let rejectPromise!: (reason?: unknown) => void;
                const promise = new Promise<WebAssembly.WebAssemblyInstantiatedSource>((resolve, reject) => {
                    resolvePromise = resolve;
                    rejectPromise = reject;
                });
                return { promise, resolvePromise, rejectPromise };
            };

            const rejectedDeferred = createDeferred();
            Object.defineProperty(globalThis, "WebAssembly", {
                configurable: true,
                writable: true,
                value: {
                    Module: function FailingModule() {
                        throw new Error("sync compile blocked");
                    },
                    Instance: originalWebAssembly.Instance,
                    instantiate: vi.fn(() => rejectedDeferred.promise),
                },
            });

            const beforeReject = vi.fn();
            onWasmReady(beforeReject);
            initWasmSimdModule();

            rejectedDeferred.rejectPromise(new Error("async instantiate failed"));
            await Promise.resolve();
            await Promise.resolve();

            expect(isWasmReady()).toBe(false);
            expect(beforeReject).not.toHaveBeenCalled();
            expect(warnSpy).toHaveBeenCalledTimes(1);

            const afterReject = vi.fn();
            const unsubscribe = onWasmReady(afterReject);
            unsubscribe();
            expect(afterReject).not.toHaveBeenCalled();

            resetWasmModuleForTesting();
            const staleResolveDeferred = createDeferred();
            Object.defineProperty(globalThis, "WebAssembly", {
                configurable: true,
                writable: true,
                value: {
                    Module: function FailingModule() {
                        throw new Error("sync compile blocked");
                    },
                    Instance: originalWebAssembly.Instance,
                    instantiate: vi.fn(() => staleResolveDeferred.promise),
                },
            });

            initWasmSimdModule();
            resetWasmModuleForTesting();

            const postResetCallback = vi.fn();
            onWasmReady(postResetCallback);

            const fakeInstance = {
                exports: {
                    memory: new originalWebAssembly.Memory({ initial: 2 }),
                    initTables: vi.fn(),
                    generateDisplacementBmp: vi.fn(),
                    generateDirectionalDisplacementBmp: vi.fn(),
                },
            } as unknown as WebAssembly.Instance;

            staleResolveDeferred.resolvePromise({
                module: {} as WebAssembly.Module,
                instance: fakeInstance,
            });
            await Promise.resolve();
            await Promise.resolve();

            expect(isWasmReady()).toBe(false);
            expect(postResetCallback).not.toHaveBeenCalled();

            resetWasmModuleForTesting();
            const staleRejectDeferred = createDeferred();
            Object.defineProperty(globalThis, "WebAssembly", {
                configurable: true,
                writable: true,
                value: {
                    Module: function FailingModule() {
                        throw new Error("sync compile blocked");
                    },
                    Instance: originalWebAssembly.Instance,
                    instantiate: vi.fn(() => staleRejectDeferred.promise),
                },
            });

            initWasmSimdModule();
            resetWasmModuleForTesting();

            staleRejectDeferred.rejectPromise(new Error("stale rejection"));
            await Promise.resolve();
            await Promise.resolve();

            Object.defineProperty(globalThis, "WebAssembly", {
                configurable: true,
                writable: true,
                value: originalWebAssembly,
            });

            const recoveredCallback = vi.fn();
            onWasmReady(recoveredCallback);
            initWasmSimdModule();

            expect(isWasmReady()).toBe(true);
            expect(recoveredCallback).toHaveBeenCalledTimes(1);
        } finally {
            warnSpy.mockRestore();
            Object.defineProperty(globalThis, "WebAssembly", {
                configurable: true,
                writable: true,
                value: originalWebAssembly,
            });
            resetWasmModuleForTesting();
        }
    });

    it("cancels only its own readiness subscription, including during dispatch", () => {
        resetWasmModuleForTesting();
        const shared = vi.fn();
        const first = onWasmReady(shared);
        onWasmReady(shared);
        first();
        first();
        const skipped = vi.fn();
        onWasmReady(() => cancel());
        const cancel = onWasmReady(skipped);
        initWasmSimdModule();
        expect(shared).toHaveBeenCalledOnce();
        expect(skipped).not.toHaveBeenCalled();
    });

    it("keeps three-plane material bitmaps separate from directional and axis maps", async () => {
        resetWasmModuleForTesting();
        const map = (refractionDirection: "all" | "horizontal" | "vertical", thickness = 48, axis = false) =>
            getWasmDisplacementBmp(64, 32, 10, 8, thickness, 1, 1.52, "linear", false, axis, "circular",
                { variant: "regular", refractionDirection })!.blob;
        const material = map("all");
        const horizontal = map("horizontal");
        const vertical = map("vertical");
        expect((await readBlobBytes(material))[28]).toBe(8);
        expect((await readBlobBytes(horizontal))[28]).toBe(32);
        expect(vertical).not.toBe(horizontal);
        expect(map("all", 80)).toBe(material);
        expect(map("horizontal", 80)).not.toBe(horizontal);
        expect(map("all", 48, true)).not.toBe(map("all", 80, true));
    });
});
