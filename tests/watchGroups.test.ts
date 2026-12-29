import { afterEach, describe, expect, it, vi } from "vitest";
import { glassEffect, type LiquidGlassGroup } from "../src/core/glassEffect.js";

const groups: LiquidGlassGroup[] = [];
function watch(root: HTMLElement | ShadowRoot, onEngineChange?: () => void) {
    const group = glassEffect(".card", {
        root, observe: true, injectStyles: false, engine: "css", onEngineChange,
    });
    groups.push(group);
    return group;
}

afterEach(() => {
    vi.restoreAllMocks();
    for (const group of groups.splice(0)) group.destroy();
});

async function settle() {
    await Promise.resolve();
    await Promise.resolve();
}

describe("selector watcher moves", () => {
    it("keeps the active controller when moving between observed roots in either direction", async () => {
        const root = document.createElement("section");
        const shadow = document.createElement("div").attachShadow({ mode: "open" });
        const card = root.appendChild(document.createElement("div"));
        card.className = "card";
        const source = watch(root);
        const target = watch(shadow);
        const instance = source.instances[0]!;
        const destroy = vi.spyOn(instance, "destroy");

        shadow.append(card);
        await settle();
        expect(source.instances).toHaveLength(0);
        expect(target.instances[0]).toBe(instance);
        target.update({ className: "in-shadow" });
        expect(card.classList.contains("in-shadow")).toBe(true);

        root.append(card);
        await settle();
        expect(target.instances).toHaveLength(0);
        expect(source.instances[0]).toBe(instance);
        expect(destroy).not.toHaveBeenCalled();
        card.remove();
        await settle();
        expect(destroy).toHaveBeenCalledOnce();
        expect(card.classList.contains("lg-on")).toBe(false);
    });

    it("survives source teardown from a later mount in the destination batch", async () => {
        const root = document.createElement("section");
        const other = document.createElement("section");
        const card = root.appendChild(document.createElement("div"));
        card.className = "card";
        const source = watch(root);
        const original = source.instances[0]!;
        const target = watch(other, () => source.destroy());
        const next = document.createElement("div");
        next.className = "card";
        other.append(card, next);
        await settle();
        expect(source.instances).toHaveLength(0);
        expect(target.instances[0]).toBe(original);
        expect(card.classList.contains("lg-on")).toBe(true);
        target.destroy();
        expect(card.classList.contains("lg-on")).toBe(false);
    });

    it("releases a pending handoff if a later mount destroys the destination", async () => {
        const root = document.createElement("section");
        const other = document.createElement("section");
        const card = root.appendChild(document.createElement("div"));
        card.className = "card";
        const source = watch(root);
        const destroy = vi.spyOn(source.instances[0]!, "destroy");
        const target = watch(other, () => target.destroy());
        const next = document.createElement("div");
        next.className = "card";
        other.append(card, next);
        await settle();
        expect(source.instances).toHaveLength(0);
        expect(target.instances).toHaveLength(0);
        expect(destroy).toHaveBeenCalledOnce();
        expect(other.querySelector(".lg-on")).toBeNull();
    });

    it("rolls back a failed handoff without destroying or retaining the source", async () => {
        const root = document.createElement("section");
        const other = document.createElement("section");
        const card = root.appendChild(document.createElement("div"));
        card.className = "card";
        const source = watch(root);
        const destroy = vi.spyOn(source.instances[0]!, "destroy");
        const next = document.createElement("div");
        next.className = "card";
        other.append(card, next);
        expect(() => watch(other, () => { throw new Error("failed mount"); })).toThrow("failed mount");
        expect(destroy).not.toHaveBeenCalled();
        await settle();
        expect(destroy).toHaveBeenCalledOnce();
        expect(other.querySelector(".lg-on")).toBeNull();
    });

    it("discovers HTML cards inside an inserted SVG foreignObject, skipping SVG matches", async () => {
        const root = document.createElement("section");
        const group = watch(root);
        root.innerHTML = '<svg class="card"><foreignObject><div class="card"></div></foreignObject></svg>';
        await settle();
        expect(group.instances.map(instance => instance.element)).toEqual([root.querySelector("div")]);
    });

    it("scans nested moves once while retaining inside-out discovery order", async () => {
        const root = document.createElement("section");
        const group = watch(root);
        const scans = vi.spyOn(Element.prototype, "querySelectorAll");
        const cards: HTMLElement[] = [];
        for (let i = 0; i < 64; i++) {
            const wrapper = root.appendChild(document.createElement("article"));
            wrapper.className = "card";
            if (i) wrapper.append(cards[i - 1]!);
            cards.push(wrapper);
        }
        await settle();
        expect(group.instances.map(instance => instance.element)).toEqual(cards);
        const visits = scans.mock.calls.reduce((count, [selector], i) =>
            count + (selector === ".card" ? scans.mock.results[i]!.value.length : 0), 0);
        expect(visits).toBe(cards.length - 1);
    });
});
