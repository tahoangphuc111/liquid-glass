import { afterEach, describe, expect, it, vi } from "vitest";
import { createGlassSwitch } from "../src/core/switch.js";

const switches: ReturnType<typeof createGlassSwitch>[] = [];

afterEach(() => {
    for (const sw of switches.splice(0)) sw.destroy();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
});

function fixture(count: number, sparse = false) {
    const nav = document.createElement("nav");
    const work = { disabledReads: 0, widthReads: 0 };
    const items = Array.from({ length: count }, (_, index) => {
        const item = document.createElement("button");
        item.textContent = String(index);
        if (sparse && index > 0 && index < count - 1) item.disabled = true;
        Object.defineProperties(item, {
            disabled: { get() { work.disabledReads++; return item.hasAttribute("disabled"); } },
            offsetWidth: { get() { work.widthReads++; return 80; } },
            offsetLeft: { value: index * 80, configurable: true },
        });
        nav.append(item);
        return item;
    });
    document.body.append(nav);
    const onChange = vi.fn();
    const sw = createGlassSwitch(nav, { engine: "css", onChange });
    switches.push(sw);
    const glider = nav.querySelector<HTMLElement>(".lg-switch-glider")!;
    const key = (key: string) => nav.dispatchEvent(new KeyboardEvent("keydown", { key, cancelable: true }));
    work.disabledReads = work.widthReads = 0;
    return { nav, sw, items, work, key, glider, onChange };
}

describe("switch updates", () => {
    it.each([32, 256])("bounds disabled checks across %i items after layout", async (count) => {
        let now = 1000;
        let nextId = 0;
        const frames = new Map<number, FrameRequestCallback>();
        vi.spyOn(performance, "now").mockImplementation(() => now);
        vi.spyOn(window, "requestAnimationFrame").mockImplementation(cb => {
            frames.set(++nextId, cb);
            return nextId;
        });
        vi.spyOn(window, "cancelAnimationFrame").mockImplementation(id => { frames.delete(id); });
        const { nav, sw, work, key, items } = fixture(count, true);
        for (let i = 0; i < 8; i++) key(i % 2 ? "ArrowUp" : "ArrowDown");
        expect(sw.activeIndex).toBe(0);
        expect(document.activeElement).toBe(items[0]);
        const keys = work.disabledReads;
        sw.setActiveIndex(count - 1);
        work.disabledReads = 0;
        for (let i = 0; i < 8; i++) {
            now += 16;
            const callbacks = [...frames.values()];
            frames.clear();
            for (const callback of callbacks) callback(now);
            await Promise.resolve();
        }
        expect(items[count - 1]!.classList.contains("active")).toBe(true);
        const animation = work.disabledReads;
        expect(work.widthReads).toBe(0);
        nav.dispatchEvent(new MouseEvent("pointerdown"));
        work.disabledReads = 0;
        for (let i = 1; i <= 8; i++) {
            window.dispatchEvent(new MouseEvent("pointermove", { clientX: -i * 80 }));
        }
        const drag = work.disabledReads;
        expect(keys).toBe(0);
        expect(animation).toBeLessThanOrEqual(16);
        expect(drag).toBeLessThanOrEqual(16);
    });

    it("updates text values in place and applies pending class-disabled selections silently", async () => {
        const { sw, items, onChange } = fixture(3);
        items[0]!.firstChild!.nodeValue = "  changed  ";
        await Promise.resolve();
        expect(sw.value).toBe("changed");
        items[1]!.classList.add("is-disabled");
        sw.update({ value: "1" });
        await Promise.resolve();
        expect(sw.value).toBe("changed");
        items[1]!.classList.remove("is-disabled");
        await Promise.resolve();
        expect(sw.value).toBe("1");
        expect(onChange).not.toHaveBeenCalled();
    });

    it("uses current membership and values before observer delivery", async () => {
        const { items, key, sw, onChange } = fixture(4);
        items[1]!.remove();
        items[2]!.dataset.value = "new";
        key("ArrowDown");
        expect(onChange).toHaveBeenCalledWith("new", 1, items[2]);
        expect(document.activeElement).toBe(items[2]);
        items[2]!.dataset.value = "other";
        sw.setValue("other", false);
        await Promise.resolve();
        expect(sw.value).toBe("other");
        expect(items[2]!.getAttribute("aria-selected")).toBe("true");
    });

    it("includes newly enabled items on release before mutation delivery", () => {
        let now = 1000;
        vi.spyOn(performance, "now").mockImplementation(() => now);
        const { nav, items, sw } = fixture(5, true);
        nav.dispatchEvent(new MouseEvent("pointerdown"));
        window.dispatchEvent(new MouseEvent("pointermove", { clientX: 160 }));
        now += 1000;
        items[2]!.removeAttribute("disabled");
        window.dispatchEvent(new MouseEvent("pointerup", { clientX: 160 }));
        expect(sw.activeIndex).toBe(2);
    });

    it("ignores mutations inside the glass layers", async () => {
        const { nav, glider, work } = fixture(32);
        glider.append(document.createElement("canvas"));
        nav.querySelector(".lg-switch-track")!.append(document.createElement("span"));
        await Promise.resolve();
        expect(work.widthReads).toBe(0);
    });

    it("remeasures role, data and class membership and restores removed items", async () => {
        const { nav, sw, items } = fixture(2);
        const tab = document.createElement("div");
        tab.textContent = "extra";
        Object.defineProperty(tab, "offsetLeft", { value: 40 });
        nav.insertBefore(tab, items[1]!);
        await Promise.resolve();
        for (const [name, value] of [["role", "tab"], ["data-switch-item", ""], ["class", "lg-switch-item"]]) {
            tab.setAttribute(name, value);
            await Promise.resolve();
            sw.setActiveIndex(1, false);
            expect(sw.value).toBe("extra");
            tab.removeAttribute(name);
            await Promise.resolve();
            expect(sw.value).toBe("1");
            expect(tab.hasAttribute("aria-selected")).toBe(false);
        }
    });
});
