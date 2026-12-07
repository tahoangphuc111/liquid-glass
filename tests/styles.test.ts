import { afterEach, describe, expect, it } from "vitest";
import { render, cleanup } from "@testing-library/react";
import { createElement } from "react";
import { mount } from "@vue/test-utils";
import {
    LIQUID_GLASS_STYLES,
    STYLE_ELEMENT_ATTRIBUTE,
    STYLE_ELEMENT_VALUE,
    buildGlassCssStyle,
    configureGlassStyles,
    createGlassSlider,
    createGlassSwitch,
    createLiquidGlass,
    destroyLiquidGlass,
    ensureGlassStyles,
    getGlassStylesConfig,
    glassEffect,
    initLiquidGlass,
    removeGlassStyles,
} from "../src/index.js";
import {
    computeLightTiltAngleDeg,
    resetGlassStylesForTesting,
    resolveGlassStyleRoot,
} from "../src/core/styles.js";
import {
    LiquidGlass as ReactLiquidGlass,
    LIQUID_GLASS_STYLES as REACT_STYLES,
    ensureGlassStyles as reactEnsureGlassStyles,
} from "../src/react/index.js";
import {
    LIQUID_GLASS_STYLES as NEXT_STYLES,
    ensureGlassStyles as nextEnsureGlassStyles,
} from "../src/next/index.js";
import {
    LiquidGlass as VueLiquidGlass,
    LIQUID_GLASS_STYLES as VUE_STYLES,
    ensureGlassStyles as vueEnsureGlassStyles,
} from "../src/vue/index.js";

const STYLE_SELECTOR = `style[${STYLE_ELEMENT_ATTRIBUTE}="${STYLE_ELEMENT_VALUE}"]`;

describe("Automatic CSS inclusion, Shadow DOM, CSP nonce, and accessibility rules", () => {
    afterEach(() => {
        cleanup();
        destroyLiquidGlass();
        resetGlassStylesForTesting();
        document.head.innerHTML = "";
        document.body.innerHTML = "";
    });

    it("auto-injects base CSS once across glassEffect, controllers, switches, sliders, and initLiquidGlass", () => {
        expect(document.head.querySelector(STYLE_SELECTOR)).toBeNull();

        const card = document.body.appendChild(document.createElement("div"));
        const cardGlass = card.glassEffect({ engine: "css" });

        const injectedStyles = document.head.querySelectorAll(STYLE_SELECTOR);
        expect(injectedStyles).toHaveLength(1);
        expect(injectedStyles[0]!.textContent).toContain(".lg-surface");
        expect(injectedStyles[0]!.textContent).toContain("--lg-styles-loaded");

        const panel = document.body.appendChild(document.createElement("div"));
        const panelGlass = createLiquidGlass(panel, { engine: "css" });

        const nav = document.body.appendChild(document.createElement("nav"));
        nav.innerHTML = `<button class="lg-switch-item" data-switch-value="a">A</button>`;
        const switchInst = createGlassSwitch(nav, { engine: "css" });

        const range = document.body.appendChild(document.createElement("input"));
        range.type = "range";
        const sliderInst = createGlassSlider(range, { engine: "css" });

        initLiquidGlass();

        expect(document.head.querySelectorAll(STYLE_SELECTOR)).toHaveLength(1);

        cardGlass.destroy();
        panelGlass.destroy();
        switchInst.destroy();
        sliderInst.destroy();
    });

    it("prepends injected styles before user stylesheets so user overrides win the cascade", () => {
        const userStyle = document.createElement("style");
        userStyle.id = "user-custom-css";
        userStyle.textContent = ".my-card { border-radius: 32px; }";
        document.head.appendChild(userStyle);

        const link = document.createElement("link");
        link.rel = "stylesheet";
        link.href = "/app.css";
        document.head.appendChild(link);

        const el = document.body.appendChild(document.createElement("div"));
        const inst = glassEffect(el, { engine: "css" });

        const injected = document.head.querySelector(STYLE_SELECTOR);
        expect(injected).not.toBeNull();
        expect(injected!.nextElementSibling).toBe(userStyle);

        inst.destroy();
    });

    it("skips duplicate injection when external styles.css already sets --lg-styles-loaded: 1", () => {
        const externalStyle = document.createElement("style");
        externalStyle.textContent = ":root { --lg-styles-loaded: 1; }";
        document.head.appendChild(externalStyle);

        const el = document.body.appendChild(document.createElement("div"));
        const inst = glassEffect(el, { engine: "css" });

        expect(document.head.querySelector(STYLE_SELECTOR)).toBeNull();

        const forced = ensureGlassStyles(document, { force: true });
        expect(forced).not.toBeNull();
        expect(document.head.querySelector(STYLE_SELECTOR)).toBe(forced);

        inst.destroy();
    });

    it("injects styles into ShadowRoot independently of document stylesheets and cleans up via removeGlassStyles", () => {
        const externalStyle = document.createElement("style");
        externalStyle.textContent = ":root { --lg-styles-loaded: 1; }";
        document.head.appendChild(externalStyle);

        const host = document.body.appendChild(document.createElement("div"));
        const shadowRoot = host.attachShadow({ mode: "open" });
        const userShadowStyle = document.createElement("style");
        userShadowStyle.textContent = ".card { padding: 12px; }";
        shadowRoot.appendChild(userShadowStyle);

        const shadowCard = document.createElement("div");
        shadowCard.className = "card";
        shadowRoot.appendChild(shadowCard);

        const inst = glassEffect(shadowCard, { engine: "css" });

        expect(document.head.querySelector(STYLE_SELECTOR)).toBeNull();
        const shadowInjected = shadowRoot.querySelector(STYLE_SELECTOR);
        expect(shadowInjected).not.toBeNull();
        expect(shadowInjected!.nextElementSibling).toBe(userShadowStyle);

        expect(removeGlassStyles(shadowRoot)).toBe(true);
        expect(shadowRoot.querySelector(STYLE_SELECTOR)).toBeNull();
        expect(removeGlassStyles(shadowRoot)).toBe(false);

        inst.destroy();
    });

    it("supports injectStyles: false, configureGlassStyles, and CSP nonce resolution", () => {
        const el = document.body.appendChild(document.createElement("div"));
        const skipped = glassEffect(el, { engine: "css", injectStyles: false });
        expect(document.head.querySelector(STYLE_SELECTOR)).toBeNull();
        skipped.destroy();

        configureGlassStyles({ autoInject: false, nonce: "global-nonce-1" });
        expect(getGlassStylesConfig()).toEqual({ autoInject: false, nonce: "global-nonce-1" });
        const skippedGlobal = createLiquidGlass(el, { engine: "css" });
        expect(document.head.querySelector(STYLE_SELECTOR)).toBeNull();
        skippedGlobal.destroy();

        const forcedWithGlobalNonce = ensureGlassStyles(document, { force: true });
        expect(forcedWithGlobalNonce?.getAttribute("nonce")).toBe("global-nonce-1");
        removeGlassStyles(document);

        configureGlassStyles({ autoInject: true, nonce: undefined });
        const meta = document.createElement("meta");
        meta.name = "csp-nonce";
        meta.content = "meta-nonce-42";
        document.head.appendChild(meta);

        const withMetaNonce = glassEffect(el, { engine: "css" });
        expect(document.head.querySelector(STYLE_SELECTOR)?.getAttribute("nonce")).toBe("meta-nonce-42");
        withMetaNonce.destroy();
        removeGlassStyles(document);

        const withExplicitNonce = glassEffect(el, { engine: "css", styleNonce: "explicit-nonce-99" });
        expect(document.head.querySelector(STYLE_SELECTOR)?.getAttribute("nonce")).toBe("explicit-nonce-99");
        withExplicitNonce.destroy();
    });

    it("builds pure-CSS / SSR inline style objects via buildGlassCssStyle and glassEffect.css", () => {
        const frosted = glassEffect.css({ preset: "frosted", radius: 24 });
        expect(frosted.position).toBe("relative");
        expect(frosted.borderRadius).toBe("24px");
        expect(frosted["--lg-radius"]).toBe("24px");
        expect(frosted.backdropFilter).toContain("blur(");
        expect(frosted.WebkitBackdropFilter).toBe(frosted.backdropFilter);

        const darkPill = buildGlassCssStyle({
            theme: "dark",
            pill: true,
            tintColor: "#38bdf8",
            tintOpacity: 0.25,
            highlight: 0.9,
            lightTilt: { horizontal: 0.5, vertical: -0.25 },
            saturation: 1.5,
            blur: 4,
        });
        expect(darkPill.borderRadius).toBe("9999px");
        expect(darkPill["--lg-radius"]).toBe("9999px");
        expect(darkPill.backgroundColor).toBe("rgba(56, 189, 248, 0.25)");
        expect(darkPill["--lg-tint"]).toBe("rgba(56, 189, 248, 0.25)");
        expect(darkPill["--lg-rim-opacity"]).toBe("0.9");
        expect(darkPill["--lg-light-angle"]).toBeDefined();
        expect(darkPill.backdropFilter).toContain("saturate(1.5)");
    });

    it("includes full accessibility and pre-hydration CSS rules in bundled styles", () => {
        expect(glassEffect.styles).toBe(LIQUID_GLASS_STYLES);
        expect(LIQUID_GLASS_STYLES).toContain(".lg-surface:not(.lg-on):not(.lg-switch)");
        expect(LIQUID_GLASS_STYLES).toContain(":focus-visible");
        expect(LIQUID_GLASS_STYLES).toContain("@media (prefers-reduced-transparency: reduce)");
        expect(LIQUID_GLASS_STYLES).toContain("@media (prefers-contrast: more)");
        expect(LIQUID_GLASS_STYLES).toContain("@media (forced-colors: active)");
        expect(LIQUID_GLASS_STYLES).toContain("@media (prefers-reduced-motion: reduce)");
        expect(LIQUID_GLASS_STYLES).toContain("-webkit-text-fill-color: currentColor");
    });

    it("re-exports style helpers across React, Next.js, and Vue and avoids leaking style props to DOM", () => {
        expect(REACT_STYLES).toBe(LIQUID_GLASS_STYLES);
        expect(NEXT_STYLES).toBe(LIQUID_GLASS_STYLES);
        expect(VUE_STYLES).toBe(LIQUID_GLASS_STYLES);
        expect(reactEnsureGlassStyles).toBe(ensureGlassStyles);
        expect(nextEnsureGlassStyles).toBe(ensureGlassStyles);
        expect(vueEnsureGlassStyles).toBe(ensureGlassStyles);

        const { container } = render(
            createElement(ReactLiquidGlass, {
                engine: "css",
                injectStyles: false,
                styleNonce: "react-nonce",
                "data-testid": "react-glass",
            } as Record<string, unknown>),
        );
        const reactEl = container.firstElementChild as HTMLElement;
        expect(reactEl.hasAttribute("injectStyles")).toBe(false);
        expect(reactEl.hasAttribute("styleNonce")).toBe(false);
        expect(document.head.querySelector(STYLE_SELECTOR)).toBeNull();

        const vueWrapper = mount(VueLiquidGlass, {
            props: {
                engine: "css",
                injectStyles: true,
                styleNonce: "vue-nonce",
            },
        });
        expect(vueWrapper.element.hasAttribute("injectStyles")).toBe(false);
        expect(vueWrapper.element.hasAttribute("styleNonce")).toBe(false);
        expect(document.head.querySelector(STYLE_SELECTOR)?.getAttribute("nonce")).toBe("vue-nonce");
        vueWrapper.unmount();
    });

    it("detects cross-realm ShadowRoot nodes without relying on instanceof ShadowRoot", () => {
        const fakeHost = document.createElement("div");
        const fakeShadowRoot = document.createDocumentFragment() as unknown as ShadowRoot;
        Object.defineProperty(fakeShadowRoot, "host", { value: fakeHost, configurable: true });
        Object.defineProperty(fakeShadowRoot, "ownerDocument", { value: document, configurable: true });

        const child = document.createElement("div");
        Object.defineProperty(child, "getRootNode", { value: () => fakeShadowRoot, configurable: true });

        expect(resolveGlassStyleRoot(fakeShadowRoot)).toBe(fakeShadowRoot);
        expect(resolveGlassStyleRoot(child)).toBe(fakeShadowRoot);
    });

    it("re-checks external stylesheet detection when stylesheets are removed from the document", () => {
        const externalStyle = document.createElement("style");
        externalStyle.textContent = ":root { --lg-styles-loaded: 1; }";
        document.head.appendChild(externalStyle);

        expect(ensureGlassStyles(document)).toBeNull();
        expect(document.head.querySelector(STYLE_SELECTOR)).toBeNull();

        externalStyle.remove();
        const injected = ensureGlassStyles(document);
        expect(injected).not.toBeNull();
        expect(document.head.querySelector(STYLE_SELECTOR)).toBe(injected);
    });

    it("matches light-tilt angle formula between buildGlassCssStyle and createLiquidGlass", () => {
        const tilt = { horizontal: 0.65, vertical: -0.35 };
        const cssProps = buildGlassCssStyle({ lightTilt: tilt });
        const el = document.body.appendChild(document.createElement("div"));
        const inst = createLiquidGlass(el, { engine: "css", lightTilt: tilt });

        const expectedAngle = `${computeLightTiltAngleDeg(tilt.horizontal, tilt.vertical).toFixed(1)}deg`;
        expect(cssProps["--lg-light-angle"]).toBe(expectedAngle);
        expect(el.style.getPropertyValue("--lg-light-angle")).toBe(expectedAngle);

        inst.destroy();
    });

    it("includes zero-specificity liquid-glass block rule, switch box-shadow reset, and forced-colors WebGL canvas hide", () => {
        expect(LIQUID_GLASS_STYLES).toMatch(/:where\(liquid-glass\)\s*\{\s*display:\s*block;\s*\}/);
        expect(LIQUID_GLASS_STYLES).toMatch(
            /:where\(\.lg-switch\.lg-on:not\(\[data-lg-engine="webgl"\]\)\)\s*\{[^}]*box-shadow:\s*none;/,
        );
        expect(LIQUID_GLASS_STYLES).toMatch(
            /@media\s*\(prefers-reduced-transparency:\s*reduce\)\s*\{[\s\S]*?\.lg-switch\.lg-on\s*\{[^}]*box-shadow:\s*none;/,
        );
        expect(LIQUID_GLASS_STYLES).toMatch(
            /@media\s*\(forced-colors:\s*active\)\s*\{[\s\S]*?\.lg-webgl-canvas\s*\{\s*display:\s*none;\s*\}/,
        );
    });
});
