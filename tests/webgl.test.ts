import { afterEach, describe, expect, it, vi } from "vitest";
import { applyQualityTier, qualityTier } from "../src/core/telemetry.js";
import { destroyLiquidGlass } from "../src/index.js";
import {
    captureDomToCanvas,
    createSceneCaptureController,
    resolveCaptureDimensions,
} from "../src/core/sceneCapture.js";
import {
    buildSeparableGaussianKernel,
    evaluateOpticalProfile,
    evaluateSvgRawDisplacement,
    resolveSvgPeakDisplacement,
    resolveWebglBlurSamplingParams,
} from "../src/core/optics.js";
import { getOpticalLutPeak } from "../src/core/refractionBounds.js";
import { DEFAULT_CLEAR_SHARPNESS, resolveEffectiveChromaticAberration } from "../src/core/config.js";
import { GlassWebglRenderer, resolveWebglPixelRatio } from "../src/core/webglRenderer.js";

function createMockWebglContext(options?: {
    maxViewportDims?: [number, number];
    maxTextureSize?: number;
    transferCache?: boolean;
    incompleteFramebuffer?: boolean;
}) {
    const uniforms = new Map<string, number>();
    let nextLocId = 1;
    const viewportCalls: Array<[number, number, number, number]> = [];
    const uniform1fCalls: Array<{ loc: unknown; val: number }> = [];
    const uniform4fCalls: Array<{ loc: unknown; values: [number, number, number, number] }> = [];

    const gl = {
        VERTEX_SHADER: 0x8b31,
        FRAGMENT_SHADER: 0x8b30,
        COMPILE_STATUS: 0x8b81,
        LINK_STATUS: 0x8b82,
        ARRAY_BUFFER: 0x8892,
        STATIC_DRAW: 0x88e4,
        FLOAT: 0x1406,
        COLOR_BUFFER_BIT: 0x4000,
        TRIANGLES: 0x0004,
        TEXTURE0: 0x84c0,
        TEXTURE1: 0x84c1,
        TEXTURE2: 0x84c2,
        TEXTURE3: 0x84c3,
        TEXTURE_2D: 0x0de1,
        RGBA: 0x1908,
        RGBA8: 0x8058,
        UNSIGNED_BYTE: 0x1401,
        UNPACK_FLIP_Y_WEBGL: 0x9240,
        TEXTURE_WRAP_S: 0x2802,
        TEXTURE_WRAP_T: 0x2803,
        TEXTURE_MAG_FILTER: 0x2800,
        TEXTURE_MIN_FILTER: 0x2801,
        CLAMP_TO_EDGE: 0x812f,
        LINEAR: 0x2601,
        NEAREST: 0x2600,
        RGBA16F: 0x881a,
        RGBA32F: 0x8814,
        HALF_FLOAT: 0x140b,
        FRAMEBUFFER: 0x8d40,
        NO_ERROR: 0,
        FRAMEBUFFER_COMPLETE: 0x8cd5,
        COLOR_ATTACHMENT0: 0x8ce0,
        COLOR_ATTACHMENT1: 0x8ce1,
        MAX_VIEWPORT_DIMS: 0x0d3a,
        MAX_TEXTURE_SIZE: 0x0d33,
        createShader: vi.fn(() => ({})),
        shaderSource: vi.fn(),
        compileShader: vi.fn(),
        getShaderParameter: vi.fn(() => true),
        deleteShader: vi.fn(),
        createProgram: vi.fn(() => ({})),
        attachShader: vi.fn(),
        bindAttribLocation: vi.fn(),
        linkProgram: vi.fn(),
        getProgramParameter: vi.fn(() => true),
        deleteProgram: vi.fn(),
        createBuffer: vi.fn(() => ({})),
        bindBuffer: vi.fn(),
        bufferData: vi.fn(),
        deleteBuffer: vi.fn(),
        getAttribLocation: vi.fn(() => 0),
        enableVertexAttribArray: vi.fn(),
        vertexAttribPointer: vi.fn(),
        useProgram: vi.fn(),
        getParameter: vi.fn((pname: number) => {
            if (pname === 0x0d3a) return options?.maxViewportDims ?? [8192, 8192];
            if (pname === 0x0d33) return options?.maxTextureSize ?? 8192;
            return null;
        }),
        getUniformLocation: vi.fn((_program: unknown, name: string) => {
            const loc = { name, id: nextLocId++ };
            uniforms.set(name, loc.id);
            return loc;
        }),
        uniform1i: vi.fn(),
        uniform1f: vi.fn((loc: unknown, val: number) => {
            uniform1fCalls.push({ loc, val });
        }),
        uniform2f: vi.fn(),
        uniform4f: vi.fn((loc: unknown, x: number, y: number, z: number, w: number) => {
            uniform4fCalls.push({ loc, values: [x, y, z, w] });
        }),
        viewport: vi.fn((x: number, y: number, w: number, h: number) => {
            viewportCalls.push([x, y, w, h]);
        }),
        clearColor: vi.fn(),
        clear: vi.fn(),
        drawArrays: vi.fn(),
        createTexture: vi.fn(() => ({})),
        deleteTexture: vi.fn(),
        activeTexture: vi.fn(),
        bindTexture: vi.fn(),
        pixelStorei: vi.fn(),
        texImage2D: vi.fn(),
        texSubImage2D: vi.fn(),
        texParameteri: vi.fn(),
        getExtension: vi.fn(() => options?.transferCache ? {} : null),
        drawBuffers: options?.transferCache ? vi.fn() : undefined,
        createFramebuffer: vi.fn(() => ({})),
        bindFramebuffer: vi.fn(),
        framebufferTexture2D: vi.fn(),
        checkFramebufferStatus: vi.fn(() => options?.incompleteFramebuffer ? 0x8cd6 : 0x8cd5),
        deleteFramebuffer: vi.fn(),
        getError: vi.fn(() => 0),
    } as unknown as WebGLRenderingContext;

    return { gl, viewportCalls, uniform1fCalls, uniform4fCalls };
}

describe("optical transfer caching", () => {
    const frame = {
        width: 240, height: 120, radius: 20, bezel: 14, thickness: 40,
        scaleRatio: 2, ior: 1.5, blur: 0, surface: "convex_squircle" as const,
        tintColor: [1, 1, 1] as [number, number, number], tintOpacity: 0.12,
        highlight: 0.7, pixelRatio: 2,
    };

    function setup(options: Parameters<typeof createMockWebglContext>[0] = {}) {
        const { gl } = createMockWebglContext({ transferCache: true, ...options });
        const canvas = document.createElement("canvas");
        vi.spyOn(canvas, "getContext").mockReturnValue(gl);
        const renderer = GlassWebglRenderer.create(canvas)!;
        return { gl: gl as WebGL2RenderingContext, renderer };
    }

    it("uploads only the texture rectangle while moving glass and refreshes changed uniforms", () => {
        const { gl, renderer } = setup();
        const params = {
            ...frame, variant: "clear" as const, dark: false,
            sceneRect: { relX: 0.1, relY: 0.2, relW: 0.4, relH: 0.2 },
        };
        try {
            renderer.setSceneCanvas(document.createElement("canvas"));
            renderer.render(params);
            vi.clearAllMocks();
            renderer.render({ ...params, sceneRect: { ...params.sceneRect, relX: 0.25 } });
            expect(gl.drawArrays).toHaveBeenCalledOnce();
            expect(gl.uniform4f).toHaveBeenCalledOnce();
            expect(gl.uniform4f).toHaveBeenCalledWith(expect.objectContaining({ name: "rect" }),
                0.25, 1 - 0.2 - 0.2, 0.4, 0.2);
            expect(gl.uniform2f).not.toHaveBeenCalled();
            expect(gl.uniform1i).not.toHaveBeenCalled();
            expect(gl.uniform1f).not.toHaveBeenCalled();
            expect(gl.texImage2D).not.toHaveBeenCalled();
            expect(gl.texSubImage2D).not.toHaveBeenCalled();
            renderer.render({ ...params, width: 280, dark: true, tintOpacity: 0.4, highlight: 0.475 });
            expect(gl.uniform2f).toHaveBeenCalledWith(expect.objectContaining({ name: "size" }), 280, 120);
            expect(gl.uniform4f).toHaveBeenCalledWith(expect.objectContaining({ name: "tint" }), 1, 1, 1, 0.4);
            expect(gl.uniform1i).toHaveBeenCalledWith(expect.objectContaining({ name: "dark" }), 1);
            expect(gl.uniform1f).toHaveBeenCalledWith(expect.objectContaining({ name: "light" }), 0.5);
        } finally {
            renderer.dispose();
        }
    });

    it("restores trilinear filtering across material and direct shader switches without rebuilding clean levels", () => {
        const { gl, renderer } = setup({ transferCache: false });
        Object.assign(gl, { LINEAR_MIPMAP_LINEAR: 0x2703, generateMipmap: vi.fn() });
        const params = { ...frame, sceneRect: { relX: 0, relY: 0, relW: 0.4, relH: 0.2 } };
        const material = { ...params, variant: "clear" as const };
        try {
            renderer.setSceneCanvas(document.createElement("canvas"));
            renderer.render(params);
            renderer.render(material);
            expect(gl.texParameteri).toHaveBeenLastCalledWith(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
            renderer.render(params);
            expect(gl.texParameteri).toHaveBeenLastCalledWith(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
            renderer.render(material);
            renderer.render({ ...material, blur: 4 });
            expect(gl.generateMipmap).toHaveBeenCalledOnce();
        } finally {
            renderer.dispose();
        }
    });

    it("retains travel, dispersion and a fixed light at T2", () => {
        const { gl, renderer } = setup();
        const previous = qualityTier;
        try {
            applyQualityTier(2);
            renderer.setSceneCanvas(document.createElement("canvas"));
            renderer.render({
                ...frame, variant: "clear", highlight: 0.95, blur: 1, ior: 2.15, thickness: 48, scaleRatio: 2.35,
                chromaticAberration: 0.35, bezel: 20,
                sceneRect: { relX: 0.1, relY: 0.2, relW: 0.4, relH: 0.2 },
            });
            for (const [name, value] of [["travel", 52], ["dispersion", 3.5], ["light", 1]]) {
                expect(gl.uniform1f).toHaveBeenCalledWith(expect.objectContaining({ name }), value);
            }
        } finally {
            applyQualityTier(previous);
            renderer.dispose();
        }
    });

    it("limits refraction travel equally in the direct and cached shader paths after resize", () => {
        const { gl, uniform4fCalls } = createMockWebglContext({ transferCache: true });
        const canvas = document.createElement("canvas");
        vi.spyOn(canvas, "getContext").mockReturnValue(gl);
        const renderer = GlassWebglRenderer.create(canvas)!;
        renderer.setSceneCanvas(document.createElement("canvas"));
        const params = {
            ...frame, height: 24, scaleRatio: 24, thickness: 80, blur: 3, chromaticAberration: 0.25,
            adaptiveRefraction: true,
            sceneRect: { relX: 0.2, relY: 0.2, relW: 0.4, relH: 0.4 },
        };
        const uniform = (name: string, component: number) => uniform4fCalls
            .filter(({ loc }) => (loc as { name: string }).name === name)
            .at(-1)!.values[component]!;

        renderer.render(params);
        expect(uniform("uGeom", 3)).toBe(8);
        const reduced = uniform("uOptical", 2);
        expect(reduced).toBeGreaterThan(0);
        expect(reduced).toBeLessThan(2);
        renderer.render(params);
        renderer.render(params);
        expect(gl.framebufferTexture2D).toHaveBeenCalledTimes(4);
        expect(uniform("uOptical", 2)).toBe(reduced);
        renderer.render({ ...params, height: 96 });
        expect(uniform("uGeom", 3)).toBe(14);
        expect(uniform("uOptical", 2)).toBeGreaterThan(reduced);
        renderer.render({ ...params, adaptiveRefraction: false });
        expect(uniform("uGeom", 3)).toBe(11);
        expect(uniform("uOptical", 2)).toBe(24);
        renderer.render({ ...params, adaptiveRefraction: false, maxScaleMultiplier: 0 });
        expect(uniform("uOptical", 2)).toBe(0);
        renderer.dispose();
    });

    it("reuses the transfer geometry while updating color and dispersion", () => {
        const { gl, uniform1fCalls, uniform4fCalls } = createMockWebglContext({ transferCache: true });
        const canvas = document.createElement("canvas");
        vi.spyOn(canvas, "getContext").mockReturnValue(gl);
        const renderer = GlassWebglRenderer.create(canvas)!;
        renderer.setSceneCanvas(document.createElement("canvas"));
        const params = {
            ...frame, ior: 2.15,
            sceneRect: { relX: 0.2, relY: 0.2, relW: 0.4, relH: 0.4 },
        };
        renderer.render(params);
        renderer.render({ ...params, saturation: 0 });
        renderer.render({ ...params, saturation: 2, chromaticAberration: 0.6 });
        renderer.render({ ...params, saturation: 1, chromaticAberration: 1 });
        renderer.render({ ...params, chromaticAberration: 1, maxRefractionPx: 0 });
        const saturation = uniform1fCalls
            .filter(({ loc }) => (loc as { name: string }).name === "uSaturation")
            .map(({ val }) => val);
        const chroma = uniform4fCalls
            .filter(({ loc }) => (loc as { name: string }).name === "uHighlight")
            .map(({ values }) => values[1]);
        expect(saturation).toEqual([-1, 0, 2, 1, -1]);
        expect(chroma).toHaveLength(4);
        expect(chroma[0]).toBe(0);
        expect(chroma[1]).toBeCloseTo(resolveEffectiveChromaticAberration(0.6, undefined, 2.15), 6);
        expect(chroma[2]).toBeCloseTo(resolveEffectiveChromaticAberration(1, undefined, 2.15), 6);
        expect(chroma[2]!).toBeGreaterThan(chroma[1]!);
        expect(chroma[3]).toBe(0);
        expect(gl.framebufferTexture2D).toHaveBeenCalledTimes(2);
        renderer.dispose();
    });

    it("updates the medium in both shaders only when the material changes", () => {
        const { gl, renderer } = setup();
        renderer.setSceneCanvas(document.createElement("canvas"));
        const params = { ...frame, tintColor: [0.12, 0.67, 0.91] as [number, number, number],
            sceneRect: { relX: 0.2, relY: 0.2, relW: 0.4, relH: 0.4 } };
        const uploads = () => vi.mocked(gl.uniform4f).mock.calls
            .filter(([location]) => (location as { name?: string } | null)?.name === "uMedium");
        try {
            for (let index = 0; index < 3; index++) renderer.render(params);
            expect(uploads()).toHaveLength(2);
            expect(uploads()[0]!.slice(1)).toEqual(uploads()[1]!.slice(1));

            renderer.render({ ...params, highlight: 0.2, saturation: 0.7 });
            expect(uploads()).toHaveLength(2);
            renderer.render({ ...params, thickness: 100 });
            expect(uploads()).toHaveLength(3);
            expect(uploads()[2]![1]).toBeLessThan(uploads()[1]![1]);

            renderer.render({ ...params, thickness: 100, tintOpacity: 0 });
            expect(uploads()).toHaveLength(4);
            expect(uploads()[3]!.slice(1)).toEqual([1, 1, 1, 0]);
        } finally {
            renderer.dispose();
        }
    });

    it("allocates only the rim for a large panel and restores the full viewport for sampling", () => {
        const { gl, renderer } = setup();
        const panel = { ...frame, width: 600, height: 500, pixelRatio: 1 };
        try {
            for (let i = 0; i < 3; i++) renderer.render(panel);
            const targets = vi.mocked(gl.texImage2D).mock.calls.filter(call =>
                call[2] === gl.RGBA32F || call[2] === gl.RGBA8 || call[2] === gl.RGBA16F);
            expect(targets.map(call => call.slice(3, 5))).toEqual([[600, 57], [600, 57]]);
            expect(vi.mocked(gl.viewport).mock.calls.slice(-2)).toEqual([[0, 0, 600, 57], [0, 0, 600, 500]]);
            renderer.render({ ...panel, lightTilt: { horizontal: 0.5, vertical: 0.1 } });
            expect(gl.framebufferTexture2D).toHaveBeenCalledTimes(2);
        } finally {
            renderer.dispose();
        }
    });

    it("defers compiling cache shaders until storage fits the shared device budget and allocates RGBA16F geometry", () => {
        vi.stubGlobal("navigator", { deviceMemory: 4 });
        const first = setup();
        const second = setup();
        const params = { ...frame, width: 800, height: 500, bezel: 200, pixelRatio: 1 };
        try {
            for (let index = 0; index < 3; index++) first.renderer.render(params);
            expect(first.gl.createFramebuffer).toHaveBeenCalledOnce();
            const halfFloatTarget = vi.mocked(first.gl.texImage2D).mock.calls.find(
                (call) => call[2] === first.gl.RGBA16F && call[7] === first.gl.HALF_FLOAT,
            );
            expect(halfFloatTarget).toBeDefined();
            for (let index = 0; index < 3; index++) second.renderer.render(params);
            expect(second.gl.createProgram).toHaveBeenCalledOnce();
            expect(second.gl.createFramebuffer).not.toHaveBeenCalled();

            first.renderer.dispose();
            second.renderer.render(params);
            expect(second.gl.createProgram).toHaveBeenCalledTimes(3);
            expect(second.gl.createFramebuffer).toHaveBeenCalledOnce();
        } finally {
            first.renderer.dispose();
            second.renderer.dispose();
            vi.unstubAllGlobals();
        }
    });

    it("activates OpticalTransferCache with EXT_color_buffer_half_float even when EXT_color_buffer_float is absent", () => {
        const { gl } = createMockWebglContext({ transferCache: true });
        const gl2 = gl as unknown as WebGL2RenderingContext;
        vi.mocked(gl.getExtension).mockImplementation((name: string) =>
            name === "EXT_color_buffer_half_float" ? ({} as ReturnType<WebGLRenderingContext["getExtension"]>) : null,
        );
        const canvas = document.createElement("canvas");
        vi.spyOn(canvas, "getContext").mockImplementation((type) =>
            type === "webgl2" ? (gl as unknown as RenderingContext) : null,
        );
        const renderer = GlassWebglRenderer.create(canvas)!;
        try {
            for (let i = 0; i < 3; i++) renderer.render(frame);
            expect(renderer.hasWarmTransferCache).toBe(true);
            const allocatedHalfFloat = (vi.mocked(gl.texImage2D).mock.calls as unknown[][]).some(
                (call) => call[2] === gl2.RGBA16F && call[7] === gl2.HALF_FLOAT,
            );
            expect(allocatedHalfFloat).toBe(true);
        } finally {
            renderer.dispose();
        }
    });

    it.each([0, 4])("reuses a compact panel shader when moving across the scene edge with blur %d", (blur) => {
        const { gl, renderer } = setup();
        renderer.setSceneCanvas(document.createElement("canvas"));
        const params = { ...frame, height: 24, radius: 12, blur,
            sceneRect: { relX: 0.2, relY: 0.2, relW: 0.4, relH: 0.2 } };
        const expectedPrograms = blur > 0 ? 4 : 3;
        const expectedDraws = blur > 0 ? 8 : 5;
        try {
            for (let index = 0; index < 3; index++) renderer.render(params);
            expect(gl.createProgram).toHaveBeenCalledTimes(expectedPrograms);
            renderer.render({ ...params, sceneRect: { ...params.sceneRect, relX: -0.02 } });
            expect(gl.createProgram).toHaveBeenCalledTimes(expectedPrograms);
            expect(gl.drawArrays).toHaveBeenCalledTimes(expectedDraws);
        } finally {
            renderer.dispose();
        }
    });

    it("rebuilds the optical transfer when the direction or feather changes", () => {
        const { gl, renderer } = setup();
        for (let i = 0; i < 3; i++) renderer.render(frame);
        expect(gl.drawArrays).toHaveBeenCalledTimes(4);

        const directional = { ...frame, refractionDirection: "horizontal" as const };
        renderer.render(directional);
        expect(gl.drawArrays).toHaveBeenCalledTimes(6);
        renderer.render({ ...directional, refractionEdgeFade: 0.8 });
        expect(gl.drawArrays).toHaveBeenCalledTimes(8);
        renderer.render({ ...directional, refractionEdgeFade: 0.8, maxRefractionPx: 0 });
        expect(gl.drawArrays).toHaveBeenCalledTimes(9);
        expect(vi.mocked(gl.uniform4f).mock.calls.some(([location, , , value]) =>
            (location as { name?: string } | null)?.name === "uOptical" && value === 0,
        )).toBe(true);
        renderer.dispose();
    });

    it("finds a peak between interpolated optical samples", () => {
        const lut = new Uint8Array([255, 254, 127, 255, 127, 255, 255, 254]);
        expect(getOpticalLutPeak(lut)).toBe(0.25);
    });

    it("rebuilds transfer geometry without reallocating textures for a fractional resize", () => {
        const { gl, renderer } = setup();
        for (let index = 0; index < 3; index++) renderer.render(frame);
        expect(gl.framebufferTexture2D).toHaveBeenCalledTimes(2);
        for (let index = 0; index < 3; index++) renderer.render({ ...frame, width: frame.width + 0.1 });
        expect(gl.drawArrays).toHaveBeenCalledTimes(8);
        expect(gl.framebufferTexture2D).toHaveBeenCalledTimes(2);
        expect(gl.deleteTexture).not.toHaveBeenCalled();
        renderer.dispose();
    });

    it("builds once after geometry stabilizes and reuses optics across scene and lighting updates", () => {
        const { gl, renderer } = setup();
        renderer.render(frame);
        renderer.render(frame);
        expect(gl.createFramebuffer).not.toHaveBeenCalled();
        renderer.render(frame);
        expect(gl.drawArrays).toHaveBeenCalledTimes(4);
        expect(gl.framebufferTexture2D).toHaveBeenCalledTimes(2);
        const allocations = vi.mocked(gl.texImage2D).mock.calls.length;
        renderer.setSceneCanvas(document.createElement("canvas"));
        const uploads = vi.mocked(gl.texImage2D).mock.calls.length;
        for (const update of [
            { thickness: 80 }, { scaleRatio: 3 }, { tintOpacity: 0.5 }, { highlight: 0.9 },
            { blur: 6 }, { chromaticAberration: 0.12 },
            { sceneRect: { relX: 0.2, relY: 0.3, relW: 0.4, relH: 0.5 } },
        ]) renderer.render({ ...frame, ...update });
        expect(gl.drawArrays).toHaveBeenCalledTimes(11);
        expect(gl.texImage2D).toHaveBeenCalledTimes(uploads);
        expect(uploads).toBe(allocations + 1);
        expect(gl.framebufferTexture2D).toHaveBeenCalledTimes(2);
        renderer.dispose();
        expect(gl.deleteFramebuffer).toHaveBeenCalledTimes(1);
        expect(gl.deleteTexture).toHaveBeenCalledTimes(4);
    });

    it.each([
        { width: 241 }, { width: 240.1 }, { height: 121 }, { radius: 28 }, { bezel: 22 },
        { pixelRatio: 3 }, { ior: 1.8 }, { surface: "lip" as const },
    ])("invalidates cached geometry for %j without rebuilding during continuous changes", (update) => {
        const { gl, renderer } = setup();
        for (let i = 0; i < 3; i++) renderer.render(frame);
        const draws = vi.mocked(gl.drawArrays).mock.calls.length;
        renderer.render({ ...frame, ...update });
        expect(gl.drawArrays).toHaveBeenCalledTimes(draws + 1);
        renderer.render({ ...frame, ...update });
        renderer.render({ ...frame, ...update });
        expect(gl.drawArrays).toHaveBeenCalledTimes(draws + 4);
        for (let i = 0; i < 6; i++) renderer.render({ ...frame, radius: 30 + i });
        expect(gl.drawArrays).toHaveBeenCalledTimes(draws + 10);
        renderer.dispose();
    });

    it.each([
        { transferCache: false }, { incompleteFramebuffer: true }, { maxTextureSize: 256 },
    ])("keeps the analytical WebGL shader when transfer targets are unavailable: %j", (options) => {
        const { gl, renderer } = setup(options);
        for (let i = 0; i < 6; i++) renderer.render(frame);
        expect(gl.drawArrays).toHaveBeenCalledTimes(6);
        renderer.dispose();
    });
});

describe("WebGL high-DPI pixel resolution and scene capture scaling", () => {
    const originalDpr = Object.getOwnPropertyDescriptor(window, "devicePixelRatio");

    afterEach(() => {
        destroyLiquidGlass();
        delete (window as unknown as { __LG_FORCE_CHROMIUM__?: boolean }).__LG_FORCE_CHROMIUM__;
        if (originalDpr) {
            Object.defineProperty(window, "devicePixelRatio", originalDpr);
        }
        document.documentElement.classList.remove("dark");
        document.documentElement.removeAttribute("data-theme");
        document.body.innerHTML = "";
        vi.restoreAllMocks();
    });

    it("bounds automatic WebGL resolution across 1x, 2x, and 3x displays", () => {
        Object.defineProperty(window, "devicePixelRatio", { value: 1, configurable: true });
        expect(resolveWebglPixelRatio(undefined, 18)).toBe(2);

        Object.defineProperty(window, "devicePixelRatio", { value: 2, configurable: true });
        expect(resolveWebglPixelRatio(undefined, 18)).toBe(2);

        Object.defineProperty(window, "devicePixelRatio", { value: 3, configurable: true });
        expect(resolveWebglPixelRatio(undefined, 18)).toBe(3);

        expect(resolveWebglPixelRatio(undefined, 0)).toBe(0.125);
        expect(resolveWebglPixelRatio(undefined, 2)).toBe(3);
        expect(resolveWebglPixelRatio(3, 0)).toBe(3);
        expect(resolveWebglPixelRatio(12)).toBe(4);
        expect(resolveWebglPixelRatio(0.5)).toBe(0.5);
    });

    it.each([{ deviceMemory: 4, hardwareConcurrency: 8 }, { hardwareConcurrency: 2 }])(
        "limits automatic rendering and capture resolution on %o", (hints) => {
            vi.stubGlobal("navigator", hints);
            try {
                Object.defineProperty(window, "devicePixelRatio", { value: 3, configurable: true });
                expect(resolveWebglPixelRatio(undefined, 18)).toBe(1.5);
                expect(resolveCaptureDimensions(120, 32, undefined, 18)).toEqual({ texWidth: 180, texHeight: 48 });
                expect(resolveWebglPixelRatio(3, 18)).toBe(3);
                expect(resolveCaptureDimensions(120, 32, 3, 18)).toEqual({ texWidth: 360, texHeight: 96 });
            } finally {
                vi.unstubAllGlobals();
            }
        },
    );

    it.each(["program", "buffer", "texture"])("releases the context when initial %s creation fails", failure => {
        const { gl } = createMockWebglContext();
        const loseContext = vi.fn();
        vi.mocked(gl.getExtension).mockReturnValue({ loseContext });
        if (failure === "program") vi.mocked(gl.getProgramParameter).mockReturnValue(false);
        if (failure === "buffer") Object.assign(gl, { createBuffer: () => null });
        if (failure === "texture") Object.assign(gl, { createTexture: () => null });
        const canvas = document.createElement("canvas");
        vi.spyOn(canvas, "getContext").mockReturnValue(gl);
        expect(GlassWebglRenderer.create(canvas)).toBeNull();
        expect(gl.deleteProgram).toHaveBeenCalledOnce();
        expect(gl.deleteBuffer).toHaveBeenCalledTimes(failure === "texture" ? 1 : 0);
        expect(loseContext).toHaveBeenCalledOnce();
    });

    it("tries WebGL 1 when WebGL 2 throws and permits CSS fallback when both are blocked", () => {
        const canvas = document.createElement("canvas");
        const { gl } = createMockWebglContext();
        const context = vi.spyOn(canvas, "getContext").mockImplementation((type) => {
            if (type === "webgl") return gl;
            throw new Error("context blocked");
        });
        const renderer = GlassWebglRenderer.create(canvas);
        expect(renderer).not.toBeNull();
        renderer!.dispose();
        context.mockImplementation(() => { throw new Error("context blocked"); });
        expect(GlassWebglRenderer.create(canvas)).toBeNull();
    });

    it("sizes the WebGL canvas and viewport sharply for rounded shapes, lightly for unrounded shapes, and respects GPU bounds", () => {
        Object.defineProperty(window, "devicePixelRatio", { value: 2, configurable: true });

        const { gl, viewportCalls, uniform1fCalls, uniform4fCalls } = createMockWebglContext({
            maxViewportDims: [2048, 2048],
            maxTextureSize: 4096,
        });
        const canvas = document.createElement("canvas");
        vi.spyOn(canvas, "getContext").mockReturnValue(gl as unknown as RenderingContext);

        const renderer = GlassWebglRenderer.create(canvas);
        expect(renderer).not.toBeNull();

        renderer!.render({
            width: 300,
            height: 100,
            radius: 20,
            bezel: 14,
            thickness: 48,
            scaleRatio: 2.35,
            ior: 2.15,
            blur: 0.6,
            surface: "convex_squircle",
            tintColor: [1, 1, 1],
            tintOpacity: 0.12,
            highlight: 0.72,
        });

        expect(canvas.width).toBe(600);
        expect(canvas.height).toBe(200);
        expect(viewportCalls.at(-1)).toEqual([0, 0, 600, 200]);
        expect(uniform1fCalls.some((c) => (c.loc as { name?: string })?.name === "uDpr" && c.val === 2)).toBe(
            true,
        );

        renderer!.render({
            width: 2400,
            height: 1200,
            radius: 20,
            bezel: 14,
            thickness: 48,
            scaleRatio: 1.35,
            ior: 2.15,
            blur: 0.6,
            surface: "convex_squircle",
            tintColor: [1, 1, 1],
            tintOpacity: 0.12,
            highlight: 0.72,
            pixelRatio: 4,
        });

        expect(canvas.width).toBeLessThanOrEqual(2048);
        expect(canvas.height).toBeLessThanOrEqual(2048);

        renderer!.render({
            width: 300,
            height: 100,
            radius: 0,
            bezel: 14,
            thickness: 48,
            scaleRatio: 2.35,
            ior: 2.15,
            blur: 0.6,
            surface: "convex_squircle",
            tintColor: [1, 1, 1],
            tintOpacity: 0.12,
            highlight: 0.72,
        });

        expect(canvas.width).toBe(37);
        expect(canvas.height).toBe(12);
        const highlightCalls = uniform4fCalls.filter(
            (c) => (c.loc as { name?: string })?.name === "uHighlight",
        );
        expect(highlightCalls.at(-1)?.values[1]).toBe(0);

        renderer!.render({
            width: 300,
            height: 100,
            radius: 20,
            bezel: 14,
            thickness: 48,
            scaleRatio: 2.35,
            ior: 2.15,
            blur: 0.6,
            surface: "convex_squircle",
            tintColor: [1, 1, 1],
            tintOpacity: 0.12,
            highlight: 0.72,
            chromaticAberration: true,
        });
        expect(
            uniform4fCalls
                .filter((c) => (c.loc as { name?: string })?.name === "uHighlight")
                .at(-1)?.values[1],
        ).toBeCloseTo(resolveEffectiveChromaticAberration(true, undefined, 2.15), 6);

        renderer!.render({
            width: 300,
            height: 100,
            radius: 20,
            bezel: 14,
            thickness: 48,
            scaleRatio: 2.35,
            ior: 2.15,
            blur: 0.6,
            surface: "convex_squircle",
            tintColor: [1, 1, 1],
            tintOpacity: 0.12,
            highlight: 0.72,
            chromaticAberration: 0.14,
        });
        expect(
            uniform4fCalls
                .filter((c) => (c.loc as { name?: string })?.name === "uHighlight")
                .at(-1)?.values[1],
        ).toBeCloseTo(resolveEffectiveChromaticAberration(0.14, undefined, 2.15), 6);

        renderer!.dispose();
    });

    it("uses the conservative scene budget when memory is unknown and downscales square backgrounds", () => {
        Object.defineProperty(window, "devicePixelRatio", { value: 2, configurable: true });

        const medium = resolveCaptureDimensions(1000, 800, undefined, 18);
        expect(medium).toEqual({ texWidth: 1024, texHeight: 819 });

        const unrounded = resolveCaptureDimensions(1000, 800, undefined, 0);
        expect(unrounded).toEqual({ texWidth: 63, texHeight: 50 });

        const largeUnrounded = resolveCaptureDimensions(2400, 1600, undefined, 0);
        expect(Math.max(largeUnrounded.texWidth, largeUnrounded.texHeight)).toBeLessThanOrEqual(256);

        const tall = resolveCaptureDimensions(1280, 1600);
        expect(Math.max(tall.texWidth, tall.texHeight)).toBeLessThanOrEqual(3072);
        expect(tall.texWidth * tall.texHeight).toBeLessThanOrEqual(8_388_608);
    });

    it.each([4, 8])("applies device budgets to explicit resolution requests on %i GB", (deviceMemory) => {
        vi.stubGlobal("navigator", { deviceMemory, hardwareConcurrency: 8 });
        try {
            const { texWidth, texHeight } = resolveCaptureDimensions(2048, 2048, 4, 12);
            const constrained = deviceMemory === 4;
            expect(texWidth).toBe(constrained ? 1024 : 4000);
            expect(texHeight).toBe(texWidth);

            const { gl } = createMockWebglContext();
            const canvas = document.createElement("canvas");
            vi.spyOn(canvas, "getContext").mockReturnValue(gl);
            const renderer = GlassWebglRenderer.create(canvas)!;
            renderer.render({
                width: 8192, height: 8192, radius: 16, bezel: 12, pixelRatio: 4,
                thickness: 48, scaleRatio: 2, ior: 1.5, blur: 0, surface: "convex_circle",
                tintColor: [1, 1, 1], tintOpacity: 0.1, highlight: 0.7,
            });
            expect(canvas.width).toBe(constrained ? 1024 : 2048);
            expect(canvas.height).toBe(canvas.width);
            renderer.dispose();
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it("uses dark backdrop fallback and re-captures when html.dark is toggled", async () => {
        const sceneEl = document.createElement("div");
        sceneEl.style.backgroundColor = "transparent";
        document.body.appendChild(sceneEl);
        vi.spyOn(sceneEl, "getBoundingClientRect").mockReturnValue({
            left: 0,
            top: 0,
            right: 400,
            bottom: 300,
            width: 400,
            height: 300,
            x: 0,
            y: 0,
            toJSON: () => ({}),
        });

        const fillStyles: string[] = [];
        const mockCtx = {
            imageSmoothingEnabled: false,
            imageSmoothingQuality: "low",
            globalAlpha: 1,
            setTransform: vi.fn(),
            fillRect: vi.fn(),
            set fillStyle(val: string) {
                fillStyles.push(val);
            },
            get fillStyle() {
                return fillStyles.at(-1) ?? "";
            },
        } as unknown as CanvasRenderingContext2D;

        const canvas = document.createElement("canvas");
        vi.spyOn(canvas, "getContext").mockReturnValue(mockCtx);

        document.documentElement.classList.add("dark");
        const ok = captureDomToCanvas(sceneEl, canvas, document.createRange());
        expect(ok).toBe(true);
        expect(fillStyles[0]).toBe("#0b0f19");

        const rafQueue: FrameRequestCallback[] = [];
        vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
            rafQueue.push(cb);
            return rafQueue.length;
        });
        vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
        const origCreateElement = document.createElement.bind(document);
        vi.spyOn(document, "createElement").mockImplementation(((tagName: string) => {
            const el = origCreateElement(tagName);
            if (tagName.toLowerCase() === "canvas") {
                vi.spyOn(el as HTMLCanvasElement, "getContext").mockReturnValue(mockCtx);
            }
            return el;
        }) as typeof document.createElement);

        const listener = vi.fn();
        const controller = createSceneCaptureController(sceneEl);
        controller.subscribe(listener);
        const countAfterSubscribe = listener.mock.calls.length;
        expect(rafQueue.length).toBeGreaterThan(0);
        rafQueue.shift()!(16);
        expect(listener).toHaveBeenCalledTimes(countAfterSubscribe + 1);
        expect(fillStyles.at(-1)).toBe("#0b0f19");

        document.documentElement.classList.remove("dark");
        await Promise.resolve();
        expect(rafQueue.length).toBeGreaterThan(0);
        rafQueue.shift()!(32);
        expect(listener).toHaveBeenCalledTimes(countAfterSubscribe + 2);
        expect(fillStyles.at(-1)).toBe("#f3f2f6");

        controller.destroy();
    });

    it("supports WebGL sliders with default wrapper scene, auto fallback, and active drag refreshes", () => {
        const { gl } = createMockWebglContext();
        const mock2dCtx = {
            imageSmoothingEnabled: true,
            imageSmoothingQuality: "high",
            fillStyle: "",
            globalAlpha: 1,
            filter: "none",
            font: "",
            textBaseline: "middle",
            save: vi.fn(),
            restore: vi.fn(),
            beginPath: vi.fn(),
            rect: vi.fn(),
            clip: vi.fn(),
            roundRect: vi.fn(),
            fill: vi.fn(),
            setTransform: vi.fn(),
            fillRect: vi.fn(),
            drawImage: vi.fn(),
            translate: vi.fn(),
            transform: vi.fn(),
            fillText: vi.fn(),
            measureText: vi.fn(() => ({ width: 20 })),
        } as unknown as CanvasRenderingContext2D;

        vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((type: string) => {
            if (type === "webgl2" || type === "webgl") {
                return gl as unknown as RenderingContext;
            }
            if (type === "2d") {
                return mock2dCtx as unknown as RenderingContext;
            }
            return null;
        });

        const rafQueue: FrameRequestCallback[] = [];
        vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
            rafQueue.push(cb);
            return rafQueue.length;
        });
        vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});

        document.body.innerHTML = `<input id="vol-webgl" type="range" min="0" max="100" value="40" />`;
        const input = document.getElementById("vol-webgl") as HTMLInputElement;

        const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
            this: HTMLElement,
        ) {
            if (this.classList.contains("lg-slider-thumb")) {
                const progress = Number(this.parentElement?.style.getPropertyValue("--lg-slider-visual-progress"));
                const left = 20 + (260 - 54) * progress;
                return { left, top: 20, right: left + 54, bottom: 52, width: 54, height: 32 } as DOMRect;
            }
            return { left: 20, top: 20, right: 280, bottom: 54, width: 260, height: 34 } as DOMRect;
        });

        (window as unknown as { __LG_FORCE_CHROMIUM__?: boolean }).__LG_FORCE_CHROMIUM__ = false;
        const slider = input.glassEffect({ engine: "auto" });
        expect(slider.engine).toBe("webgl");

        const wrapper = input.closest(".lg-slider") as HTMLElement;
        const thumb = wrapper.querySelector(".lg-slider-thumb") as HTMLElement;
        Object.defineProperty(thumb, "offsetWidth", { value: 54, configurable: true });
        Object.defineProperty(thumb, "offsetHeight", { value: 32, configurable: true });

        const flushRaf = (startMs = 16, maxFrames = 24) => {
            let timestamp = startMs;
            for (let frame = 0; frame < maxFrames && rafQueue.length > 0; frame++) {
                rafQueue.shift()!(timestamp);
                timestamp += 16;
            }
        };

        flushRaf(16);
        expect(thumb.getAttribute("data-lg-engine")).toBe("webgl");
        expect(thumb.getAttribute("data-lg-webgl-scene")).toBe("1");

        const drawCountBeforeDrag = (gl.drawArrays as ReturnType<typeof vi.fn>).mock.calls.length;
        input.value = "85";
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new Event("pointerdown", { bubbles: true }));
        flushRaf(32);
        expect((gl.drawArrays as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(
            drawCountBeforeDrag,
        );

        rectSpy.mockRestore();
        slider.destroy();
        expect(document.querySelector(".lg-slider")).toBeNull();
    });

    it("releases the downscale canvas when scene texture allocation fails and permits retry", () => {
        const { gl } = createMockWebglContext({ maxTextureSize: 1024 });
        const target = document.createElement("canvas");
        vi.spyOn(target, "getContext").mockReturnValue(gl);
        const renderer = GlassWebglRenderer.create(target)!;
        const source = document.createElement("canvas");
        source.width = source.height = 2048;
        const uploads: HTMLCanvasElement[] = [];
        vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
            uploads.push(this);
            return { clearRect: vi.fn(), drawImage: vi.fn() } as unknown as CanvasRenderingContext2D;
        });
        Object.assign(gl, { createTexture: vi.fn().mockReturnValueOnce(null).mockReturnValue({}) });
        try {
            renderer.setSceneCanvas(source);
            expect(renderer.hasSceneTexture).toBe(false);
            expect(uploads[0]!.width * uploads[0]!.height).toBe(0);
            renderer.setSceneCanvas(source);
            expect(renderer.hasSceneTexture).toBe(true);
            expect(uploads[1]!.width * uploads[1]!.height).toBe(1024 * 1024);
        } finally {
            renderer.dispose();
        }
        expect(uploads[1]!.width * uploads[1]!.height).toBe(0);
    });

    it("clamps oversized scene textures to maxTextureSize and skips lost WebGL contexts", () => {
        const { gl } = createMockWebglContext({ maxTextureSize: 1024 });
        let lost = false;
        (gl as unknown as { isContextLost: () => boolean }).isContextLost = () => lost;

        const webglCanvas = document.createElement("canvas");
        vi.spyOn(webglCanvas, "getContext").mockReturnValue(gl as unknown as RenderingContext);

        const drawImageSpy = vi.fn();
        const origCreateElement = document.createElement.bind(document);
        vi.spyOn(document, "createElement").mockImplementation(((tagName: string) => {
            const el = origCreateElement(tagName);
            if (tagName.toLowerCase() === "canvas") {
                vi.spyOn(el as HTMLCanvasElement, "getContext").mockReturnValue({
                    imageSmoothingEnabled: true,
                    imageSmoothingQuality: "high",
                    clearRect: vi.fn(),
                    drawImage: drawImageSpy,
                } as unknown as CanvasRenderingContext2D);
            }
            return el;
        }) as typeof document.createElement);

        const renderer = GlassWebglRenderer.create(webglCanvas)!;
        expect(renderer).not.toBeNull();

        const oversizedScene = origCreateElement("canvas");
        oversizedScene.width = 2048;
        oversizedScene.height = 1024;
        renderer.setSceneCanvas(oversizedScene);

        expect(drawImageSpy).toHaveBeenCalledTimes(1);
        const uploadedArg = (gl.texImage2D as ReturnType<typeof vi.fn>).mock.calls[0][5] as HTMLCanvasElement;
        expect(uploadedArg.width).toBeLessThanOrEqual(1024);
        expect(uploadedArg.height).toBeLessThanOrEqual(1024);

        const bindCallsBeforeRender = (gl.bindTexture as ReturnType<typeof vi.fn>).mock.calls.length;
        renderer.render({
            width: 240,
            height: 120,
            radius: 20,
            bezel: 14,
            thickness: 40,
            scaleRatio: 2,
            ior: 1.8,
            blur: 0,
            surface: "convex_squircle",
            tintColor: [1, 1, 1],
            tintOpacity: 0.12,
            highlight: 0.7,
            sceneRect: { relX: 0.1, relY: 0.1, relW: 0.3, relH: 0.2 },
        });
        expect((gl.bindTexture as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(
            bindCallsBeforeRender,
        );

        lost = true;
        const drawCallsBeforeLost = (gl.drawArrays as ReturnType<typeof vi.fn>).mock.calls.length;
        renderer.render({
            width: 240,
            height: 120,
            radius: 20,
            bezel: 14,
            thickness: 40,
            scaleRatio: 2,
            ior: 1.8,
            blur: 0,
            surface: "convex_squircle",
            tintColor: [1, 1, 1],
            tintOpacity: 0.12,
            highlight: 0.7,
        });
        expect((gl.drawArrays as ReturnType<typeof vi.fn>).mock.calls.length).toBe(drawCallsBeforeLost);
        renderer.dispose();
    });

    it("uses device-pixel-bounded anti-aliased stroke widths and unit diagonal normals in fragment shader", () => {
        const { gl } = createMockWebglContext({ transferCache: true });
        const canvas = document.createElement("canvas");
        vi.spyOn(canvas, "getContext").mockReturnValue(gl);
        const renderer = GlassWebglRenderer.create(canvas)!;

        const shaderCalls = vi.mocked(gl.shaderSource).mock.calls;
        const fragmentCall = shaderCalls.find(([, src]) => src.includes("darkRimWidth"));
        expect(fragmentCall).toBeDefined();
        const fragSrc = fragmentCall![1];
        expect(fragSrc).toContain("float invDpr = 1.0 / max(uDpr, 0.0001);");
        expect(fragSrc).toContain("float darkRimWidth = max(0.68 / dprScale, 1.42 * invDpr);");
        expect(fragSrc).toContain("float hairlineWidth = max(0.95 / dprScale, 1.68 * invDpr);");
        expect(fragSrc).toContain("float rimT = clamp((rimY - 0.68) / 0.32, 0.0, 1.0);");
        expect(fragSrc).toContain("float rimHighlight = clamp(rawRim / (1.0 + 0.18 * rawRim), 0.0, 1.0);");
        expect(fragSrc).toContain("float frostFactor = smoothstep(0.0, 3.2, uHighlight.w);");
        expect(fragSrc).toContain("srgbToLinear");
        expect(fragSrc).not.toContain("uHighlight.w >= 2.199");
        expect(fragSrc).not.toContain("step(q.yx, q.xy)");

        const sceneCanvas = document.createElement("canvas");
        sceneCanvas.width = 160;
        sceneCanvas.height = 160;
        renderer.setSceneCanvas(sceneCanvas);
        renderer.render({
            width: 240,
            height: 120,
            radius: 20,
            bezel: 14,
            thickness: 40,
            scaleRatio: 2,
            ior: 1.5,
            blur: 8,
            surface: "convex_squircle",
            tintColor: [1, 1, 1],
            tintOpacity: 0.12,
            highlight: 0.7,
            sceneRect: { relX: 0.1, relY: 0.1, relW: 0.5, relH: 0.5 },
        });

        const kawaseDownsample = shaderCalls.find(
            ([, src]) => src.includes("* 0.36") && src.includes("* 0.16"),
        );
        expect(kawaseDownsample).toBeDefined();

        const rimProfile = evaluateOpticalProfile(0.02, "convex_circle", 1.5);
        const midProfile = evaluateOpticalProfile(0.5, "convex_circle", 1.5);
        const coreProfile = evaluateOpticalProfile(0.95, "convex_circle", 1.5);
        expect(rimProfile[1]).toBeGreaterThan(midProfile[1]);
        expect(midProfile[1]).toBeGreaterThan(coreProfile[1]);
        expect(rimProfile[1]).toBeLessThanOrEqual(1);
        expect(coreProfile[1]).toBeGreaterThanOrEqual(0);

        const highIorProfile = evaluateOpticalProfile(0.1, "convex_circle", 1.8);
        const lowIorProfile = evaluateOpticalProfile(0.1, "convex_circle", 1.2);
        expect(highIorProfile[1]).toBeGreaterThan(lowIorProfile[1]);

        renderer.dispose();
    });

    it("uses low-power WebGL context, texSubImage2D reuse, and quarter-res Kawase downsample for heavy blur", () => {
        const { gl, viewportCalls } = createMockWebglContext({ transferCache: true });
        const canvas = document.createElement("canvas");
        const contextSpy = vi.spyOn(canvas, "getContext").mockReturnValue(gl);
        const renderer = GlassWebglRenderer.create(canvas)!;

        expect(contextSpy).toHaveBeenCalledWith(
            "webgl2",
            expect.objectContaining({ powerPreference: "low-power" }),
        );

        const sceneCanvas = document.createElement("canvas");
        sceneCanvas.width = 160;
        sceneCanvas.height = 160;
        renderer.setSceneCanvas(sceneCanvas);
        expect(gl.texImage2D).toHaveBeenCalledTimes(1);
        expect(gl.texSubImage2D).not.toHaveBeenCalled();

        renderer.setSceneCanvas(sceneCanvas);
        expect(gl.texImage2D).toHaveBeenCalledTimes(1);
        expect(gl.texSubImage2D).toHaveBeenCalledTimes(1);

        const resizedScene = document.createElement("canvas");
        resizedScene.width = 200;
        resizedScene.height = 200;
        renderer.setSceneCanvas(resizedScene);
        expect(gl.texImage2D).toHaveBeenCalledTimes(2);

        renderer.render({
            width: 240,
            height: 120,
            radius: 20,
            bezel: 14,
            thickness: 40,
            scaleRatio: 2,
            ior: 1.5,
            blur: 8,
            surface: "convex_squircle",
            tintColor: [1, 1, 1],
            tintOpacity: 0.12,
            highlight: 0.7,
            sceneRect: { relX: 0.1, relY: 0.1, relW: 0.5, relH: 0.5 },
        });
        expect(viewportCalls).toContainEqual([0, 0, 100, 100]);

        renderer.render({
            width: 240,
            height: 120,
            radius: 20,
            bezel: 14,
            thickness: 40,
            scaleRatio: 2,
            ior: 1.5,
            blur: 12,
            surface: "convex_squircle",
            tintColor: [1, 1, 1],
            tintOpacity: 0.12,
            highlight: 0.7,
            sceneRect: { relX: 0.1, relY: 0.1, relW: 0.5, relH: 0.5 },
        });
        expect(viewportCalls).toContainEqual([0, 0, 50, 50]);

        renderer.dispose();
    });

    it("pauses scene capture while document is hidden and resumes when visible", () => {
        const rafQueue: FrameRequestCallback[] = [];
        vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
            rafQueue.push(cb);
            return rafQueue.length;
        });

        let hiddenState = true;
        const hiddenSpy = vi.spyOn(document, "hidden", "get").mockImplementation(() => hiddenState);

        const source = document.createElement("div");
        source.getBoundingClientRect = () =>
            ({ left: 0, top: 0, right: 200, bottom: 100, width: 200, height: 100, x: 0, y: 0, toJSON() {} }) as DOMRect;
        document.body.appendChild(source);

        const controller = createSceneCaptureController(source);
        const listener = vi.fn();
        controller.subscribe(listener);

        expect(rafQueue).toHaveLength(0);
        expect(listener).not.toHaveBeenCalled();

        hiddenState = false;
        document.dispatchEvent(new Event("visibilitychange"));
        expect(rafQueue.length).toBeGreaterThan(0);

        controller.destroy();
        hiddenSpy.mockRestore();
    });

    it("uses unified IOR/Abbe dispersion, consistent travel bounds across blur, and 5-tap spectral blur in WebGL shaders", () => {
        const shaderSources: string[] = [];
        const { gl, uniform4fCalls } = createMockWebglContext({ transferCache: true });
        const origShaderSource = gl.shaderSource.bind(gl);
        gl.shaderSource = vi.fn((shader: WebGLShader, source: string) => {
            shaderSources.push(source);
            return origShaderSource(shader, source);
        });

        const canvas = document.createElement("canvas");
        vi.spyOn(canvas, "getContext").mockReturnValue(gl);
        const renderer = GlassWebglRenderer.create(canvas)!;
        renderer.setSceneCanvas(document.createElement("canvas"));

        const baseFrame = {
            width: 240,
            height: 24,
            radius: 12,
            bezel: 14,
            thickness: 60,
            scaleRatio: 20,
            surface: "convex_squircle" as const,
            tintColor: [1, 1, 1] as [number, number, number],
            tintOpacity: 0.12,
            highlight: 0.7,
            pixelRatio: 2,
            adaptiveRefraction: true,
            sceneRect: { relX: 0.2, relY: 0.2, relW: 0.4, relH: 0.4 },
        };

        for (const material of [
            { ior: 1.333, abbeNumber: 55.7, chromaticAberration: 0.04 },
            { ior: 1.75, abbeNumber: 28, chromaticAberration: true },
            { ior: 2.417, abbeNumber: 55.3, chromaticAberration: true },
        ]) {
            renderer.render({ ...baseFrame, ...material, blur: 0 });
            const highlightClear = uniform4fCalls
                .filter(({ loc }) => (loc as { name: string }).name === "uHighlight")
                .at(-1)!;
            const opticalClear = uniform4fCalls
                .filter(({ loc }) => (loc as { name: string }).name === "uOptical")
                .at(-1)!;
            const expectedChroma = resolveEffectiveChromaticAberration(
                material.chromaticAberration,
                material.abbeNumber,
                material.ior,
            );
            expect(highlightClear.values[1]).toBeCloseTo(expectedChroma, 6);

            renderer.render({ ...baseFrame, ...material, blur: 3 });
            const opticalBlurred = uniform4fCalls
                .filter(({ loc }) => (loc as { name: string }).name === "uOptical")
                .at(-1)!;
            expect(opticalBlurred.values[2]).toBeCloseTo(opticalClear.values[2]!, 6);
        }

        expect(shaderSources.some((src) => src.includes("sampleSpectralBlur5Tap"))).toBe(true);
        expect(shaderSources.some((src) => src.includes("sampleBlurredCauchySpectrum"))).toBe(true);
        expect(shaderSources.some((src) => src.includes("float greenDelta = crispG.g - filteredG.g;"))).toBe(true);
        expect(shaderSources.some((src) => src.includes("smoothstep(0.08, 0.82, meniscusTilt)"))).toBe(true);
        expect(shaderSources.some((src) => src.includes("sampleY") && src.includes("sampleC"))).toBe(true);
        expect(shaderSources.every((src) => !src.includes("float coreGain"))).toBe(true);
        renderer.dispose();
    });

    it("unlocks high-resolution capture, scene textures, and 4x WebGL rendering for sharpness and blur: 0", () => {
        Object.defineProperty(window, "devicePixelRatio", { value: 1, configurable: true });
        expect(resolveCaptureDimensions(1600, 900, undefined, 18)).toEqual({ texWidth: 1024, texHeight: 576 });
        expect(resolveCaptureDimensions(1600, 900, undefined, 18, DEFAULT_CLEAR_SHARPNESS).texWidth).toBeGreaterThan(2500);
        expect(resolveCaptureDimensions(1600, 900, undefined, 18, 1)).toEqual({ texWidth: 4096, texHeight: 2304 });

        const shaderSources: string[] = [];
        const { gl, uniform1fCalls } = createMockWebglContext({ transferCache: true, maxTextureSize: 4096, maxViewportDims: [4096, 4096] });
        const origShaderSource = gl.shaderSource.bind(gl);
        gl.shaderSource = vi.fn((shader: WebGLShader, source: string) => {
            shaderSources.push(source);
            return origShaderSource(shader, source);
        });

        const canvas = document.createElement("canvas");
        vi.spyOn(canvas, "getContext").mockReturnValue(gl);
        const renderer = GlassWebglRenderer.create(canvas)!;
        const hiResScene = document.createElement("canvas");
        hiResScene.width = 2400;
        hiResScene.height = 1200;
        renderer.setSceneCanvas(hiResScene, 1);
        const uploadedScene = (gl.texImage2D as ReturnType<typeof vi.fn>).mock.calls[0]?.[5] as HTMLCanvasElement;
        expect(uploadedScene.width).toBe(2400);
        expect(uploadedScene.height).toBe(1200);

        const baseFrame = {
            width: 300,
            height: 200,
            radius: 20,
            bezel: 14,
            thickness: 40,
            scaleRatio: 2,
            ior: 1.5,
            surface: "convex_squircle" as const,
            tintColor: [1, 1, 1] as [number, number, number],
            tintOpacity: 0.12,
            highlight: 0.7,
            sceneRect: { relX: 0.2, relY: 0.2, relW: 0.4, relH: 0.4 },
        };

        const lastSharpness = () =>
            uniform1fCalls.filter(({ loc }) => (loc as { name: string }).name === "uSharpness").at(-1)?.val;

        renderer.render({ ...baseFrame, blur: 4 });
        expect(lastSharpness()).toBe(0);
        expect(canvas.width).toBe(600);

        renderer.render({ ...baseFrame, blur: 0 });
        expect(lastSharpness()).toBe(DEFAULT_CLEAR_SHARPNESS);
        expect(canvas.width).toBe(990);

        renderer.render({ ...baseFrame, blur: 0, sharpness: 0 });
        expect(lastSharpness()).toBe(0);
        expect(canvas.width).toBe(600);

        renderer.render({ ...baseFrame, blur: 4, sharpness: 1 });
        expect(lastSharpness()).toBe(1);
        expect(canvas.width).toBe(1200);

        expect(shaderSources.some((src) => src.includes("applySceneSharpening"))).toBe(true);
        expect(shaderSources.some((src) => src.includes("sampleSharpInterior"))).toBe(true);
        expect(shaderSources.some((src) => src.includes("evalSpecularLobe"))).toBe(true);
        expect(shaderSources.some((src) => src.includes("specAlpha"))).toBe(true);
        renderer.dispose();
    });

    it("matches SVG cancellation-free surface displacement and peak scaling across all five surface profiles", () => {
        const surfaces = ["convex_squircle", "convex_circle", "linear", "lip", "concave"] as const;
        for (const surface of surfaces) {
            const nearRim = evaluateSvgRawDisplacement(0.02, surface, 14, 48, 1.5);
            const innerTaper = evaluateSvgRawDisplacement(0.995, surface, 14, 48, 1.5);
            const peak = resolveSvgPeakDisplacement(surface, 14, 48, 1.5);
            expect(peak).toBeGreaterThan(0);
            expect(Math.abs(innerTaper)).toBeLessThan(Math.abs(nearRim) * 0.05 + 1e-4);
            if (surface === "concave") {
                expect(nearRim).toBeLessThan(0);
            } else {
                expect(nearRim).toBeGreaterThan(0);
            }
        }

        expect(evaluateSvgRawDisplacement(0.15, "lip", 14, 48, 1.5)).toBeGreaterThan(0);
        expect(evaluateSvgRawDisplacement(0.88, "lip", 14, 48, 1.5)).toBeLessThan(0);

        const thinPeak = resolveSvgPeakDisplacement("convex_squircle", 6, 8, 1.5);
        const thickPeak = resolveSvgPeakDisplacement("convex_squircle", 6, 88, 1.5);
        expect(thickPeak).toBeGreaterThan(thinPeak * 5);
    });

    it("compiles 13-tap Gaussian blur, Rec.709 color, SVG corner rim wrapping, and continuous blur variance", () => {
        const shaderSources: string[] = [];
        const { gl } = createMockWebglContext({ transferCache: true });
        const origShaderSource = gl.shaderSource.bind(gl);
        gl.shaderSource = vi.fn((shader: WebGLShader, source: string) => {
            shaderSources.push(source);
            return origShaderSource(shader, source);
        });

        const canvas = document.createElement("canvas");
        vi.spyOn(canvas, "getContext").mockReturnValue(gl);
        const renderer = GlassWebglRenderer.create(canvas)!;
        const sceneCanvas = document.createElement("canvas");
        sceneCanvas.width = 400;
        sceneCanvas.height = 300;
        renderer.setSceneCanvas(sceneCanvas);

        renderer.render({
            width: 240,
            height: 120,
            radius: 20,
            bezel: 14,
            thickness: 40,
            scaleRatio: 2,
            ior: 1.5,
            blur: 8,
            surface: "convex_squircle",
            tintColor: [1, 1, 1],
            tintOpacity: 0.12,
            highlight: 0.7,
            sceneRect: { relX: 0.1, relY: 0.1, relW: 0.5, relH: 0.4 },
        });

        expect(shaderSources.some((src) => src.includes("sampleGaussian13Tap"))).toBe(true);
        expect(shaderSources.some((src) => src.includes("evalSvgSurfaceDisplacementTerms"))).toBe(true);
        expect(shaderSources.some((src) => src.includes("cssShoulderWeight"))).toBe(true);
        expect(shaderSources.some((src) => src.includes("vec3(0.2126, 0.7152, 0.0722)"))).toBe(true);
        expect(shaderSources.some((src) => src.includes("uPairOffsets") && src.includes("uPairWeights"))).toBe(true);

        const kernelSmall = buildSeparableGaussianKernel(0.75);
        expect(kernelSmall.tapCount).toBe(3);
        expect(kernelSmall.centerWeight + 2 * kernelSmall.weight1).toBeCloseTo(1, 8);
        const kernelLarge = buildSeparableGaussianKernel(2.8);
        expect(kernelLarge.tapCount).toBe(9);
        expect(
            kernelLarge.centerWeight +
                2 * (kernelLarge.weight1 + kernelLarge.weight2 + kernelLarge.weight3 + kernelLarge.weight4),
        ).toBeCloseTo(1, 8);

        const preBlurVar61 = 0.41 + 2.38 ** 2;
        const preBlurVar14 = 1.8 + 10.92 ** 2;
        const samples = [
            resolveWebglBlurSamplingParams(6.0, 0, 200, 100, 0.1, 0.1, 0.5, 0.5, 400, 200),
            resolveWebglBlurSamplingParams(6.1, preBlurVar61, 200, 100, 0.1, 0.1, 0.5, 0.5, 400, 200),
            resolveWebglBlurSamplingParams(14.0, preBlurVar14, 200, 100, 0.1, 0.1, 0.5, 0.5, 400, 200),
        ];
        expect(samples[0]!.shaderSigmaPx).toBeCloseTo(6.0, 5);
        expect(Math.hypot(Math.sqrt(preBlurVar61), samples[1]!.shaderSigmaPx)).toBeCloseTo(6.1, 5);
        expect(Math.hypot(Math.sqrt(preBlurVar14), samples[2]!.shaderSigmaPx)).toBeCloseTo(14.0, 5);

        const nearTopEdge = resolveWebglBlurSamplingParams(8.0, 0, 200, 100, 0.3, 0.05, 0.3, 0.3, 400, 200);
        expect(nearTopEdge.clampNeeded).toBe(true);

        const tallSceneSample = resolveWebglBlurSamplingParams(10.0, 4.0, 200, 100, 0.1, 0.1, 0.2, 0.05, 400, 400);
        expect(tallSceneSample.shaderSigmaPx).toBeCloseTo(Math.sqrt(50), 5);

        const uvPerCssX = 0.5 / 200;
        const uvPerCssY = 0.5 / 100;
        const dotBasisCssPx =
            (samples[0]!.blurOffset1X / uvPerCssX) * (samples[0]!.blurOffset2X / uvPerCssX) +
            (samples[0]!.blurOffset1Y / uvPerCssY) * (samples[0]!.blurOffset2Y / uvPerCssY);
        expect(dotBasisCssPx).toBeCloseTo(0, 8);

        renderer.dispose();
    });

    it("protects Nyquist fidelity via adaptive separable Gaussian pyramid without coarse interior FBO downsampling", () => {
        const { gl, uniform1fCalls, viewportCalls } = createMockWebglContext({ transferCache: true });
        const canvas = document.createElement("canvas");
        vi.spyOn(canvas, "getContext").mockReturnValue(gl);
        const renderer = GlassWebglRenderer.create(canvas)!;

        const sceneCanvas = document.createElement("canvas");
        sceneCanvas.width = 800;
        sceneCanvas.height = 600;
        renderer.setSceneCanvas(sceneCanvas);

        const crispCard = {
            width: 400,
            height: 300,
            radius: 24,
            bezel: 14,
            thickness: 48,
            scaleRatio: 2.35,
            ior: 2.15,
            blur: 1,
            surface: "convex_squircle" as const,
            tintColor: [1, 1, 1] as [number, number, number],
            tintOpacity: 0.12,
            highlight: 0.72,
            pixelRatio: 3,
            sceneRect: { relX: 0.1, relY: 0.1, relW: 0.5, relH: 0.5 },
        };

        const hasUniform = (name: string, predicate: (value: number) => boolean) =>
            uniform1fCalls.some(
                (entry) => (entry.loc as { name?: string } | null)?.name === name && predicate(entry.val),
            );

        renderer.render(crispCard);
        expect(viewportCalls).toContainEqual([0, 0, 800, 600]);
        expect(hasUniform("uUseInteriorTex", (value) => value === 1)).toBe(false);

        renderer.render({ ...crispCard, blur: 4 });
        expect(viewportCalls).toContainEqual([0, 0, 200, 150]);
        expect(hasUniform("uUseInteriorTex", (value) => value === 1)).toBe(false);
        renderer.dispose();
    });

    it("compiles hollow interior variant and reuses optical transfer textures across hollow/thickness changes", () => {
        const shaderSources: string[] = [];
        const { gl, uniform1fCalls } = createMockWebglContext({ transferCache: true });
        const origShaderSource = gl.shaderSource.bind(gl);
        gl.shaderSource = vi.fn((shader: WebGLShader, source: string) => {
            shaderSources.push(source);
            return origShaderSource(shader, source);
        });

        const canvas = document.createElement("canvas");
        vi.spyOn(canvas, "getContext").mockReturnValue(gl);
        const renderer = GlassWebglRenderer.create(canvas)!;

        const sceneCanvas = document.createElement("canvas");
        sceneCanvas.width = 400;
        sceneCanvas.height = 300;
        renderer.setSceneCanvas(sceneCanvas);

        const hollowCard = {
            width: 240,
            height: 140,
            radius: 20,
            bezel: 14,
            thickness: 40,
            scaleRatio: 2,
            ior: 1.5,
            blur: 0,
            sharpness: 0,
            pixelRatio: 2,
            hollow: true,
            hollowBlur: 6,
            surface: "convex_squircle" as const,
            tintColor: [1, 1, 1] as [number, number, number],
            tintOpacity: 0.12,
            highlight: 0.7,
            sceneRect: { relX: 0.2, relY: 0.2, relW: 0.5, relH: 0.5 },
        };

        for (let iteration = 0; iteration < 3; iteration += 1) {
            renderer.render(hollowCard);
        }
        expect(shaderSources.some((src) => src.includes("#define LG_SAMPLE_HOLLOW"))).toBe(true);
        expect(shaderSources.some((src) => src.includes("uHollow > 0.5 ? 0.0 : uSharpness"))).toBe(true);
        expect(shaderSources.some((src) => src.includes("evalStudioShade"))).toBe(true);
        expect(
            uniform1fCalls.some(
                (entry) => (entry.loc as { name?: string } | null)?.name === "uHollow" && entry.val === 1,
            ),
        ).toBe(true);
        expect(
            uniform1fCalls.some(
                (entry) => (entry.loc as { name?: string } | null)?.name === "uUseInteriorTex" && entry.val === 2,
            ),
        ).toBe(true);
        const gl2 = gl as unknown as WebGL2RenderingContext;
        const floatTargetAllocationsBefore = vi.mocked(gl.texImage2D).mock.calls.filter(
            (call) => call[2] === gl2.RGBA32F || call[2] === gl2.RGBA16F,
        ).length;

        renderer.render({ ...hollowCard, thickness: 84, blur: 2, hollowBlur: 6 });
        const floatTargetAllocationsAfter = vi.mocked(gl.texImage2D).mock.calls.filter(
            (call) => call[2] === gl2.RGBA32F || call[2] === gl2.RGBA16F,
        ).length;
        expect(floatTargetAllocationsAfter).toBe(floatTargetAllocationsBefore);
        const uniform2fCalls = vi.mocked(gl.uniform2f).mock.calls;
        const lastBezelBlur = uniform2fCalls
            .filter(([loc]) => (loc as { name?: string } | null)?.name === "uBezelBlurUv")
            .at(-1);
        expect(lastBezelBlur).toBeDefined();
        expect(lastBezelBlur![1]).toBe(0);
        expect(lastBezelBlur![2]).toBe(0);
        const lastHollowOffset = uniform2fCalls
            .filter(([loc]) => (loc as { name?: string } | null)?.name === "uBlurOffset1")
            .at(-1);
        expect(lastHollowOffset).toBeDefined();
        expect(Math.hypot(lastHollowOffset![1]!, lastHollowOffset![2]!)).toBeGreaterThan(0);
        renderer.dispose();
    });

    it("compiles branchless 2-row Duffy LUT optics, Degree-7 13-tap & variance-exact 5-tap Gaussian cubature, and permutation-invariant multi-body coalescence", () => {
        const shaderSources: string[] = [];
        const { gl } = createMockWebglContext({ transferCache: true });
        const origShaderSource = gl.shaderSource.bind(gl);
        gl.shaderSource = vi.fn((shader: WebGLShader, source: string) => {
            shaderSources.push(source);
            return origShaderSource(shader, source);
        });

        const canvas = document.createElement("canvas");
        vi.spyOn(canvas, "getContext").mockReturnValue(gl);
        const renderer = GlassWebglRenderer.create(canvas)!;
        const sceneCanvas = document.createElement("canvas");
        sceneCanvas.width = 400;
        sceneCanvas.height = 300;
        renderer.setSceneCanvas(sceneCanvas);

        renderer.render({
            width: 240,
            height: 120,
            radius: 20,
            bezel: 14,
            thickness: 40,
            scaleRatio: 2,
            ior: 1.5,
            blur: 8,
            surface: "convex_squircle",
            tintColor: [1, 1, 1],
            tintOpacity: 0.12,
            highlight: 0.7,
            sceneRect: { relX: 0.1, relY: 0.1, relW: 0.5, relH: 0.4 },
        });

        const joinedShaders = shaderSources.join("\n");
        expect(joinedShaders).toContain("sampleOpticalLut16Row");
        expect(joinedShaders).toContain("WEBGL_LUT_UNIT_TAN_SCALE");
        expect(joinedShaders).toContain("0.14814815");
        expect(joinedShaders).toContain("0.17777778");
        expect(joinedShaders).toContain("0.02777778");
        expect(joinedShaders).toContain("0.00740741");
        expect(joinedShaders).toContain("0.33333333");
        expect(joinedShaders).toContain("0.16666667");
        expect(joinedShaders).toContain("lsePeerWeightSum");
        expect(joinedShaders).toContain("multiBodyBlend");

        const lutUpload = (vi.mocked(gl.texImage2D).mock.calls as unknown[][]).find(
            (call) => call.length === 9 && call[3] === 1024 && call[4] === 2,
        );
        expect(lutUpload).toBeDefined();
        renderer.dispose();
    });

    it("re-attaches optical transfer textures and calls drawBuffers after storage release", () => {
        Object.defineProperty(window, "devicePixelRatio", { value: 1, configurable: true });
        const { gl } = createMockWebglContext({ transferCache: true, maxTextureSize: 512 });
        const gl2 = gl as unknown as WebGL2RenderingContext;
        const canvas = document.createElement("canvas");
        vi.spyOn(canvas, "getContext").mockImplementation((contextType) =>
            contextType === "webgl2" ? gl : null,
        );
        const renderer = GlassWebglRenderer.create(canvas)!;
        const sceneCanvas = document.createElement("canvas");
        sceneCanvas.width = 256;
        sceneCanvas.height = 128;
        renderer.setSceneCanvas(sceneCanvas);

        const baseFrame = {
            radius: 20,
            bezel: 14,
            thickness: 40,
            scaleRatio: 2,
            ior: 1.5,
            blur: 2,
            surface: "convex_squircle" as const,
            tintColor: [1, 1, 1] as [number, number, number],
            tintOpacity: 0.12,
            highlight: 0.7,
            pixelRatio: 1,
            sceneRect: { relX: 0.1, relY: 0.1, relW: 0.5, relH: 0.5 },
        };

        renderer.render({ ...baseFrame, width: 200, height: 100 });
        renderer.render({ ...baseFrame, width: 200, height: 100 });
        renderer.render({ ...baseFrame, width: 200, height: 100 });
        renderer.render({ ...baseFrame, width: 600, height: 100 });
        renderer.render({ ...baseFrame, width: 600, height: 100 });
        renderer.render({ ...baseFrame, width: 600, height: 100 });

        vi.mocked(gl.framebufferTexture2D).mockClear();
        vi.mocked(gl2.drawBuffers).mockClear();

        renderer.render({ ...baseFrame, width: 200, height: 100 });
        renderer.render({ ...baseFrame, width: 200, height: 100 });
        renderer.render({ ...baseFrame, width: 200, height: 100 });

        const nonNullAttachments = vi.mocked(gl.framebufferTexture2D).mock.calls.filter(
            (call) =>
                (call[1] === gl.COLOR_ATTACHMENT0 || call[1] === gl2.COLOR_ATTACHMENT1) &&
                call[3] !== null,
        );
        expect(nonNullAttachments.some((call) => call[1] === gl.COLOR_ATTACHMENT0)).toBe(true);
        expect(nonNullAttachments.some((call) => call[1] === gl2.COLOR_ATTACHMENT1)).toBe(true);
        expect(gl2.drawBuffers).toHaveBeenCalledWith([gl.COLOR_ATTACHMENT0, gl2.COLOR_ATTACHMENT1]);
        renderer.dispose();
    });

    it("uses non-collapsing step-based quadrant signs in GLSL and preserves high-res sharp blur targets", () => {
        const shaderSources: string[] = [];
        const { gl } = createMockWebglContext({ maxTextureSize: 4096, maxViewportDims: [4096, 4096] });
        const origShaderSource = gl.shaderSource.bind(gl);
        gl.shaderSource = vi.fn((shader: WebGLShader, source: string) => {
            shaderSources.push(source);
            return origShaderSource(shader, source);
        });
        const canvas = document.createElement("canvas");
        vi.spyOn(canvas, "getContext").mockReturnValue(gl);
        const renderer = GlassWebglRenderer.create(canvas)!;

        const joinedShaders = shaderSources.join("\n");
        expect(joinedShaders).toContain("vec2 quadrantSign = step(0.0, pt) * 2.0 - 1.0;");
        expect(joinedShaders).toContain("vec2 peerSign = step(0.0, peerPt) * 2.0 - 1.0;");
        expect(joinedShaders).not.toContain("vec2 quadrantSign = sign(pt);");
        expect(joinedShaders).not.toContain("vec2 peerSign = sign(peerPt);");

        const hiResScene = document.createElement("canvas");
        hiResScene.width = 2400;
        hiResScene.height = 1200;
        renderer.setSceneCanvas(hiResScene, 1);

        vi.mocked(gl.texImage2D).mockClear();
        renderer.render({
            width: 240,
            height: 120,
            radius: 20,
            bezel: 14,
            thickness: 40,
            scaleRatio: 2,
            ior: 1.5,
            blur: 1,
            sharpness: 1,
            surface: "convex_squircle",
            tintColor: [1, 1, 1],
            tintOpacity: 0.12,
            highlight: 0.7,
            pixelRatio: 1,
            sceneRect: { relX: 0, relY: 0, relW: 0.1, relH: 0.1 },
        });

        const blurTargetAlloc = (vi.mocked(gl.texImage2D).mock.calls as unknown[][]).find(
            (call) => call.length === 9 && call[8] === null && Number(call[3]) >= 2000,
        );
        expect(blurTargetAlloc).toBeDefined();
        expect(blurTargetAlloc![3]).toBe(2400);
        expect(blurTargetAlloc![4]).toBe(1200);
        renderer.dispose();
    });
});
