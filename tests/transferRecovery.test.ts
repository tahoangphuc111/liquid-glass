import { afterEach, describe, expect, it, vi } from "vitest";
import {
    canAllocateOpticalTransfer, OpticalTransferCache, resolveTransferLayout, type SharedGlProgramState,
} from "../src/core/opticalTransfer.js";
import type { GlassFrameParams } from "../src/core/webglRenderer.js";

const frame: GlassFrameParams = {
    width: 800, height: 500, radius: 20, bezel: 200, thickness: 40, scaleRatio: 1,
    ior: 1.5, blur: 0, surface: "linear", tintColor: [1, 1, 1], tintOpacity: 0, highlight: 1,
    sceneRect: { relX: 0, relY: 0, relW: 1, relH: 1 },
};

function setup(parallel = false) {
    const fallback = {};
    const shared: SharedGlProgramState = { activeProgram: fallback };
    const state = { current: shared.activeProgram, unit: 0, framebuffer: null as WebGLFramebuffer | null };
    const programs: Array<{ complete: boolean; linked: boolean }> = [];
    const gl = {
        RGBA16F: 0x881a, HALF_FLOAT: 0x140b, TEXTURE0: 0, TEXTURE1: 1, TEXTURE2: 2, TEXTURE3: 3,
        LINK_STATUS: 0x8b82, FRAMEBUFFER_COMPLETE: 0x8cd5,
        getExtension: (name: string) => name === "KHR_parallel_shader_compile"
            ? (parallel ? { COMPLETION_STATUS_KHR: 0x91b1 } : null) : {},
        getParameter: () => 4096,
        createProgram: () => {
            const program = { complete: !parallel, linked: true };
            programs.push(program);
            return program;
        },
        getProgramParameter: vi.fn((program: typeof programs[number], key: number) =>
            key === 0x91b1 ? program.complete : program.linked),
        useProgram: (program: WebGLProgram | null) => { state.current = program; },
        deleteProgram: vi.fn(),
        createShader: () => ({}), deleteShader: vi.fn(), getShaderParameter: () => true,
        shaderSource: vi.fn(), compileShader: vi.fn(), attachShader: vi.fn(), linkProgram: vi.fn(),
        getUniformLocation: (_program: WebGLProgram, name: string) => name === "uOpticalLut" ? name : null,
        uniform1i: vi.fn((name: string, unit: number) => [state.current, name, unit]), uniform4f: vi.fn(),
        createFramebuffer: vi.fn((): WebGLFramebuffer | null => ({})), deleteFramebuffer: vi.fn(),
        bindFramebuffer: (_target: number, fbo: WebGLFramebuffer | null) => { state.framebuffer = fbo; },
        framebufferTexture2D: vi.fn(), drawBuffers: vi.fn(), checkFramebufferStatus: vi.fn(() => 0x8cd5),
        activeTexture: (unit: number) => { state.unit = unit; },
        createTexture: vi.fn(() => ({})), deleteTexture: vi.fn(), bindTexture: vi.fn(),
        texParameteri: vi.fn(), texImage2D: vi.fn(), viewport: vi.fn(), drawArrays: vi.fn(),
    };
    const texture = {};
    const create = () => OpticalTransferCache.create(gl as unknown as WebGL2RenderingContext, "", "", shared);
    const render = (cache: OpticalTransferCache, useScene = false, width = 800) =>
        cache.render(frame, 200, 1, 0, 0, resolveTransferLayout(frame, width, 500, 200),
            1, texture, 256, useScene, 0, 0, 1, 0, null);
    return { gl, programs, state, shared, fallback, create, render };
}

afterEach(() => vi.unstubAllGlobals());

describe("optical transfer fallback", () => {
    it("leaves the shared budget available until both programs link and recovers with another variant", () => {
        vi.stubGlobal("navigator", { deviceMemory: 4 });
        const { gl, programs, create, render, state, fallback } = setup(true);
        const cache = create()!;
        try {
            expect(render(cache)).toBe(false);
            expect(gl.texImage2D).not.toHaveBeenCalled();
            programs[0]!.complete = true;
            expect(render(cache)).toBe(false);
            expect(gl.texImage2D).not.toHaveBeenCalled();
            Object.assign(programs[1]!, { complete: true, linked: false });
            expect(render(cache)).toBe(false);
            expect(render(cache)).toBe(false);
            expect(programs).toHaveLength(2);
            expect(state.current).toBe(fallback);
            expect(cache.allocatedBytes).toBe(0);
            expect(canAllocateOpticalTransfer(800, 500, 4096)).toBe(true);

            expect(render(cache, true)).toBe(false);
            programs[2]!.complete = true;
            expect(render(cache, true)).toBe(true);
            expect(gl.texImage2D).toHaveBeenCalledTimes(2);
            expect(gl.drawArrays).toHaveBeenCalledTimes(2);
            expect(gl.uniform1i).toHaveReturnedWith([programs[0], "uOpticalLut", 1]);
            expect(canAllocateOpticalTransfer(800, 500, 4096)).toBe(false);
        } finally {
            cache.dispose();
        }
        expect(canAllocateOpticalTransfer(800, 500, 4096)).toBe(true);
    });

    it("releases a pending sample and its linked build exactly once", () => {
        const { gl, programs, create, render, state, fallback } = setup(true);
        const cache = create()!;
        programs[0]!.complete = true;
        try {
            expect(render(cache)).toBe(false);
            expect(render(cache)).toBe(false);
            expect(programs).toHaveLength(2);
            expect(gl.deleteShader).toHaveBeenCalledTimes(2);
        } finally {
            cache.dispose();
            cache.dispose();
        }
        expect(state.current).toBe(fallback);
        expect(gl.deleteProgram).toHaveBeenCalledTimes(2);
        expect(gl.deleteShader).toHaveBeenCalledTimes(4);
        expect(gl.deleteFramebuffer).toHaveBeenCalledOnce();
        expect(gl.createTexture).not.toHaveBeenCalled();
    });

    it("preserves the fallback binding when synchronous framebuffer creation fails", () => {
        const { gl, create, shared, state, fallback } = setup();
        gl.createFramebuffer.mockReturnValue(null);
        expect(create()).toBeNull();
        expect(gl.deleteProgram).toHaveBeenCalledOnce();
        expect(state.current).toBe(fallback);
        expect(shared.activeProgram).toBe(fallback);
    });

    it.each([true, false])("unbinds only its own current program on disposal (owned = %s)", (owned) => {
        const { gl, create, render, state, shared, fallback } = setup();
        const cache = create()!;
        try {
            expect(render(cache)).toBe(true);
            if (!owned) {
                gl.useProgram(fallback);
                shared.activeProgram = fallback;
            }
        } finally {
            cache.dispose();
            cache.dispose();
        }
        expect(state.current).toBe(owned ? null : fallback);
        expect(shared.activeProgram).toBe(state.current);
        expect(gl.deleteProgram).toHaveBeenCalledTimes(2);
    });

    it("falls back without drawing if resized attachments become incomplete", () => {
        const { gl, create, render, state } = setup();
        const cache = create()!;
        try {
            expect(render(cache)).toBe(true);
            expect(render(cache)).toBe(true);
            expect(gl.checkFramebufferStatus).toHaveBeenCalledOnce();
            gl.checkFramebufferStatus.mockReturnValue(0x8cd6);
            expect(render(cache, false, 810)).toBe(false);
            expect(gl.drawArrays).toHaveBeenCalledTimes(3);
            expect(cache.isGeometryCached).toBe(false);
            expect(cache.allocatedBytes).toBe(0);
            expect(state.framebuffer).toBeNull();
            expect(state.unit).toBe(0);
        } finally {
            cache.dispose();
        }
    });
});
