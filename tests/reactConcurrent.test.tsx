import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { startTransition, Suspense, useRef, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as sceneCapture from "../src/core/sceneCapture.js";
import { destroyLiquidGlass } from "../src/index.js";
import {
    LiquidGlassProvider,
    useGlassSlider,
    useGlassSwitch,
    useLiquidGlass,
} from "../src/react/index.js";

// Suspend *after* the hooks have rendered so their existing controllers stay interactive.
function startSuspendedUpdate(content: (next: boolean) => ReactNode) {
    let ready = false;
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    const suspended = vi.fn();
    function Gate({ next }: { next: boolean }) {
        if (next && !ready) {
            suspended();
            throw pending;
        }
        return <span>{next ? "Updated" : "Original"}</span>;
    }
    const tree = (next: boolean) => (
        <Suspense fallback="Loading">
            {content(next)}
            <Gate next={next} />
        </Suspense>
    );
    const view = render(tree(false));
    act(() => startTransition(() => view.rerender(tree(true))));
    expect(suspended).toHaveBeenCalled();
    expect(screen.getByText("Original")).toBeTruthy();

    return async () => {
        await act(async () => {
            ready = true;
            release();
            await pending;
        });
        expect(screen.getByText("Updated")).toBeTruthy();
    };
}

describe("React controller state during a suspended transition", () => {
    afterEach(() => {
        cleanup();
        destroyLiquidGlass();
        vi.restoreAllMocks();
    });

    it.each(["b", undefined])("keeps the switch controlled while value %s is pending", async (pendingValue) => {
        const original = vi.fn();
        const updated = vi.fn();
        function Switch({ next }: { next: boolean }) {
            const ref = useRef<HTMLElement>(null);
            const { value } = useGlassSwitch(ref, {
                engine: "css",
                value: next ? pendingValue : "a",
                onChange: next ? updated : original,
            });
            return (
                <>
                    <nav ref={ref}>
                        <button role="tab" data-switch-value="a">A</button>
                        <button role="tab" data-switch-value="b">B</button>
                    </nav>
                    <output>{value}</output>
                </>
            );
        }
        const finish = startSuspendedUpdate(next => <Switch next={next} />);
        const selection = screen.getByRole("status");
        const a = screen.getByRole("tab", { name: "A" });
        const b = screen.getByRole("tab", { name: "B" });
        await act(async () => {
            fireEvent.click(b);
            await Promise.resolve();
        });
        expect.soft(original).toHaveBeenCalledWith("b", 1, b);
        expect.soft(updated).not.toHaveBeenCalled();
        expect.soft(selection.textContent).toBe("a");

        await finish();
        expect(selection.textContent).toBe(pendingValue ?? "a");
        const target = pendingValue ? a : b;
        await act(async () => { fireEvent.click(target); });
        expect(updated).toHaveBeenCalledWith(pendingValue ? "a" : "b", pendingValue ? 0 : 1, target);
        expect(selection.textContent).toBe("b");
    });

    it.each([70, undefined])("keeps the slider controlled while value %s is pending", async (pendingValue) => {
        const original = vi.fn();
        const updated = vi.fn();
        function Slider({ next }: { next: boolean }) {
            const ref = useRef<HTMLInputElement>(null);
            useGlassSlider(ref, {
                engine: "css",
                value: next ? pendingValue : 20,
                onChange: next ? updated : original,
            });
            return <input ref={ref} type="range" />;
        }
        const finish = startSuspendedUpdate(next => <Slider next={next} />);
        const input = screen.getByRole<HTMLInputElement>("slider");
        await act(async () => {
            fireEvent.input(input, { target: { value: "45" } });
            await Promise.resolve();
        });
        expect.soft(original).toHaveBeenCalledWith(45, input);
        expect.soft(updated).not.toHaveBeenCalled();
        expect.soft(input.value).toBe("20");
        expect.soft(input.closest<HTMLElement>(".lg-slider")?.style.getPropertyValue("--lg-slider-progress")).toBe("0.2000");

        await finish();
        expect(input.value).toBe(String(pendingValue ?? 20));
        await act(async () => { fireEvent.input(input, { target: { value: "55" } }); });
        expect(updated).toHaveBeenCalledWith(55, input);
        expect(input.value).toBe(String(pendingValue ?? 55));
    });

    it.each(["own", "provider"])("uses the committed %s drag callback", async (source) => {
        const original = vi.fn();
        const updated = vi.fn();
        function Surface({ next }: { next: boolean }) {
            const ref = useRef<HTMLButtonElement>(null);
            const { setDragOffset } = useLiquidGlass(ref, {
                engine: "css",
                draggable: "free",
                pill: true,
                onDragChange: source === "own" ? (next ? updated : original) : undefined,
            });
            return <button ref={ref} onClick={() => setDragOffset(5, 8, false)}>Move</button>;
        }
        const finish = startSuspendedUpdate((next) => (
            <LiquidGlassProvider captureScene="never" defaults={{
                onDragChange: source === "provider" ? (next ? updated : original) : undefined,
            }}>
                <Surface next={next} />
            </LiquidGlassProvider>
        ));
        fireEvent.click(screen.getByText("Move"));
        expect.soft(original).toHaveBeenCalledWith(5, 8, false);
        expect(updated).not.toHaveBeenCalled();
        await finish();
        fireEvent.click(screen.getByText("Move"));
        expect(updated).toHaveBeenCalledWith(5, 8, false);
    });

    it("publishes provider capture quality only when the new defaults commit", async () => {
        const capture = vi.spyOn(sceneCapture, "acquireSharedSceneCapture").mockImplementation(source => ({
            source, canvas: null, subscribe: () => () => {}, scheduleCapture: vi.fn(), destroy: vi.fn(),
        }));
        const finish = startSuspendedUpdate((next) => (
            <LiquidGlassProvider captureScene="always" defaults={{ pixelRatio: next ? 2 : 1 }}>
                <div />
            </LiquidGlassProvider>
        ));
        const quality = capture.mock.calls[0][1];
        expect(quality?.()).toMatchObject({ pixelRatio: 1 });
        await finish();
        expect(quality?.()).toMatchObject({ pixelRatio: 2 });
        expect(capture).toHaveBeenCalledTimes(1);
    });
});
