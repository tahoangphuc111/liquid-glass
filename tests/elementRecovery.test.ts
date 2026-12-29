import { afterEach, describe, expect, it } from "vitest";
import {
    registerLiquidGlassElement,
    type LiquidGlassCustomElement,
} from "../src/core/customElement.js";

registerLiquidGlassElement("recovery-glass");
const Glass = customElements.get("recovery-glass")! as {
    new (): LiquidGlassCustomElement & {
        attributeChangedCallback(name: string, oldValue: string | null, value: string | null): void;
    };
    observedAttributes: string[];
};

// A subclass can react synchronously to the controller writing or restoring its theme.
class ReactiveGlass extends Glass {
    static observedAttributes = [...Glass.observedAttributes, "data-lg-theme"];
    onTheme?: () => void;

    attributeChangedCallback(name: string, oldValue: string | null, value: string | null) {
        if (name !== "data-lg-theme") {
            super.attributeChangedCallback(name, oldValue, value);
            return;
        }
        const callback = this.onTheme;
        this.onTheme = undefined;
        callback?.();
    }
}
customElements.define("reactive-glass", ReactiveGlass);

function createGlass() {
    const element = new ReactiveGlass();
    element.setAttribute("engine", "css");
    return element;
}

describe("custom element lifecycle recovery", () => {
    afterEach(() => {
        document.body.replaceChildren();
    });

    it("releases a controller disconnected before initialization returns", () => {
        const element = createGlass();
        element.onTheme = () => element.remove();
        document.body.append(element);
        expect(element.isConnected).toBe(false);
        expect(element.glassInstance).toBeNull();
        expect(element.classList.contains("lg-surface")).toBe(false);
        expect(element.hasAttribute("data-lg-theme")).toBe(false);
        expect(element.style.display).toBe("");
    });

    it("remounts in the destination document after a move during initialization", () => {
        const frame = document.body.appendChild(document.createElement("iframe"));
        const destination = frame.contentDocument!;
        destination.body.dataset.theme = "dark";
        const element = createGlass();
        element.onTheme = () => destination.body.append(element);
        document.body.append(element);
        expect(element.ownerDocument === destination).toBe(true);
        expect(element.glassInstance?.engine).toBe("css");
        expect(destination.querySelector("style[data-lg-styles]")).not.toBeNull();
        expect(element.dataset.lgTheme).toBe("dark");
        element.setAttribute("theme", "light");
        element.removeAttribute("theme");
        expect(element.dataset.lgTheme).toBe("dark");
        element.remove();
        expect(element.glassInstance).toBeNull();
        expect(element.hasAttribute("data-lg-surface")).toBe(false);
    });

    it("finishes teardown before reconnecting with the latest attributes", () => {
        const element = createGlass();
        element.setAttribute("pill", "");
        document.body.append(element);
        const original = element.glassInstance;
        element.onTheme = () => {
            document.body.append(element);
            element.removeAttribute("pill");
        };
        element.remove();
        expect(element.isConnected).toBe(true);
        expect(element.glassInstance?.engine).toBe("css");
        expect(element.glassInstance).not.toBe(original);
        expect(element.hasAttribute("data-lg-pill")).toBe(false);
        element.setAttribute("pill", "");
        expect(element.dataset.lgPill).toBe("true");
        element.remove();
        expect(element.classList.contains("lg-surface")).toBe(false);
    });

    it("cancels a pending reconnect and reads fresh attributes on a later mount", async () => {
        const element = createGlass();
        element.setAttribute("data-lg-pill", "true");
        document.body.append(element);
        element.onTheme = () => {
            document.body.append(element);
            element.remove();
        };
        element.remove();
        await Promise.resolve();
        expect(element.glassInstance).toBeNull();
        expect(element.classList.contains("lg-surface")).toBe(false);
        element.removeAttribute("data-lg-pill");
        document.body.append(element);
        expect(element.glassInstance?.engine).toBe("css");
        expect(element.hasAttribute("data-lg-pill")).toBe(false);
    });

    it("restores the default when a boolean attribute is removed during initialization", () => {
        const element = createGlass();
        element.setAttribute("pill", "");
        element.onTheme = () => element.removeAttribute("pill");
        document.body.append(element);
        expect(element.hasAttribute("data-lg-pill")).toBe(false);
    });

    it("applies a circular override on the first mount and restores original author attributes", () => {
        const element = createGlass();
        element.setAttribute("data-lg-corner-style", "squircle");
        element.setAttribute("corner-style", "circular");
        document.body.append(element);
        expect(element.hasAttribute("data-lg-corner-style")).toBe(false);
        element.removeAttribute("corner-style");
        expect(element.dataset.lgCornerStyle).toBe("squircle");
        element.setAttribute("corner-style", "circular");
        expect(element.hasAttribute("data-lg-corner-style")).toBe(false);
        element.remove();
        expect(element.dataset.lgCornerStyle).toBe("squircle");
    });

    it("restores the author's fallback when an override is removed during update", () => {
        const element = createGlass();
        element.setAttribute("data-lg-corner-style", "squircle");
        document.body.append(element);
        element.setAttribute("corner-style", "circular");
        expect(element.hasAttribute("data-lg-corner-style")).toBe(false);
        const instance = element.glassInstance;
        element.onTheme = () => element.removeAttribute("corner-style");
        element.setAttribute("theme", "dark");
        expect(element.dataset.lgCornerStyle).toBe("squircle");
        expect(element.glassInstance).toBe(instance);
    });
});
