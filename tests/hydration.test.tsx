import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "@testing-library/react";
import type { ComponentPropsWithoutRef, ReactElement } from "react";
import { hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { destroyLiquidGlass } from "../src/index.js";
import { LiquidGlassSwitch as NextSwitch, resolveSwitchValueForPathname } from "../src/next/index.js";
import { LiquidGlassSwitch as ReactSwitch } from "../src/react/index.js";
import * as switchHooks from "../src/react/useGlassSwitch.js";

const items = [
    { value: "home", label: "Home", href: "/" },
    { value: "docs", label: "Docs", href: "/docs", prefetch: false },
];

function Link({ prefetch, ...props }: ComponentPropsWithoutRef<"a"> & { prefetch?: boolean }) {
    return <a {...props} data-prefetch={prefetch} />;
}

describe("switch SSR and hydration", () => {
    const originalUrl = window.location.href;
    const originalPush = window.history.pushState;
    const originalReplace = window.history.replaceState;
    let host: HTMLDivElement;
    let root: Root | undefined;
    const recover = vi.fn();

    beforeEach(() => {
        host = document.createElement("div");
        document.body.appendChild(host);
        window.history.replaceState(null, "", "/docs/start?tab=api#top");
        vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
        vi.spyOn(console, "error").mockImplementation(() => {});
        vi.spyOn(console, "warn").mockImplementation(() => {});
        recover.mockClear();
    });

    afterEach(() => {
        try {
            act(() => root?.unmount());
            expect(recover).not.toHaveBeenCalled();
            expect(console.error).not.toHaveBeenCalled();
            expect(console.warn).not.toHaveBeenCalled();
            expect(window.history.pushState).toBe(originalPush);
            expect(window.history.replaceState).toBe(originalReplace);
        } finally {
            root = undefined;
            host.remove();
            destroyLiquidGlass();
            vi.restoreAllMocks();
            window.history.pushState = originalPush;
            window.history.replaceState = originalReplace;
            window.history.replaceState(null, "", originalUrl);
        }
    });

    function serverRender(ui: ReactElement) {
        vi.stubGlobal("window", undefined);
        vi.stubGlobal("document", undefined);
        let html: string;
        try {
            html = renderToString(ui);
        } finally {
            vi.unstubAllGlobals();
        }
        host.innerHTML = html;
    }

    async function hydrate(ui: ReactElement) {
        const nav = host.firstElementChild;
        await act(async () => {
            root = hydrateRoot(host, ui, { onRecoverableError: recover });
        });
        expect(host.firstElementChild).toBe(nav);
    }

    function selected() {
        return [...host.querySelectorAll('[aria-selected="true"]')].map(tab => tab.textContent);
    }

    it("uses the same automatic route snapshot on the server and during hydration, then snaps to the URL", async () => {
        const hook = vi.spyOn(switchHooks, "useGlassSwitch");
        const onChange = vi.fn();
        const ui = <NextSwitch engine="lite" items={items} onChange={onChange} />;
        serverRender(ui);
        const serverValue = hook.mock.calls[0]![1]?.value;
        hook.mockClear();
        await hydrate(ui);
        expect(hook.mock.calls[0]![1]?.value).toBe(serverValue);
        expect(selected()).toEqual(["Docs"]);
        expect(host.querySelector(".is-animating")).toBeNull();
        await act(async () => {
            window.history.replaceState(null, "", "/");
        });
        expect(selected()).toEqual(["Home"]);
        expect(onChange).not.toHaveBeenCalled();
    });

    it("keeps prefetch off an explicit native anchor", async () => {
        const ui = <NextSwitch engine="lite" items={items} linkComponent="a" prefetch />;
        serverRender(ui);
        expect(host.querySelector("[prefetch]")).toBeNull();
        await hydrate(ui);
        expect(host.querySelector("[prefetch]")).toBeNull();
    });

    it.each(["React", "Next"] as const)("disables %s links before hydration and restores them on re-enable", async (adapter) => {
        const onChange = vi.fn();
        const view = (disabled: boolean) => {
            const props = {
                engine: "lite" as const,
                value: "docs",
                onChange,
                items: [items[0]!, { ...items[1]!, disabled, ariaLabel: "Read docs" }],
            };
            return adapter === "Next"
                ? <NextSwitch {...props} linkComponent={Link} prefetch />
                : <ReactSwitch {...props} />;
        };
        const docs = () => host.querySelector('a[data-switch-value="docs"]')!;
        serverRender(view(true));
        expect(docs().getAttribute("aria-disabled")).toBe("true");
        expect(docs().getAttribute("tabindex")).toBe("-1");
        expect(docs().getAttribute("aria-label")).toBe("Read docs");
        expect(docs().hasAttribute("href")).toBe(false);
        await hydrate(view(true));
        expect(docs().hasAttribute("href")).toBe(false);
        expect(selected()).toEqual(["Home"]);
        act(() => root!.render(view(false)));
        expect(docs().getAttribute("href")).toBe("/docs");
        expect(docs().hasAttribute("aria-disabled")).toBe(false);
        expect(docs().hasAttribute("tabindex")).toBe(false);
        if (adapter === "Next") {
            expect(host.querySelector("a")?.getAttribute("data-prefetch")).toBe("true");
            expect(docs().getAttribute("data-prefetch")).toBe("false");
        }
        expect(selected()).toEqual(["Docs"]);
        expect(onChange).not.toHaveBeenCalled();
    });

    it("releases a controlled value to the current URL after hydration", async () => {
        const onChange = vi.fn();
        const view = (value?: string, pathname?: string) => (
            <NextSwitch engine="lite" items={items} onChange={onChange} value={value} pathname={pathname} />
        );
        serverRender(view("home", "/docs"));
        await hydrate(view("home", "/docs"));
        expect(selected()).toEqual(["Home"]);
        expect(window.history.pushState).toBe(originalPush);
        act(() => root!.render(view(undefined, "/docs")));
        expect(selected()).toEqual(["Docs"]);
        window.history.replaceState(null, "", "/");
        act(() => root!.render(view()));
        expect(selected()).toEqual(["Home"]);
        expect(onChange).not.toHaveBeenCalled();
    });

    it("resolves scheme-relative links against an explicit absolute route", () => {
        const links = [
            { value: "external", label: "External", href: "//other.test/docs" },
            { value: "docs", label: "Docs", href: "//site.test/docs" },
        ];
        expect(resolveSwitchValueForPathname(links, "https://site.test/docs/start")).toBe("docs");
    });

    it.each(["..", "%2e%2E"])("matches browser normalization of a %s segment", segment => {
        const href = `/docs/v1/${segment}/api`;
        const links = [...items, { value: "api", label: "API", href }];
        const path = new URL(href, window.location.href).pathname;
        expect(resolveSwitchValueForPathname(links, path)).toBe("api");
    });
});
