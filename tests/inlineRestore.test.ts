import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { glassEffect, type GlassCssInput } from "../src/index.js";

function mount(initial: string, css: GlassCssInput) {
    const card = document.body.appendChild(document.createElement("div"));
    card.style.cssText = initial;
    const glass = glassEffect(card, { engine: "css", blur: 2, injectStyles: false, css });
    onTestFinished(() => glass.destroy());
    return { style: card.style, glass };
}

afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
});

describe("inline CSS rollback", () => {
    for (const release of ["update", "destroy"] as const) {
        it(`${release} respects external edits, priority changes and removals`, () => {
            const { style, glass } = mount("width: 50px; opacity: 0.3; color: red; height: 40px", {
                opacity: 0.8, color: "blue", height: 60, display: "block",
            });
            style.removeProperty("width");
            style.removeProperty("height");
            style.setProperty("opacity", "0.8", "important");
            style.color = "green";
            if (release === "update") glass.update({ css: null });
            else glass.destroy();
            expect([style.width, style.height, style.opacity, style.getPropertyPriority("opacity"),
                style.color, style.display]).toEqual(["", "", "0.8", "important", "green", ""]);
        });

        it(`${release} preserves custom property edits and removals independently`, () => {
            const { style, glass } = mount("--Accent: red; --accent: pink; --host: old", {
                "--Accent": "blue", "--accent": "yellow", "--temp": "1",
            });
            style.removeProperty("--host");
            style.removeProperty("--accent");
            style.setProperty("--Accent", "green");
            if (release === "update") glass.update({ css: {} });
            else glass.destroy();
            expect(["--host", "--accent", "--Accent", "--temp"].map(key =>
                style.getPropertyValue(key))).toEqual(["", "", "green", ""]);
        });
    }

    it("captures edits to retained properties before dropping a sibling", () => {
        const { style, glass } = mount("color: red; --tone: dark; opacity: 0.4", {
            color: "blue", "--tone": "bright", opacity: 1,
        });
        style.setProperty("color", "green", "important");
        style.removeProperty("--tone");
        glass.update({ css: "color: black; --tone: muted" });
        expect([style.color, style.getPropertyValue("--tone"), style.opacity]).toEqual(["black", "muted", "0.4"]);
        glass.update({ css: null });
        expect([style.color, style.getPropertyPriority("color"), style.getPropertyValue("--tone")])
            .toEqual(["green", "important", ""]);
    });

    it("destroys to the latest host baseline after refresh without leaking controller paint", () => {
        const { style, glass } = mount("opacity: 0.2; --tone: light", {
            opacity: 0.8, "--tone": "bright", "--lg-filter": "blur(22px)",
        });
        style.removeProperty("opacity");
        style.setProperty("--tone", "dark");
        glass.update({ blur: 6 });
        glass.refresh();
        expect([style.opacity, style.getPropertyValue("--tone")]).toEqual(["0.8", "bright"]);
        glass.destroy();
        expect([style.opacity, style.getPropertyValue("--tone"), style.getPropertyValue("--lg-filter")])
            .toEqual(["", "dark", ""]);
    });

    it("restores partial longhands after changing the same shorthand twice", () => {
        const { style, glass } = mount("padding-top: 8px; padding-left: 2px", { padding: 10 });
        glass.update({ css: { padding: 20 } });
        glass.destroy();
        expect([style.paddingTop, style.paddingLeft, style.paddingRight]).toEqual(["8px", "2px", ""]);
    });

    it("keeps an externally edited side when releasing a shorthand", () => {
        const { style, glass } = mount("padding-left: 2px", { padding: 10 });
        style.paddingTop = "15px";
        glass.update({ css: null });
        expect([style.paddingTop, style.paddingLeft, style.paddingRight]).toEqual(["15px", "2px", ""]);
    });

    it("keeps the original filter when the override matches it", () => {
        const { style, glass } = mount("--lg-filter: blur(7px)", { "--lg-filter": "blur(7px)" });
        glass.update({ blur: 6 });
        glass.destroy();
        expect(style.getPropertyValue("--lg-filter")).toBe("blur(7px)");
    });

    it("does not replay unrelated declarations when dropping a custom property", () => {
        const { style, glass } = mount("", { "--tone": "bright" });
        for (let i = 0; i < 100; i++) style.setProperty(`--host-${i}`, String(i));
        const write = vi.spyOn(style, "setProperty");
        glass.update({ css: null });
        expect(write.mock.calls.filter(([key]) => key.startsWith("--host-"))).toHaveLength(0);
        expect(style.getPropertyValue("--host-99")).toBe("99");
    });
});

it("applies overlapping declarations in the latest order even after refresh", () => {
    const { style, glass } = mount("padding: 2px", { padding: 5, paddingLeft: 9 });
    expect(style.paddingLeft).toBe("9px");
    glass.refresh();
    expect(style.paddingLeft).toBe("9px");
    glass.update({ css: { paddingLeft: 12, padding: 7 } });
    glass.refresh();
    expect(style.paddingLeft).toBe("7px");
    glass.update({ css: { paddingLeft: 3 } });
    expect(style.paddingTop).toBe("2px");
    expect(style.paddingLeft).toBe("3px");
    glass.destroy();
    expect(style.paddingLeft).toBe("2px");
});

it("enumerates inline declarations at most twice for an update batch", () => {
    const { style, glass } = mount("color: red", { opacity: 0.5 });
    const item = vi.spyOn(style, "item");
    const initial = style.length;
    glass.update({ css: { opacity: 0.7, width: 11, height: 16, color: "blue", margin: "3px" } });
    expect(item.mock.calls.length).toBeLessThanOrEqual(initial + style.length);
});

it("reapplies a matching initial override and keeps a later host edit for release", () => {
    const { style, glass } = mount("opacity: 0.4; padding: 4px", { opacity: 0.4, padding: "4px" });
    style.opacity = "0.6";
    style.paddingLeft = "16px";
    glass.refresh();
    expect([style.opacity, style.paddingLeft]).toEqual(["0.4", "4px"]);
    glass.destroy();
    expect([style.opacity, style.paddingLeft]).toEqual(["0.6", "16px"]);
});

it("resolves duplicate CSS string declarations by priority and order", () => {
    const { style } = mount("", "color: red ! important; color: blue; padding: 1px; padding-left: 2px; padding: 4px");
    expect(style.color).toBe("red");
    expect(style.getPropertyPriority("color")).toBe("important");
    expect(style.paddingLeft).toBe("4px");
});
