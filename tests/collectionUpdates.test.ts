import { afterEach, describe, expect, it, vi } from "vitest";
import { glassEffect, type LiquidGlassGroup } from "../src/core/glassEffect.js";

const options = { observe: true, injectStyles: false, engine: "css" } as const;
const groups: LiquidGlassGroup[] = [];

afterEach(() => {
    vi.restoreAllMocks();
    for (const group of groups.splice(0)) group.destroy();
});

async function settle() {
    await Promise.resolve();
    await Promise.resolve();
}

describe("observed collection updates", () => {
    it("does no collection membership checks for text-only churn", async () => {
        const root = document.createElement("section");
        root.innerHTML = '<span>0</span>' + '<div class="card"></div>'.repeat(256);
        const label = root.firstElementChild!;
        const group = glassEffect(".card", { root, ...options });
        groups.push(group);
        const checks = vi.spyOn(root, "contains");
        for (let i = 1; i <= 32; i++) {
            label.textContent = String(i);
            await settle();
        }
        expect(group.instances).toHaveLength(256);
        expect(checks.mock.calls.length).toBe(0);
    });

    it("avoids full membership scans for unrelated removals and individual moves", async () => {
        const root = document.createElement("section");
        root.innerHTML = '<aside><b></b></aside>' + '<div class="card"></div>'.repeat(256);
        const group = glassEffect(".card", { root, ...options });
        groups.push(group);
        const publicList = group.instances;
        const member = publicList[0]!;
        const target = root.firstElementChild!;
        const unrelated = target.firstElementChild!;
        const checks = vi.spyOn(root, "contains");
        unrelated.remove();
        await settle();
        expect(checks.mock.calls.length).toBe(0);
        target.append(member.element);
        await settle();
        expect(checks.mock.calls.length).toBeLessThan(5);
        expect(group.instances[0]).toBe(member);

        // The new ancestor was unrelated when the group first mounted.
        target.remove();
        target.replaceChildren();
        await settle();
        expect(group.instances).toBe(publicList);
        expect(publicList).toHaveLength(255);
        expect(publicList).not.toContain(member);
    });

    it("tracks members moved out of a detached wrapper before records are delivered", async () => {
        const root = document.createElement("section");
        root.innerHTML = '<aside><div class="card"></div></aside><footer></footer>';
        const group = glassEffect(".card", { root, ...options });
        groups.push(group);
        const member = group.instances[0]!;
        const footer = root.lastElementChild!;
        root.firstElementChild!.remove();
        footer.append(member.element);
        await settle();
        expect(group.instances).toEqual([member]);
        footer.remove();
        footer.replaceChildren();
        await settle();
        expect(group.instances).toHaveLength(0);
    });

    it("drops elements removed with their ancestor during mounting", async () => {
        const root = document.createElement("section");
        root.innerHTML = '<aside><div class="card"></div></aside>';
        const wrapper = root.firstElementChild!;
        const group = glassEffect(".card", { root, ...options, onEngineChange() {
            wrapper.remove();
            wrapper.replaceChildren();
        } });
        groups.push(group);
        await settle();
        expect(group.instances).toHaveLength(0);
    });

    it("queries a growing subtree once across prebuilt intermediate wrappers", async () => {
        const root = document.createElement("section");
        const group = glassEffect(".card", { root, ...options });
        groups.push(group);
        const scans = vi.spyOn(Element.prototype, "querySelectorAll");
        let parent = root;
        for (let i = 0; i < 128; i++) {
            const item = document.createElement("article");
            const inner = item.appendChild(document.createElement("div"));
            parent.appendChild(item);
            parent = inner;
        }
        parent.className = "card";
        await settle();
        expect(group.instances.map(i => i.element)).toEqual([parent]);
        expect(scans.mock.calls.filter(([s]) => s === ".card").length).toBe(1);
    });

    it("observes changes made by the initial mount callback, even on a detached root", async () => {
        const root = document.createElement("section");
        root.innerHTML = '<div class="card"></div><div class="card"></div>';
        const first = root.firstElementChild!;
        const second = root.lastElementChild!;
        const replacement = document.createElement("div");
        replacement.className = "card";
        const mounted = vi.fn(() => {
            if (first.parentNode) root.replaceChildren(replacement);
        });
        const group = glassEffect(".card", { root, ...options, onEngineChange: mounted });
        groups.push(group);
        await settle();
        expect(group.instances).toHaveLength(1);
        expect(group.instances[0]!.element).toBe(replacement);
        expect(mounted).toHaveBeenCalledTimes(2);
        expect(first.classList.contains("lg-on")).toBe(false);
        expect(second.classList.contains("lg-on")).toBe(false);
    });

    it("disconnects observation if the initial mount fails", async () => {
        const root = document.createElement("section");
        root.innerHTML = '<div class="card"></div>';
        const mounted = vi.fn().mockImplementationOnce(() => { throw new Error("mount failed"); });
        expect(() => glassEffect(".card", { root, ...options, onEngineChange: mounted }))
            .toThrow("mount failed");
        const next = document.createElement("div");
        next.className = "card";
        root.append(next);
        await settle();
        expect(mounted).toHaveBeenCalledOnce();
        expect(next.classList.contains("lg-on")).toBe(false);
    });

    it("keeps discovery order and root-relative selector dependencies through moves", async () => {
        const root = document.createElement("section");
        root.innerHTML = '<div class="flag"></div><section><i class="card"></i></section>';
        const group = glassEffect(":scope > .flag + section .card", { root, ...options });
        groups.push(group);
        const original = group.instances[0]!;
        const section = root.lastElementChild!;
        const first = document.createElement("i");
        first.className = "card";
        const wrapper = document.createElement("div");
        wrapper.innerHTML = '<i class="card"></i>';
        const second = wrapper.firstElementChild!;
        section.append(first);
        wrapper.append(first);
        section.prepend(wrapper);
        root.append(section.cloneNode(true));
        await settle();
        expect(group.instances[0]).toBe(original);
        expect(group.instances).toHaveLength(3);
        expect(group.instances[1]!.element).toBe(first);
        expect(group.instances[2]!.element).toBe(second);
        wrapper.remove();
        wrapper.replaceChildren();
        await settle();
        expect(group.instances).toEqual([original]);
    });
});
