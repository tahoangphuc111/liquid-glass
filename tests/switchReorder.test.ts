import { afterEach, describe, expect, it, vi } from "vitest";
import { createGlassSwitch } from "../src/core/switch.js";

let sw: ReturnType<typeof createGlassSwitch>;

afterEach(() => {
    sw?.destroy();
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.body.replaceChildren();
});

function mount(role = "tablist") {
    const host = document.body.appendChild(document.createElement("nav"));
    host.setAttribute("role", role);
    const button = (value: string) => {
        const item = document.createElement("button");
        item.textContent = value;
        if (role === "tablist") item.setAttribute("role", "tab");
        Object.defineProperties(item, {
            offsetWidth: { value: 80 },
            offsetLeft: { get: () => Array.from(host.querySelectorAll("button")).indexOf(item) * 80 },
        });
        return item;
    };
    const a = button("a");
    const b = button("b");
    const c = button("c");
    host.append(a, b, c);
    const onChange = vi.fn();
    sw = createGlassSwitch(host, { engine: "css", onChange });
    const key = (key: string) => host.dispatchEvent(new KeyboardEvent("keydown", { key, cancelable: true }));
    const selected = () => Array.from(host.querySelectorAll("button"), item =>
        item.getAttribute(role === "tablist" ? "aria-selected" : "aria-pressed"));
    return { host, a, b, c, button, onChange, key, selected };
}

describe("switch selection during dynamic updates", () => {
    it("exposes the new selection at keyboard focus before the first animation frame", () => {
        const { host, a, b, c, button, onChange, key, selected } = mount();
        host.append(b);
        const inserted = button("new");
        host.insertBefore(inserted, b);
        inserted.dataset.value = "alias";
        inserted.dataset.switchValue = "target";
        c.setAttribute("aria-disabled", "true");
        let atFocus: (string | null)[] | undefined;
        inserted.addEventListener("focus", () => { atFocus = selected(); });

        key("ArrowDown");
        expect(onChange).toHaveBeenCalledExactlyOnceWith("target", 2, inserted);
        expect(document.activeElement).toBe(inserted);
        expect(a.classList.contains("active")).toBe(true);
        expect(atFocus).toEqual(["false", "false", "true", "false"]);
    });

    it("never marks the intermediate tab selected during an animated End key jump", () => {
        vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance"] });
        const { b, c, key, selected } = mount();
        const intermediate = vi.spyOn(b, "setAttribute");
        key("End");
        vi.advanceTimersByTime(1000);
        expect(c.classList.contains("active")).toBe(true);
        expect(selected()).toEqual(["false", "false", "true"]);
        expect(intermediate.mock.calls.filter(([name]) => name === "aria-selected")).toEqual([]);
    });

    it("keeps focus on the selected element if onChange reorders and refreshes", () => {
        const { host, b, onChange, key } = mount();
        onChange.mockImplementationOnce(() => {
            host.append(b);
            b.dataset.value = "renamed";
            sw.refresh();
        });
        key("ArrowDown");
        expect([sw.value, sw.activeIndex]).toEqual(["renamed", 2]);
        expect(document.activeElement).toBe(b);
    });

    it("does not focus a tab disabled by onChange before mutation delivery", async () => {
        const { a, b, key, onChange, selected } = mount();
        a.focus();
        onChange.mockImplementationOnce(() => b.setAttribute("aria-disabled", "true"));
        key("ArrowDown");
        await Promise.resolve();
        expect(sw.value).toBe("a");
        expect(selected()).toEqual(["true", "false", "false"]);
        expect(document.activeElement).toBe(a);
        expect(onChange).toHaveBeenCalledOnce();
    });

    it("reconciles a pending value enabled during an animation without another change event", async () => {
        const { host, b, c, onChange, key, selected } = mount();
        key("ArrowDown");
        c.disabled = true;
        sw.update({ value: "next" });
        c.dataset.switchValue = "next";
        host.insertBefore(c, b);
        c.disabled = false;
        b.disabled = true;
        await Promise.resolve();

        expect([sw.value, sw.activeIndex]).toEqual(["next", 1]);
        expect(onChange).toHaveBeenCalledExactlyOnceWith("b", 1, b);
        expect(selected()).toEqual(["false", "true", "false"]);
    });

    it("keeps aria-pressed on the committed button while a drag previews a different one", () => {
        const { host, b, selected, onChange } = mount("group");
        host.dispatchEvent(new MouseEvent("pointerdown"));
        window.dispatchEvent(new MouseEvent("pointermove", { clientX: 80 }));
        expect(b.classList.contains("active")).toBe(true);
        expect(sw.value).toBe("a");
        expect(selected()).toEqual(["true", "false", "false"]);
        window.dispatchEvent(new MouseEvent("pointercancel"));
        expect(onChange).not.toHaveBeenCalled();
    });
});
