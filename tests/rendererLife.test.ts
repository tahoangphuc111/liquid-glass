import { describe, expect, it, vi } from "vitest";
import { GlassWebglRenderer, type GlassFrameParams } from "../src/core/webglRenderer.js";

const frame: GlassFrameParams = {
    width: 240, height: 120, radius: 20, bezel: 14, thickness: 40, scaleRatio: 2,
    ior: 1.5, blur: 0, surface: "convex_circle", tintColor: [1, 1, 1],
    tintOpacity: 0.12, highlight: 0.7, pixelRatio: 1,
};

function setup() {
    const canvas = document.createElement("canvas");
    let error = 0;
    const loseContext = vi.fn();
    const gl = {
        NO_ERROR: 0, MAX_TEXTURE_SIZE: 0x0d33, MAX_VIEWPORT_DIMS: 0x0d3a,
        getParameter: (p: number) => p === 0x0d33 ? 4096 : [4096, 4096],
        get drawingBufferWidth() { return Math.min(canvas.width, 200); },
        get drawingBufferHeight() { return canvas.height; },
        viewport: vi.fn(), getExtension: () => ({ loseContext }),
        createShader: () => ({}), shaderSource: vi.fn(), compileShader: vi.fn(), deleteShader: vi.fn(),
        createProgram: () => ({}), attachShader: vi.fn(), bindAttribLocation: vi.fn(),
        linkProgram: vi.fn(), getProgramParameter: () => true, deleteProgram: vi.fn(),
        createBuffer: () => ({}), bindBuffer: vi.fn(), bufferData: vi.fn(), deleteBuffer: vi.fn(),
        getAttribLocation: () => 0, useProgram: vi.fn(), enableVertexAttribArray: vi.fn(),
        vertexAttribPointer: vi.fn(), getUniformLocation: (_: unknown, name: string) => ({ name }),
        uniform1i: vi.fn(), uniform1f: vi.fn(), uniform2f: vi.fn(), uniform4f: vi.fn(),
        createTexture: vi.fn(() => ({})), deleteTexture: vi.fn(), activeTexture: vi.fn(),
        bindTexture: vi.fn(), pixelStorei: vi.fn(), texParameteri: vi.fn(), drawArrays: vi.fn(),
        texImage2D: vi.fn(), texSubImage2D: vi.fn(),
        getError: vi.fn(() => { const result = error; error = 0; return result; }),
    };
    vi.spyOn(canvas, "getContext").mockReturnValue(gl as unknown as WebGLRenderingContext);
    return { canvas, gl, loseContext, reject: () => { error = 0x0505; } };
}

describe("WebGL renderer lifecycle", () => {
    it.each(["texImage2D", "texSubImage2D"] as const)("discards rejected %s storage and retries from scratch", method => {
        const { canvas, gl, reject } = setup();
        const renderer = GlassWebglRenderer.create(canvas)!;
        const source = document.createElement("canvas");
        renderer.setSceneCanvas(source);
        const texture = gl.createTexture.mock.results[1]!.value;
        if (method === "texImage2D") source.width++;
        expect(gl.getError).not.toHaveBeenCalled();
        gl[method].mockImplementationOnce(reject);
        renderer.setSceneCanvas(source, 0, { validateUpload: true });
        expect(renderer.hasSceneTexture).toBe(false);
        expect(gl.deleteTexture.mock.calls[0]?.[0]).toBe(texture);
        gl.texImage2D.mockClear();
        renderer.setSceneCanvas(source);
        expect(gl.texImage2D).toHaveBeenCalledOnce();
        expect(renderer.hasSceneTexture).toBe(true);
        renderer.dispose();
    });

    it("does not attribute a previous GL error to a fresh scene", () => {
        const { canvas, reject } = setup();
        const renderer = GlassWebglRenderer.create(canvas)!;
        reject();
        renderer.setSceneCanvas(document.createElement("canvas"), 0, { validateUpload: true });
        expect(renderer.hasSceneTexture).toBe(true);
        renderer.dispose();
    });

    it.each([false, true])("unbinds only its own active program on retained contexts (external = %s)", external => {
        const { canvas, gl } = setup();
        const renderer = GlassWebglRenderer.create(canvas)!;
        const program = gl.useProgram.mock.calls[0]![0];
        Object.assign(gl, { CURRENT_PROGRAM: 0x8b8d, getParameter: () => external ? {} : program });
        gl.useProgram.mockClear();
        renderer.dispose();
        renderer.dispose();
        expect(gl.useProgram.mock.calls).toEqual(external ? [] : [[null]]);
        expect(gl.deleteProgram).toHaveBeenCalledExactlyOnceWith(program);
    });

    it("uses the allocated drawing buffer when the browser limits a resize", () => {
        const { canvas, gl } = setup();
        const renderer = GlassWebglRenderer.create(canvas)!;
        renderer.render({ ...frame, width: 120 });
        renderer.render(frame);
        renderer.render(frame);
        expect(gl.viewport.mock.calls).toEqual([[0, 0, 120, 120], [0, 0, 200, 120]]);
        expect(gl.uniform2f).toHaveBeenCalledWith({ name: "uPixelSize" }, 1.2, 1);
        renderer.dispose();
    });
});

it("reads automatic WebGL density from the canvas owner after adoption", () => {
    const { canvas } = setup();
    const iframe = document.body.appendChild(document.createElement("iframe"));
    Object.defineProperty(iframe.contentWindow!, "devicePixelRatio", { value: 3 });
    const renderer = GlassWebglRenderer.create(canvas)!;
    try {
        iframe.contentDocument!.body.append(canvas);
        renderer.render({ ...frame, width: 60, height: 45, pixelRatio: undefined, sharpness: 0.25 });
        expect(canvas.width).toBe(210);
    } finally {
        renderer.dispose();
        iframe.remove();
    }
});
