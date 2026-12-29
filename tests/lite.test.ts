import { afterEach, describe, expect, it, vi } from "vitest";
import {
    buildGlassCssStyle, createGlassSlider, createGlassSwitch,
    createLiquidGlass, destroyLiquidGlass, getLiquidGlassStats, glassEffect, initLiquidGlass, isWasmReady,
    parseElementGlassAttributes, rebuildAllLiquidGlassFilters, recordJankFrame, registerLiquidGlassElement,
    resolveGlassEngine, shouldUseLiteGlass,
} from "../src/index.js";
import { DEFAULT_GLASS_CONFIG } from "../src/core/config.js";
import { createLiteMap, liteStats, releaseLiteSurface, updateLiteSurface } from "../src/core/lite.js";
import { createLiteScene } from "../src/core/liteScene.js";
import { resetWasmModuleForTesting } from "../src/core/wasm.js";
import { attachGlobalListeners, detachGlobalListeners, resetObserverForTesting } from "../src/core/observer.js";
import { resetTelemetryForTesting, setMinimumQualityTier } from "../src/core/telemetry.js";
import { acquireWebglSlot, getWebglPoolStats, releaseWebglSlot } from "../src/core/webglPool.js";
import { elementStateMap } from "../src/core/engine.js";
import { GlassWebglRenderer } from "../src/core/webglRenderer.js";

function device(cores?: number, memory?: number) {
    vi.stubGlobal("navigator", { hardwareConcurrency: cores, deviceMemory: memory, userAgent: "Chrome/140" });
}

function button() {
    const el = document.body.appendChild(document.createElement("button"));
    Object.defineProperties(el, { offsetWidth: { value: 156 }, offsetHeight: { value: 40 } });
    return el;
}

describe("Lite glass", () => {
    afterEach(() => {
        document.body.replaceChildren();
        document.documentElement.classList.remove("low-end-device");
        destroyLiquidGlass();
        resetObserverForTesting();
        resetTelemetryForTesting();
        resetWasmModuleForTesting();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });

    it("shares one density listener across shadow trees and bounds refresh reads", async () => {
        vi.stubGlobal("ResizeObserver", undefined);
        const query = new EventTarget();
        const add = vi.spyOn(query, "addEventListener");
        const remove = vi.spyOn(query, "removeEventListener");
        vi.stubGlobal("matchMedia", () => query);
        const reads = vi.fn(() => 1);
        const descriptor = Object.getOwnPropertyDescriptor(window, "devicePixelRatio");
        Object.defineProperty(window, "devicePixelRatio", { get: reads, configurable: true });
        const cards = Array.from({ length: 64 }, () => {
            const shadow = document.body.appendChild(document.createElement("aside")).attachShadow({ mode: "open" });
            return shadow.appendChild(button());
        });
        try {
            for (const el of cards) updateLiteSurface(el, DEFAULT_GLASS_CONFIG);
            reads.mockClear();
            for (const el of cards) updateLiteSurface(el, DEFAULT_GLASS_CONFIG, true);
            await Promise.resolve();
            expect([add.mock.calls.length, reads.mock.calls.length]).toEqual([1, cards.length]);
            expect(liteStats()).toMatchObject({ active: 64, filters: 64 });
        } finally {
            if (descriptor) Object.defineProperty(window, "devicePixelRatio", descriptor);
            else Reflect.deleteProperty(window, "devicePixelRatio");
            for (const el of cards) releaseLiteSurface(el);
        }
        expect(remove).toHaveBeenCalledOnce();
    });

    it("uses physical border dimensions when the inline axis is vertical", () => {
        let notify!: ResizeObserverCallback;
        vi.stubGlobal("ResizeObserver", class {
            constructor(cb: ResizeObserverCallback) { notify = cb; }
            observe() {}
            unobserve() {}
            disconnect() {}
        });
        const el = button();
        el.style.writingMode = "vertical-rl";
        try {
            updateLiteSurface(el, DEFAULT_GLASS_CONFIG);
            notify([{
                target: el, borderBoxSize: [{ inlineSize: 40, blockSize: 156 }],
                contentBoxSize: [{ inlineSize: 38, blockSize: 152 }],
                contentRect: { width: 152, height: 38 },
            } as unknown as ResizeObserverEntry], {} as ResizeObserver);
            const node = document.querySelector("feImage")!;
            expect([node.getAttribute("width"), node.getAttribute("height")]).toEqual(["156", "40"]);
        } finally {
            releaseLiteSurface(el);
        }
    });

    it.each([
        [1, undefined], [2, 4], [4, 2], [8, 0.5], [undefined, 1],
    ])("keeps all three optical channels on %s cores and %s GB", (cores, memory) => {
        device(cores, memory);
        vi.stubGlobal("ResizeObserver", undefined);
        const canvas = vi.spyOn(HTMLCanvasElement.prototype, "getContext");
        expect(shouldUseLiteGlass()).toBe(true);
        for (const engine of ["auto", "webgl", "wasm-svg", "lite"] as const) {
            expect(resolveGlassEngine(engine, true)).toBe("lite");
            const el = button();
            const glass = createLiquidGlass(el, { engine, preset: "clear", pill: true, sceneElement: document.body });
            expect(glass.engine).toBe("lite");
            expect(el.dataset.lgLite).toBe("");
            expect(el.style.getPropertyValue("--_lg-filter")).toContain("url(#lg-lite-");
            const rays = Array.from(document.querySelectorAll("feDisplacementMap"));
            const scales = rays.map(ray => Number(ray.getAttribute("scale")));
            expect(scales).toHaveLength(3);
            expect(scales[0]).toBeGreaterThan(0);
            expect(scales[2]).toBeGreaterThan(scales[0] + 5);
            expect(scales[2]).toBeLessThanOrEqual(55);
            expect(scales[1]).toBeCloseTo((scales[0] + scales[2]) / 2, 3);
            expect(rays.every(ray => ray.getAttribute("xChannelSelector") === "A" && ray.getAttribute("yChannelSelector") === "G")).toBe(true);
            expect(el.style.getPropertyValue("--_lg-rim-opacity")).toBe("0.95");
            glass.update({ coalesce: true, thickness: 80, theme: "dark" });
            glass.refresh();
            expect(el.dataset.lgTheme).toBe("dark");
            glass.destroy();
            expect(el.hasAttribute("data-lg-lite")).toBe(false);
        }
        expect(resolveGlassEngine("css", true)).toBe("css");
        expect(canvas).not.toHaveBeenCalled();
        expect(isWasmReady()).toBe(false);
        expect(getWebglPoolStats().activeCount).toBe(0);
        expect(getLiquidGlassStats()).toMatchObject({ liveFilters: 0, activeBlobUrls: 0, activeElements: 0 });
    });

    it.each([
        [312, 80, false, false], [81, 313, false, false], [24, 24, false, false],
        [6000, 4000, false, false], [100000, 10, false, false],
        [312, 80, true, true], [205, 60, true, true], [80, 311, true, true],
        [81, 313, true, true], [17, 17, true, true], [512, 64, true, true],
        [512, 65, true, false], [513, 16, true, false], [311.5, 79, true, false],
        [156, 40.25, true, false], [7, 312, true, false], [6000, 4000, true, false],
    ] as const)("bounds and mirrors %s by %s with direct backdrop %s", (width, height, direct, aligned) => {
        const buffer = createLiteMap(width, height, 40, 20, true, "all", direct);
        const view = new DataView(buffer);
        const w = view.getUint32(18, true), h = -view.getInt32(22, true);
        expect(w * h).toBeLessThanOrEqual(aligned ? 32768 : 8192);
        expect(Math.max(w, h)).toBeLessThanOrEqual(512);
        expect(w === width && h === height).toBe(aligned);
        expect(view.getUint32(2, true)).toBe(124 + w * h * 4);
        const data = new Uint8Array(buffer, view.getUint32(10, true));
        let error = 0;
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                const i = 4 * (y * w + x);
                const j = 4 * (y * w + w - x - 1);
                const k = 4 * ((h - y - 1) * w + x);
                error = Math.max(error, Math.abs(data[i] - data[i+1]), Math.abs(data[i] - data[i+2]),
                    Math.abs(data[i+3] + data[j+3] - 256), Math.abs(data[i] - data[j]), Math.abs(data[i+3] - data[k+3]),
                    Math.abs(data[i] + data[k] - (data[i] === 128 && data[k] === 128 ? 256 : 255)));
            }
        }
        expect(error).toBe(0);
        expect(data.some(v => v !== 128)).toBe(true);
    });

    it("encodes a full-size direct map without blob URLs or a scene mask", () => {
        device(1, 1);
        vi.stubGlobal("ResizeObserver", undefined);
        vi.stubGlobal("URL", class {});
        const el = document.body.appendChild(document.createElement("button"));
        Object.defineProperties(el, { offsetWidth: { value: 512 }, offsetHeight: { value: 64 } });
        const glass = createLiquidGlass(el, { preset: "clear", pill: true });
        const image = document.querySelector("feImage")!;
        const encoded = image.getAttribute("href")!.split(",")[1]!;
        expect(atob(encoded)).toHaveLength(124 + 32768 * 4);
        expect(document.querySelectorAll("feImage")).toHaveLength(1);
        expect(document.querySelector("feGaussianBlur")).toBeNull();
        glass.destroy();
    });

    it("shares pixel-aligned 2x maps within a bounded budget and reclaims space on release", () => {
        device(1, 1);
        vi.stubGlobal("devicePixelRatio", 2);
        vi.stubGlobal("ResizeObserver", undefined);
        const sizes: number[] = [];
        vi.stubGlobal("URL", class extends URL {
            static createObjectURL(blob: Blob) {
                sizes.push((blob.size - 124) / 4);
                return "blob:map-" + sizes.length;
            }
            static revokeObjectURL() {}
        });
        const make = (width: number) => {
            const el = document.body.appendChild(document.createElement("button"));
            Object.defineProperties(el, { offsetWidth: { value: width }, offsetHeight: { value: 64 } });
            return createLiquidGlass(el, { preset: "clear", pill: true, draggable: "free" });
        };
        const group = [512, 512, 511, 510, 509, 508].map(make);
        expect(sizes).toEqual([512*256, 511*256, 510*256, 509*256, 508*64]);
        group[0]!.destroy();
        group[1]!.destroy();
        const last = make(507);
        expect(sizes.at(-1)).toBe(507*256);
        for (const glass of group.slice(2)) glass.destroy();
        last.destroy();
        expect(getLiquidGlassStats()).toMatchObject({ activeElements: 0, liveFilters: 0, activeBlobUrls: 0 });
    });

    it("keeps half-pixel sizes aligned only at 2x", () => {
        for (const density of [1, 2] as const) {
            const map = new DataView(createLiteMap(311.5, 79.5, 34, 20, true, "all", true, density));
            const w = map.getUint32(18, true), h = -map.getInt32(22, true);
            if (density === 2) expect([w, h]).toEqual([623, 159]);
            else expect(w * h).toBeLessThanOrEqual(8192);
        }
    });

    it("swaps shared maps when crossing 2x without a CSS resize and detaches on release", async () => {
        device(1, 1);
        vi.stubGlobal("ResizeObserver", undefined);
        vi.stubGlobal("devicePixelRatio", 1);
        const density = new EventTarget();
        const start = vi.spyOn(density, "addEventListener");
        const stop = vi.spyOn(density, "removeEventListener");
        const match = window.matchMedia?.bind(window);
        vi.stubGlobal("matchMedia", (query: string) => query === "(resolution: 2dppx)" ? density : match?.(query));
        vi.stubGlobal("URL", class {});
        const group = [button(), button()].map(element =>
            createLiquidGlass(element, { preset: "regular", pill: true, draggable: "free" }));
        const bitmapSize = () => {
            expect(document.querySelectorAll("feImage")).toHaveLength(1);
            expect(document.querySelectorAll("feDisplacementMap")).toHaveLength(3);
            const data = document.querySelector("feImage")!.getAttribute("href")!.split(",")[1]!;
            return (atob(data).length - 124) / 4;
        };
        expect(start).toHaveBeenCalledTimes(1);
        expect(bitmapSize()).toBe(156 * 40);
        vi.stubGlobal("devicePixelRatio", 2);
        density.dispatchEvent(new Event("change"));
        await Promise.resolve();
        expect(bitmapSize()).toBe(312 * 80);
        group[0]!.destroy();
        expect(stop).not.toHaveBeenCalled();
        vi.stubGlobal("devicePixelRatio", 1.5);
        density.dispatchEvent(new Event("change"));
        await Promise.resolve();
        expect(bitmapSize()).toBe(156 * 40);
        density.dispatchEvent(new Event("change"));
        group[1]!.destroy();
        await Promise.resolve();
        expect(stop).toHaveBeenCalledWith("change", start.mock.calls[0]![1]);
        expect(document.querySelector("feImage")).toBeNull();
    });

    it("resyncs shared density at drag start without polling for missing media events", async () => {
        device(1, 1);
        vi.stubGlobal("ResizeObserver", undefined);
        vi.stubGlobal("devicePixelRatio", 1);
        const sizes: number[] = [];
        vi.stubGlobal("URL", class extends URL {
            static createObjectURL(blob: Blob) {
                sizes.push((blob.size - 124) / 4);
                return "blob:drag-" + sizes.length;
            }
            static revokeObjectURL() {}
        });
        const el = button();
        const group = [el, button()].map(target =>
            createLiquidGlass(target, { preset: "clear", pill: true, draggable: "free" }));
        const send = (type: string, clientX: number) => {
            const event = new MouseEvent(type, { bubbles: true, clientX });
            Object.defineProperty(event, "pointerId", { value: 3 });
            el.dispatchEvent(event);
        };
        vi.stubGlobal("devicePixelRatio", 2);
        send("pointerdown", 0);
        await Promise.resolve();
        expect(sizes).toEqual([156 * 40, 312 * 80]);
        expect(document.querySelectorAll("feImage")).toHaveLength(1);
        const rays = Array.from(document.querySelectorAll("feDisplacementMap"));
        expect(rays).toHaveLength(3);
        for (const [i, ray] of rays.entries()) {
            const plane = ray.previousElementSibling!;
            expect(plane.localName).toBe("feColorMatrix");
            expect(plane.getAttribute("in")).toBe("SourceGraphic");
            expect(ray.getAttribute("in")).toBe(plane.getAttribute("result"));
            expect(ray.getAttribute("result")).toBe("c" + i);
        }
        const map = document.querySelector("feImage");
        for (let i = 1; i <= 24; i++) send("pointermove", i);
        send("pointerup", 24);
        await Promise.resolve();
        expect(document.querySelector("feImage")).toBe(map);
        vi.stubGlobal("devicePixelRatio", 1.5);
        group[1]!.setDragOffset?.(-4, 2, false);
        await Promise.resolve();
        expect(sizes).toEqual([156 * 40, 312 * 80, 156 * 40]);
        expect(document.querySelector('feDisplacementMap')?.getAttribute("in")).toBe("SourceGraphic");
        expect(getLiquidGlassStats()).toMatchObject({ liveFilters: 1, activeElements: 2 });
        for (const glass of group) glass.destroy();
    });

    it("stops at release with reduced motion even on a device with momentum", () => {
        device(8, 8);
        vi.stubGlobal("__LG_FORCE_CHROMIUM__", true);
        vi.stubGlobal("ResizeObserver", undefined);
        vi.stubGlobal("matchMedia", (query: string) => ({
            matches: query === "(prefers-reduced-motion: reduce)",
        }));
        const el = button();
        const onDragChange = vi.fn();
        const glass = createLiquidGlass(el, {
            preset: "regular", pill: true, draggable: "free", onDragChange,
            dragBounds: { minX: -150, maxX: 150, minY: -100, maxY: 100 },
        });
        const send = (type: string, clientX: number) => {
            const event = new MouseEvent(type, { bubbles: true, clientX });
            Object.defineProperty(event, "pointerId", { value: 9 });
            el.dispatchEvent(event);
        };
        send("pointerdown", 10);
        send("pointermove", 90);
        send("pointerup", 90);
        expect(onDragChange).toHaveBeenLastCalledWith(80, 0, false);
        expect(el.style.getPropertyValue("--lg-drag-x")).toBe("80.00px");
        expect(document.querySelectorAll("feDisplacementMap")).toHaveLength(3);
        glass.destroy();
    });

    it.each(["image", "occupied pool", "gradient"])("keeps automatic free drag refracting with %s outside Chromium", source => {
        device(8, 8);
        vi.stubGlobal("__LG_FORCE_CHROMIUM__", false);
        vi.stubGlobal("ResizeObserver", undefined);
        const context = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({} as CanvasRenderingContext2D);
        const slots = Array.from({ length: source === "occupied pool" ? getWebglPoolStats().maxActiveContexts : 0 },
            () => ({ token: Symbol(), isVisible: true, lastUsedOrder: 0, evictToCss: vi.fn(), restoreWebgl: vi.fn() }));
        for (const slot of slots) expect(acquireWebglSlot(slot)).toBe(true);
        const image = source === "image" ? document.createElement("img") : undefined;
        const canvas = source === "occupied pool" ? document.createElement("canvas") : undefined;
        const parent = document.body.appendChild(document.createElement("div"));
        if (source === "gradient") parent.style.backgroundImage = "linear-gradient(to right, red, blue)";
        const glasses: ReturnType<typeof createLiquidGlass>[] = [];
        try {
            for (let i = 0; i < 24; i++) {
                const el = parent.appendChild(button());
                glasses.push(createLiquidGlass(el, {
                    preset: "regular", pill: true, draggable: "free",
                    sceneElement: image, sceneCanvas: canvas, theme: i % 2 ? "light" : "dark",
                }));
            }
            expect(glasses.every(g => g.engine === "lite")).toBe(true);
            expect(parent.querySelectorAll(".lg-lite-scene")).toHaveLength(24);
            expect(document.querySelectorAll("feDisplacementMap")).toHaveLength(3);
            expect(context.mock.calls.every(call => call[0] === "2d")).toBe(true);
            expect(slots.every(slot => !slot.evictToCss.mock.calls.length)).toBe(true);
        } finally {
            for (const g of glasses) g.destroy();
            for (const slot of slots) releaseWebglSlot(slot);
        }
        expect(getLiquidGlassStats()).toMatchObject({ activeElements: 0, liveFilters: 0, activeBlobUrls: 0 });
    });

    it.each(["light", "dark"] as const)("keeps %s drag optics through scene changes and unavailable WebGL contexts", theme => {
        device(8, 8);
        vi.stubGlobal("__LG_FORCE_CHROMIUM__", false);
        vi.stubGlobal("ResizeObserver", undefined);
        vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({} as CanvasRenderingContext2D);
        const renderer = { dispose: vi.fn() } as unknown as GlassWebglRenderer;
        const create = vi.spyOn(GlassWebglRenderer, "create").mockReturnValueOnce(null).mockReturnValue(renderer);
        const scene = document.createElement("canvas");
        const photo = document.createElement("img");
        const el = button();
        const glass = createLiquidGlass(el, { preset: "clear", pill: true, theme, draggable: "free", sceneCanvas: scene });
        const checkScene = () => {
            expect(glass.engine).toBe("lite");
            expect(el.querySelectorAll("canvas")).toHaveLength(1);
            expect(el.querySelector(".lg-lite-scene")).not.toBeNull();
            expect(document.querySelectorAll("feDisplacementMap")).toHaveLength(3);
            expect(getWebglPoolStats()).toMatchObject({ activeCount: 0, standbyCount: 0 });
        };
        try {
            checkScene();
            glass.refresh();
            expect(glass.engine).toBe("webgl");
            const canvas = el.querySelector("canvas")!;
            const lost = new Event("webglcontextlost", { cancelable: true });
            canvas.dispatchEvent(lost);
            expect(lost.defaultPrevented).toBe(true);
            expect(canvas.isConnected).toBe(false);
            checkScene();
            glass.setSceneCanvas(scene);
            expect(glass.engine).toBe("webgl");
            glass.setSceneCanvas(null, photo);
            checkScene();
            glass.setSceneCanvas(scene, photo);
            expect(glass.engine).toBe("webgl");
            create.mockReturnValue(null);
            glass.setSceneCanvas(null, photo);
            glass.setSceneCanvas(scene);
            checkScene();
            glass.update({ engine: "webgl" });
            expect(glass.engine).toBe("css");
            expect(el.querySelector("canvas")).toBeNull();
        } finally {
            glass.destroy();
        }
        expect(getLiquidGlassStats()).toMatchObject({ activeElements: 0, liveFilters: 0, activeBlobUrls: 0 });
    });

    it("samples all spring-driven scene crops after the same frame's position updates", async () => {
        device(8, 8);
        vi.stubGlobal("__LG_FORCE_CHROMIUM__", false);
        vi.stubGlobal("ResizeObserver", undefined);
        const ticks = new Map<number, FrameRequestCallback>();
        let id = 0;
        vi.spyOn(window, "requestAnimationFrame").mockImplementation(cb => { ticks.set(++id, cb); return id; });
        vi.spyOn(window, "cancelAnimationFrame").mockImplementation(key => { ticks.delete(key); });
        const step = async () => {
            for (const key of Array.from(ticks.keys())) {
                const cb = ticks.get(key);
                ticks.delete(key);
                cb?.(performance.now() + 16);
            }
            await Promise.resolve();
        };
        const context = { drawImage: vi.fn(), clearRect: vi.fn() };
        vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as unknown as CanvasRenderingContext2D);
        vi.spyOn(GlassWebglRenderer, "create").mockReturnValue(null);
        const scene = document.body.appendChild(document.createElement("canvas"));
        scene.width = 600;
        scene.height = 300;
        const measure = vi.spyOn(scene, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 600, 300));
        const controls = Array.from({ length: 2 }, () => {
            const el = button();
            vi.spyOn(el, "getBoundingClientRect").mockImplementation(() =>
                new DOMRect(40 + (parseFloat(el.style.getPropertyValue("--lg-drag-x")) || 0), 60, 156, 40));
            return createLiquidGlass(el, { sceneCanvas: scene, draggable: "free", preset: "regular", pill: true });
        });
        try {
            await step();
            context.drawImage.mockClear();
            measure.mockClear();
            for (const glass of controls) glass.setDragOffset?.(20, 0);
            await step();
            expect(context.drawImage).toHaveBeenCalledTimes(2);
            expect(measure).toHaveBeenCalledOnce();
            for (const glass of controls) {
                const moved = parseFloat(glass.element.style.getPropertyValue("--lg-drag-x"));
                expect(moved).toBeGreaterThan(0);
                expect(context.drawImage).toHaveBeenCalledWith(scene, 40 + moved, 60, 156, 40, 0, 0, 156, 40);
            }
        } finally {
            for (const glass of controls) glass.destroy();
        }
        expect(ticks.size).toBe(0);
    });

    it.each(["light", "dark"] as const)("reuses a feathered scene mask through %s drags and optical changes", async theme => {
        device(1, 1);
        vi.stubGlobal("__LG_FORCE_CHROMIUM__", false);
        vi.stubGlobal("ResizeObserver", undefined);
        vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({} as CanvasRenderingContext2D);
        const sceneCanvas = document.createElement("canvas");
        const el = button();
        const glass = createLiquidGlass(el, { sceneCanvas, preset: "clear", theme, pill: true, draggable: "free" });
        const filter = document.querySelector("filter")!;
        const mask = filter.querySelector('feImage[result="edge"]')!;
        const href = mask.getAttribute("href")!;
        const bytes = Uint8Array.from(atob(href.split(",")[1]!), c => c.charCodeAt(0));
        const view = new DataView(bytes.buffer);
        const w = view.getUint32(18, true), h = -view.getInt32(22, true);
        expect(w * h).toBeLessThanOrEqual(2048);
        const alpha = (x: number, y: number) => bytes[127 + 4 * (y * w + x)];
        expect(alpha(w / 2, h / 2)).toBe(0);
        expect(alpha(w / 2, 0)).toBe(255);
        expect(alpha(w / 2, h - 1)).toBe(255);
        expect(alpha(0, h / 2)).toBe(255);
        expect(alpha(w - 1, h / 2)).toBe(255);
        expect(filter.querySelector('feGaussianBlur[in="base"]')?.getAttribute("stdDeviation")).toBe("0.5");
        expect(filter.querySelector('feGaussianBlur[in="soft"]')?.getAttribute("edgeMode")).toBe("duplicate");
        const detail = filter.querySelector('feComposite[in="soft"][in2="haze"]')!;
        expect(detail.getAttribute("operator")).toBe("arithmetic");
        expect(Number(detail.getAttribute("k2")) + Number(detail.getAttribute("k3"))).toBe(1);
        expect(Number(detail.getAttribute("k3"))).toBeLessThan(0);
        expect(filter.querySelector('feComposite[in2="edge"]')?.getAttribute("in")).toBe(detail.getAttribute("result"));
        expect(filter.querySelector('feComposite[in2="edge"]')?.getAttribute("operator")).toBe("in");
        expect(filter.lastElementChild?.getAttribute("in2")).toBe("base");
        const before = Array.from(filter.children);
        for (let i = 1; i <= 32; i++) glass.setDragOffset?.(i, -i, false);
        glass.update({ thickness: 28 });
        await Promise.resolve();
        expect(filter.isConnected).toBe(true);
        expect(before.every((item, i) => filter.children[i] === item)).toBe(true);
        const scales = Array.from(filter.querySelectorAll("feDisplacementMap"), ray => Number(ray.getAttribute("scale")));
        expect(scales).toHaveLength(3);
        expect(scales[0]).toBeGreaterThan(0);
        expect(scales[0]).toBeLessThan(scales[1]!);
        expect(scales[1]).toBeLessThan(scales[2]!);
        expect(el.style.getPropertyValue("--_lg-rim-opacity")).toBe("0.95");
        glass.update({ chromaticAberration: false });
        await Promise.resolve();
        expect(document.querySelectorAll("feDisplacementMap")).toHaveLength(1);
        expect(document.querySelector('feImage[result="edge"]')?.getAttribute("href")).toBe(href);
        glass.destroy();
        expect(document.querySelector("feImage")).toBeNull();
        expect(document.querySelector(".lg-lite-scene")).toBeNull();
        expect(getLiquidGlassStats()).toMatchObject({ liveFilters: 0, activeBlobUrls: 0 });
    });

    it("prepares visible draggable surfaces without replacing the user transform or the RGB filter", async () => {
        vi.useFakeTimers();
        device(1, 1);
        vi.stubGlobal("__LG_FORCE_CHROMIUM__", true);
        vi.stubGlobal("ResizeObserver", undefined);
        let notify: IntersectionObserverCallback;
        const unobserve = vi.fn();
        vi.stubGlobal("IntersectionObserver", class {
            constructor(callback: IntersectionObserverCallback) { notify = callback; }
            observe() {}
            unobserve = unobserve;
            disconnect() {}
        });
        const el = button();
        el.style.transform = "scale(1.2)";
        const glass = createLiquidGlass(el, { preset: "regular", draggable: "free" });
        const visible = (isIntersecting: boolean) => notify(
            [{ target: el, isIntersecting } as unknown as IntersectionObserverEntry], {} as IntersectionObserver,
        );
        const filter = document.querySelector("filter");
        expect(filter?.querySelectorAll("feDisplacementMap")).toHaveLength(3);
        expect(el.hasAttribute("data-lg-drag-layer")).toBe(false);
        visible(true);
        expect(el.hasAttribute("data-lg-drag-layer")).toBe(false);
        await vi.advanceTimersByTimeAsync(32);
        expect(el.hasAttribute("data-lg-drag-layer")).toBe(true);
        expect(el.dataset.lgDragLayer).toBe("direct");
        glass.setDragOffset?.(-17, 3, false);
        visible(false);
        expect(el.hasAttribute("data-lg-drag-layer")).toBe(false);
        visible(true);
        expect(document.querySelector("filter")).toBe(filter);
        glass.update({ draggable: false });
        expect(el.hasAttribute("data-lg-drag-layer")).toBe(false);
        expect(unobserve).toHaveBeenCalledWith(el);
        glass.update({ draggable: "free" });
        visible(true);
        glass.destroy();
        visible(true);
        await vi.advanceTimersByTimeAsync(32);
        expect(el.hasAttribute("data-lg-drag-layer")).toBe(false);
        expect(el.style.transform).toBe("scale(1.2)");
    });

    it.each(["regular", "clear"] as const)("isolates the automatic %s drag lens from other renderers", preset => {
        device(8, 8);
        vi.stubGlobal("__LG_FORCE_CHROMIUM__", true);
        vi.stubGlobal("ResizeObserver", undefined);
        vi.stubGlobal("URL", class extends URL {
            static createObjectURL() { return "blob:drag-lens"; }
            static revokeObjectURL() {}
        });
        const el = button();
        const glass = createLiquidGlass(el, { preset, draggable: "free", pill: true });
        expect(glass.engine).toBe("lite");
        expect(shouldUseLiteGlass()).toBe(false);
        const rays = () => document.querySelectorAll("[data-lg-defs] feDisplacementMap");
        expect(rays()).toHaveLength(3);
        const first = rays()[0];
        glass.refresh();
        glass.setDragOffset?.(-14, 4, false);
        expect(el.style.getPropertyValue("--lg-drag-x")).toBe("-14.00px");
        expect(rays()[0]).toBe(first);
        glass.update({ engine: "css" });
        expect(glass.engine).toBe("css");
        expect(rays()).toHaveLength(0);
        glass.update({ engine: "auto" });
        expect(glass.engine).toBe("lite");
        glass.update({ draggable: false });
        expect(glass.engine).not.toBe("lite");
        glass.update({ engine: "wasm-svg", draggable: "free" });
        expect(glass.engine).toBe("wasm-svg");
        glass.destroy();
        expect(getLiquidGlassStats().activeElements).toBe(0);
    });

    it("ends an active drag and releases its lens when the pill shape changes", () => {
        device(8, 8);
        vi.useFakeTimers();
        vi.stubGlobal("URL", class extends URL {
            static createObjectURL() { return "blob:drag-shape"; }
            static revokeObjectURL() {}
        });
        vi.stubGlobal("__LG_FORCE_CHROMIUM__", true);
        vi.stubGlobal("ResizeObserver", undefined);
        const el = button();
        const onDragChange = vi.fn();
        const glass = createLiquidGlass(el, { preset: "clear", pill: true, draggable: "free", onDragChange });
        const send = (type: string, clientX: number) => {
            const event = new MouseEvent(type, { bubbles: true, clientX });
            Object.defineProperty(event, "pointerId", { value: 1 });
            el.dispatchEvent(event);
        };
        send("pointerdown", 0);
        send("pointermove", 14);
        expect(el.dataset.lgDragging).toBe("1");
        expect(glass.engine).toBe("lite");
        glass.update({ pill: false, radius: 4 });
        expect(glass.engine).not.toBe("lite");
        expect(el.dataset.lgDragging).toBeUndefined();
        expect(el.dataset.lgDraggable).toBeUndefined();
        expect(onDragChange).toHaveBeenLastCalledWith(0, 0, false);
        glass.update({ pill: true });
        expect(glass.engine).toBe("lite");
        send("pointerdown", 0);
        send("pointermove", 8);
        glass.update({ interactive: false });
        expect(el.dataset.lgDragging).toBeUndefined();
        expect(glass.engine).not.toBe("lite");
        glass.destroy();
    });

    it("preserves free drag across an engine change and clears press transforms on cancellation", () => {
        device(1, 1);
        vi.useFakeTimers();
        vi.stubGlobal("ResizeObserver", undefined);
        const el = button();
        const glass = createLiquidGlass(el, {
            engine: "css", pill: true, draggable: "free",
            dragBounds: { minX: -60, maxX: 60, minY: -20, maxY: 20 },
        });
        const send = (type: string, clientX: number) => {
            const e = new MouseEvent(type, { bubbles: true, clientX });
            Object.defineProperty(e, "pointerId", { value: 8 });
            el.dispatchEvent(e);
        };
        send("pointerdown", 0);
        send("pointermove", 30);
        vi.advanceTimersByTime(50);
        glass.update({ engine: "lite" });
        expect(el.style.getPropertyValue("--lg-stretch-matrix")).toBe("");
        expect(el.style.getPropertyValue("--lg-spring-scale-x")).toBe("");
        expect(el.style.getPropertyValue("--lg-drag-x")).toBe("30.00px");
        send("pointermove", 42);
        send("pointercancel", 42);
        expect(el.hasAttribute("data-lg-dragging")).toBe(false);
        expect(el.dataset.lgOffset).toBe("1");
        expect(el.style.getPropertyValue("--lg-drag-x")).toBe("42.00px");
        expect(el.style.getPropertyValue("--lg-press-glow")).toBe("");
        send("pointerdown", 42);
        send("pointermove", 50);
        send("pointerup", 50);
        expect(el.style.getPropertyValue("--lg-drag-x")).toBe("50.00px");
        glass.setDragOffset?.(0, 0, false);
        expect(el.hasAttribute("data-lg-offset")).toBe(false);
        expect(el.style.getPropertyValue("--lg-drag-x")).toBe("");
        glass.destroy();
    });

    it.each([[100000, 10], [10, 100000], [4096, 2048], [16, 16]])("keeps each requested axis on %s by %s surfaces", (w, h) => {
        for (const axis of ["horizontal", "vertical"] as const) {
            const data = new Uint8Array(createLiteMap(w, h, 18, 1, false, axis), 124);
            const active = axis === "horizontal" ? 3 : 1;
            expect(data.some((v, i) => i % 4 === active && v !== 128)).toBe(true);
            expect(data.every((v, i) => i % 4 !== 4 - active || v === 128)).toBe(true);
            expect(data.length).toBeLessThanOrEqual(8192 * 4);
        }
    });

    it("keeps the lateral bend across straight edges and repeats only constant scanlines", () => {
        const data = new Uint8Array(createLiteMap(312, 80, 12, 10, true, "all"), 124);
        const stride = 156 * 4;
        for (let column = 6; column < 78; column++) {
            const bend = Math.round(63 * (1 - Math.sqrt(1 - 0.9 ** 2)) * (0.936 / 312 * (155 - column * 2)));
            expect(data[column * 4 + 3]).toBe(128 + bend * 2);
            expect(data[(155 - column) * 4 + 3]).toBe(128 - bend * 2);
        }
        const middle = data.slice(6 * stride, 7 * stride);
        expect(middle[3]).toBeGreaterThan(128);
        for (let row = 7; row < 34; row++) {
            expect(data.subarray(row * stride, (row + 1) * stride)).toEqual(middle);
        }
        const vertical = new Uint8Array(createLiteMap(80, 312, 12, 10, true, "all"), 124);
        expect(vertical[6 * 40 * 4 + 1]).toBeGreaterThan(vertical[77 * 40 * 4 + 1]!);
    });

    it("resolves the last optical edits before paint and restores preset values on reset", async () => {
        device(1, 1);
        vi.stubGlobal("ResizeObserver", undefined);
        const initial = Object.freeze({ preset: "clear", pill: true } as const);
        const glass = createLiquidGlass(button(), initial);
        const rays = () => Array.from(document.querySelectorAll("feDisplacementMap"), ray => Number(ray.getAttribute("scale")));
        const first = rays();
        expect(first).toHaveLength(3);
        const create = vi.spyOn(document, "createElementNS");
        for (let i = 0; i < 20; i++) glass.update({ chromaticAberration: false, thickness: i });
        glass.update({ chromaticAberration: 0.5, highlight: 0.7 });
        glass.update({ thickness: 24 });
        glass.refresh();
        expect(glass.element.style.getPropertyValue("--_lg-rim-opacity")).toBe("0.7");
        expect(rays()).toEqual(first);
        await Promise.resolve();
        expect(rays()[1]).toBeCloseTo(26);
        expect(rays()[2]! - rays()[0]!).toBeCloseTo(5);
        glass.update({ chromaticAberration: undefined, thickness: undefined, highlight: undefined });
        await Promise.resolve();
        expect(rays()).toEqual(first);
        expect(glass.element.style.getPropertyValue("--_lg-rim-opacity")).toBe("0.95");
        expect(create).not.toHaveBeenCalled();
        glass.update({ chromaticAberration: 0.6 });
        glass.update({ engine: "css" });
        await Promise.resolve();
        expect(rays()).toHaveLength(0);
        glass.update({ engine: "lite" });
        expect(rays()[2]).toBeCloseTo(55);
        expect((rays()[2]! - rays()[0]!) / rays()[1]!).toBeCloseTo(12 / 52, 6);
        glass.destroy();
    });

    it("updates one filter in place for a whole group, then splits independent edits", async () => {
        device(1, 1);
        vi.stubGlobal("ResizeObserver", undefined);
        const group = Array.from({ length: 8 }, () => glassEffect(button(), { preset: "clear", pill: true }));
        const root = document.querySelector("[data-lg-defs]")!;
        const filter = root.querySelector("filter")!;
        const ray = filter.querySelector("feDisplacementMap")!;
        const initial = ray.getAttribute("scale");
        const create = vi.spyOn(document, "createElementNS");
        for (const glass of group) glass.update({ maxRefractionPx: 7.1932 });
        await Promise.resolve();
        expect(create).not.toHaveBeenCalled();
        expect(ray.getAttribute("scale")).not.toBe(initial);
        for (const node of filter.querySelectorAll("feDisplacementMap")) {
            expect(Number(node.getAttribute("scale"))).toBeLessThanOrEqual(14.3864);
        }
        for (let i = 0; i < group.length; i++) group[i]!.update({ maxRefractionPx: i % 2 ? 6 : 5 });
        await Promise.resolve();
        expect(root.querySelectorAll("filter")).toHaveLength(2);
        for (let i = 0; i < group.length; i++) {
            const id = group[i]!.element.style.getPropertyValue("--_lg-filter").match(/#([\w-]+)/)![1]!;
            const rays = document.getElementById(id)!.querySelectorAll("feDisplacementMap");
            expect(Number(rays[2]!.getAttribute("scale"))).toBeCloseTo(i % 2 ? 12 : 10);
        }
        root.remove();
        expect(getLiquidGlassStats().poolConsistent).toBe(false);
        group[0]!.refresh();
        await Promise.resolve();
        expect(root.isConnected).toBe(true);
        expect(getLiquidGlassStats().poolConsistent).toBe(true);
        for (const glass of group) glass.destroy();
        expect(root.isConnected).toBe(false);
    });

    it("keeps a failed owner's scales, paints queued peers and accepts later edits", () => {
        vi.stubGlobal("ResizeObserver", undefined);
        const jobs: VoidFunction[] = [];
        vi.stubGlobal("queueMicrotask", (job: VoidFunction) => jobs.push(job));
        const log = vi.spyOn(console, "error").mockImplementation(() => {});
        const a = button(), b = button(), c = button();
        const failure = new Error("optics");
        const scale = (el: HTMLElement) => {
            const id = el.style.getPropertyValue("--_lg-filter").match(/#([\w-]+)/)![1]!;
            return Number(document.getElementById(id)!.querySelector("feDisplacementMap")!.getAttribute("scale"));
        };
        try {
            for (const el of [a, b, c]) updateLiteSurface(el, DEFAULT_GLASS_CONFIG);
            const initial = scale(b);
            updateLiteSurface(a, { ...DEFAULT_GLASS_CONFIG, maxRefractionPx: 4 });
            updateLiteSurface(b, () => { throw failure; });
            updateLiteSurface(c, { ...DEFAULT_GLASS_CONFIG, maxRefractionPx: 6 });
            jobs.shift()!();
            expect(log).toHaveBeenCalledWith(expect.any(String), failure);
            expect([scale(a), scale(b), scale(c)]).toEqual([8, initial, 12]);
            updateLiteSurface(b, { ...DEFAULT_GLASS_CONFIG, maxRefractionPx: 6 });
            jobs.shift()!();
            expect(scale(b)).toBe(12);
            expect(liteStats().filters).toBe(2);
        } finally {
            for (const el of [a, b, c]) releaseLiteSurface(el);
        }
    });

    it("preserves a shared map through a queued SVG failure and retries after root replacement", async () => {
        vi.stubGlobal("ResizeObserver", undefined);
        const create = vi.fn(() => "blob:shared");
        const revoke = vi.fn();
        vi.stubGlobal("URL", class extends URL {
            static createObjectURL = create;
            static revokeObjectURL = revoke;
        });
        const log = vi.spyOn(console, "error").mockImplementation(() => {});
        const a = button(), b = button();
        const split = { ...DEFAULT_GLASS_CONFIG, chromaticAberration: 0.25 };
        try {
            updateLiteSurface(a, DEFAULT_GLASS_CONFIG);
            updateLiteSurface(b, DEFAULT_GLASS_CONFIG);
            const root = document.querySelector("[data-lg-defs]")!;
            const original = root.querySelector("filter")!;
            const failure = new Error("SVG write");
            vi.spyOn(SVGElement.prototype, "setAttribute").mockImplementationOnce(() => { throw failure; });
            updateLiteSurface(a, split);
            updateLiteSurface(b, { ...DEFAULT_GLASS_CONFIG, saturation: 1.4 });
            await Promise.resolve();
            expect(log).toHaveBeenCalledWith(expect.any(String), failure);
            expect(b.style.getPropertyValue("--_lg-filter")).toContain("saturate(1.4)");
            expect(revoke).not.toHaveBeenCalled();
            root.replaceWith(root.cloneNode(true));
            updateLiteSurface(a, split, true);
            await Promise.resolve();
            expect(document.getElementById(original.id)).toBe(original);
            expect(document.querySelectorAll("filter")).toHaveLength(2);
            expect(create).toHaveBeenCalledOnce();
            releaseLiteSurface(a);
            expect(revoke).not.toHaveBeenCalled();
        } finally {
            releaseLiteSurface(a);
            releaseLiteSurface(b);
        }
        expect(revoke).toHaveBeenCalledOnce();
        expect(document.querySelector("[data-lg-defs]")).toBeNull();
    });

    it("recovers all shared filters when the definitions are cleared before refresh", async () => {
        vi.stubGlobal("ResizeObserver", undefined);
        const a = button(), b = button();
        try {
            updateLiteSurface(a, DEFAULT_GLASS_CONFIG);
            updateLiteSurface(b, { ...DEFAULT_GLASS_CONFIG, maxRefractionPx: 3 });
            const root = document.querySelector("[data-lg-defs]")!;
            const filters = Array.from(root.children);
            root.replaceChildren();
            updateLiteSurface(a, DEFAULT_GLASS_CONFIG, true);
            await Promise.resolve();
            expect(filters.every(filter => filter.parentNode === root)).toBe(true);
            expect(liteStats()).toMatchObject({ filters: 2, nodes: 2 });
        } finally {
            releaseLiteSurface(a);
            releaseLiteSurface(b);
        }
    });

    it("rebinds an adopted shadow host to the new document's pixel density", async () => {
        vi.stubGlobal("ResizeObserver", undefined);
        vi.stubGlobal("devicePixelRatio", 1);
        const previous = new EventTarget();
        vi.stubGlobal("matchMedia", () => previous);
        const stop = vi.spyOn(previous, "removeEventListener");
        const frame = document.body.appendChild(document.createElement("iframe"));
        const view = frame.contentWindow!;
        const density = new EventTarget();
        const add = vi.spyOn(density, "addEventListener");
        Object.defineProperties(view, {
            devicePixelRatio: { value: 2, configurable: true },
            matchMedia: { value: () => density },
        });
        const host = document.body.appendChild(document.createElement("section"));
        const shadow = host.attachShadow({ mode: "open" });
        const el = shadow.appendChild(button());
        try {
            updateLiteSurface(el, DEFAULT_GLASS_CONFIG);
            const bitmap = shadow.querySelector("filter")!.firstElementChild!.getAttribute("href");
            view.document.body.append(host);
            updateLiteSurface(el, DEFAULT_GLASS_CONFIG, true);
            await Promise.resolve();
            expect(stop).toHaveBeenCalledOnce();
            expect(add).toHaveBeenCalledOnce();
            expect(shadow.querySelector("filter")!.firstElementChild!.getAttribute("href")).not.toEqual(bitmap);
        } finally {
            releaseLiteSurface(el);
        }
    });

    it("moves Lite crop listeners to the destination window on refresh", async () => {
        vi.useFakeTimers();
        vi.stubGlobal("__LG_FORCE_CHROMIUM__", false);
        vi.stubGlobal("ResizeObserver", undefined);
        const frame = document.body.appendChild(document.createElement("iframe"));
        const view = frame.contentWindow!;
        const viewCanvas = view.document.createElement("canvas");
        const context = { drawImage: vi.fn(), clearRect: vi.fn() } as unknown as CanvasRenderingContext2D;
        vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context);
        vi.spyOn(Object.getPrototypeOf(viewCanvas), "getContext").mockReturnValue(context);
        const target = button();
        const read = vi.spyOn(target, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 156, 40));
        const canvas = document.body.appendChild(document.createElement("canvas"));
        const glass = createLiquidGlass(target, { engine: "lite", sceneCanvas: canvas });
        try {
            vi.advanceTimersByTime(48);
            view.document.body.append(canvas, target);
            glass.refresh();
            await Promise.resolve();
            vi.advanceTimersByTime(48);
            read.mockClear();
            window.dispatchEvent(new Event("scroll"));
            vi.advanceTimersByTime(32);
            expect(read).not.toHaveBeenCalled();
            view.dispatchEvent(new Event("scroll"));
            vi.advanceTimersByTime(32);
            expect(read).toHaveBeenCalledOnce();
        } finally {
            glass.destroy();
        }
    });

    it("owns Lite definitions and resolution changes in each surface's document", async () => {
        vi.stubGlobal("ResizeObserver", undefined);
        vi.stubGlobal("devicePixelRatio", 1);
        const frame = document.body.appendChild(document.createElement("iframe"));
        const view = frame.contentWindow!;
        const density = new EventTarget();
        const stop = vi.spyOn(density, "removeEventListener");
        Object.defineProperties(view, {
            devicePixelRatio: { value: 2, configurable: true },
            matchMedia: { value: () => density },
        });
        const a = button(), b = view.document.body.appendChild(button());
        const sizes: number[] = [];
        const revoke = vi.fn();
        vi.stubGlobal("URL", class extends URL {
            static createObjectURL(blob: Blob) {
                sizes.push((blob.size - 124) / 4);
                return "blob:frame-" + sizes.length;
            }
            static revokeObjectURL = revoke;
        });
        try {
            updateLiteSurface(a, DEFAULT_GLASS_CONFIG);
            updateLiteSurface(b, DEFAULT_GLASS_CONFIG);
            expect(sizes).toEqual([156 * 40, 312 * 80]);
            expect(view.document.querySelector("feImage")?.getAttribute("href")).toBe("blob:frame-2");
            Object.defineProperty(view, "devicePixelRatio", { value: 1 });
            density.dispatchEvent(new Event("change"));
            await Promise.resolve();
            expect(view.document.querySelector("feImage")?.getAttribute("href")).toBe("blob:frame-1");
            releaseLiteSurface(b);
            expect(stop).toHaveBeenCalledOnce();
            expect(revoke).toHaveBeenCalledTimes(1);
            expect(document.querySelector("feImage")?.getAttribute("href")).toBe("blob:frame-1");
        } finally {
            releaseLiteSurface(a);
            releaseLiteSurface(b);
        }
        expect(revoke).toHaveBeenCalledTimes(2);
    });

    it("unwinds a failed first SVG build and retries with a fresh map and density listener", () => {
        vi.stubGlobal("ResizeObserver", undefined);
        vi.stubGlobal("devicePixelRatio", 2);
        const density = new EventTarget();
        const stop = vi.spyOn(density, "removeEventListener");
        vi.stubGlobal("matchMedia", () => density);
        const create = vi.fn(() => "blob:build");
        const revoke = vi.fn();
        vi.stubGlobal("URL", class extends URL {
            static createObjectURL = create;
            static revokeObjectURL = revoke;
        });
        const el = button();
        const set = SVGElement.prototype.setAttribute;
        const spy = vi.spyOn(SVGElement.prototype, "setAttribute").mockImplementation(function (this: SVGElement, name, value) {
            if (name === "href") throw new Error("image");
            set.call(this, name, value);
        });
        try {
            expect(() => updateLiteSurface(el, DEFAULT_GLASS_CONFIG)).toThrow("image");
            spy.mockRestore();
            expect(revoke).toHaveBeenCalledWith("blob:build");
            expect(stop).toHaveBeenCalledOnce();
            expect(document.querySelector("[data-lg-defs]")).toBeNull();
            updateLiteSurface(el, DEFAULT_GLASS_CONFIG);
            expect(create).toHaveBeenCalledTimes(2);
            expect(liteStats()).toEqual({ filters: 1, nodes: 1, active: 1, blobs: 1 });
        } finally {
            releaseLiteSurface(el);
        }
        expect(revoke).toHaveBeenCalledTimes(2);
    });

    it("honors explicit selector CSS and zero dispersion on limited devices", async () => {
        device(1, 1);
        vi.stubGlobal("ResizeObserver", undefined);
        const el = button();
        el.dataset.liquidGlass = "";
        el.dataset.lgEngine = "css";
        initLiquidGlass();
        expect(document.querySelector("filter")).toBeNull();
        el.dataset.lgEngine = "auto";
        el.dataset.lgChromaticAberration = "0";
        rebuildAllLiquidGlassFilters();
        expect(document.querySelectorAll("feDisplacementMap")).toHaveLength(1);
        delete el.dataset.lgChromaticAberration;
        rebuildAllLiquidGlassFilters();
        await Promise.resolve();
        expect(document.querySelectorAll("feDisplacementMap")).toHaveLength(3);
        rebuildAllLiquidGlassFilters([{ ...DEFAULT_GLASS_CONFIG, chromaticAberration: false }]);
        await Promise.resolve();
        expect(document.querySelectorAll("feDisplacementMap")).toHaveLength(1);
        el.dataset.lgEngine = "css";
        rebuildAllLiquidGlassFilters();
        expect(document.querySelector("filter")).toBeNull();
        expect(el.style.getPropertyValue("--_lg-filter")).toBe("");
    });

    it("batches scene reads, skips unchanged crops and suspends offscreen layers", () => {
        device(1, 1);
        vi.stubGlobal("__LG_FORCE_CHROMIUM__", false);
        vi.stubGlobal("ResizeObserver", undefined);
        const context = { drawImage: vi.fn(), clearRect: vi.fn() };
        vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as unknown as CanvasRenderingContext2D);
        let intersect: IntersectionObserverCallback;
        const stop = vi.fn();
        vi.stubGlobal("IntersectionObserver", class {
            constructor(callback: IntersectionObserverCallback) { intersect = callback; }
            observe() {}
            unobserve() {}
            disconnect = stop;
        });
        let tick: FrameRequestCallback;
        const frames = vi.spyOn(window, "requestAnimationFrame").mockImplementation(cb => { tick = cb; return 7; });
        const cancel = vi.spyOn(window, "cancelAnimationFrame");
        const canvas = document.body.appendChild(document.createElement("canvas"));
        const rect = vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 1600, 1200));
        const reads: number[] = [];
        const group = Array.from({ length: 3 }, () => {
            const el = button();
            vi.spyOn(el, "getBoundingClientRect").mockImplementation(() => {
                reads.push(context.drawImage.mock.calls.length);
                return new DOMRect(40, 20, 800, 160);
            });
            return createLiquidGlass(el, { sceneCanvas: canvas, preset: "regular", pill: true });
        });
        expect(frames).toHaveBeenCalledOnce();
        tick!(1);
        expect(rect).toHaveBeenCalledOnce();
        expect(reads).toEqual([0, 0, 0]);
        expect(context.drawImage).toHaveBeenCalledTimes(3);
        for (const layer of document.querySelectorAll<HTMLCanvasElement>(".lg-lite-scene")) {
            expect(layer.width * layer.height).toBeLessThanOrEqual(32768);
        }
        window.dispatchEvent(new Event("scroll"));
        tick!(2);
        expect(context.drawImage).toHaveBeenCalledTimes(3);
        const a = group[0]!;
        const visible = (isIntersecting: boolean) => intersect([{ target: a.element, isIntersecting } as unknown as IntersectionObserverEntry], {} as IntersectionObserver);
        visible(false);
        a.refreshMotion?.(true);
        expect(frames).toHaveBeenCalledTimes(2);
        visible(true);
        tick!(3);
        expect(context.drawImage).toHaveBeenCalledTimes(4);
        a.refreshMotion?.(true);
        tick!(4);
        expect(context.drawImage).toHaveBeenCalledTimes(5);
        window.dispatchEvent(new Event("scroll"));
        for (const glass of group) glass.destroy();
        expect(cancel).toHaveBeenCalledWith(7);
        expect(stop).toHaveBeenCalledOnce();
        expect(document.querySelector(".lg-lite-scene")).toBeNull();
        expect(document.querySelector("filter")).toBeNull();
    });

    function setupLiteCrop() {
        const context = { drawImage: vi.fn(), clearRect: vi.fn() };
        vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as unknown as CanvasRenderingContext2D);
        let tick: FrameRequestCallback;
        const frames = vi.spyOn(window, "requestAnimationFrame").mockImplementation(cb => { tick = cb; return 1; });
        const el = button();
        vi.spyOn(el, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 156, 40));
        const canvas = document.createElement("canvas");
        const scene = createLiteScene(el, canvas, null, null)!;
        const layer = el.querySelector("canvas")!;
        return { context, frames, scene, layer, canvas, flush: () => tick(0) };
    }

    it("repaints an unchanged crop after context restoration and releases the layer on destroy", () => {
        const { context, frames, scene, layer, flush } = setupLiteCrop();
        try {
            flush();
            layer.dispatchEvent(new Event("contextlost"));
            scene.invalidate();
            expect(frames).toHaveBeenCalledTimes(1);
            layer.dispatchEvent(new Event("contextrestored"));
            expect(frames).toHaveBeenCalledTimes(2);
            flush();
            expect(context.drawImage).toHaveBeenCalledTimes(2);
        } finally {
            scene.destroy();
        }
        layer.dispatchEvent(new Event("contextrestored"));
        expect(frames).toHaveBeenCalledTimes(2);
        expect(layer.width * layer.height).toBe(0);
    });

    it("clears a stale crop when the source canvas empties and resumes when its pixels return", () => {
        const { context, scene, canvas, flush } = setupLiteCrop();
        try {
            flush();
            canvas.width = 0;
            scene.schedule();
            flush();
            expect(context.clearRect).toHaveBeenCalledWith(0, 0, 156, 40);
            expect(context.drawImage).toHaveBeenCalledOnce();
            canvas.width = 300;
            scene.schedule();
            flush();
            expect(context.drawImage).toHaveBeenCalledTimes(2);
        } finally {
            scene.destroy();
        }
    });

    it("unwinds a partially attached scene when source observation fails", () => {
        const target = button();
        const canvas = document.createElement("canvas");
        vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({} as CanvasRenderingContext2D);
        const observed = new Set<Element>();
        vi.stubGlobal("ResizeObserver", class {
            observe(el: Element) {
                if (el === canvas) throw new Error("source");
                observed.add(el);
            }
            unobserve(el: Element) { observed.delete(el); }
            disconnect() { observed.clear(); }
        });
        const frames = vi.spyOn(window, "requestAnimationFrame");
        expect(() => createLiteScene(target, canvas, null, null)).toThrow("source");
        window.dispatchEvent(new Event("scroll"));
        expect(observed.size).toBe(0);
        expect(frames).not.toHaveBeenCalled();
        expect(target.hasAttribute("data-lg-scene")).toBe(false);
        expect(target.querySelector("canvas")).toBeNull();
    });

    it("finishes a shared frame and retries a failed crop on the next scroll", () => {
        const { context, scene, flush } = setupLiteCrop();
        const second = button();
        vi.spyOn(second, "getBoundingClientRect").mockReturnValue(new DOMRect(10, 0, 150, 40));
        const peer = createLiteScene(second, document.createElement("canvas"), null, null)!;
        const error = new DOMException("not decoded", "InvalidStateError");
        const log = vi.spyOn(console, "error").mockImplementation(() => {});
        try {
            flush();
            context.drawImage.mockClear().mockImplementationOnce(() => { throw error; });
            scene.invalidate();
            peer.invalidate();
            flush();
            expect(log).toHaveBeenCalledWith(expect.any(String), error);
            expect(context.drawImage).toHaveBeenCalledTimes(2);
            window.dispatchEvent(new Event("scroll"));
            flush();
            expect(context.drawImage).toHaveBeenCalledTimes(3);
        } finally {
            scene.destroy();
            peer.destroy();
        }
    });

    it("isolates measurement failures and ignores stale destroy handles after remount", () => {
        const { context, scene, flush, layer, canvas } = setupLiteCrop();
        const host = layer.parentElement!;
        vi.spyOn(host, "getBoundingClientRect").mockImplementationOnce(() => { throw new Error("layout"); });
        const second = button();
        vi.spyOn(second, "getBoundingClientRect").mockReturnValue(new DOMRect(10, 0, 150, 40));
        const peer = createLiteScene(second, canvas, null, null)!;
        const log = vi.spyOn(console, "error").mockImplementation(() => {});
        try {
            flush();
            expect(log).toHaveBeenCalledOnce();
            expect(context.drawImage).toHaveBeenCalledOnce();
            scene.destroy();
            const replacement = createLiteScene(host, canvas, null, null)!;
            try {
                scene.destroy();
                expect(host.hasAttribute("data-lg-scene")).toBe(true);
            } finally {
                replacement.destroy();
            }
        } finally {
            scene.destroy();
            peer.destroy();
        }
    });

    it("samples the latest scene position once per frame without resizing a moving crop", () => {
        device(1, 1);
        vi.stubGlobal("__LG_FORCE_CHROMIUM__", false);
        vi.stubGlobal("ResizeObserver", undefined);
        const context = { drawImage: vi.fn(), clearRect: vi.fn() };
        vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as unknown as CanvasRenderingContext2D);
        let tick: FrameRequestCallback;
        const frames = vi.spyOn(window, "requestAnimationFrame").mockImplementation(cb => { tick = cb; return 1; });
        const sceneCanvas = document.body.appendChild(document.createElement("canvas"));
        sceneCanvas.width = 1200;
        sceneCanvas.height = 600;
        vi.spyOn(sceneCanvas, "getBoundingClientRect").mockReturnValue(new DOMRect(10, 20, 600, 300));
        const el = button();
        let left = 40;
        const measure = vi.spyOn(el, "getBoundingClientRect").mockImplementation(() => new DOMRect(left, 60, 156, 40));
        const glass = createLiquidGlass(el, { sceneCanvas, preset: "clear", pill: true, draggable: "free" });
        tick!(1);
        const layer = el.querySelector("canvas")!;
        const resize = vi.spyOn(layer, "width", "set");
        const resizeHeight = vi.spyOn(layer, "height", "set");
        for (let i = 1; i <= 12; i++) {
            left = 40 + i;
            glass.setDragOffset?.(i, 0, false);
        }
        expect(measure).toHaveBeenCalledOnce();
        expect(frames).toHaveBeenCalledTimes(2);
        tick!(2);
        expect(context.drawImage).toHaveBeenCalledTimes(2);
        expect(context.drawImage).toHaveBeenLastCalledWith(sceneCanvas, 84, 80, 312, 80, 0, 0, 156, 40);
        expect(context.clearRect).toHaveBeenCalledOnce();
        expect(resize).not.toHaveBeenCalled();
        expect(resizeHeight).not.toHaveBeenCalled();
        glass.destroy();
    });

    it("uses a nearby CSS background when there is no direct SVG backdrop", () => {
        device(1, 1);
        vi.stubGlobal("__LG_FORCE_CHROMIUM__", false);
        vi.stubGlobal("ResizeObserver", undefined);
        vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({} as CanvasRenderingContext2D);
        const parent = document.body.appendChild(document.createElement("div"));
        parent.style.backgroundImage = "linear-gradient(red, blue)";
        const el = parent.appendChild(button());
        const glass = glassEffect(el, { preset: "clear", pill: true });
        expect(glass.engine).toBe("lite");
        expect(el.querySelector(".lg-lite-scene")).not.toBeNull();
        expect(document.querySelectorAll("feDisplacementMap")).toHaveLength(3);
        parent.style.backgroundImage = "none";
        glass.refresh();
        expect(glass.engine).toBe("css");
        expect(el.querySelector(".lg-lite-scene")).toBeNull();
        glass.destroy();
        parent.style.backgroundImage = "linear-gradient(red, blue)";
        el.dataset.liquidGlass = "";
        initLiquidGlass();
        expect(el.querySelector(".lg-lite-scene")).not.toBeNull();
        delete el.dataset.liquidGlass;
        rebuildAllLiquidGlassFilters();
        expect(el.querySelector(".lg-lite-scene")).toBeNull();
        expect(document.querySelector("filter")).toBeNull();
    });

    it("retries the scene renderer when a 2D context becomes available", () => {
        device(1, 1);
        vi.stubGlobal("__LG_FORCE_CHROMIUM__", false);
        vi.stubGlobal("ResizeObserver", undefined);
        const getContext = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
        const canvas = document.createElement("canvas");
        const glass = createLiquidGlass(button(), { sceneCanvas: canvas, preset: "clear", pill: true });
        expect(glass.engine).toBe("css");
        expect(document.querySelector("filter")).toBeNull();
        getContext.mockReturnValue({} as CanvasRenderingContext2D);
        glass.refresh();
        expect(glass.engine).toBe("lite");
        expect(document.querySelectorAll("feDisplacementMap")).toHaveLength(3);
        glass.setSceneCanvas(null);
        expect(glass.engine).toBe("css");
        expect(document.querySelector(".lg-lite-scene")).toBeNull();
        glass.destroy();
    });

    it("shares geometry, coalesces edits and disposes the final filter and bitmap", async () => {
        device(1, 1);
        vi.stubGlobal("ResizeObserver", undefined);
        const create = vi.fn(() => "blob:map");
        const revoke = vi.fn();
        vi.stubGlobal("URL", class extends URL {
            static createObjectURL = create;
            static revokeObjectURL = revoke;
        });
        const a = glassEffect(button(), { preset: "regular", theme: "dark", pill: true });
        const b = glassEffect(button(), { preset: "regular", theme: "light", pill: true });
        expect(getLiquidGlassStats()).toMatchObject({ liveFilters: 1, activeBlobUrls: 1, activeElements: 2, qualityTier: "Lite" });
        expect(document.querySelectorAll("feDisplacementMap")).toHaveLength(3);
        const saved = b.element.style.getPropertyValue("--_lg-filter");
        for (let i = 0; i < 20; i++) a.update({ scaleRatio: 1 + i / 20 });
        a.update({ chromaticAberration: false });
        await Promise.resolve();
        expect(getLiquidGlassStats().liveFilters).toBe(2);
        expect(b.element.style.getPropertyValue("--_lg-filter")).toBe(saved);
        expect(document.querySelectorAll("feDisplacementMap")).toHaveLength(4);
        expect(create).toHaveBeenCalledTimes(1);
        b.destroy();
        expect(revoke).not.toHaveBeenCalled();
        a.update({ bezel: 11, chromaticAberration: 0.5 });
        a.destroy();
        await Promise.resolve();
        expect(revoke).toHaveBeenCalledTimes(1);
        expect(document.querySelector("filter")).toBeNull();
    });

    it("resizes with a shared observer without remeasuring while dragging", async () => {
        device(1, 1);
        let notify: ResizeObserverCallback;
        const unobserve = vi.fn();
        vi.stubGlobal("ResizeObserver", class {
            constructor(cb: ResizeObserverCallback) { notify = cb; }
            observe() {}
            unobserve = unobserve;
            disconnect() {}
        });
        const el = button();
        const bounds = vi.spyOn(el, "getBoundingClientRect");
        const glass = createLiquidGlass(el, { pill: true, draggable: "free" });
        const size = (width: number) => notify([{ target: el, borderBoxSize: [{ inlineSize: width, blockSize: 40 }] } as unknown as ResizeObserverEntry], {} as ResizeObserver);
        size(156);
        const map = document.querySelector("feImage");
        expect(map?.getAttribute("width")).toBe("156");
        glass.setDragOffset?.(10, 4);
        size(156);
        expect(document.querySelector("feImage")).toBe(map);
        size(155.5);
        const fractionalMap = document.querySelector("feImage");
        expect(fractionalMap?.getAttribute("width")).toBe("155.5");
        glass.refresh();
        await Promise.resolve();
        expect(document.querySelector("feImage")).toBe(fractionalMap);
        size(0);
        expect(getLiquidGlassStats().liveFilters).toBe(0);
        size(200);
        expect(document.querySelector("feImage")?.getAttribute("width")).toBe("200");
        expect(bounds).not.toHaveBeenCalled();
        glass.destroy();
        expect(unobserve).toHaveBeenCalledWith(el);
    });

    it.each([
        [undefined, undefined], [0, 0], [NaN, NaN], [2, 8], [4, 4], [8, undefined],
    ])("keeps the optical path available on %s cores and %s GB", (cores, memory) => {
        device(cores, memory);
        expect(shouldUseLiteGlass()).toBe(false);
        expect(resolveGlassEngine("webgl", true)).toBe("webgl");
        expect(resolveGlassEngine("lite", true)).toBe("lite");
    });

    it("keeps refraction without WebGL or WASM", () => {
        device();
        vi.stubGlobal("WebAssembly", undefined);
        vi.stubGlobal("WebGLRenderingContext", undefined);
        vi.stubGlobal("WebGL2RenderingContext", undefined);
        const canvas = vi.spyOn(HTMLCanvasElement.prototype, "getContext");
        vi.stubGlobal("ResizeObserver", undefined);
        const el = button();
        const measure = vi.spyOn(el, "getBoundingClientRect");
        const glass = glassEffect(el, { pill: true, sceneElement: document.body });
        expect(el.dataset.lgLite).toBe("");
        expect(canvas).not.toHaveBeenCalled();
        expect(glass.engine).toBe("lite");
        expect(document.querySelectorAll("feDisplacementMap")).toHaveLength(3);
        expect(measure).not.toHaveBeenCalled();
        glass.destroy();
    });

    it("hands selector paint to a controller and restores the original markup", () => {
        device(1, 1);
        const el = button();
        el.dataset.liquidGlass = "";
        el.dataset.lgPreset = "clear";
        initLiquidGlass();
        const glass = createLiquidGlass(el, { preset: "regular", theme: "light", pill: true });
        rebuildAllLiquidGlassFilters();
        expect(el.dataset.lgVariant).toBe("regular");
        expect(el.matches(".lg-surface[data-lg-lite]")).toBe(true);
        glass.destroy();
        expect(el.dataset.lgLite).toBeUndefined();
        expect(el.classList.contains("lg-surface")).toBe(false);
        rebuildAllLiquidGlassFilters();
        expect(el.dataset.lgVariant).toBe("clear");
    });

    it("preserves user paint and applies optical changes while in Lite", async () => {
        device(1, 1);
        vi.stubGlobal("ResizeObserver", undefined);
        const el = button();
        el.style.setProperty("--lg-rim-top-color", "coral");
        el.style.setProperty("--lg-rim-bottom-color", "teal");
        el.style.setProperty("--lg-tint", "pink");
        const glass = glassEffect(el, { engine: "lite", preset: "regular", theme: "light", pill: true });
        expect(glass.engine).toBe("lite");
        const first = el.outerHTML;
        const ray = document.querySelector("feDisplacementMap");
        const initialScale = ray?.getAttribute("scale");
        glass.update({ blur: 7, thickness: 58, chromaticAberration: 0.7 });
        await Promise.resolve();
        expect(el.outerHTML).not.toBe(first);
        expect(document.querySelector("feDisplacementMap")).toBe(ray);
        expect(ray?.getAttribute("scale")).not.toBe(initialScale);
        expect(el.style.getPropertyValue("--_lg-filter")).toContain("blur(1.05px)");
        glass.update({ highlight: 0.4 });
        expect(el.style.getPropertyValue("--_lg-rim-opacity")).toBe("0.4");
        glass.update({ engine: "css" });
        expect(el.hasAttribute("data-lg-lite")).toBe(false);
        expect(el.style.getPropertyValue("--_lg-filter")).toContain("blur(7px)");
        glass.update({ engine: "lite", preset: "clear", theme: "dark" });
        expect(el.dataset.lgVariant).toBe("clear");
        expect(el.style.getPropertyValue("--lg-tint")).toBe("pink");
        glass.destroy();
        expect(el.style.getPropertyValue("--lg-tint")).toBe("pink");
        expect(el.style.getPropertyValue("--lg-rim-top-color")).toBe("coral");
        expect(el.style.getPropertyValue("--lg-rim-bottom-color")).toBe("teal");
        expect(el.style.getPropertyValue("--_lg-filter")).toBe("");
    });

    it("keeps presses, keyboard and bounded free drag synchronous", () => {
        const el = button();
        const frames = vi.spyOn(window, "requestAnimationFrame");
        const onDragChange = vi.fn();
        const glass = createLiquidGlass(el, { preset: "regular", engine: "lite", pill: true, draggable: "free", onDragChange });
        el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
        expect(Number(el.style.getPropertyValue("--lg-press-glow"))).toBeGreaterThan(0);
        el.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter" }));
        glass.setDragOffset?.(70, -12);
        expect(onDragChange).toHaveBeenLastCalledWith(24, -12, false);
        expect(el.style.getPropertyValue("--lg-drag-x")).toBe("24.00px");
        expect(el.style.getPropertyValue("--lg-press-glow")).toBe("");
        expect(frames).not.toHaveBeenCalled();
        glass.destroy();
        expect(el.hasAttribute("data-lg-offset")).toBe(false);
    });

    it("keeps native range and switch state without a scene canvas or spring animation", () => {
        device(2, 2);
        const create = vi.spyOn(document, "createElement");
        const input = document.body.appendChild(document.createElement("input"));
        input.type = "range";
        const slider = createGlassSlider(input, { engine: "webgl", sceneElement: document.body });
        slider.setValue(77);
        expect(input.value).toBe("77");
        expect(input.parentElement?.style.getPropertyValue("--lg-slider-visual-progress")).toBe("0.7700");
        const nav = document.body.appendChild(document.createElement("nav"));
        nav.innerHTML = '<button class="lg-switch-item">One</button><button class="lg-switch-item">Two</button>';
        const toggle = createGlassSwitch(nav, { sceneElement: document.body });
        toggle.setActiveIndex(1);
        expect(toggle.value).toBe("Two");
        expect(nav.classList.contains("is-animating")).toBe(false);
        expect(document.querySelectorAll("[data-lg-lite]")).toHaveLength(3);
        expect(create.mock.calls.some(([tag]) => tag === "canvas")).toBe(false);
        toggle.destroy();
        slider.destroy();
        expect(input.parentElement).toBe(document.body);
        expect(document.querySelector("[data-lg-lite]")).toBeNull();
    });

    it("keeps selector optics reversible without WASM", () => {
        device(2, 1);
        vi.stubGlobal("WebAssembly", undefined);
        const el = button();
        const bounds = vi.spyOn(el, "getBoundingClientRect");
        el.dataset.liquidGlass = "";
        el.dataset.lgPreset = "clear";
        el.dataset.lgTheme = "dark";
        vi.stubGlobal("ResizeObserver", undefined);
        initLiquidGlass();
        expect(el.matches(".lg-surface[data-lg-lite][data-lg-dark]")).toBe(true);
        expect(el.dataset.lgVariant).toBe("clear");
        expect(el.style.getPropertyValue("--_lg-filter")).toContain("url(#lg-lite-");
        el.dataset.lgPreset = "regular";
        rebuildAllLiquidGlassFilters();
        expect(el.dataset.lgVariant).toBe("regular");
        expect(bounds).not.toHaveBeenCalled();
        delete el.dataset.liquidGlass;
        rebuildAllLiquidGlassFilters();
        expect(el.dataset.lgLite).toBeUndefined();
        expect(el.dataset.lgTheme).toBe("dark");
        expect(el.classList.contains("lg-surface")).toBe(false);
    });

    it("parses explicit lite on ordinary and custom elements and static styles", () => {
        const el = button();
        el.dataset.lgEngine = "lite";
        expect(parseElementGlassAttributes(el)?.engine).toBe("lite");
        const glass = glassEffect(el);
        expect(el.dataset.lgLite).toBe("");
        glass.destroy();
        expect(el.dataset.lgEngine).toBe("lite");
        registerLiquidGlassElement("lite-test-glass");
        const custom = document.createElement("lite-test-glass");
        custom.setAttribute("engine", "lite");
        document.body.appendChild(custom);
        expect(custom.dataset.lgLite).toBe("");
        custom.remove();
        for (const theme of ["dark", "light"] as const) {
            const s = buildGlassCssStyle({ theme, preset: "clear", engine: "lite" });
            expect(s.backdropFilter).toBe("none");
            expect(s.WebkitBackdropFilter).toBe("none");
            expect(s.backgroundColor).not.toBe("transparent");
            expect(s.backgroundImage).toContain("--lg-rim-bottom-color");
        }
    });

    it("shares one frame observer and waits for slow frames to stop before restoring optics", async () => {
        vi.useFakeTimers();
        const stop = vi.fn();
        const start = vi.fn();
        let slowFrame: (startTime: number) => void;
        vi.stubGlobal("PerformanceObserver", class {
            static supportedEntryTypes = ["long-animation-frame"];
            constructor(callback: PerformanceObserverCallback) {
                slowFrame = startTime => callback({
                    getEntries: () => [{ startTime, duration: 96 }],
                } as PerformanceObserverEntryList, this as unknown as PerformanceObserver);
            }
            observe = start;
            disconnect = stop;
        });
        device(8, 8);
        vi.stubGlobal("WebAssembly", undefined);
        vi.stubGlobal("WebGLRenderingContext", class {});
        const glass = createLiquidGlass(button(), { engine: "auto", pill: true });
        attachGlobalListeners("webgl");
        attachGlobalListeners("svg");
        expect(start).toHaveBeenCalledTimes(1);
        detachGlobalListeners("svg");
        expect(stop).not.toHaveBeenCalled();
        setMinimumQualityTier(2);
        for (let i = 0; i < 6; i++) slowFrame!(i * 100);
        await Promise.resolve();
        expect(glass.engine).toBe("lite");
        detachGlobalListeners("webgl");
        expect(stop).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(9000);
        slowFrame!(9500);
        await vi.advanceTimersByTimeAsync(9500);
        expect(glass.element.dataset.lgLite).toBe("");
        await vi.advanceTimersByTimeAsync(500);
        expect(glass.element.dataset.lgLite).toBeUndefined();
        expect(stop).toHaveBeenCalledTimes(1);
        glass.destroy();
    });

    it("backs off on sustained overload at T2 and restores the renderer after quiet time", async () => {
        vi.useFakeTimers();
        vi.stubGlobal("ResizeObserver", undefined);
        vi.stubGlobal("__LG_FORCE_CHROMIUM__", true);
        vi.stubGlobal("URL", class extends URL {
            static createObjectURL() { return "blob:lite-toggle"; }
            static revokeObjectURL() {}
        });
        const el = button();
        const glass = createLiquidGlass(el, { preset: "clear", pill: true });
        expect(glass.engine).toBe("wasm-svg");
        setMinimumQualityTier(2);
        for (const time of [0, 610, 750, 950, 1050, 1400]) recordJankFrame(time);
        expect(shouldUseLiteGlass()).toBe(false);
        recordJankFrame(1500);
        await Promise.resolve();
        expect(glass.engine).toBe("lite");
        expect(el.dataset.lgLite).toBe("");
        expect(document.querySelectorAll("feDisplacementMap")).toHaveLength(3);
        glass.update({ thickness: 83, chromaticAberration: 0.61, blur: 4 });
        await vi.advanceTimersByTimeAsync(9000);
        recordJankFrame(11100);
        await vi.advanceTimersByTimeAsync(9000);
        expect(glass.engine).toBe("lite");
        await vi.advanceTimersByTimeAsync(1100);
        expect(glass.engine).toBe("wasm-svg");
        expect(el.hasAttribute("data-lg-lite")).toBe(false);
        expect(elementStateMap.get(el)?.config).toMatchObject({ thickness: 83, chromaticAberration: 0.61, blur: 4 });
        for (let i = 0; i < 6; i++) recordJankFrame(22000 + i * 100);
        await vi.advanceTimersByTimeAsync(11000);
        expect(glass.engine).toBe("lite");
        glass.destroy();
        await vi.advanceTimersByTimeAsync(10000);
        expect(el.hasAttribute("data-lg-engine")).toBe(false);
    });
});
