import { afterEach, describe, expect, it, vi } from "vitest";
import {
    ensureGlassStyles, removeGlassStyles, resetGlassStylesForTesting,
} from "../src/core/styles.js";
import { buildGlassCssStyle, LIQUID_GLASS_STYLES } from "../src/ssr/index.js";

const marker = ":root { --lg-styles-loaded: 1; }";
const userCss = ".card { color: red; }";

function sheet(css: string) {
    const style = document.createElement("style");
    style.textContent = css;
    return style;
}

function shadow() {
    return document.body.appendChild(document.createElement("div")).attachShadow({ mode: "open" });
}

describe("stylesheet ownership", () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
        resetGlassStylesForTesting();
        document.head.replaceChildren();
        document.body.replaceChildren();
    });

    it("replaces a style moved to a connected shadow without changing its nonce", () => {
        const moved = ensureGlassStyles(document, { nonce: "old" })!;
        const destination = shadow();
        destination.append(moved);
        const replacement = ensureGlassStyles(document, { nonce: "new" });
        expect(replacement?.parentNode).toBe(document.head);
        expect(moved.nonce).toBe("old");
        expect(ensureGlassStyles(destination)).toBe(moved);
    });

    it("limits cleanup to marked styles still in the requested root", () => {
        const source = shadow();
        const moved = ensureGlassStyles(source)!;
        document.head.append(moved);
        expect(removeGlassStyles(source)).toBe(false);
        expect(moved.parentNode).toBe(document.head);
        expect(removeGlassStyles(document)).toBe(true);
    });

    it("leaves a style repurposed by the host alone during cleanup", () => {
        const reused = ensureGlassStyles(document)!;
        reused.removeAttribute("data-lg-styles");
        reused.textContent = userCss;
        expect(removeGlassStyles(document)).toBe(false);
        expect(reused.parentNode).toBe(document.head);
    });

    it("reuses the style in a detached shadow without rescanning it", () => {
        const root = document.createElement("div").attachShadow({ mode: "open" });
        const style = ensureGlassStyles(root);
        const query = vi.spyOn(root, "querySelector");
        for (let i = 0; i < 50; i++) expect(ensureGlassStyles(root)).toBe(style);
        expect(query).toHaveBeenCalledTimes(0);
    });

    it.each(["head", "middle sheet", "style text"])(
        "falls back when the %s changes without changing stylesheet count",
        (change) => {
            const external = sheet(marker);
            document.head.append(sheet(userCss), external, sheet(userCss));
            for (let i = 0; i < 50; i++) expect(ensureGlassStyles(document)).toBeNull();
            if (change === "head") {
                const head = document.createElement("head");
                head.append(sheet(userCss), sheet(userCss), sheet(userCss));
                document.head.replaceWith(head);
            } else if (change === "middle sheet") {
                external.replaceWith(sheet(userCss));
            } else {
                external.textContent = userCss;
            }
            expect(document.styleSheets).toHaveLength(3);
            const injected = ensureGlassStyles(document);
            expect(injected).not.toBeNull();
            expect(document.head.firstChild).toBe(injected);
            for (let i = 0; i < 50; i++) expect(ensureGlassStyles(document)).toBe(injected);
        },
    );

    it("detects changes to the effective marker without enumerating sheet identities", () => {
        const doc = document.implementation.createHTMLDocument();
        const list = { length: 512, get 0(): never { throw new Error("unexpected sheet scan"); } };
        Object.defineProperty(doc, "adoptedStyleSheets", { value: list });
        // Simulate a media query changing which rules apply to the same sheet.
        doc.documentElement.style.setProperty("--lg-styles-loaded", "1");
        expect(ensureGlassStyles(doc)).toBeNull();
        doc.documentElement.style.removeProperty("--lg-styles-loaded");
        const injected = ensureGlassStyles(doc);
        expect(injected?.parentNode).toBe(doc.head);
        const read = vi.spyOn(window, "getComputedStyle");
        for (let i = 0; i < 50; i++) expect(ensureGlassStyles(doc)).toBe(injected);
        expect(read).not.toHaveBeenCalled();
    });

    it("preserves a replacement external SSR stylesheet and skips duplicates", () => {
        const external = sheet(marker);
        document.head.append(external);
        expect(ensureGlassStyles(document)).toBeNull();
        const ssr = sheet(LIQUID_GLASS_STYLES);
        external.replaceWith(ssr);
        expect(ensureGlassStyles(document)).toBeNull();
        expect(removeGlassStyles(document)).toBe(false);
        expect(document.head.firstChild).toBe(ssr);
    });

    it("rechecks a replaced adopted sheet even when the array is mutated in place", () => {
        const doc = document.implementation.createHTMLDocument();
        // jsdom has no adopted stylesheet cascade. Mirror its marker on the root.
        const adopted = [new CSSStyleSheet()];
        Object.defineProperty(doc, "adoptedStyleSheets", { value: adopted });
        doc.documentElement.style.setProperty("--lg-styles-loaded", "1");
        expect(ensureGlassStyles(doc)).toBeNull();
        adopted[0] = new CSSStyleSheet();
        doc.documentElement.style.removeProperty("--lg-styles-loaded");
        expect(ensureGlassStyles(doc)?.parentNode).toBe(doc.head);
    });

    it("does not reuse a cached style after the host repurposes it", () => {
        const reused = ensureGlassStyles(document)!;
        reused.removeAttribute("data-lg-styles");
        reused.textContent = userCss;
        const replacement = ensureGlassStyles(document);
        expect(replacement?.nextSibling).toBe(reused);
    });

    it("waits for a document element before reporting an injection", () => {
        const doc = document.implementation.createHTMLDocument();
        const html = doc.documentElement;
        html.remove();
        expect(ensureGlassStyles(doc)).toBeNull();
        doc.append(html);
        expect(ensureGlassStyles(doc)?.parentNode).toBe(doc.head);
    });

    it("restores cascade order when a head appears", () => {
        const doc = document.implementation.createHTMLDocument();
        const html = doc.documentElement;
        doc.head.remove();
        const fallback = ensureGlassStyles(doc);
        expect(fallback?.parentNode).toBe(html);
        expect(html.firstChild).toBe(fallback);
        const head = doc.createElement("head");
        head.append(sheet(userCss));
        html.prepend(head);
        expect(ensureGlassStyles(doc)).toBe(fallback);
        expect(head.firstChild).toBe(fallback);
    });

    it("builds the same explicit CSS without browser globals", () => {
        const options = { preset: "regular", theme: "dark", engine: "css", radius: 20 } as const;
        const client = buildGlassCssStyle(options);
        vi.stubGlobal("document", undefined);
        vi.stubGlobal("window", undefined);
        expect(buildGlassCssStyle(options)).toEqual(client);
        expect(ensureGlassStyles()).toBeNull();
        expect(removeGlassStyles()).toBe(false);
    });
});
