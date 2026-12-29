import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_GLASS_CONFIG, SVG_NS } from "../src/core/config.js";
import { destroyLiquidGlass, getLiquidGlassStats } from "../src/core/engine.js";
import {
    acquireSharedFilter, disposeSharedFilter, filterArchetypeCache, releaseSharedFilter, sharedFilters,
} from "../src/core/filter.js";
import { getDisplacementCacheStats, getWasmDisplacementBmp } from "../src/core/wasm.js";

const live = new Map<string, number>();
let created = 0;
const revoke = vi.fn((url: string) => live.delete(url));
let svgDefs: SVGDefsElement;

beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("navigator", { deviceMemory: 4, hardwareConcurrency: 8 });
    vi.stubGlobal("URL", class extends URL {
        static createObjectURL(blob: Blob) {
            const url = `blob:test-${++created}`;
            live.set(url, blob.size);
            return url;
        }
        static revokeObjectURL = revoke;
    });
    svgDefs = document.createElementNS(SVG_NS, "defs");
    document.body.append(svgDefs);
});

afterEach(() => {
    destroyLiquidGlass();
    svgDefs.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    expect(live.size).toBe(0);
    expect(revoke).toHaveBeenCalledTimes(created);
    revoke.mockClear();
    created = 0;
});

function acquire(sharedKey: string, radius: number) {
    return acquireSharedFilter({
        sharedKey, config: DEFAULT_GLASS_CONFIG, w: 400, h: 320, radius,
        surface: "convex_squircle", rasterScale: 1, mapScale: 1, halfMinDim: 160, svgDefs,
    })!;
}

const mapBytes = 64 + 400 * 320 * 4;

it("keeps idle SVG bitmaps and URLs within the encoded bitmap budget after churn", () => {
    for (let radius = 1; radius <= 80; radius++) {
        const record = acquire(String(radius), radius);
        releaseSharedFilter(record.key, record);
    }
    vi.advanceTimersByTime(5100);
    expect(sharedFilters.size).toBe(0);
    const stats = getDisplacementCacheStats();
    expect(stats.entries).toBe(Math.floor(4 * 1024 * 1024 / mapBytes));
    expect(stats.bytes).toBe(stats.entries * mapBytes);
    expect({
        created, revoked: revoke.mock.calls.length, urls: live.size,
        retainedBytes: [...live.values()].reduce((a, b) => a + b, 0),
        archetypes: filterArchetypeCache.size,
    }).toEqual({
        created: 80, revoked: 80 - stats.entries, urls: stats.entries,
        retainedBytes: stats.bytes, archetypes: stats.entries,
    });
    expect(getLiquidGlassStats().activeBlobUrls).toBe(live.size);
    expect(stats.activeBlobUrls).toBe(live.size);
    // Every map that still fits should remain warm.
    for (let radius = 80; radius > 80 - stats.entries; radius--) {
        const record = acquire(String(radius), radius);
        disposeSharedFilter(record.key, true);
    }
    expect(created).toBe(80);
});

it("retires an evicted bitmap only after the last SVG user and never drops its replacement", () => {
    const first = acquire("a", 10);
    const second = acquire("b", 10);
    const url = first.blobUrl!;
    expect(second.blobUrl).toBe(url);
    for (let i = 1; i <= 10; i++) {
        getWasmDisplacementBmp(400, 320, 30 + i, 14, 48, 1, 2.15, "convex_squircle", false, false);
    }
    disposeSharedFilter(first.key, true);
    expect(live.has(url)).toBe(true);
    disposeSharedFilter(second.key, true);
    expect(live.has(url)).toBe(false);
    const replacement = acquire("a", 10);
    expect(replacement.blobUrl).not.toBe(url);
    releaseSharedFilter(first.key, first);
    expect(replacement.refCount).toBe(1);
    expect(live.has(replacement.blobUrl!)).toBe(true);
    expect(getLiquidGlassStats().activeBlobUrls).toBe(1);
});

it("does not return an idle hot archetype after WASM-only eviction", () => {
    const record = acquire("old", 2);
    const oldUrl = record.blobUrl!;
    disposeSharedFilter(record.key, true);
    for (let i = 0; i < 64; i++) {
        getWasmDisplacementBmp(32 + i, 16, 4, 5, 40, 1, 1.5, "linear", false, false);
    }
    const next = acquire("new", 2);
    expect(next.blobUrl).not.toBe(oldUrl);
    expect(live.has(oldUrl)).toBe(false);
    expect(next.feImage!.getAttribute("href")).toBe(next.blobUrl);
    expect(live.size).toBe(1);
});

it("allows a fresh decode after the last failed filter ages out", async () => {
    const first = acquire("failed", 12);
    const pending = first.readyPromise;
    first.preloadImage!.dispatchEvent(new Event("error"));
    await pending;
    expect(first.ready).toBe(false);
    expect(first.archetype!.decodeFailed).toBe(true);
    releaseSharedFilter(first.key, first);
    vi.advanceTimersByTime(5100);
    expect(sharedFilters.size).toBe(0);
    const retry = acquire("failed", 12);
    expect(retry).toBeTruthy();
    expect(retry.ready).toBe(false);
    retry.preloadImage!.dispatchEvent(new Event("load"));
    await retry.readyPromise;
    expect(retry.ready).toBe(true);
    expect(live.size).toBe(1);
});

it("releases all idle archetype aliases without revoking the live owner's URL", () => {
    const a = acquire("live", 16);
    const b = acquire("alias", 16 + 1e-8);
    expect(a.archetype).not.toBe(b.archetype);
    expect(a.blobUrl).toBe(b.blobUrl);
    disposeSharedFilter(b.key, true);
    for (let i = 0; i < 64; i++) {
        getWasmDisplacementBmp(32 + i, 16, 4, 5, 40, 1, 1.5, "linear", false, false);
    }
    expect(live.has(a.blobUrl!)).toBe(true);
    const next = acquire("another", 16);
    expect(next.archetype).toBe(a.archetype);
    disposeSharedFilter(a.key, true);
    expect(live.size).toBe(1);
    disposeSharedFilter(next.key, true);
    expect(live.size).toBe(0);
    expect(getLiquidGlassStats().activeBlobUrls).toBe(0);
    expect(revoke).toHaveBeenCalledOnce();
});

it("does not evict a same-key replacement when an older active archetype finally retires", () => {
    const old = acquire("old", 1);
    const oldUrl = old.blobUrl!;
    for (let i = 2; i <= 65; i++) acquire(String(i), i);
    const replacement = acquire("replacement", 1);
    expect(replacement.blobUrl).not.toBe(oldUrl);
    disposeSharedFilter(old.key, true);
    expect(live.has(oldUrl)).toBe(false);
    expect(live.has(replacement.blobUrl!)).toBe(true);
    expect([...filterArchetypeCache.values()]).toContain(replacement.archetype);
    expect(getLiquidGlassStats().activeBlobUrls).toBe(live.size);
});
