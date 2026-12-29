import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createRef, useRef, useState, type CSSProperties } from "react";
import {
    LiquidGlass,
    LiquidGlassProvider,
    LiquidGlassSlider,
    LiquidGlassSwitch,
    requestDeviceTiltPermission,
    useGlassSlider,
    useGlassSwitch,
    useLiquidGlass,
    useLiquidGlassContext,
    type GlassRefractionDirection,
    type GlassSwitchOrientation,
    type LiquidGlassInstance,
    type LiquidGlassSwitchLayerOptions,
} from "../src/react/index.js";
import { GlassWebglRenderer, destroyLiquidGlass } from "../src/index.js";
import * as coreObserver from "../src/core/observer.js";
import { registerGlassRuntimeClassSync } from "../src/core/runtimeClasses.js";
import * as sceneCapture from "../src/core/sceneCapture.js";
import * as coreSwitch from "../src/core/switch.js";

function setForcedChromium(value: boolean | undefined): void {
    const win = window as unknown as { __LG_FORCE_CHROMIUM__?: boolean };
    if (value === undefined) {
        delete win.__LG_FORCE_CHROMIUM__;
    } else {
        win.__LG_FORCE_CHROMIUM__ = value;
    }
}

describe("React bindings", () => {
    afterEach(() => {
        cleanup();
        destroyLiquidGlass();
        setForcedChromium(undefined);
        vi.restoreAllMocks();
    });

    it("skips and releases provider captures when switching to Lite", () => {
        const destroy = vi.fn();
        const capture = vi.spyOn(sceneCapture, "acquireSharedSceneCapture").mockImplementation(source => ({
            source, canvas: null, subscribe: () => () => {}, scheduleCapture: vi.fn(), destroy,
        }));
        const provider = (engine: "webgl" | "lite") => (
            <LiquidGlassProvider captureScene="always" defaults={{ engine }}>
                <span>Scene</span>
            </LiquidGlassProvider>
        );
        const view = render(provider("lite"));
        expect(capture).not.toHaveBeenCalled();
        view.rerender(provider("webgl"));
        expect(capture).toHaveBeenCalledTimes(1);
        view.rerender(provider("lite"));
        expect(destroy).toHaveBeenCalledTimes(1);
        view.unmount();
        expect(destroy).toHaveBeenCalledTimes(1);
    });

    it("renders polymorphic LiquidGlass inside LiquidGlassProvider", () => {
        setForcedChromium(false);
        vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
        const ref = createRef<HTMLElement>();

        render(
            <LiquidGlassProvider className="scene" defaults={{ blur: 2 }}>
                <div>Background</div>
                <LiquidGlass ref={ref} as="section" pill className="floating-box" aria-label="Glass surface">
                    Content
                </LiquidGlass>
            </LiquidGlassProvider>,
        );

        const el = screen.getByRole("region", { name: "Glass surface" });
        expect(el.tagName).toBe("SECTION");
        expect(el.classList.contains("lg-surface")).toBe(true);
        expect(el.classList.contains("floating-box")).toBe(true);
        expect(el.hasAttribute("data-lg-surface")).toBe(true);
        expect(el.getAttribute("data-lg-pill")).toBe("true");
        expect(ref.current).toBe(el);
    });

    it("activates wasm-svg on desktop Chromium", () => {
        setForcedChromium(true);

        render(
            <LiquidGlass radius={20} data-testid="glass">
                Inside
            </LiquidGlass>,
        );

        expect(screen.getByTestId("glass").getAttribute("data-lg-engine")).toBe("wasm-svg");
    });

    it("renders LiquidGlassSwitch with items and triggers onChange on selection", () => {
        const handleChange = vi.fn();
        const ref = createRef<HTMLElement>();

        render(
            <LiquidGlassSwitch
                ref={ref}
                engine="css"
                defaultValue="home"
                onChange={handleChange}
                items={[
                    { value: "home", label: "Home" },
                    { value: "search", label: "Search" },
                    { value: "profile", label: "Profile" },
                ]}
            />,
        );

        const nav = ref.current;
        expect(nav).not.toBeNull();
        expect(nav?.classList.contains("lg-switch")).toBe(true);
        expect(nav?.querySelector(".lg-switch-glider")).not.toBeNull();

        const searchTab = screen.getByRole("tab", { name: "Search" });
        fireEvent.click(searchTab);
        expect(handleChange).toHaveBeenCalledTimes(1);
        expect(handleChange.mock.calls[0]?.[0]).toBe("search");
        expect(handleChange.mock.calls[0]?.[1]).toBe(1);
    });

    it("destroys controller instance cleanly when target element conditionally unmounts", () => {
        function ConditionalGlass({ show }: { show: boolean }) {
            const elRef = createRef<HTMLDivElement>();
            useLiquidGlass(elRef, { engine: "css" });

            return show ? <div ref={elRef} data-testid="surface">Surface</div> : null;
        }

        const { rerender } = render(<ConditionalGlass show={true} />);
        const surface = screen.getByTestId("surface");
        expect(surface.getAttribute("data-lg-surface")).toBe("");

        rerender(<ConditionalGlass show={false} />);
        expect(screen.queryByTestId("surface")).toBeNull();
    });

    it("preserves LiquidGlassProvider defaults when component props are omitted", () => {
        setForcedChromium(false);
        vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);

        render(
            <LiquidGlassProvider
                captureScene="never"
                defaults={{ engine: "css", blur: 6, tintColor: "rgb(10, 20, 30)" }}
            >
                <LiquidGlass data-testid="inherited-glass">Inherited</LiquidGlass>
            </LiquidGlassProvider>,
        );

        const el = screen.getByTestId("inherited-glass");
        expect(el.getAttribute("data-lg-engine")).toBe("css");
        expect(el.style.getPropertyValue("--lg-filter")).toBe("blur(21.0px) saturate(180%)");
        expect(el.style.getPropertyValue("--lg-tint")).toBe("rgb(10, 20, 30)");
    });

    it("clears removed props, forwards cornerStyle across conditional remounts, and supports LiquidGlassSlider + useGlassSlider with safe unmount", () => {
        setForcedChromium(true);

        const cardView = render(
            <LiquidGlassProvider defaults={{ engine: "css", blur: 3 }}>
                <LiquidGlass data-testid="react-card" blur={9} tintColor="rgb(200, 10, 20)" highlight={0.75} cornerStyle="squircle">
                    Hello
                </LiquidGlass>
            </LiquidGlassProvider>,
        );
        const card = screen.getByTestId("react-card");
        expect(card.getAttribute("data-lg-corner-style")).toBe("squircle");
        expect(card.style.getPropertyValue("--lg-tint")).toBe("rgb(200, 10, 20)");
        expect(card.style.getPropertyValue("--lg-rim-opacity")).toBe("0.75");

        cardView.rerender(
            <LiquidGlassProvider defaults={{ engine: "css", blur: 3 }}>
                <LiquidGlass data-testid="react-card">Hello</LiquidGlass>
            </LiquidGlassProvider>,
        );
        expect(card.style.getPropertyValue("--lg-tint")).toBe("");
        expect(card.style.getPropertyValue("--lg-rim-opacity")).toBe("");
        expect(card.style.getPropertyValue("--lg-filter")).toContain("10.5px");
        cardView.unmount();

        const values: number[] = [];
        function Harness({ showSlider }: { showSlider: boolean }) {
            const [mounted, setMounted] = useState(true);
            const targetRef = useRef<HTMLDivElement | null>(null);
            const inputRef = useRef<HTMLInputElement | null>(null);
            useLiquidGlass(targetRef, { cornerStyle: "squircle" });
            const { value, setValue, setLightTilt } = useGlassSlider(inputRef, {
                engine: "css",
                orientation: "vertical",
                onChange: (nextVal) => values.push(nextVal),
            });
            return (
                <div>
                    <button type="button" onClick={() => setMounted((p) => !p)}>toggle</button>
                    <button type="button" onClick={() => { setValue(70, false); setLightTilt(0.4, -0.2); }}>jump</button>
                    <div>{mounted ? <div ref={targetRef} data-testid="cond-target">glass</div> : null}</div>
                    <div>
                        <input ref={inputRef} data-testid="hook-slider" type="range" min={0} max={100} defaultValue={25} />
                    </div>
                    <span data-testid="hook-val">{value}</span>
                    {showSlider ? <LiquidGlassSlider engine="css" preset="frosted" min={0} max={100} defaultValue={40} /> : null}
                    <span>sibling</span>
                </div>
            );
        }

        const view = render(<Harness showSlider={true} />);
        expect(screen.getByTestId("cond-target").getAttribute("data-lg-corner-style")).toBe("squircle");
        act(() => screen.getByRole("button", { name: "toggle" }).click());
        expect(screen.queryByTestId("cond-target")).toBeNull();
        act(() => screen.getByRole("button", { name: "toggle" }).click());
        expect(screen.getByTestId("cond-target").getAttribute("data-lg-corner-style")).toBe("squircle");

        expect(screen.getByTestId("hook-slider").closest(".lg-slider")?.getAttribute("data-lg-slider-orientation")).toBe("vertical");
        act(() => screen.getByRole("button", { name: "jump" }).click());
        expect(screen.getByTestId("hook-val").textContent).toBe("70");
        expect(values).toContain(70);

        expect(() => view.rerender(<Harness showSlider={false} />)).not.toThrow();
    });

    it("rebinds a provider when the same ref points to a replacement scene and refreshes its quality", () => {
        const captureSchedule = vi.fn();
        const acquireCapture = vi.spyOn(sceneCapture, "acquireSharedSceneCapture").mockImplementation((source) => ({
            source,
            canvas: null,
            subscribe: () => () => {},
            scheduleCapture: captureSchedule,
            destroy: () => {},
        }));
        function Harness({ sceneKey, pixelRatio }: { sceneKey: string; pixelRatio: number }) {
            const sceneRef = useRef<HTMLDivElement>(null);
            return (
                <>
                    <div key={sceneKey} ref={sceneRef} data-testid="replaceable-scene" />
                    <LiquidGlassProvider sceneRef={sceneRef} captureScene="always" defaults={{ pixelRatio }}>
                        <span>Glass</span>
                    </LiquidGlassProvider>
                </>
            );
        }

        const view = render(<Harness sceneKey="initial" pixelRatio={1} />);
        const firstScene = screen.getByTestId("replaceable-scene");
        expect(acquireCapture).toHaveBeenCalledTimes(1);
        expect(acquireCapture.mock.calls[0]?.[0]).toBe(firstScene);
        captureSchedule.mockClear();

        view.rerender(<Harness sceneKey="initial" pixelRatio={2} />);
        expect(captureSchedule).toHaveBeenCalledOnce();
        expect(acquireCapture).toHaveBeenCalledTimes(1);
        expect(acquireCapture.mock.calls[0]?.[1]?.()).toEqual({ pixelRatio: 2, radius: undefined });

        view.rerender(<Harness sceneKey="replacement" pixelRatio={2} />);
        const replacement = screen.getByTestId("replaceable-scene");
        expect(replacement).not.toBe(firstScene);
        expect(acquireCapture).toHaveBeenCalledTimes(2);
        expect(acquireCapture.mock.calls[1]?.[0]).toBe(replacement);
    });

    it("forwards captured sceneCanvas from LiquidGlassProvider to child WebGL glass surfaces", () => {
        setForcedChromium(false);
        const capturedCanvas = document.createElement("canvas");
        capturedCanvas.width = 320;
        capturedCanvas.height = 180;
        const setSceneCanvasSpy = vi.fn();
        const renderSpy = vi.fn();
        vi.spyOn(GlassWebglRenderer, "create").mockReturnValue({
            hasSceneTexture: true,
            render: renderSpy,
            setSceneCanvas: setSceneCanvasSpy,
            dispose: vi.fn(),
        } as unknown as GlassWebglRenderer);
        const acquireSpy = vi
            .spyOn(sceneCapture, "acquireSharedSceneCapture")
            .mockImplementation((sourceEl) => {
                vi.spyOn(sourceEl, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 320, 180));
                return {
                    canvas: capturedCanvas,
                    source: sourceEl,
                    subscribe(listener) {
                        listener(capturedCanvas, sourceEl);
                        return () => {};
                    },
                    scheduleCapture: vi.fn(),
                    setActive: vi.fn(),
                    destroy: vi.fn(),
                };
            });

        const rafQueue: FrameRequestCallback[] = [];
        vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
            rafQueue.push(cb);
            return rafQueue.length;
        });
        vi.stubGlobal("cancelAnimationFrame", vi.fn());

        try {
            const view = render(
                <LiquidGlassProvider captureScene="always">
                    <LiquidGlass engine="webgl" highlight={0.4} data-testid="webgl-child">
                        Glass
                    </LiquidGlass>
                </LiquidGlassProvider>,
            );
            const child = screen.getByTestId("webgl-child");
            vi.spyOn(child, "getBoundingClientRect").mockReturnValue(new DOMRect(10, 10, 120, 60));
            while (rafQueue.length > 0) rafQueue.shift()!(16);

            expect(acquireSpy).toHaveBeenCalledTimes(1);
            expect(setSceneCanvasSpy).toHaveBeenCalledTimes(1);
            expect(setSceneCanvasSpy).toHaveBeenCalledWith(capturedCanvas);

            view.rerender(
                <LiquidGlassProvider captureScene="always">
                    <LiquidGlass engine="webgl" highlight={0.75} data-testid="webgl-child">
                        Glass
                    </LiquidGlass>
                </LiquidGlassProvider>,
            );
            while (rafQueue.length > 0) rafQueue.shift()!(16);
            expect(setSceneCanvasSpy).toHaveBeenCalledTimes(1);
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it("forwards sharpness in React LiquidGlassProvider scene capture and reschedules when sharpness or blur changes", () => {
        const scheduleCapture = vi.fn();
        let qualityGetter: (() => unknown) | undefined;
        vi.spyOn(sceneCapture, "acquireSharedSceneCapture").mockImplementation((sourceEl, getQuality) => {
            qualityGetter = getQuality;
            return {
                canvas: document.createElement("canvas"),
                source: sourceEl,
                subscribe: () => () => {},
                scheduleCapture,
                setActive: vi.fn(),
                destroy: vi.fn(),
            };
        });

        const view = render(
            <LiquidGlassProvider captureScene="always" defaults={{ blur: 0 }}>
                <span>Scene</span>
            </LiquidGlassProvider>,
        );
        expect(qualityGetter?.()).toMatchObject({ sharpness: 0.65 });

        scheduleCapture.mockClear();
        view.rerender(
            <LiquidGlassProvider captureScene="always" defaults={{ blur: 0, sharpness: 1 }}>
                <span>Scene</span>
            </LiquidGlassProvider>,
        );
        expect(scheduleCapture).toHaveBeenCalledTimes(1);
        expect(qualityGetter?.()).toMatchObject({ sharpness: 1 });

        scheduleCapture.mockClear();
        view.rerender(
            <LiquidGlassProvider captureScene="always" defaults={{ blur: 8 }}>
                <span>Scene</span>
            </LiquidGlassProvider>,
        );
        expect(scheduleCapture).toHaveBeenCalledTimes(1);
        expect(qualityGetter?.()).not.toHaveProperty("sharpness");
    });

    it("resyncs runtime classes on dynamic className changes and keeps lg-slider-native on LiquidGlassSlider", () => {
        const glassView = render(
            <LiquidGlass engine="css" className="state-a" data-testid="dynamic-glass">
                Glass
            </LiquidGlass>,
        );
        const glassEl = screen.getByTestId("dynamic-glass");
        const unregisterGlassSync = registerGlassRuntimeClassSync(glassEl, () => {
            glassEl.classList.add("lg-on", "lg-hollow");
        });
        glassEl.classList.add("lg-on", "lg-hollow");

        glassView.rerender(
            <LiquidGlass engine="css" className="state-b" data-testid="dynamic-glass">
                Glass
            </LiquidGlass>,
        );
        expect(glassEl.classList.contains("state-b")).toBe(true);
        expect(glassEl.classList.contains("lg-on")).toBe(true);
        expect(glassEl.classList.contains("lg-hollow")).toBe(true);
        unregisterGlassSync();
        glassView.unmount();

        const switchView = render(
            <LiquidGlassSwitch
                engine="css"
                className="tabs-a"
                data-testid="dynamic-switch"
                items={[
                    { value: "one", label: "One" },
                    { value: "two", label: "Two" },
                ]}
            />,
        );
        const switchEl = screen.getByTestId("dynamic-switch");
        const unregisterSwitchSync = registerGlassRuntimeClassSync(switchEl, () => {
            switchEl.classList.add("lg-on", "is-dragging");
        });
        switchEl.classList.add("lg-on", "is-dragging");

        switchView.rerender(
            <LiquidGlassSwitch
                engine="css"
                className="tabs-b"
                data-testid="dynamic-switch"
                items={[
                    { value: "one", label: "One" },
                    { value: "two", label: "Two" },
                ]}
            />,
        );
        expect(switchEl.classList.contains("tabs-b")).toBe(true);
        expect(switchEl.classList.contains("lg-on")).toBe(true);
        expect(switchEl.classList.contains("is-dragging")).toBe(true);
        unregisterSwitchSync();
        switchView.unmount();

        const sliderView = render(
            <LiquidGlassSlider
                engine="css"
                data-testid="styled-slider"
                className="custom-a"
                style={{ width: "240px", "--lg-slider-fill-bg": "cyan" } as CSSProperties}
                min={0}
                max={100}
                defaultValue={40}
            />,
        );
        const sliderInput = screen.getByTestId("styled-slider") as HTMLInputElement;
        const sliderHost = sliderInput.closest(".lg-slider-host") as HTMLElement;
        expect(sliderInput.classList.contains("lg-slider-native")).toBe(true);
        expect(sliderInput.classList.contains("custom-a")).toBe(true);
        expect(sliderHost.style.display).toBe("block");
        expect(sliderHost.style.width).toBe("240px");
        expect(sliderHost.style.getPropertyValue("--lg-slider-fill-bg")).toBe("cyan");
        expect(sliderInput.style.width).toBe("");

        sliderView.rerender(
            <LiquidGlassSlider
                engine="css"
                data-testid="styled-slider"
                className="custom-b"
                min={0}
                max={100}
                defaultValue={40}
            />,
        );
        expect(sliderInput.classList.contains("lg-slider-native")).toBe(true);
        expect(sliderInput.classList.contains("custom-b")).toBe(true);
        expect(sliderHost.style.display).toBe("contents");
    });

    it("does not detach/re-attach forwarded refs across re-renders and invokes React 19 ref cleanup on unmount", () => {
        const glassCleanup = vi.fn();
        const glassRef = vi.fn(() => glassCleanup);
        const sliderCleanup = vi.fn();
        const sliderRef = vi.fn(() => sliderCleanup);
        const switchCleanup = vi.fn();
        const switchRef = vi.fn(() => switchCleanup);

        function Harness({ tick }: { tick: number }) {
            return (
                <div>
                    <LiquidGlass ref={glassRef} engine="css" blur={tick}>
                        Card {tick}
                    </LiquidGlass>
                    <LiquidGlassSlider ref={sliderRef} engine="css" blur={tick} min={0} max={100} defaultValue={20} />
                    <LiquidGlassSwitch
                        ref={switchRef}
                        engine="css"
                        blur={tick}
                        items={[
                            { value: "a", label: "A" },
                            { value: "b", label: "B" },
                        ]}
                    />
                </div>
            );
        }

        const view = render(<Harness tick={1} />);
        expect(glassRef).toHaveBeenCalledTimes(1);
        expect(sliderRef).toHaveBeenCalledTimes(1);
        expect(switchRef).toHaveBeenCalledTimes(1);

        view.rerender(<Harness tick={2} />);
        view.rerender(<Harness tick={3} />);
        expect(glassRef).toHaveBeenCalledTimes(1);
        expect(sliderRef).toHaveBeenCalledTimes(1);
        expect(switchRef).toHaveBeenCalledTimes(1);
        expect(glassCleanup).not.toHaveBeenCalled();
        expect(sliderCleanup).not.toHaveBeenCalled();
        expect(switchCleanup).not.toHaveBeenCalled();

        view.unmount();
        expect(glassCleanup).toHaveBeenCalledTimes(1);
        expect(sliderCleanup).toHaveBeenCalledTimes(1);
        expect(switchCleanup).toHaveBeenCalledTimes(1);
    });

    it("restores the controlled switch selection when a removed item returns", () => {
        vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
        const items = [{ value: "a", label: "A" }, { value: "b", label: "B" }];
        const onChange = vi.fn();
        const tabs = (visible: boolean) => (
            <LiquidGlassSwitch engine="lite" value="b" onChange={onChange}
                items={visible ? items : items.slice(0, 1)} />
        );
        const view = render(tabs(true));
        expect(screen.getByRole("tab", { selected: true }).textContent).toBe("B");
        view.rerender(tabs(false));
        expect(screen.getByRole("tab", { selected: true }).textContent).toBe("A");
        view.rerender(tabs(true));
        expect(screen.getByRole("tab", { selected: true }).textContent).toBe("B");
        expect(onChange).not.toHaveBeenCalled();
    });

    it.each([true, false])("syncs useGlassSlider on external updates (bind input value: %s)", (bind) => {
        const onChange = vi.fn();
        function Slider({ amount }: { amount: number }) {
            const input = useRef<HTMLInputElement>(null);
            const { value } = useGlassSlider(input, { engine: "css", value: amount, onChange });
            return (
                <div>
                    <input ref={input} type="range" value={bind ? amount : undefined} readOnly />
                    <output>{value}</output>
                </div>
            );
        }
        const view = render(<Slider amount={20} />);
        expect(screen.getByRole("status").textContent).toBe("20");
        view.rerender(<Slider amount={75} />);
        expect(screen.getByRole("status").textContent).toBe("75");
        const track = screen.getByRole("slider").closest<HTMLElement>(".lg-slider")!;
        expect(track.style.getPropertyValue("--lg-slider-progress")).toBe("0.7500");
        expect(onChange).not.toHaveBeenCalled();
    });

    it("reconciles controlled slider and switch state when parent rejects or clamps updates", async () => {
        const sliderChanges: number[] = [];
        const switchChanges: string[] = [];

        function ControlledHarness() {
            const [clampedValue, setClampedValue] = useState(50);
            const switchRef = useRef<HTMLElement | null>(null);
            const switchState = useGlassSwitch(switchRef, {
                engine: "css",
                value: "home",
                onChange: (nextValue) => {
                    switchChanges.push(nextValue);
                },
            });

            return (
                <div>
                    <LiquidGlassSlider
                        data-testid="controlled-slider"
                        engine="css"
                        min={0}
                        max={100}
                        value={clampedValue}
                        onChange={(nextValue) => {
                            sliderChanges.push(nextValue);
                            setClampedValue(Math.min(nextValue, 50));
                        }}
                    />
                    <nav ref={switchRef} className="lg-switch">
                        <button type="button" className="lg-switch-item" data-switch-value="home" role="tab">
                            Home
                        </button>
                        <button type="button" className="lg-switch-item" data-switch-value="search" role="tab">
                            Search
                        </button>
                    </nav>
                    <span data-testid="switch-val">{switchState.value}</span>
                    <span data-testid="switch-idx">{switchState.activeIndex}</span>
                </div>
            );
        }

        render(<ControlledHarness />);
        const sliderInput = screen.getByTestId("controlled-slider") as HTMLInputElement;
        const sliderWrapper = sliderInput.closest(".lg-slider") as HTMLElement;

        await act(async () => {
            sliderInput.value = "85";
            sliderInput.dispatchEvent(new Event("input", { bubbles: true }));
            await Promise.resolve();
        });

        expect(sliderChanges).toEqual([85]);
        expect(sliderInput.value).toBe("50");
        expect(sliderWrapper.style.getPropertyValue("--lg-slider-progress")).toBe("0.5000");

        const homeTab = screen.getByRole("tab", { name: "Home" });
        const searchTab = screen.getByRole("tab", { name: "Search" });
        await act(async () => {
            fireEvent.click(searchTab);
            await Promise.resolve();
        });

        expect(switchChanges).toEqual(["search"]);
        expect(homeTab.classList.contains("active")).toBe(true);
        expect(searchTab.classList.contains("active")).toBe(false);
        expect(screen.getByTestId("switch-val").textContent).toBe("home");
        expect(screen.getByTestId("switch-idx").textContent).toBe("0");
    });

    it("syncs returned values on refresh(), recreates switch on gliderElement changes, and avoids thrashing on inline options/items", () => {
        const updateSpyByTestId = new Map<string, ReturnType<typeof vi.spyOn>>();
        const refreshSpyByTestId = new Map<string, ReturnType<typeof vi.spyOn>>();
        const realCreateSwitch = coreSwitch.createGlassSwitch;
        vi.spyOn(coreSwitch, "createGlassSwitch").mockImplementation((el, opts) => {
            const inst = realCreateSwitch(el, opts);
            const testId = el.getAttribute("data-testid") ?? "";
            updateSpyByTestId.set(testId, vi.spyOn(inst, "update"));
            refreshSpyByTestId.set(testId, vi.spyOn(inst, "refresh"));
            return inst;
        });

        const gliderA = document.createElement("span");
        const gliderB = document.createElement("span");

        function SwitchHarness({
            tick,
            glider,
            trackBlur,
        }: {
            tick: number;
            glider: HTMLElement;
            trackBlur: number;
        }) {
            const inputRef = useRef<HTMLInputElement | null>(null);
            const sliderHook = useGlassSlider(inputRef, { engine: "css" });
            const switchRef = useRef<HTMLElement | null>(null);
            const switchHook = useGlassSwitch(switchRef, {
                engine: "css",
                defaultValue: "alpha",
                gliderElement: glider,
                trackOptions: { blur: trackBlur, lightTilt: { horizontal: 0.2, vertical: 0.1 } },
                gliderOptions: { highlight: 0.7 },
                dragBounds: { minX: -20, maxX: 20 },
                onDragChange: () => {},
            });

            return (
                <div>
                    <input ref={inputRef} data-testid="refresh-slider" type="range" min={0} max={100} defaultValue={15} />
                    <button
                        type="button"
                        onClick={() => {
                            if (inputRef.current) inputRef.current.value = "66";
                            sliderHook.refresh();
                        }}
                    >
                        refresh-slider
                    </button>
                    <span data-testid="refresh-slider-val">{sliderHook.value}</span>
                    <nav ref={switchRef} data-testid="hook-switch" className="lg-switch">
                        <button type="button" className="lg-switch-item" data-switch-value="alpha" role="tab">
                            Alpha
                        </button>
                        <button type="button" className="lg-switch-item" data-switch-value="beta" role="tab">
                            Beta
                        </button>
                    </nav>
                    <button type="button" onClick={() => switchHook.refresh()}>
                        refresh-switch
                    </button>
                    <span data-testid="refresh-switch-val">{switchHook.value}</span>
                    <LiquidGlassSwitch
                        engine="css"
                        data-testid="comp-switch"
                        data-tick={tick}
                        items={[
                            { value: "home", label: "Home" },
                            { value: "docs", label: "Docs" },
                        ]}
                    />
                </div>
            );
        }

        const view = render(<SwitchHarness tick={1} glider={gliderA} trackBlur={4} />);
        expect(gliderA.classList.contains("lg-switch-glider")).toBe(true);
        const hookUpdateSpy = updateSpyByTestId.get("hook-switch")!;
        const compRefreshSpy = refreshSpyByTestId.get("comp-switch")!;
        hookUpdateSpy.mockClear();
        compRefreshSpy.mockClear();

        view.rerender(<SwitchHarness tick={2} glider={gliderA} trackBlur={4} />);
        expect(hookUpdateSpy).not.toHaveBeenCalled();
        expect(compRefreshSpy).not.toHaveBeenCalled();

        view.rerender(<SwitchHarness tick={3} glider={gliderA} trackBlur={10} />);
        expect(hookUpdateSpy).toHaveBeenCalledTimes(1);

        view.rerender(<SwitchHarness tick={4} glider={gliderB} trackBlur={10} />);
        expect(gliderB.classList.contains("lg-switch-glider")).toBe(true);

        act(() => screen.getByRole("button", { name: "refresh-slider" }).click());
        expect(screen.getByTestId("refresh-slider-val").textContent).toBe("66");
    });

    it("stabilizes dragBounds and checks hasOwnProperty in LiquidGlassProvider, honors provider callback/scene defaults, and gates requestSceneCapture properly", () => {
        const seenDefaults: Array<unknown> = [];
        function DefaultsObserver() {
            const ctx = useLiquidGlassContext();
            seenDefaults.push(ctx?.defaults);
            return null;
        }

        const providerView = render(
            <LiquidGlassProvider captureScene="never" defaults={{ dragBounds: { minX: -10, maxX: 10 } }}>
                <DefaultsObserver />
            </LiquidGlassProvider>,
        );
        providerView.rerender(
            <LiquidGlassProvider captureScene="never" defaults={{ dragBounds: { minX: -10, maxX: 10 } }}>
                <DefaultsObserver />
            </LiquidGlassProvider>,
        );
        expect(seenDefaults[0]).toBe(seenDefaults[1]);

        providerView.rerender(
            <LiquidGlassProvider captureScene="never" defaults={{ blur: undefined }}>
                <DefaultsObserver />
            </LiquidGlassProvider>,
        );
        const afterBlurUndefined = seenDefaults[seenDefaults.length - 1];
        providerView.rerender(
            <LiquidGlassProvider captureScene="never" defaults={{ radius: undefined }}>
                <DefaultsObserver />
            </LiquidGlassProvider>,
        );
        expect(seenDefaults[seenDefaults.length - 1]).not.toBe(afterBlurUndefined);
        providerView.unmount();

        const defaultEngineSpy = vi.fn();
        const defaultDragSpy = vi.fn();
        const defaultSceneEl = document.body.appendChild(document.createElement("div"));
        vi.spyOn(defaultSceneEl, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 320, 180));
        const defaultCanvas = document.createElement("canvas");
        defaultCanvas.width = 64;
        defaultCanvas.height = 64;
        const setSceneCanvasSpy = vi.fn();
        vi.spyOn(GlassWebglRenderer, "create").mockReturnValue({
            hasSceneTexture: true,
            render: vi.fn(),
            setSceneCanvas: setSceneCanvasSpy,
            dispose: vi.fn(),
        } as unknown as GlassWebglRenderer);
        const acquireSpy = vi.spyOn(sceneCapture, "acquireSharedSceneCapture").mockImplementation((sourceEl) => ({
            canvas: null,
            source: sourceEl,
            subscribe: () => () => {},
            scheduleCapture: vi.fn(),
            setActive: vi.fn(),
            destroy: vi.fn(),
        }));
        vi.spyOn(coreObserver, "canUseWebglRefraction").mockReturnValue(true);
        setForcedChromium(true);

        const rafQueue: FrameRequestCallback[] = [];
        vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
            rafQueue.push(cb);
            return rafQueue.length;
        });
        vi.stubGlobal("cancelAnimationFrame", vi.fn());

        try {
            const explicitSceneView = render(
                <LiquidGlassProvider
                    captureScene="auto"
                    defaults={{
                        onEngineChange: defaultEngineSpy,
                        onDragChange: defaultDragSpy,
                        sceneElement: defaultSceneEl,
                        sceneCanvas: defaultCanvas,
                    }}
                >
                    <LiquidGlass as="button" pill engine="webgl" draggable="free" data-testid="defaults-glass">
                        Defaults
                    </LiquidGlass>
                </LiquidGlassProvider>,
            );
            const dragEl = screen.getByTestId("defaults-glass");
            vi.spyOn(dragEl, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 120, 48));
            while (rafQueue.length > 0) rafQueue.shift()!(16);

            expect(acquireSpy).not.toHaveBeenCalled();
            expect(setSceneCanvasSpy).toHaveBeenCalledWith(defaultCanvas);
            expect(defaultEngineSpy).toHaveBeenCalledWith("webgl");

            dragEl.dispatchEvent(new MouseEvent("pointerdown", { clientX: 10, clientY: 10, bubbles: true }));
            dragEl.dispatchEvent(new MouseEvent("pointermove", { clientX: 30, clientY: 20, bubbles: true }));
            dragEl.dispatchEvent(new MouseEvent("pointerup", { clientX: 30, clientY: 20, bubbles: true }));
            expect(defaultDragSpy).toHaveBeenCalled();
            explicitSceneView.unmount();

            acquireSpy.mockClear();
            const layerWebglView = render(
                <LiquidGlassProvider captureScene="auto" className="layer-webgl-provider">
                    <LiquidGlassSwitch
                        engine="css"
                        gliderOptions={{ engine: "webgl" }}
                        items={[
                            { value: "a", label: "A" },
                            { value: "b", label: "B" },
                        ]}
                    />
                </LiquidGlassProvider>,
            );
            const providerWrapper = layerWebglView.container.querySelector(".layer-webgl-provider");
            expect(
                acquireSpy.mock.calls.some(([sourceEl]) => sourceEl === providerWrapper),
            ).toBe(true);
            layerWebglView.unmount();
        } finally {
            defaultSceneEl.remove();
            vi.unstubAllGlobals();
        }

        const direction: GlassRefractionDirection = "horizontal";
        const switchOrientation: GlassSwitchOrientation = "vertical";
        const layerOpts: LiquidGlassSwitchLayerOptions = { blur: 4 };
        const instanceRef: LiquidGlassInstance | null = null;
        expect(direction).toBe("horizontal");
        expect(switchOrientation).toBe("vertical");
        expect(layerOpts.blur).toBe(4);
        expect(instanceRef).toBeNull();
        expect(typeof requestDeviceTiltPermission).toBe("function");
    });
});
