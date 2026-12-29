import { afterEach, describe, expect, it, vi } from "vitest";
import { createGlassSwitch } from "../src/core/switch.js";

const switches: ReturnType<typeof createGlassSwitch>[] = [];

afterEach(() => {
    for (const sw of switches.splice(0)) sw.destroy();
    vi.restoreAllMocks();
    document.body.replaceChildren();
});

function mount(markup: string, itemSelector?: string) {
    document.body.innerHTML = markup;
    const host = document.querySelector<HTMLElement>("[data-host]")!;
    const items = Array.from(host.querySelectorAll("button"));
    // Nonzero geometry exercises the cache rather than the layout-less fallback.
    for (const item of items) {
        Object.defineProperties(item, {
            offsetWidth: { value: 80 },
            offsetLeft: { get: () => Array.from(host.querySelectorAll("button")).indexOf(item) * 80 },
        });
    }
    const onChange = vi.fn();
    const sw = createGlassSwitch(host, { engine: "css", itemSelector, onChange });
    switches.push(sw);
    const key = (key: string) => host.dispatchEvent(new KeyboardEvent("keydown", { key, cancelable: true }));
    return { host, items, sw, onChange, key };
}

describe("switch membership", () => {
    it("respects native fieldset disabling and its first legend exception", () => {
        const { items, sw, key, onChange } = mount(`
            <nav data-host>
                <fieldset disabled>
                    <legend><button>one</button></legend>
                    <button>two</button>
                </fieldset>
                <button>three</button>
            </nav>`);
        expect(items[1]!.disabled).toBe(false);
        expect(items[1]!.matches(":disabled")).toBe(true);
        expect(sw.value).toBe("one");
        sw.setValue("two", false);
        sw.setActiveIndex(1, false);
        items[1]!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        expect(onChange).not.toHaveBeenCalled();
        key("ArrowDown");
        expect(sw.value).toBe("three");
        expect(document.activeElement).toBe(items[2]);
    });

    it.each(["host", "ancestor"])("invalidates enabled items when the %s fieldset toggles", async (location) => {
        const buttons = "<button>one</button><button>two</button>";
        const { sw, key, items, onChange } = mount(location === "host"
            ? `<fieldset data-host>${buttons}</fieldset>`
            : `<fieldset><nav data-host>${buttons}</nav></fieldset>`);
        const fieldset = document.querySelector("fieldset")!;
        fieldset.disabled = true;
        key("End");
        expect(sw.value).toBe("one");
        sw.update({ value: "two" });
        expect(sw.value).toBe("one");
        fieldset.disabled = false;
        await Promise.resolve();
        expect(sw.value).toBe("two");
        expect(items[1]!.getAttribute("aria-selected")).toBe("true");
        expect(onChange).not.toHaveBeenCalled();
    });

    it("rechecks an enclosing fieldset when the first legend changes", async () => {
        const { sw, key, host } = mount(`
            <fieldset disabled><legend><nav data-host>
                <button>one</button><button>two</button>
            </nav></legend></fieldset>`);
        const fieldset = host.closest("fieldset")!;
        fieldset.prepend(document.createElement("legend"));
        await Promise.resolve();
        key("End");
        expect(sw.value).toBe("one");
        fieldset.firstElementChild!.remove();
        key("End");
        expect(sw.value).toBe("two");
    });

    it("updates explicit hidden exclusions before a key and after observer delivery", async () => {
        const { sw, key, items, onChange } = mount(
            "<nav data-host><button>one</button><button>two</button><button>three</button></nav>",
            "button:not([hidden])",
        );
        items[1]!.hidden = true;
        key("ArrowDown");
        expect(onChange).toHaveBeenCalledWith("three", 1, items[2]);
        expect(items[1]!.hasAttribute("aria-selected")).toBe(false);
        items[1]!.hidden = false;
        await Promise.resolve();
        expect(sw.activeIndex).toBe(2);
        expect(sw.value).toBe("three");
        expect(onChange).toHaveBeenCalledTimes(1);
    });

    it("retains a pending controlled selection when a pointer gesture is cancelled", async () => {
        const { host, sw, items, onChange } = mount(
            "<nav data-host><button>one</button><button disabled>two</button></nav>",
        );
        sw.update({ value: "two" });
        host.dispatchEvent(new MouseEvent("pointerdown"));
        expect(host.classList.contains("is-pressed")).toBe(true);
        window.dispatchEvent(new MouseEvent("pointercancel"));
        expect(host.classList.contains("is-pressed")).toBe(false);
        items[1]!.disabled = false;
        await Promise.resolve();
        expect(sw.value).toBe("two");
        expect(onChange).not.toHaveBeenCalled();
    });

    it("includes controls enabled by a fieldset just before drag release", () => {
        let now = 1000;
        vi.spyOn(performance, "now").mockImplementation(() => now);
        const { host, items, sw, onChange } = mount(`
            <nav data-host><button>one</button>
                <fieldset disabled><button>two</button></fieldset>
                <button>three</button>
            </nav>`);
        host.dispatchEvent(new MouseEvent("pointerdown"));
        window.dispatchEvent(new MouseEvent("pointermove", { clientX: 80 }));
        expect(items[1]!.classList.contains("active")).toBe(false);
        now += 1000;
        host.querySelector("fieldset")!.disabled = false;
        window.dispatchEvent(new MouseEvent("pointerup", { clientX: 80 }));
        expect(sw.value).toBe("two");
        expect(onChange).toHaveBeenCalledWith("two", 1, items[1]);
    });

    it("does not use stale enabled items after moving the switch into a disabled fieldset", () => {
        const { host, sw, key } = mount("<nav data-host><button>one</button><button>two</button></nav>");
        const fieldset = document.createElement("fieldset");
        fieldset.disabled = true;
        document.body.append(fieldset);
        fieldset.append(host);
        key("End");
        expect(sw.value).toBe("one");
        fieldset.disabled = false;
        key("End");
        expect(sw.value).toBe("two");
    });

    it("keeps the selected element through reorder, value changes and disabled attribute updates", async () => {
        const { host, items: [a, b, c], sw, onChange, key } = mount(`
            <nav data-host><button>one</button><button data-value="two">B</button><button>three</button></nav>`);
        sw.setValue("two", false);
        onChange.mockClear();
        host.append(b!);
        b!.dataset.switchValue = "updated";
        c!.setAttribute("disabled", "false");
        await Promise.resolve();
        expect([sw.value, sw.activeIndex]).toEqual(["updated", 2]);
        expect(onChange).not.toHaveBeenCalled();
        key("ArrowUp");
        expect(onChange).toHaveBeenCalledWith("one", 0, a);
        c!.removeAttribute("disabled");
        key("ArrowDown");
        expect(onChange).toHaveBeenCalledWith("three", 1, c);
    });

    it("falls through an empty data-switch-value to data-value before label text", () => {
        const { items, sw } = mount(`
            <nav data-host><button>one</button><button data-switch-value="id" data-value="alias">Label</button></nav>`);
        items[1]!.dataset.switchValue = "";
        sw.setValue("alias", false);
        expect(sw.activeIndex).toBe(1);
        expect(sw.value).toBe("alias");
    });
});
