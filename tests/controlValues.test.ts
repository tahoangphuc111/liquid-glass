import { afterEach, describe, expect, it, vi } from "vitest";
import { createGlassSlider } from "../src/core/slider.js";
import { createGlassSwitch } from "../src/core/switch.js";

const controls: { destroy(): void }[] = [];

afterEach(() => {
    for (const control of controls.splice(0)) control.destroy();
    document.body.replaceChildren();
});

function pointer(target: EventTarget, type: string, pointerId = 1, clientX = 0) {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX });
    Object.defineProperty(event, "pointerId", { value: pointerId });
    return target.dispatchEvent(event);
}

function mountSlider() {
    document.body.innerHTML = `<form><fieldset>
        <input type="range" min="-1" max="1" step="0.25" value="0">
    </fieldset></form>`;
    const input = document.querySelector("input")!;
    const onChange = vi.fn();
    const slider = createGlassSlider(input, { engine: "css", onChange });
    controls.push(slider);
    return { slider, input, wrapper: input.parentElement!, fieldset: input.closest("fieldset")!, onChange };
}

describe("native range synchronization", () => {
    it("reports clamped values and follows native fractional steps", () => {
        const { slider, input, wrapper, onChange } = mountSlider();
        slider.setValue(4, false);
        slider.setValue(3, false);
        expect(onChange).toHaveBeenCalledTimes(1);
        expect(onChange).toHaveBeenCalledWith(1, input);
        input.stepDown();
        input.dispatchEvent(new Event("input"));
        input.dispatchEvent(new Event("change"));
        expect(slider.value).toBe(0.75);
        expect(wrapper.style.getPropertyValue("--lg-slider-progress")).toBe("0.8750");
        expect(onChange).toHaveBeenCalledTimes(2);
    });

    it("ends a press on fieldset disable and respects the first legend exception", async () => {
        const { fieldset, wrapper, input } = mountSlider();
        pointer(input, "pointerdown");
        expect(wrapper.classList.contains("is-active")).toBe(true);
        fieldset.disabled = true;
        await Promise.resolve();
        expect(wrapper.classList.contains("is-active")).toBe(false);
        expect(wrapper.classList.contains("is-disabled")).toBe(true);
        pointer(input, "pointerdown");
        expect(wrapper.classList.contains("is-active")).toBe(false);
        const legend = document.createElement("legend");
        fieldset.prepend(legend);
        legend.append(wrapper);
        await Promise.resolve();
        expect(wrapper.classList.contains("is-disabled")).toBe(false);
        pointer(input, "pointerdown");
        expect(wrapper.classList.contains("is-active")).toBe(true);
        pointer(window, "pointercancel");
        expect(wrapper.classList.contains("is-active")).toBe(false);
    });

    it("tracks a new fieldset after refresh and guards presses before observer delivery", async () => {
        const { slider, input, wrapper } = mountSlider();
        const next = document.body.appendChild(document.createElement("fieldset"));
        next.append(wrapper);
        slider.refresh();
        next.disabled = true;
        pointer(input, "pointerdown");
        expect(wrapper.classList.contains("is-active")).toBe(false);
        await Promise.resolve();
        expect(wrapper.classList.contains("is-disabled")).toBe(true);
        next.disabled = false;
        await Promise.resolve();
        expect(wrapper.classList.contains("is-disabled")).toBe(false);
    });

    it("deduplicates an input dispatched before the reset microtask runs", async () => {
        const { input, onChange } = mountSlider();
        input.form!.reset();
        input.value = "0.75";
        input.dispatchEvent(new Event("input"));
        await Promise.resolve();
        input.dispatchEvent(new Event("change"));
        expect(onChange).toHaveBeenCalledTimes(1);
        expect(onChange).toHaveBeenCalledWith(0.75, input);
    });

    it.each([false, true])("deduplicates across a reset only if cancelled (%s)", async (cancel) => {
        const { input, wrapper, onChange } = mountSlider();
        input.value = "1";
        input.dispatchEvent(new Event("input"));
        if (cancel) input.form!.addEventListener("reset", event => event.preventDefault());
        input.form!.reset();
        await Promise.resolve();
        expect(wrapper.style.getPropertyValue("--lg-slider-progress")).toBe(cancel ? "1.0000" : "0.5000");
        expect(onChange).toHaveBeenCalledTimes(1);
        input.value = "1";
        input.dispatchEvent(new Event("change"));
        expect(onChange).toHaveBeenCalledTimes(cancel ? 1 : 2);
    });
});

function mountSwitch() {
    document.body.innerHTML = "<fieldset><nav><button>A</button><button disabled>B</button></nav></fieldset>";
    const host = document.querySelector("nav")!;
    const second = host.querySelectorAll("button")[1]!;
    const onChange = vi.fn();
    const sw = createGlassSwitch(host, { engine: "css", onChange });
    controls.push(sw);
    return { sw, host, second, fieldset: host.closest("fieldset")!, onChange };
}

describe("switch gestures", () => {
    it("ignores track presses when every tab is disabled", () => {
        const { host, fieldset } = mountSwitch();
        fieldset.disabled = true;
        pointer(host, "pointerdown");
        expect(host.classList.contains("is-pressed")).toBe(false);
    });

    it("preserves a pending selection if all items become disabled during a drag", async () => {
        const { sw, host, second, fieldset, onChange } = mountSwitch();
        sw.update({ value: "B" });
        pointer(host, "pointerdown");
        pointer(window, "pointermove", 1, 80);
        expect(host.classList.contains("is-dragging")).toBe(true);
        fieldset.disabled = true;
        pointer(window, "pointerup", 1, 80);
        expect(host.classList.contains("is-dragging")).toBe(false);
        fieldset.disabled = false;
        second.disabled = false;
        await Promise.resolve();
        expect(sw.value).toBe("B");
        expect(onChange).not.toHaveBeenCalled();
    });

    it("ignores a second pointer's click until the dragging pointer cancels", () => {
        const { sw, host, second, onChange } = mountSwitch();
        second.disabled = false;
        pointer(host, "pointerdown");
        pointer(window, "pointermove", 1, 80);
        pointer(second, "pointerdown", 2);
        pointer(window, "pointerup", 2);
        expect(pointer(second, "click", 2)).toBe(false);
        expect(host.classList.contains("is-dragging")).toBe(true);
        pointer(window, "pointercancel");
        expect(sw.value).toBe("A");
        expect(onChange).not.toHaveBeenCalled();
        second.click();
        expect(sw.value).toBe("B");
    });
});
