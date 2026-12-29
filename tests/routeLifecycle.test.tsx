import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { LiquidGlassSwitch, resolveSwitchValueForPathname } from "../src/next/index.js";
import { destroyLiquidGlass } from "../src/index.js";

const items = [
    { value: "home", label: "Home", href: "/" },
    { value: "docs", label: "Docs", href: "/docs" },
    { value: "guide", label: "Guide", href: "/docs/hướng dẫn" },
];

describe("Next.js switch route lifecycle", () => {
    const originalPush = window.history.pushState;
    const originalReplace = window.history.replaceState;
    const originalUrl = window.location.href;

    beforeEach(() => {
        vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
        window.history.replaceState(null, "", "/docs");
    });

    afterEach(() => {
        cleanup();
        destroyLiquidGlass();
        vi.restoreAllMocks();
        window.history.pushState = originalPush;
        window.history.replaceState = originalReplace;
        window.history.replaceState(null, "", originalUrl);
    });

    it("selects the deepest matching link after the browser encodes its path", async () => {
        const onChange = vi.fn();
        render(<LiquidGlassSwitch engine="lite" items={items} onChange={onChange} />);
        await act(async () => {
            window.history.pushState(null, "", "/docs/hướng dẫn/start?lang=vi#intro");
        });
        expect(screen.getByRole("tab", { selected: true }).textContent).toBe("Guide");
        expect(onChange).not.toHaveBeenCalled();
    });

    it("matches encoded exact routes without turning escaped separators into path boundaries", () => {
        const exact = [{ ...items[2]!, exact: true }];
        const url = new URL("/docs/hướng dẫn/", window.location.href);
        expect(resolveSwitchValueForPathname(exact, url.href)).toBe("guide");
        expect(resolveSwitchValueForPathname(exact, url.pathname + "start")).toBeUndefined();
        expect(resolveSwitchValueForPathname(items, "/docs%2Fintro")).toBeUndefined();
    });

    it.each(["value", "pathname"] as const)(
        "does not replay an earlier route when releasing %s on an unmatched page",
        (prop) => {
            const auto = <LiquidGlassSwitch engine="lite" items={items} />;
            const view = render(auto);
            expect(screen.getByRole("tab", { selected: true }).textContent).toBe("Docs");
            const override = prop === "value" ? { value: "home" } : { pathname: "/" };
            view.rerender(<LiquidGlassSwitch engine="lite" items={items} {...override} />);
            expect(window.history.pushState).toBe(originalPush);
            expect(screen.getByRole("tab", { selected: true }).textContent).toBe("Home");

            window.history.replaceState(null, "", "/unrelated");
            view.rerender(auto);
            expect(screen.getByRole("tab", { selected: true }).textContent).toBe("Home");

            // Simulate a traversal without triggering the patched write methods.
            act(() => {
                originalReplace.call(window.history, null, "", "/docs");
                window.dispatchEvent(new PopStateEvent("popstate"));
            });
            expect(screen.getByRole("tab", { selected: true }).textContent).toBe("Docs");
        },
    );

    it("releases its original wrapper when a router hands it back before final teardown", () => {
        const auto = <LiquidGlassSwitch engine="lite" items={items} />;
        const first = render(auto);
        const savedPush = window.history.pushState;
        window.history.pushState = function (this: History, ...args) {
            return savedPush.apply(this, args);
        };
        const second = render(auto);
        window.history.pushState = savedPush;
        first.unmount();
        expect(window.history.pushState).toBe(savedPush);
        second.unmount();
        expect(window.history.pushState).toBe(originalPush);
    });

    it("catches up an existing switch when the router navigated before resubscription", async () => {
        const auto = <LiquidGlassSwitch engine="lite" items={items} />;
        render(auto);
        window.history.replaceState = originalReplace;
        window.history.replaceState(null, "", "/");
        await act(async () => {
            render(auto);
        });
        expect(screen.getAllByRole("tab", { selected: true }).map((tab) => tab.textContent))
            .toEqual(["Home", "Home"]);
    });

    it.each(["pushState", "replaceState"] as const)(
        "resubscribes to a replaced %s without taking ownership of the router's method",
        async (method) => {
            const auto = <LiquidGlassSwitch engine="lite" items={items} />;
            const first = render(auto);
            const other = method === "pushState" ? "replaceState" : "pushState";
            const untouched = window.history[other];
            const previous = method === "pushState" ? originalPush : originalReplace;
            const routerMethod = vi.fn(function (this: History, ...args: Parameters<History["pushState"]>) {
                return previous.apply(this, args);
            });
            window.history[method] = routerMethod;
            const second = render(auto);
            expect(window.history[other]).toBe(untouched);
            await act(async () => {
                window.history[method](null, "", "/");
            });
            expect(routerMethod).toHaveBeenCalledTimes(1);
            expect(screen.getAllByRole("tab", { selected: true }).map((tab) => tab.textContent))
                .toEqual(["Home", "Home"]);

            first.unmount();
            await act(async () => {
                window.history[method](null, "", "/docs");
            });
            expect(screen.getByRole("tab", { selected: true }).textContent).toBe("Docs");
            second.unmount();
            expect(window.history[method]).toBe(routerMethod);
            expect(window.history[other]).toBe(other === "pushState" ? originalPush : originalReplace);
        },
    );
});
