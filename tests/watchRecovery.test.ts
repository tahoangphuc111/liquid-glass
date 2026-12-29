import { afterEach, expect, it } from "vitest";
import { glassEffect, type LiquidGlassGroup } from "../src/core/glassEffect.js";

const options = { observe: true, injectStyles: false, engine: "css" } as const;
const groups: LiquidGlassGroup[] = [];

function watch(root: HTMLElement | ShadowRoot) {
    const group = glassEffect({ root, ...options });
    groups.push(group);
    return group;
}

afterEach(() => {
    for (const group of groups.splice(0)) group.destroy();
});

async function settle() {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
}

function range() {
    const input = document.createElement("input");
    input.type = "range";
    input.setAttribute("data-lg-slider", "");
    return input;
}

it("does not start auto-discovery for an explicitly missing target", async () => {
    const root = document.createElement("section");
    root.innerHTML = "<div data-liquid-glass></div>";
    const group = glassEffect(undefined, { root, ...options });
    groups.push(group);
    root.append(range());
    await settle();
    expect(group.instances).toHaveLength(0);
    expect(root.querySelector(".lg-on, .lg-slider")).toBeNull();
});

it("reacquires a disposed card reinserted before removal delivery", async () => {
    const root = document.createElement("section");
    root.innerHTML = "<article data-liquid-glass></article>";
    const card = root.firstElementChild!;
    const group = watch(root);
    const original = group.instances[0]!;
    card.remove();
    original.destroy();
    const wrapper = root.appendChild(document.createElement("div"));
    wrapper.append(card);
    await settle();
    expect(group.instances).toHaveLength(1);
    expect(group.instances[0]).not.toBe(original);
    group.update({ className: "recovered" });
    expect(card.classList.contains("recovered")).toBe(true);
    group.destroy();
    expect(card.classList.contains("lg-on")).toBe(false);
});

it.each(["same", "shadow"])("keeps the slider at the moved input in the %s root", async mode => {
    const root = document.createElement("section");
    const input = root.appendChild(range());
    const source = watch(root);
    const destination = mode === "same" ? root.appendChild(document.createElement("div"))
        : document.createElement("div").attachShadow({ mode: "open" });
    const target = mode === "same" ? source : watch(destination);
    destination.append(input);
    await settle();
    expect(destination.querySelector(".lg-slider > input")).toBe(input);
    expect(root.querySelector(":scope > .lg-slider")).toBeNull();
    if (target !== source) expect(source.instances).toHaveLength(0);
    expect(target.instances).toHaveLength(1);
    input.value = "80";
    input.dispatchEvent(new Event("input"));
    expect(input.parentElement?.style.getPropertyValue("--lg-slider-progress")).toBe("0.8000");
    target.destroy();
    expect(input.parentNode).toBe(destination);
    expect(input.classList.contains("lg-slider-native")).toBe(false);
});

it("does not discard the new control when a watched range is replaced", async () => {
    const root = document.createElement("section");
    const old = root.appendChild(range());
    const group = watch(root);
    const next = range();
    old.replaceWith(next);
    await settle();
    expect(root.querySelector(".lg-slider > input")).toBe(next);
    expect(group.instances.map(instance => instance.element)).toEqual([next]);
    group.destroy();
    expect(root.firstElementChild).toBe(next);
});
