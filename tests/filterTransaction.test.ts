import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as config from "../src/core/config.js";
import { destroyLiquidGlass } from "../src/core/engine.js";
import {
    acquireSharedFilter, activeBlobUrlCount, disposeSharedFilter, filterArchetypeCache,
    lruUnusedFilterKeys, releaseSharedFilter, sharedFilters,
} from "../src/core/filter.js";
import { ensureSvgDefs } from "../src/core/svgScope.js";
import { getDisplacementCacheStats, getWasmDisplacementBmp } from "../src/core/wasm.js";

const create = vi.fn((): string => `blob:filter-${create.mock.calls.length}`);
const revoke = vi.fn();
const failure = new Error("filter setup failed");

beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("URL", class extends URL {
        static createObjectURL = create;
        static revokeObjectURL = revoke;
    });
});

afterEach(() => {
    destroyLiquidGlass();
    document.body.replaceChildren();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    create.mockClear();
    revoke.mockClear();
});

function acquire(svgDefs: SVGDefsElement, sharedKey = "filter") {
    return acquireSharedFilter({
        sharedKey, config: config.DEFAULT_GLASS_CONFIG, w: 120, h: 48, radius: 12,
        surface: "convex_squircle", rasterScale: 1, mapScale: 1, halfMinDim: 24, svgDefs,
    })!;
}

function failAfterAppend(defs: SVGDefsElement, index: number) {
    const append = defs.appendChild.bind(defs);
    return vi.spyOn(defs, "appendChild").mockImplementation(node => {
        append(node);
        if (--index === 0) throw failure;
        return node;
    });
}

it.each(["before insertion", "after first append", "after second append", "during Image construction"])(
    "leaves no DOM or pinned bitmap when setup fails %s", stage => {
        const defs = ensureSvgDefs(document)!;
        if (stage === "during Image construction") {
            vi.stubGlobal("Image", class { constructor() { throw failure; } });
        } else if (stage === "before insertion") {
            vi.spyOn(defs, "appendChild").mockImplementation(() => { throw failure; });
        } else {
            if (stage === "after second append") vi.spyOn(config, "PREBLUR_MODE", "get").mockReturnValue("svg");
            failAfterAppend(defs, stage === "after first append" ? 1 : 2);
        }
        expect(() => acquire(defs)).toThrow(failure);
        expect(sharedFilters.size).toBe(0);
        expect(create).toHaveBeenCalledOnce();
        const [arch] = filterArchetypeCache.values();
        // Idle URLs are normally cached. Push the bitmap out without creating more SVG filters.
        for (let i = 0; i < 64; i++) {
            getWasmDisplacementBmp(32 + i, 16, 4, 5, 40, 1, 1.5, "linear", false, false);
        }
        expect({
            refs: arch?.refCount ?? 0, children: defs.childElementCount, connected: defs.isConnected,
            archetypes: filterArchetypeCache.size, urls: getDisplacementCacheStats().activeBlobUrls,
            activeBlobUrlCount, revoked: revoke.mock.calls.length,
        }).toEqual({
            refs: 0, children: 0, connected: false, archetypes: 0, urls: 0, activeBlobUrlCount: 0, revoked: 1,
        });
    },
);

it("retries a failed preload with the same warm URL in caller-owned defs", async () => {
    const defs = document.body.appendChild(document.createElementNS(config.SVG_NS, "defs"));
    const image = vi.spyOn(globalThis, "Image").mockImplementationOnce(() => { throw failure; });
    expect(() => acquire(defs)).toThrow(failure);
    expect(defs.isConnected).toBe(true);
    expect(defs.childElementCount).toBe(0);
    const retry = acquire(defs);
    expect(retry.archetype!.refCount).toBe(1);
    expect(image).toHaveBeenCalledTimes(2);
    expect(create).toHaveBeenCalledOnce();
    retry.preloadImage!.dispatchEvent(new Event("load"));
    await retry.readyPromise;
    expect(retry.ready).toBe(true);
    disposeSharedFilter(retry.key, true);
    expect(defs.childElementCount).toBe(0);
    expect(defs.isConnected).toBe(true);
});

it("does no extra DOM or preload work on connected hits or idle reuse", () => {
    const defs = ensureSvgDefs(document)!;
    const append = vi.spyOn(defs, "appendChild");
    const image = vi.spyOn(globalThis, "Image");
    const record = acquire(defs);
    for (let i = 0; i < 100; i++) {
        expect(acquire(defs)).toBe(record);
        releaseSharedFilter(record.key, record);
    }
    releaseSharedFilter(record.key, record);
    expect(acquire(defs)).toBe(record);
    expect(record.refCount).toBe(1);
    expect(append).toHaveBeenCalledOnce();
    expect(image).toHaveBeenCalledOnce();
    expect(create).toHaveBeenCalledOnce();
});

it("keeps a peer's nodes and pending preload intact and reuses them on retry", async () => {
    const defs = ensureSvgDefs(document)!;
    const peer = acquire(defs, "peer");
    const arch = peer.archetype!;
    const pending = arch.preloadPromise;
    const append = failAfterAppend(defs, 1);
    expect(() => acquire(defs)).toThrow(failure);
    expect(arch.refCount).toBe(1);
    expect(arch.preloadPromise).toBe(pending);
    expect([...defs.children]).toEqual([peer.node]);
    expect(defs.isConnected).toBe(true);
    const retry = acquire(defs);
    expect(retry.archetype).toBe(arch);
    expect(append).toHaveBeenCalledTimes(2);
    expect(create).toHaveBeenCalledOnce();
    peer.preloadImage!.dispatchEvent(new Event("load"));
    await retry.readyPromise;
    expect(peer.ready && retry.ready).toBe(true);
    disposeSharedFilter(peer.key, true);
    disposeSharedFilter(retry.key, true);
    expect(arch.refCount).toBe(0);
    expect(defs.isConnected).toBe(false);
});

it.each([false, true])("rolls back a failed reattachment (idle = %s)", idle => {
    vi.spyOn(config, "PREBLUR_MODE", "get").mockReturnValue("svg");
    const oldDefs = ensureSvgDefs(document)!;
    const record = acquire(oldDefs);
    if (idle) releaseSharedFilter(record.key, record);
    const lastUsed = record.lastUsed;
    oldDefs.parentElement!.remove();
    vi.advanceTimersByTime(100);
    const defs = ensureSvgDefs(document)!;
    failAfterAppend(defs, 2);
    expect(() => acquire(defs)).toThrow(failure);
    expect(record.refCount).toBe(idle ? 0 : 1);
    expect(record.lastUsed).toBe(lastUsed);
    expect(lruUnusedFilterKeys.has(record.key)).toBe(idle);
    expect([...oldDefs.children]).toEqual([record.node, record.nodeT1]);
    expect(defs.isConnected).toBe(false);
    if (!idle) releaseSharedFilter(record.key, record);
    vi.advanceTimersByTime(5000);
    expect(sharedFilters.size).toBe(0);
});

it("isolates synchronous decode failure and lets a later owner retry", async () => {
    const defs = ensureSvgDefs(document)!;
    const broken = document.createElement("img");
    broken.decode = () => { throw failure; };
    vi.spyOn(globalThis, "Image").mockImplementationOnce(() => broken);
    const record = acquire(defs);
    await expect(record.readyPromise).resolves.toBeUndefined();
    expect(record.ready).toBe(false);
    expect(record.archetype?.decodeFailed).toBe(true);
    expect(record.preloadTimerId).toBeNull();
    disposeSharedFilter(record.key, true);
    const next = acquire(ensureSvgDefs(document)!);
    next.preloadImage!.dispatchEvent(new Event("load"));
    await next.readyPromise;
    expect(next.ready).toBe(true);
});
