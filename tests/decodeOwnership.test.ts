import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_GLASS_CONFIG, formatCssFallbackFilter } from "../src/core/config.js";
import {
    activeElements, destroyLiquidGlass, elementStateMap, flushDirtyElements, getSvgBudgetStats,
    registerManagedElement, scheduleRebuildLiquidGlass, unregisterManagedElement,
} from "../src/core/engine.js";
import type { SharedFilterRecord } from "../src/core/filter.js";

const config = { ...DEFAULT_GLASS_CONFIG, axis: "x" as const };

beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("__LG_FORCE_CHROMIUM__", true);
    vi.stubGlobal("devicePixelRatio", 1);
    let id = 0;
    vi.stubGlobal("URL", class extends URL {
        static createObjectURL() { return "blob:decode-" + ++id; }
        static revokeObjectURL() {}
    });
});

afterEach(() => {
    vi.restoreAllMocks();
    destroyLiquidGlass();
    document.body.replaceChildren();
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

function target(width = 160) {
    const el = document.body.appendChild(document.createElement("div"));
    Object.defineProperties(el, {
        offsetWidth: { configurable: true, value: width },
        offsetHeight: { value: 60 },
    });
    registerManagedElement(el, config);
    return el;
}

function pending(el: HTMLElement) {
    return elementStateMap.get(el)!.pendingFilter!.record;
}

function settle(record: SharedFilterRecord, event: "load" | "error") {
    const ready = record.readyPromise!;
    record.preloadImage!.dispatchEvent(new Event(event));
    return ready;
}

it("applies a newer measured size when the previous decode fails during a scheduler yield", async () => {
    const peers = Array.from({ length: 4 }, () => target(200));
    const warm = pending(peers[0]);
    await settle(warm, "load");
    const el = target();
    const previous = pending(el);
    Object.defineProperty(el, "offsetWidth", { value: 200 });
    // The fifth measurement is committed after scheduler.yield().
    vi.stubGlobal("scheduler", { yield: () => settle(previous, "error") });
    scheduleRebuildLiquidGlass();
    await flushDirtyElements();
    expect(previous.refCount).toBe(0);
    expect(el.style.getPropertyValue("--lg-filter")).toContain(warm.filterId);
    expect(warm.refCount).toBe(5);
    expect(getSvgBudgetStats().reservedPixels).toBe(5 * 200 * 60);
});

it("unwinds a throwing CSS fallback without losing the peer's updated saturation", async () => {
    const broken = target();
    const peer = target();
    const record = pending(broken);
    registerManagedElement(peer, { ...config, saturation: 0.4 });
    expect(pending(peer)).toBe(record);
    const failure = new Error("fallback write");
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(broken.style, "setProperty").mockImplementationOnce(() => { throw failure; });

    await settle(record, "error");
    await Promise.resolve();
    expect(peer.style.getPropertyValue("--lg-filter")).toBe(formatCssFallbackFilter(0.4));
    expect(record.refCount).toBe(0);
    expect(getSvgBudgetStats().reservedPixels).toBe(0);
    expect(activeElements.has(broken)).toBe(false);
    expect(elementStateMap.has(broken)).toBe(false);
    expect(warning).toHaveBeenCalledWith("[LiquidGlass] rebuild failed:", failure);
});

it.each(["css", "lite"])("respects a manual switch to %s before a shared decode completes", async mode => {
    const el = target();
    const peer = target();
    const record = pending(el);
    el.dataset.lgEngine = mode;
    registerManagedElement(el, config);
    await settle(record, "load");
    expect(peer.style.getPropertyValue("--lg-filter")).toContain(record.filterId);
    expect(el.style.getPropertyValue("--lg-filter")).not.toContain(record.filterId);
    expect(elementStateMap.has(el)).toBe(false);
    expect(record.refCount).toBe(1);
    expect(getSvgBudgetStats().reservedPixels).toBe(160 * 60);
});

it.each([false, true])("keeps a replacement registered before the fallback catch runs (new state = %s)", async replace => {
    const el = target();
    const record = pending(el);
    vi.spyOn(el.style, "setProperty").mockImplementationOnce(() => { throw new Error("old fallback"); });
    await settle(record, "error");
    if (replace) unregisterManagedElement(el);
    Object.defineProperty(el, "offsetWidth", { value: 240 });
    registerManagedElement(el, config);
    const next = pending(el);
    await Promise.resolve();
    await settle(next, "load");
    expect(el.style.getPropertyValue("--lg-filter")).toContain(next.filterId);
    expect(next.refCount).toBe(1);
    expect(record.refCount).toBe(0);
    expect(getSvgBudgetStats().reservedPixels).toBe(240 * 60);
});

it("uses the current root when the previous shadow host left during decode", async () => {
    const host = document.body.appendChild(document.createElement("section"));
    const root = host.attachShadow({ mode: "open" });
    const el = root.appendChild(document.createElement("div"));
    Object.defineProperties(el, { offsetWidth: { value: 160 }, offsetHeight: { value: 60 } });
    registerManagedElement(el, config);
    const old = pending(el);
    document.body.append(el);
    host.remove();
    await settle(old, "load");
    const local = document.querySelector("filter");
    expect(local).toBeTruthy();
    expect(el.style.getPropertyValue("--lg-filter")).toContain(local!.id);
    expect(old.refCount).toBe(0);
    expect(getSvgBudgetStats().reservedPixels).toBe(160 * 60);
});

it("releases the new root's filter when painting there throws during decode", async () => {
    const el = target();
    const old = pending(el);
    const root = document.body.appendChild(document.createElement("section")).attachShadow({ mode: "open" });
    root.append(el);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(el.style, "setProperty").mockImplementationOnce(() => { throw new Error("moved paint"); });
    await settle(old, "load");
    await Promise.resolve();
    expect(getSvgBudgetStats().reservedPixels).toBe(0);
    expect(elementStateMap.has(el)).toBe(false);
    expect(root.querySelector("filter")).toBeNull();
    expect(old.refCount).toBe(0);
});

it("keeps a changed config when a moved filter is repaired before the old catch runs", async () => {
    const el = target();
    const record = pending(el);
    const defs = record.node!.parentElement!;
    const root = document.body.appendChild(document.createElement("section")).attachShadow({ mode: "open" });
    root.append(record.node!);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(defs, "appendChild").mockImplementationOnce(() => { throw new Error("restore"); });
    await settle(record, "load");
    registerManagedElement(el, { ...config, saturation: 0.6 });
    await Promise.resolve();
    expect(el.style.getPropertyValue("--lg-filter")).toContain("saturate(0.6)");
    expect(elementStateMap.get(el)?.sharedKey).toBe(record.key);
    expect(record.refCount).toBe(1);
});

it("paints CSS after a failed decode even if the SVG definitions disappeared", async () => {
    const el = target();
    const record = pending(el);
    record.node!.remove();
    await settle(record, "error");
    expect(el.style.getPropertyValue("--lg-filter")).toBe(formatCssFallbackFilter());
    expect(el.classList.contains("lg-on")).toBe(true);
    expect(record.refCount).toBe(0);
    expect(getSvgBudgetStats().reservedPixels).toBe(0);
});

it("does not let a rejected Image.decode() repaint a target reused by another renderer", async () => {
    vi.stubGlobal("Image", class {
        decode() { return Promise.reject(new Error("decode")); }
        removeAttribute() {}
    });
    const el = target();
    const record = pending(el);
    const ready = record.readyPromise;
    const peer = target();
    unregisterManagedElement(el);
    el.dataset.lgEngine = "css";
    registerManagedElement(el, config);
    await ready;
    expect(record.archetype?.decodeFailed).toBe(true);
    expect(peer.style.getPropertyValue("--lg-filter")).toBe(formatCssFallbackFilter());
    expect(el.style.getPropertyValue("--lg-filter")).toBe("");
    expect(el.hasAttribute("data-lg-lite")).toBe(true);
    expect(elementStateMap.has(el)).toBe(false);
    expect(record.refCount).toBe(0);
});
