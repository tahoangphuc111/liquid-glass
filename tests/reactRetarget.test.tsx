// @vitest-environment jsdom
import React, {
    createContext,
    createRef,
    forwardRef,
    startTransition,
    Suspense,
    useContext,
    useRef,
} from "react";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import * as controller from "../src/core/controller.js";
import * as switches from "../src/core/switch.js";
import * as sliders from "../src/core/slider.js";
import {
    LiquidGlass,
    LiquidGlassProvider,
    LiquidGlassSwitch,
    useGlassSlider,
    useLiquidGlassContext,
} from "../src/react/index.js";

afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
});

const Version = createContext(0);
const Host = forwardRef<HTMLDivElement, React.ComponentPropsWithoutRef<"div">>(
    (props, ref) => <div key={useContext(Version)} ref={ref} {...props} />,
);

it("retargets a surface when only its custom host receives context", () => {
    const create = vi.spyOn(controller, "createLiquidGlass");
    const surface = <LiquidGlass as={Host} engine="css" />;
    const tree = (version: number) => <Version.Provider value={version}>{surface}</Version.Provider>;
    const { container, rerender } = render(tree(0));
    const old = container.firstChild;
    expect(create).toHaveBeenCalledTimes(1);
    const destroy = vi.spyOn(create.mock.results[0].value, "destroy");
    rerender(tree(1));
    expect(destroy).toHaveBeenCalledTimes(1);
    expect(container.firstChild).not.toBe(old);
    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.lastCall?.[0]).toBe(container.firstChild);
});

it("retargets a switch when only its custom host receives context", () => {
    const create = vi.spyOn(switches, "createGlassSwitch");
    const control = (
        <LiquidGlassSwitch as={Host} engine="css" items={[{ value: "a", label: "A" }]} />
    );
    const tree = (version: number) => <Version.Provider value={version}>{control}</Version.Provider>;
    const { container, rerender } = render(tree(0));
    const old = container.firstChild;
    expect(create).toHaveBeenCalledTimes(1);
    const destroy = vi.spyOn(create.mock.results[0].value, "destroy");
    rerender(tree(1));
    expect(destroy).toHaveBeenCalledTimes(1);
    expect(container.firstChild).not.toBe(old);
    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.lastCall?.[0]).toBe(container.firstChild);
});

it("follows the provider's scene ref when only the host receives context", async () => {
    const sceneRef = createRef<HTMLDivElement>();
    const observed = vi.fn();
    function Consumer() {
        const scene = useLiquidGlassContext()!.sceneElement;
        React.useLayoutEffect(() => { observed(scene); }, [scene]);
        return null;
    }
    const provider = (
        <LiquidGlassProvider sceneRef={sceneRef} captureScene="never">
            <Host ref={sceneRef} />
            <Consumer />
        </LiquidGlassProvider>
    );
    const tree = (version: number) => <Version.Provider value={version}>{provider}</Version.Provider>;
    const { rerender } = render(tree(0));
    const first = sceneRef.current;
    expect(observed.mock.lastCall?.[0]).toBe(first);
    await act(async () => { rerender(tree(1)); });
    expect(sceneRef.current).not.toBe(first);
    expect(observed.mock.lastCall?.[0]).toBe(sceneRef.current);
});

it("does not restore a controlled slider onto a reassigned input", async () => {
    const create = vi.spyOn(sliders, "createGlassSlider");
    function Slider({ version }: { version: number }) {
        const ref = useRef<HTMLInputElement>(null);
        useGlassSlider(ref, { engine: "css", value: 30 });
        return (
            <div>
                <input type="range" ref={version === 0 ? ref : null} />
                <input type="range" ref={version === 1 ? ref : null} />
            </div>
        );
    }
    const { container, rerender } = render(<Slider version={0} />);
    const [a, b] = container.querySelectorAll("input");
    expect(create.mock.calls[0][0]).toBe(a);
    a.value = "70";
    fireEvent.input(a);
    rerender(<Slider version={1} />);
    expect(create.mock.lastCall?.[0]).toBe(b);
    a.value = "80";
    await Promise.resolve();
    expect(a.value).toBe("80");
    b.value = "75";
    fireEvent.input(b);
    await act(async () => {});
    expect(b.value).toBe("30");
});

it("delivers events only to the last committed callback during a suspended transition", () => {
    const create = vi.spyOn(controller, "createLiquidGlass");
    const initial = vi.fn();
    const pending = vi.fn();
    const committed = vi.fn();
    const blocked = new Promise<never>(() => {});
    const suspend = vi.fn(() => { throw blocked; });
    function Gate({ pause }: { pause: boolean }) {
        if (pause) suspend();
        return null;
    }
    const tree = (callback: () => void, pause = false) => (
        <Suspense fallback={null}>
            <LiquidGlass as={Host} engine="css" onDragChange={callback} />
            <Gate pause={pause} />
        </Suspense>
    );
    const { rerender } = render(tree(initial));
    const drag = create.mock.calls[0][1]!.onDragChange!;
    act(() => { startTransition(() => rerender(tree(pending, true))); });
    expect(suspend).toHaveBeenCalled();
    drag(1, 2, true);
    expect(initial).toHaveBeenCalledTimes(1);
    expect(pending).not.toHaveBeenCalled();
    rerender(tree(committed));
    drag(3, 4, false);
    expect(committed).toHaveBeenCalledWith(3, 4, false);
    expect(create).toHaveBeenCalledTimes(1);
});

it("refreshes a reassigned scene ref without a DOM mutation or provider render", () => {
    const ref = { current: document.createElement("div") };
    let last: ReturnType<typeof useLiquidGlassContext> = null;
    const current = () => last!;
    function Probe() {
        last = useLiquidGlassContext();
        return null;
    }
    const { unmount } = render(
        <LiquidGlassProvider sceneRef={ref} captureScene="never"><Probe /></LiquidGlassProvider>,
    );
    expect(current().sceneElement).toBe(ref.current);
    const { refreshCapture } = current();
    ref.current = document.createElement("div");
    act(refreshCapture);
    expect(current().sceneElement).toBe(ref.current);
    unmount();
    ref.current = document.createElement("div");
    act(refreshCapture);
    expect(current().sceneElement).not.toBe(ref.current);
});
