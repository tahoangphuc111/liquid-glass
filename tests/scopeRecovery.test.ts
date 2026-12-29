import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { resolveGlassConfig } from "../src/core/config.js";
import {
    destroyLiquidGlass, elementStateMap, registerManagedElement, unregisterManagedElement,
} from "../src/core/engine.js";
import { sharedFilters } from "../src/core/filter.js";

const create = vi.fn((): string => "blob:scope-" + create.mock.calls.length);
const revoke = vi.fn();
const config = resolveGlassConfig({ alwaysOn: true });

beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("__LG_FORCE_CHROMIUM__", true);
    vi.stubGlobal("URL", class extends URL {
        static createObjectURL = create;
        static revokeObjectURL = revoke;
    });
});

afterEach(() => {
    destroyLiquidGlass();
    document.body.replaceChildren();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.clearAllMocks();
});

function target(parent: HTMLElement | ShadowRoot) {
    const el = parent.appendChild(document.createElement("div"));
    Object.defineProperties(el, { offsetWidth: { value: 160 }, offsetHeight: { value: 48 } });
    registerManagedElement(el, config);
    return el;
}

async function decoded(el: HTMLElement) {
    const record = elementStateMap.get(el)!.pendingFilter!.record;
    record.preloadImage!.dispatchEvent(new Event("load"));
    await record.readyPromise;
    expect(el.style.getPropertyValue("--lg-filter")).toContain(`url(#${record.filterId})`);
    return record;
}

it.each([false, true])("restores the live filter after a shadow SVG is cloned (pending = %s)", async pending => {
    const shadow = document.body.appendChild(document.createElement("aside")).attachShadow({ mode: "open" });
    const el = target(shadow);
    const record = pending ? elementStateMap.get(el)!.pendingFilter!.record : await decoded(el);
    const svg = shadow.querySelector("[data-lg-defs]")!;
    svg.replaceWith(svg.cloneNode(true));

    registerManagedElement(el, config);
    if (pending) expect(await decoded(el) === record).toBe(true);
    expect(shadow.querySelectorAll("filter")).toHaveLength(1);
    expect(shadow.getElementById(record.filterId)).toBe(record.node);
    expect(record.refCount).toBe(1);
    expect(create).toHaveBeenCalledOnce();
    unregisterManagedElement(el);
    expect(shadow.querySelector("[data-lg-defs]")).toBeNull();
});

it("recovers a filter when caller-owned defs move to another connected document", async () => {
    const frame = document.body.appendChild(document.createElement("iframe"));
    const doc = frame.contentDocument!;
    doc.body.innerHTML = '<svg><defs id="svg-defs"><linearGradient id="paint"/></defs></svg>';
    const svg = doc.querySelector("svg")!;
    const el = target(doc.body);
    const record = await decoded(el);
    document.body.append(svg);
    const peer = target(document.body);
    const other = sharedFilters.get(elementStateMap.get(peer)!.sharedKey!)!;

    registerManagedElement(el, config);
    const local = sharedFilters.get(elementStateMap.get(el)!.sharedKey!)!;
    expect(doc.getElementById(local.filterId)).toBe(local.node);
    expect(el.style.getPropertyValue("--lg-filter")).toContain(`url(#${local.filterId})`);
    expect(local.blobUrl).toBe(record.blobUrl);
    expect(svg.querySelector("filter")).toBe(other.node);
    expect(svg.querySelector("#paint")).toBeTruthy();
    expect(other.blobUrl).toBe(record.blobUrl);
    unregisterManagedElement(el);
    frame.remove();
    expect(revoke).not.toHaveBeenCalled();
    destroyLiquidGlass();
    expect(document.querySelector("svg")).toBe(svg);
    expect(revoke).toHaveBeenCalledExactlyOnceWith(other.blobUrl);
});

it("retires the old iframe record when the element and its SVG migrate together during preload", async () => {
    const frame = document.body.appendChild(document.createElement("iframe"));
    const doc = frame.contentDocument!;
    const el = target(doc.body);
    const old = elementStateMap.get(el)!.pendingFilter!.record;
    document.body.append(el, doc.querySelector("svg")!);
    frame.remove();
    old.preloadImage!.dispatchEvent(new Event("load"));
    await old.readyPromise;
    const next = sharedFilters.get(elementStateMap.get(el)!.sharedKey!)!;
    expect(el.style.getPropertyValue("--lg-filter")).toContain(`url(#${next.filterId})`);
    expect(next.blobUrl).toBe(old.blobUrl);
    expect(document.getElementById(next.filterId)).toBe(next.node);
    expect(sharedFilters.has(old.key)).toBe(false);
    expect(document.querySelectorAll("filter")).toHaveLength(1);
    expect(create).toHaveBeenCalledOnce();
    expect(revoke).not.toHaveBeenCalled();
    destroyLiquidGlass();
    expect(revoke).toHaveBeenCalledExactlyOnceWith(next.blobUrl);
});

it("does not pool SVG nodes adopted by a discarded iframe while idle", async () => {
    const el = target(document.body);
    const record = await decoded(el);
    const node = record.node!;
    unregisterManagedElement(el);
    const frame = document.body.appendChild(document.createElement("iframe"));
    frame.contentDocument!.body.append(node.closest("svg")!);
    frame.remove();
    vi.advanceTimersByTime(5100);
    expect(sharedFilters.size).toBe(0);
    const peer = target(document.body);
    const next = sharedFilters.get(elementStateMap.get(peer)!.sharedKey!)!;
    expect(next.node === node).toBe(false);
    expect(next.blobUrl).toBe(record.blobUrl);
});

it.each(["pending", "active", "scale update"])("repairs an individually moved filter during %s", async mode => {
    const frame = document.body.appendChild(document.createElement("iframe"));
    const el = target(document.body);
    const record = elementStateMap.get(el)!.pendingFilter!.record;
    if (mode !== "pending") await decoded(el);
    const foreign = frame.contentDocument!.body;
    foreign.innerHTML = "<svg><defs></defs></svg>";
    foreign.querySelector("defs")!.append(record.node!);
    if (mode === "pending") {
        record.preloadImage!.dispatchEvent(new Event("load"));
        await record.readyPromise;
    } else {
        registerManagedElement(el, mode === "active" ? config : { ...config, scaleRatio: 0.72 });
    }
    const current = sharedFilters.get(elementStateMap.get(el)!.sharedKey!)!;
    expect(document.getElementById(current.filterId) === current.node).toBe(true);
    expect(el.style.getPropertyValue("--lg-filter")).toContain(`url(#${current.filterId})`);
    expect(current.refCount).toBe(1);
    expect(current.blobUrl).toBe(record.blobUrl);
    expect(create).toHaveBeenCalledOnce();
});

it("releases the pending owner if restoring its moved node fails", async () => {
    const frame = document.body.appendChild(document.createElement("iframe"));
    const el = target(document.body);
    const record = elementStateMap.get(el)!.pendingFilter!.record;
    const defs = record.node!.parentElement!;
    frame.contentDocument!.body.append(record.node!);
    const error = new Error("restore failed");
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(defs, "appendChild").mockImplementationOnce(() => { throw error; });
    try {
        record.preloadImage!.dispatchEvent(new Event("load"));
        await record.readyPromise;
        await Promise.resolve();
        expect(warning).toHaveBeenCalledWith("[LiquidGlass] rebuild failed:", error);
        expect(elementStateMap.has(el)).toBe(false);
        expect(record.refCount).toBe(0);
    } finally {
        warning.mockRestore();
    }
});

it("charges reserved pixels using the target window density", () => {
    const frame = document.body.appendChild(document.createElement("iframe"));
    Object.defineProperty(frame.contentWindow!, "devicePixelRatio", { value: 2 });
    const element = target(frame.contentDocument!.body);
    expect(elementStateMap.get(element)!.reservedArea).toBe(160 * 48 * 4);
});
