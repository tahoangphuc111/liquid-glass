// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { glassEffect } from "../src/core/glassEffect.js";

const options = { engine: "css", injectStyles: false } as const;

describe("glassEffect inline CSS", () => {
    it("gives important object longhands precedence and restores the author's priority", () => {
        const el = document.createElement("div");
        el.style.setProperty("margin-left", "3px", "important");
        const effect = glassEffect(el, {
            ...options,
            css: { marginLeft: "7px !important", margin: 10 },
        });
        expect(el.style.marginLeft).toBe("7px");
        expect(el.style.getPropertyPriority("margin-left")).toBe("important");
        expect(el.style.marginTop).toBe("10px");
        effect.update({ css: { margin: 6 } });
        expect(el.style.marginLeft).toBe("6px");
        expect(el.style.getPropertyPriority("margin-left")).toBe("");
        effect.destroy();
        expect(el.style.marginLeft).toBe("3px");
        expect(el.style.getPropertyPriority("margin-left")).toBe("important");
        expect(el.style.marginTop).toBe("");
    });

    it("keeps the last object's alias in order relative to a shorthand", () => {
        const el = document.createElement("div");
        const effect = glassEffect(el, {
            ...options,
            css: { paddingLeft: 2, padding: 4, "padding-left": 8 },
        });
        expect(el.style.paddingLeft).toBe("8px");
        expect(el.style.paddingRight).toBe("4px");
        effect.destroy();
        expect(el.style.paddingLeft).toBe("");
    });

    it("preserves host changes to a different side of an important baseline", () => {
        const el = document.createElement("div");
        el.style.setProperty("padding", "1px 2px", "important");
        const effect = glassEffect(el, { ...options, css: { paddingLeft: 9 } });
        el.style.setProperty("padding-right", "12px");
        effect.destroy();
        expect(el.style.paddingRight).toBe("12px");
        expect(el.style.getPropertyPriority("padding-right")).toBe("");
        expect(el.style.paddingLeft).toBe("2px");
        expect(el.style.getPropertyPriority("padding-left")).toBe("important");
    });

    it("ignores commented declarations and recognizes comments around priority", () => {
        const el = document.createElement("div");
        const effect = glassEffect(el, {
            ...options,
            css: '/* disabled; display: none; */ COLOR: red !/**/IMPORTANT /* reason */; color: blue; opacity: .5',
        });
        expect(el.style.display).toBe("");
        expect(el.style.color).toBe("red");
        expect(el.style.getPropertyPriority("color")).toBe("important");
        expect(el.style.opacity).toBe("0.5");
        effect.destroy();
        expect(el.style.color).toBe("");
    });

    it("keeps quoted, escaped and nested punctuation inside custom values", () => {
        const el = document.createElement("div");
        const effect = glassEffect(el, {
            ...options,
            css: String.raw`--Label: "a\"; /*b*/ !important"; --token: x\;color:red; --data: {a:[x;y]; display:none;}; opacity:.4`,
        });
        expect(el.style.getPropertyValue("--Label")).toBe(String.raw`"a\"; /*b*/ !important"`);
        expect(el.style.getPropertyValue("--token")).toBe(String.raw`x\;color:red`);
        expect(el.style.color).toBe("");
        expect(el.style.getPropertyValue("--data")).toBe("{a:[x;y]; display:none;}");
        expect(el.style.display).toBe("");
        expect(el.style.opacity).toBe("0.4");
        effect.destroy();
    });

    it("does not strip an escaped exclamation mark as priority", () => {
        const el = document.createElement("div");
        const effect = glassEffect(el, { ...options, css: { "--label": String.raw`label\!important` } });
        expect(el.style.getPropertyValue("--label")).toBe(String.raw`label\!important`);
        effect.update({ css: String.raw`--label: value\!important` });
        expect(el.style.getPropertyValue("--label")).toBe(String.raw`value\!important`);
        effect.destroy();
    });
});
