import { useSmallMemoryBudget } from "./renderBudget.js";
import { resolveCornerStyle, resolveSurfaceId } from "./config.js";
import type { GlassMediumCoefficients, WebglBlurSamplingParams } from "./optics.js";
import type { GlassFrameParams } from "./webglRenderer.js";

function getMaxTransferCacheBytes(): number {
    return (useSmallMemoryBudget() ? 8 : 32) * 1024 * 1024;
}
const MAX_CACHE_PIXELS = 1_048_576;
const HALF_FLOAT_BYTES_PER_PIXEL = 12;
const FULL_FLOAT_BYTES_PER_PIXEL = 20;

const HALF_PRIMARY_X = -0.199003;
const HALF_PRIMARY_Y = 0.479950;
const HALF_PRIMARY_Z = 0.854427;
const HALF_SECONDARY_X = 0.214176;
const HALF_SECONDARY_Y = -0.464049;
const HALF_SECONDARY_Z = 0.859528;

export interface SharedGlProgramState {
    activeProgram: WebGLProgram | null;
}

interface KhrParallelShaderCompile {
    readonly COMPLETION_STATUS_KHR: number;
}

let totalAllocatedBytes = 0;

export function canAllocateOpticalTransfer(
    width: number,
    height: number,
    maxTextureSize: number,
    replacingBytes = 0,
    bytesPerPixel = HALF_FLOAT_BYTES_PER_PIXEL,
): boolean {
    const pixelCount = width * height;
    return Number.isInteger(width) && Number.isInteger(height) &&
        Number.isSafeInteger(bytesPerPixel) && bytesPerPixel > 0 &&
        Number.isSafeInteger(replacingBytes) && replacingBytes >= 0 && replacingBytes <= totalAllocatedBytes &&
        width > 0 && height > 0 && width <= maxTextureSize && height <= maxTextureSize &&
        pixelCount <= MAX_CACHE_PIXELS &&
        totalAllocatedBytes - replacingBytes + pixelCount * bytesPerPixel <= getMaxTransferCacheBytes();
}

export interface TransferLayout {
    targetWidth: number;
    targetHeight: number;
    storageHeight: number;
    sideWidth: number;
    capHeight: number;
    interiorMargin: number;
    useInteriorBranch: boolean;
}

export function resolveTransferLayout(
    frame: GlassFrameParams, targetWidth: number, targetHeight: number, interiorMargin: number,
): TransferLayout {
    const innerW = Math.max(0, frame.width - 2 * interiorMargin);
    const innerH = Math.max(0, frame.height - 2 * interiorMargin);
    const useInteriorBranch = innerW * innerH >= 0.45 * frame.width * frame.height;
    const radius = Math.max(0, Math.min(frame.radius, frame.width / 2, frame.height / 2));
    const inset = interiorMargin + Math.max(0, radius - interiorMargin) * (1 - Math.SQRT1_2);
    const sideWidth = Math.ceil(inset * targetWidth / frame.width);
    const capHeight = Math.ceil(inset * targetHeight / frame.height);
    const middleTexels = (targetHeight - 2 * capHeight) * 2 * sideWidth;
    const storageHeight = 2 * capHeight + Math.ceil(middleTexels / targetWidth);
    const packed = useInteriorBranch && sideWidth * 2 < targetWidth && capHeight * 2 < targetHeight &&
        storageHeight <= 0.75 * targetHeight;
    return {
        targetWidth, targetHeight, interiorMargin, useInteriorBranch,
        storageHeight: packed ? storageHeight : targetHeight,
        sideWidth: packed ? sideWidth : 0,
        capHeight: packed ? capHeight : 0,
    };
}

type SampleVariantKey =
    | "NO_SCENE"
    | "NO_SCENE_FULL"
    | "CLEAR"
    | "CLEAR_FULL"
    | "CLEAR_HOLLOW"
    | "CLEAR_HOLLOW_FULL"
    | "CLEAR_CHROMA"
    | "CLEAR_CHROMA_FULL"
    | "CLEAR_CHROMA_HOLLOW"
    | "CLEAR_CHROMA_HOLLOW_FULL"
    | "BLUR"
    | "BLUR_FULL"
    | "BLUR_CHROMA"
    | "BLUR_CHROMA_FULL";

interface SampleProgramEntry {
    readonly program: WebGLProgram;
    readonly uTransferLayoutLoc: WebGLUniformLocation | null;
    readonly uSizeLoc: WebGLUniformLocation | null;
    readonly uGeomLoc: WebGLUniformLocation | null;
    readonly uOpticalLoc: WebGLUniformLocation | null;
    readonly uTintLoc: WebGLUniformLocation | null;
    readonly uMediumLoc: WebGLUniformLocation | null;
    lastMedium: GlassMediumCoefficients | null;
    lastLayout: TransferLayout | null;
    readonly uSaturationLoc: WebGLUniformLocation | null;
    lastSaturation: number;
    readonly uSharpnessLoc: WebGLUniformLocation | null;
    lastSharpness: number;
    readonly uHighlightLoc: WebGLUniformLocation | null;
    readonly uSceneRectLoc: WebGLUniformLocation | null;
    readonly uUvPerCssPxLoc: WebGLUniformLocation | null;
    readonly uBezelBlurUvLoc: WebGLUniformLocation | null;
    readonly uDprLoc: WebGLUniformLocation | null;
    readonly uPixelSizeLoc: WebGLUniformLocation | null;
    readonly uInteriorMarginLoc: WebGLUniformLocation | null;
    readonly uHollowLoc: WebGLUniformLocation | null;
    readonly uInteriorBlurScaleLoc: WebGLUniformLocation | null;
    readonly uBlurOffset1Loc: WebGLUniformLocation | null;
    readonly uBlurOffset2Loc: WebGLUniformLocation | null;
    readonly uDirectBlurClampLoc: WebGLUniformLocation | null;
    readonly uLightTiltLoc: WebGLUniformLocation | null;
    readonly uHalfPrimaryLoc: WebGLUniformLocation | null;
    readonly uHalfSecondaryLoc: WebGLUniformLocation | null;
    readonly uSquircleLoc: WebGLUniformLocation | null;
    readonly uUseInteriorTexLoc: WebGLUniformLocation | null;
    lastWidth: number;
    lastHeight: number;
    lastRadius: number;
    lastBezel: number;
    lastIor: number;
    lastThickness: number;
    lastScaleRatio: number;
    lastSurfaceId: number;
    lastTintR: number;
    lastTintG: number;
    lastTintB: number;
    lastTintA: number;
    lastHighlight: number;
    lastDarkRimScale: number;
    lastChromaStrength: number;
    lastBlurRadiusPx: number;
    lastRelX: number;
    lastRelY: number;
    lastRelW: number;
    lastRelH: number;
    lastUvPerCssX: number;
    lastUvPerCssY: number;
    lastBezelBlurUvX: number;
    lastBezelBlurUvY: number;
    lastDpr: number;
    lastPixelSizeX: number;
    lastPixelSizeY: number;
    lastInteriorMargin: number;
    lastHollow: number;
    lastInteriorBlurScale: number;
    lastBlurOffset1X: number;
    lastBlurOffset1Y: number;
    lastBlurOffset2X: number;
    lastBlurOffset2Y: number;
    lastDirectBlurClamp: number;
    lastLightTiltHorizontal: number;
    lastLightTiltVertical: number;
    lastSquircle: number;
    lastUseInteriorTex: number;
}

interface BuildProgramEntry {
    readonly program: WebGLProgram;
    readonly uTransferLayoutLoc: WebGLUniformLocation | null;
    readonly uSizeLoc: WebGLUniformLocation | null;
    readonly uGeomLoc: WebGLUniformLocation | null;
    readonly uOpticalLoc: WebGLUniformLocation | null;
    readonly uRefractionLoc: WebGLUniformLocation | null;
    readonly uDprLoc: WebGLUniformLocation | null;
    readonly uPixelSizeLoc: WebGLUniformLocation | null;
    readonly uInteriorMarginLoc: WebGLUniformLocation | null;
    readonly uLutScaleLoc: WebGLUniformLocation | null;
    readonly uSquircleLoc: WebGLUniformLocation | null;
    lastLutSize: number;
}

const VARIANT_DEFINES: Record<SampleVariantKey, readonly string[]> = {
    NO_SCENE: ["LG_TRANSFER_SAMPLE", "LG_SPECIALIZED", "LG_SAMPLE_NO_SCENE"],
    NO_SCENE_FULL: ["LG_TRANSFER_SAMPLE", "LG_SPECIALIZED", "LG_SAMPLE_NO_SCENE", "LG_NO_INTERIOR_FASTPATH"],
    CLEAR: ["LG_TRANSFER_SAMPLE", "LG_SPECIALIZED", "LG_SAMPLE_CLEAR"],
    CLEAR_FULL: ["LG_TRANSFER_SAMPLE", "LG_SPECIALIZED", "LG_SAMPLE_CLEAR", "LG_NO_INTERIOR_FASTPATH"],
    CLEAR_HOLLOW: ["LG_TRANSFER_SAMPLE", "LG_SPECIALIZED", "LG_SAMPLE_CLEAR", "LG_SAMPLE_HOLLOW"],
    CLEAR_HOLLOW_FULL: [
        "LG_TRANSFER_SAMPLE",
        "LG_SPECIALIZED",
        "LG_SAMPLE_CLEAR",
        "LG_SAMPLE_HOLLOW",
        "LG_NO_INTERIOR_FASTPATH",
    ],
    CLEAR_CHROMA: ["LG_TRANSFER_SAMPLE", "LG_SPECIALIZED", "LG_SAMPLE_CLEAR", "LG_SAMPLE_CHROMA"],
    CLEAR_CHROMA_FULL: [
        "LG_TRANSFER_SAMPLE",
        "LG_SPECIALIZED",
        "LG_SAMPLE_CLEAR",
        "LG_SAMPLE_CHROMA",
        "LG_NO_INTERIOR_FASTPATH",
    ],
    CLEAR_CHROMA_HOLLOW: [
        "LG_TRANSFER_SAMPLE",
        "LG_SPECIALIZED",
        "LG_SAMPLE_CLEAR",
        "LG_SAMPLE_CHROMA",
        "LG_SAMPLE_HOLLOW",
    ],
    CLEAR_CHROMA_HOLLOW_FULL: [
        "LG_TRANSFER_SAMPLE",
        "LG_SPECIALIZED",
        "LG_SAMPLE_CLEAR",
        "LG_SAMPLE_CHROMA",
        "LG_SAMPLE_HOLLOW",
        "LG_NO_INTERIOR_FASTPATH",
    ],
    BLUR: ["LG_TRANSFER_SAMPLE", "LG_SPECIALIZED", "LG_SAMPLE_BLUR"],
    BLUR_FULL: ["LG_TRANSFER_SAMPLE", "LG_SPECIALIZED", "LG_SAMPLE_BLUR", "LG_NO_INTERIOR_FASTPATH"],
    BLUR_CHROMA: ["LG_TRANSFER_SAMPLE", "LG_SPECIALIZED", "LG_SAMPLE_BLUR", "LG_SAMPLE_CHROMA"],
    BLUR_CHROMA_FULL: [
        "LG_TRANSFER_SAMPLE",
        "LG_SPECIALIZED",
        "LG_SAMPLE_BLUR",
        "LG_SAMPLE_CHROMA",
        "LG_NO_INTERIOR_FASTPATH",
    ],
};

export function buildWebgl2Sources(
    vertexSource: string,
    fragmentSource: string,
    defines: readonly string[],
    isBuildPass: boolean,
): { vertex: string; fragment: string } {
    const allDefines = defines.includes("LG_WEBGL2") ? defines : ["LG_WEBGL2", ...defines];
    const defineBlock = allDefines.map((name) => `#define ${name}\n`).join("");
    const webgl2Vertex = `#version 300 es\n${defineBlock}${vertexSource
        .replace(/\battribute\b/g, "in")
        .replace(/\bvarying\b/g, "out")}`;
    const strippedFragment = fragmentSource
        .replace(/precision\s+highp\s+float\s*;/, "")
        .replace(/\bvarying\b/g, "in")
        .replace(/\btexture2D\b/g, "texture");
    const fragOutputDecl = isBuildPass ? "" : "out vec4 lgFragColor;\n#define gl_FragColor lgFragColor\n";
    const webgl2Fragment = `#version 300 es\nprecision highp float;\n${defineBlock}${fragOutputDecl}${strippedFragment}`;
    return { vertex: webgl2Vertex, fragment: webgl2Fragment };
}

interface PendingProgramCompile {
    readonly program: WebGLProgram;
    readonly vertexShader: WebGLShader;
    readonly fragmentShader: WebGLShader;
}

function startProgramWithDefines(
    gl: WebGL2RenderingContext,
    vertexSource: string,
    fragmentSource: string,
    defines: readonly string[],
    isBuildPass: boolean,
): PendingProgramCompile | null {
    const program = gl.createProgram();
    if (!program) return null;
    const sources = buildWebgl2Sources(vertexSource, fragmentSource, defines, isBuildPass);
    const vertexShader = gl.createShader(gl.VERTEX_SHADER);
    const fragmentShader = gl.createShader(gl.FRAGMENT_SHADER);
    if (!vertexShader || !fragmentShader) {
        if (vertexShader) gl.deleteShader(vertexShader);
        if (fragmentShader) gl.deleteShader(fragmentShader);
        gl.deleteProgram(program);
        return null;
    }
    gl.shaderSource(vertexShader, sources.vertex);
    gl.compileShader(vertexShader);
    gl.shaderSource(fragmentShader, sources.fragment);
    gl.compileShader(fragmentShader);
    gl.attachShader(program, vertexShader);
    gl.attachShader(program, fragmentShader);
    if (typeof gl.bindAttribLocation === "function") {
        gl.bindAttribLocation(program, 0, "aPosition");
    }
    gl.linkProgram(program);
    return { program, vertexShader, fragmentShader };
}

function finishProgramCompile(
    gl: WebGL2RenderingContext,
    pending: PendingProgramCompile,
): WebGLProgram | null {
    const { program, vertexShader, fragmentShader } = pending;
    const linked = Boolean(gl.getProgramParameter(program, gl.LINK_STATUS));
    if (!linked) {
        gl.getShaderParameter(vertexShader, gl.COMPILE_STATUS);
        gl.getShaderParameter(fragmentShader, gl.COMPILE_STATUS);
        gl.deleteShader(vertexShader);
        gl.deleteShader(fragmentShader);
        gl.deleteProgram(program);
        return null;
    }
    gl.deleteShader(vertexShader);
    gl.deleteShader(fragmentShader);
    return program;
}

function initializeBuildUniforms(gl: WebGL2RenderingContext, buildProgram: WebGLProgram): void {
    gl.uniform1i(gl.getUniformLocation(buildProgram, "uOpticalLut"), 1);
    const buildBleedLoc = gl.getUniformLocation(buildProgram, "uCoalesceBleed");
    if (buildBleedLoc) gl.uniform4f(buildBleedLoc, 0, 0, 0, 0);
    const halfPrimaryLoc = gl.getUniformLocation(buildProgram, "uHalfPrimary");
    if (halfPrimaryLoc) gl.uniform4f(halfPrimaryLoc, HALF_PRIMARY_X, HALF_PRIMARY_Y, HALF_PRIMARY_Z, 0);
    const halfSecondaryLoc = gl.getUniformLocation(buildProgram, "uHalfSecondary");
    if (halfSecondaryLoc) gl.uniform4f(halfSecondaryLoc, HALF_SECONDARY_X, HALF_SECONDARY_Y, HALF_SECONDARY_Z, 0);
}

function createBuildEntry(gl: WebGL2RenderingContext, buildProgram: WebGLProgram): BuildProgramEntry {
    return {
        program: buildProgram,
        uTransferLayoutLoc: gl.getUniformLocation(buildProgram, "uTransferLayout"),
        uSizeLoc: gl.getUniformLocation(buildProgram, "uSize"),
        uGeomLoc: gl.getUniformLocation(buildProgram, "uGeom"),
        uOpticalLoc: gl.getUniformLocation(buildProgram, "uOptical"),
        uRefractionLoc: gl.getUniformLocation(buildProgram, "uRefraction"),
        uDprLoc: gl.getUniformLocation(buildProgram, "uDpr"),
        uPixelSizeLoc: gl.getUniformLocation(buildProgram, "uPixelSize"),
        uInteriorMarginLoc: gl.getUniformLocation(buildProgram, "uInteriorMargin"),
        uLutScaleLoc: gl.getUniformLocation(buildProgram, "uLutScale"),
        uSquircleLoc: gl.getUniformLocation(buildProgram, "uSquircle"),
        lastLutSize: -1,
    };
}

function createSampleEntry(
    gl: WebGL2RenderingContext,
    program: WebGLProgram,
    programState: SharedGlProgramState,
): SampleProgramEntry {
    gl.useProgram(program);
    programState.activeProgram = program;
    const uSceneTexLoc = gl.getUniformLocation(program, "uSceneTex");
    if (uSceneTexLoc) gl.uniform1i(uSceneTexLoc, 0);
    const uTransferGeometryLoc = gl.getUniformLocation(program, "uTransferGeometry");
    if (uTransferGeometryLoc) gl.uniform1i(uTransferGeometryLoc, 2);
    const uTransferLightingLoc = gl.getUniformLocation(program, "uTransferLighting");
    if (uTransferLightingLoc) gl.uniform1i(uTransferLightingLoc, 3);
    const uInteriorTexLoc = gl.getUniformLocation(program, "uInteriorTex");
    if (uInteriorTexLoc) gl.uniform1i(uInteriorTexLoc, 4);
    const uCoalesceBleedLoc = gl.getUniformLocation(program, "uCoalesceBleed");
    if (uCoalesceBleedLoc) gl.uniform4f(uCoalesceBleedLoc, 0, 0, 0, 0);
    const uHalfPrimaryLoc = gl.getUniformLocation(program, "uHalfPrimary");
    if (uHalfPrimaryLoc) gl.uniform4f(uHalfPrimaryLoc, HALF_PRIMARY_X, HALF_PRIMARY_Y, HALF_PRIMARY_Z, 0);
    const uHalfSecondaryLoc = gl.getUniformLocation(program, "uHalfSecondary");
    if (uHalfSecondaryLoc) gl.uniform4f(uHalfSecondaryLoc, HALF_SECONDARY_X, HALF_SECONDARY_Y, HALF_SECONDARY_Z, 0);

    return {
        program,
        uTransferLayoutLoc: gl.getUniformLocation(program, "uTransferLayout"),
        uSizeLoc: gl.getUniformLocation(program, "uSize"),
        uGeomLoc: gl.getUniformLocation(program, "uGeom"),
        uOpticalLoc: gl.getUniformLocation(program, "uOptical"),
        uTintLoc: gl.getUniformLocation(program, "uTint"),
        uMediumLoc: gl.getUniformLocation(program, "uMedium"),
        lastMedium: null,
        lastLayout: null,
        uSaturationLoc: gl.getUniformLocation(program, "uSaturation"),
        lastSaturation: -2,
        uSharpnessLoc: gl.getUniformLocation(program, "uSharpness"),
        lastSharpness: -1,
        uHighlightLoc: gl.getUniformLocation(program, "uHighlight"),
        uSceneRectLoc: gl.getUniformLocation(program, "uSceneRect"),
        uUvPerCssPxLoc: gl.getUniformLocation(program, "uUvPerCssPx"),
        uBezelBlurUvLoc: gl.getUniformLocation(program, "uBezelBlurUv"),
        uDprLoc: gl.getUniformLocation(program, "uDpr"),
        uPixelSizeLoc: gl.getUniformLocation(program, "uPixelSize"),
        uInteriorMarginLoc: gl.getUniformLocation(program, "uInteriorMargin"),
        uHollowLoc: gl.getUniformLocation(program, "uHollow"),
        uInteriorBlurScaleLoc: gl.getUniformLocation(program, "uInteriorBlurScale"),
        uBlurOffset1Loc: gl.getUniformLocation(program, "uBlurOffset1"),
        uBlurOffset2Loc: gl.getUniformLocation(program, "uBlurOffset2"),
        uDirectBlurClampLoc: gl.getUniformLocation(program, "uDirectBlurClamp"),
        uLightTiltLoc: gl.getUniformLocation(program, "uLightTilt"),
        uHalfPrimaryLoc,
        uHalfSecondaryLoc,
        uSquircleLoc: gl.getUniformLocation(program, "uSquircle"),
        uUseInteriorTexLoc: gl.getUniformLocation(program, "uUseInteriorTex"),
        lastWidth: -1,
        lastHeight: -1,
        lastRadius: -1,
        lastBezel: -1,
        lastIor: -1,
        lastThickness: -1,
        lastScaleRatio: -1,
        lastSurfaceId: -1,
        lastTintR: -1,
        lastTintG: -1,
        lastTintB: -1,
        lastTintA: -1,
        lastHighlight: -1,
        lastDarkRimScale: -1,
        lastChromaStrength: -1,
        lastBlurRadiusPx: -1,
        lastRelX: -1,
        lastRelY: -1,
        lastRelW: -1,
        lastRelH: -1,
        lastUvPerCssX: -1,
        lastUvPerCssY: -1,
        lastBezelBlurUvX: Number.NaN,
        lastBezelBlurUvY: Number.NaN,
        lastDpr: -1,
        lastPixelSizeX: -1,
        lastPixelSizeY: -1,
        lastInteriorMargin: -1,
        lastHollow: -1,
        lastInteriorBlurScale: -1,
        lastBlurOffset1X: Number.NaN,
        lastBlurOffset1Y: Number.NaN,
        lastBlurOffset2X: Number.NaN,
        lastBlurOffset2Y: Number.NaN,
        lastDirectBlurClamp: -1,
        lastLightTiltHorizontal: Number.NaN,
        lastLightTiltVertical: Number.NaN,
        lastSquircle: -1,
        lastUseInteriorTex: -1,
    };
}

function selectSampleVariantKey(
    useScene: boolean,
    blurRadiusPx: number,
    hasChroma: boolean,
    useInteriorBranch: boolean,
    hasHollowCore: boolean,
): SampleVariantKey {
    if (!useScene) {
        return useInteriorBranch ? "NO_SCENE" : "NO_SCENE_FULL";
    }
    const baseMode = blurRadiusPx > 0 ? "BLUR" : "CLEAR";
    const chromaTag = hasChroma ? "_CHROMA" : "";
    const hollowTag = blurRadiusPx <= 0 && hasHollowCore ? "_HOLLOW" : "";
    const pathTag = useInteriorBranch ? "" : "_FULL";
    return `${baseMode}${chromaTag}${hollowTag}${pathTag}` as SampleVariantKey;
}

export class OpticalTransferCache {
    private readonly gl: WebGL2RenderingContext;
    private readonly vertexSource: string;
    private readonly fragmentSource: string;
    private readonly maxTextureSize: number;
    private readonly parallelExt: KhrParallelShaderCompile | null;
    private readonly programState: SharedGlProgramState;
    private readonly useHalfFloat: boolean;
    private readonly bytesPerPixel: number;
    private buildEntry: BuildProgramEntry | null;
    private pendingBuild: PendingProgramCompile | null;
    private readonly sampleEntries = new Map<SampleVariantKey, SampleProgramEntry>();
    private readonly pendingSampleCompiles = new Map<SampleVariantKey, PendingProgramCompile>();
    private readonly failedVariants = new Set<SampleVariantKey>();
    private framebuffer: WebGLFramebuffer | null;
    private geometryTexture: WebGLTexture | null = null;
    private lightingTexture: WebGLTexture | null = null;
    private texturesBoundToUnits = false;
    private geomKeyValid = false;
    private lastGeomTargetW = 0;
    private lastGeomTargetH = 0;
    private lastGeomFrameW = 0;
    private lastGeomFrameH = 0;
    private lastGeomRadius = 0;
    private lastGeomDirection = -1;
    private lastGeomEdgeFade = -1;
    private lastGeomBezel = 0;
    private lastGeomDpr = 0;
    private lastGeomSurface = "";
    private lastGeomCornerStyle = "";
    private lastGeomIor = 0;
    private lastOpticalTexture: WebGLTexture | null = null;
    private lastGeomInteriorMargin = 0;
    width = 0;
    height = 0;
    allocatedBytes = 0;
    private disposed = false;

    private constructor(
        gl: WebGL2RenderingContext,
        vertexSource: string,
        fragmentSource: string,
        maxTextureSize: number,
        parallelExt: KhrParallelShaderCompile | null,
        programState: SharedGlProgramState,
        useHalfFloat: boolean,
        buildEntry: BuildProgramEntry | null,
        pendingBuild: PendingProgramCompile | null,
        framebuffer: WebGLFramebuffer,
    ) {
        this.gl = gl;
        this.vertexSource = vertexSource;
        this.fragmentSource = fragmentSource;
        this.maxTextureSize = maxTextureSize;
        this.parallelExt = parallelExt;
        this.programState = programState;
        this.useHalfFloat = useHalfFloat;
        this.bytesPerPixel = useHalfFloat ? HALF_FLOAT_BYTES_PER_PIXEL : FULL_FLOAT_BYTES_PER_PIXEL;
        this.buildEntry = buildEntry;
        this.pendingBuild = pendingBuild;
        this.framebuffer = framebuffer;
    }

    get isGeometryCached(): boolean {
        return !this.disposed && this.geomKeyValid && this.geometryTexture !== null;
    }

    static create(
        rawGl: WebGLRenderingContext,
        vertexSource: string,
        fragmentSource: string,
        programState: SharedGlProgramState = { activeProgram: null },
    ): OpticalTransferCache | null {
        const gl = rawGl as WebGL2RenderingContext;
        if (typeof gl.drawBuffers !== "function") {
            return null;
        }
        const hasHalfFloatExt = Boolean(gl.getExtension("EXT_color_buffer_half_float"));
        const hasFullFloatExt = hasHalfFloatExt ? false : Boolean(gl.getExtension("EXT_color_buffer_float"));
        if (!hasHalfFloatExt && !hasFullFloatExt) {
            return null;
        }
        const hasHalfFloatFormat = typeof gl.RGBA16F === "number" && typeof gl.HALF_FLOAT === "number";
        const useHalfFloat = hasHalfFloatFormat;
        if (!useHalfFloat && !hasFullFloatExt && !gl.getExtension("EXT_color_buffer_float")) {
            return null;
        }

        const parallelExt = gl.getExtension("KHR_parallel_shader_compile") as KhrParallelShaderCompile | null;
        const pendingBuild = startProgramWithDefines(
            gl,
            vertexSource,
            fragmentSource,
            ["LG_TRANSFER_BUILD", "LG_SPECIALIZED"],
            true,
        );
        if (!pendingBuild) return null;

        let buildEntry: BuildProgramEntry | null = null;
        let remainingPending: PendingProgramCompile | null = pendingBuild;
        if (!parallelExt) {
            const buildProgram = finishProgramCompile(gl, pendingBuild);
            if (!buildProgram) return null;
            buildEntry = createBuildEntry(gl, buildProgram);
            remainingPending = null;
        }

        const framebuffer = gl.createFramebuffer();
        if (!framebuffer) {
            if (buildEntry) {
                gl.deleteProgram(buildEntry.program);
            } else if (remainingPending) {
                gl.deleteShader(remainingPending.vertexShader);
                gl.deleteShader(remainingPending.fragmentShader);
                gl.deleteProgram(remainingPending.program);
            }
            return null;
        }

        const maxTextureSize = Math.max(256, Number(gl.getParameter(gl.MAX_TEXTURE_SIZE)) || 4096);

        return new OpticalTransferCache(
            gl,
            vertexSource,
            fragmentSource,
            maxTextureSize,
            parallelExt,
            programState,
            useHalfFloat,
            buildEntry,
            remainingPending,
            framebuffer,
        );
    }

    private pollBuildEntry(): BuildProgramEntry | null {
        if (this.buildEntry) return this.buildEntry;
        const pending = this.pendingBuild;
        if (!pending) return null;
        const { gl, parallelExt } = this;
        if (parallelExt && !gl.getProgramParameter(pending.program, parallelExt.COMPLETION_STATUS_KHR)) {
            return null;
        }
        this.pendingBuild = null;
        const program = finishProgramCompile(gl, pending);
        if (!program) {
            this.dispose();
            return null;
        }
        this.buildEntry = createBuildEntry(gl, program);
        return this.buildEntry;
    }

    private getOrCompileSampleEntry(variantKey: SampleVariantKey): SampleProgramEntry | null {
        const existing = this.sampleEntries.get(variantKey);
        if (existing) return existing;
        if (this.failedVariants.has(variantKey)) return null;

        const { gl, parallelExt } = this;
        let pending = this.pendingSampleCompiles.get(variantKey);
        if (!pending) {
            const started = startProgramWithDefines(
                gl,
                this.vertexSource,
                this.fragmentSource,
                VARIANT_DEFINES[variantKey],
                false,
            );
            if (!started) {
                this.failedVariants.add(variantKey);
                return null;
            }
            if (parallelExt) {
                this.pendingSampleCompiles.set(variantKey, started);
                if (!gl.getProgramParameter(started.program, parallelExt.COMPLETION_STATUS_KHR)) {
                    return null;
                }
            }
            pending = started;
        } else if (parallelExt && !gl.getProgramParameter(pending.program, parallelExt.COMPLETION_STATUS_KHR)) {
            return null;
        }

        this.pendingSampleCompiles.delete(variantKey);
        const program = finishProgramCompile(gl, pending);
        if (!program) {
            this.failedVariants.add(variantKey);
            return null;
        }

        const entry = createSampleEntry(gl, program, this.programState);
        this.sampleEntries.set(variantKey, entry);
        return entry;
    }

    private releaseStorage(): void {
        if (this.framebuffer && (this.geometryTexture || this.lightingTexture)) {
            const { gl } = this;
            gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer);
            gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, null, 0);
            gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, null, 0);
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        }
        if (this.allocatedBytes > 0) {
            totalAllocatedBytes = Math.max(0, totalAllocatedBytes - this.allocatedBytes);
            this.allocatedBytes = 0;
        }
        if (this.geometryTexture) {
            this.gl.deleteTexture(this.geometryTexture);
            this.geometryTexture = null;
        }
        if (this.lightingTexture) {
            this.gl.deleteTexture(this.lightingTexture);
            this.lightingTexture = null;
        }
        this.width = 0;
        this.height = 0;
        this.geomKeyValid = false;
        this.lastOpticalTexture = null;
        this.texturesBoundToUnits = false;
    }

    private allocateStorage(targetWidth: number, targetHeight: number): boolean {
        if (!this.framebuffer) return false;
        const requiredBytes = targetWidth * targetHeight * this.bytesPerPixel;

        const { gl } = this;
        const createdTextures = !this.geometryTexture || !this.lightingTexture;
        if (!this.geometryTexture) {
            this.geometryTexture = gl.createTexture();
        }
        if (!this.lightingTexture) {
            this.lightingTexture = gl.createTexture();
        }
        if (!this.geometryTexture || !this.lightingTexture) {
            this.dispose();
            return false;
        }

        const geometryInternalFormat = this.useHalfFloat ? gl.RGBA16F : (gl.RGBA32F ?? gl.RGBA);
        const rgba8Format = (gl as unknown as { RGBA8?: number }).RGBA8 ?? gl.RGBA;
        const geometryPixelType = this.useHalfFloat ? gl.HALF_FLOAT : (gl.FLOAT ?? 0x1406);
        const unsignedByteType = gl.UNSIGNED_BYTE ?? 0x1401;

        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(gl.TEXTURE_2D, this.geometryTexture);
        if (createdTextures) {
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        }
        gl.texImage2D(
            gl.TEXTURE_2D,
            0,
            geometryInternalFormat,
            targetWidth,
            targetHeight,
            0,
            gl.RGBA,
            geometryPixelType,
            null,
        );

        gl.activeTexture(gl.TEXTURE3);
        gl.bindTexture(gl.TEXTURE_2D, this.lightingTexture);
        if (createdTextures) {
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        }
        gl.texImage2D(gl.TEXTURE_2D, 0, rgba8Format, targetWidth, targetHeight, 0, gl.RGBA, unsignedByteType, null);
        this.texturesBoundToUnits = true;

        gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer);
        if (createdTextures) {
            gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.geometryTexture, 0);
            gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, this.lightingTexture, 0);
            gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
        }
        // Redefining either attached image can invalidate a previously complete framebuffer.
        const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.activeTexture(gl.TEXTURE0);
        if (status !== gl.FRAMEBUFFER_COMPLETE) {
            this.dispose();
            return false;
        }

        totalAllocatedBytes += requiredBytes - this.allocatedBytes;
        this.allocatedBytes = requiredBytes;
        this.width = targetWidth;
        this.height = targetHeight;
        this.geomKeyValid = false;
        return true;
    }

    render(
        frame: GlassFrameParams,
        bezel: number,
        scaleRatio: number,
        direction: number,
        edgeFade: number,
        layout: TransferLayout,
        dpr: number,
        opticalTexture: WebGLTexture,
        opticalLutSize: number,
        useScene: boolean,
        blurRadiusPx: number,
        chromaStrength: number,
        saturation: number,
        sharpness: number,
        medium: GlassMediumCoefficients | null,
        interiorTexMode: 0 | 1 | 2 = 0,
        blurSampling: WebglBlurSamplingParams | null = null,
        effectiveHollow = false,
        hollowBlurPx = 0,
        interiorBlurScale = 1,
        interiorClampNeeded = false,
        bezelBlurUvX = 0,
        bezelBlurUvY = 0,
    ): boolean {
        if (this.disposed) return false;
        if (useScene && !frame.sceneRect) return false;

        const { targetWidth, targetHeight, storageHeight, interiorMargin, useInteriorBranch } = layout;
        const hasChroma = chromaStrength >= 1e-4;
        const hasHollowCore = effectiveHollow && hollowBlurPx > 0;

        let blurOffset1X = 0;
        let blurOffset1Y = 0;
        let blurOffset2X = 0;
        let blurOffset2Y = 0;
        let clampNeeded = false;

        if (useScene && frame.sceneRect) {
            if (blurSampling) {
                blurOffset1X = blurSampling.blurOffset1X;
                blurOffset1Y = blurSampling.blurOffset1Y;
                blurOffset2X = blurSampling.blurOffset2X;
                blurOffset2Y = blurSampling.blurOffset2Y;
                clampNeeded = useInteriorBranch ? interiorClampNeeded : false;
            }
        }

        const needsStorage = !this.geometryTexture || targetWidth !== this.width || storageHeight !== this.height;
        if (needsStorage && !canAllocateOpticalTransfer(
            targetWidth, storageHeight, this.maxTextureSize, this.allocatedBytes, this.bytesPerPixel,
        )) {
            this.releaseStorage();
            return false;
        }

        const buildEntry = this.pollBuildEntry();
        if (!buildEntry) return false;

        const variantKey = selectSampleVariantKey(
            useScene,
            blurRadiusPx,
            hasChroma,
            useInteriorBranch,
            hasHollowCore,
        );
        const sampleEntry = this.getOrCompileSampleEntry(variantKey);
        if (!sampleEntry) return false;
        // Pending or failed variants must not reserve the shared texture budget.
        if (needsStorage && !this.allocateStorage(targetWidth, storageHeight)) return false;

        const { gl } = this;
        const surfaceId = resolveSurfaceId(frame.surface);
        const cornerStyle = resolveCornerStyle(frame.cornerStyle);
        const squircleFlag = cornerStyle === "squircle" ? 1 : 0;
        const geomChanged =
            !this.geomKeyValid ||
            opticalTexture !== this.lastOpticalTexture ||
            opticalLutSize !== buildEntry.lastLutSize ||
            targetWidth !== this.lastGeomTargetW ||
            targetHeight !== this.lastGeomTargetH ||
            frame.width !== this.lastGeomFrameW ||
            frame.height !== this.lastGeomFrameH ||
            frame.radius !== this.lastGeomRadius ||
            bezel !== this.lastGeomBezel ||
            direction !== this.lastGeomDirection ||
            edgeFade !== this.lastGeomEdgeFade ||
            dpr !== this.lastGeomDpr ||
            frame.surface !== this.lastGeomSurface ||
            cornerStyle !== this.lastGeomCornerStyle ||
            frame.ior !== this.lastGeomIor ||
            interiorMargin !== this.lastGeomInteriorMargin;

        if (geomChanged && this.framebuffer) {
            gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer);
            gl.viewport(0, 0, targetWidth, storageHeight);
            if (this.programState.activeProgram !== buildEntry.program) {
                gl.useProgram(buildEntry.program);
                this.programState.activeProgram = buildEntry.program;
            }
            gl.uniform4f(buildEntry.uTransferLayoutLoc, targetWidth, targetHeight, layout.sideWidth, layout.capHeight);
            gl.activeTexture(gl.TEXTURE1);
            gl.bindTexture(gl.TEXTURE_2D, opticalTexture);
            if (buildEntry.lastLutSize !== opticalLutSize) {
                if (buildEntry.lastLutSize === -1) initializeBuildUniforms(gl, buildEntry.program);
                buildEntry.lastLutSize = opticalLutSize;
                if (buildEntry.uLutScaleLoc) {
                    gl.uniform2f(
                        buildEntry.uLutScaleLoc,
                        opticalLutSize - 1,
                        1 / opticalLutSize,
                    );
                }
            }
            if (buildEntry.uSizeLoc) gl.uniform2f(buildEntry.uSizeLoc, frame.width, frame.height);
            if (buildEntry.uGeomLoc) {
                gl.uniform4f(buildEntry.uGeomLoc, frame.width * 0.5, frame.height * 0.5, frame.radius, bezel);
            }
            if (buildEntry.uOpticalLoc) {
                gl.uniform4f(buildEntry.uOpticalLoc, frame.ior, frame.thickness, scaleRatio, surfaceId);
            }
            if (buildEntry.uRefractionLoc) gl.uniform2f(buildEntry.uRefractionLoc, direction, edgeFade);
            if (buildEntry.uDprLoc) gl.uniform1f(buildEntry.uDprLoc, dpr);
            if (buildEntry.uPixelSizeLoc) {
                gl.uniform2f(buildEntry.uPixelSizeLoc, frame.width / targetWidth, frame.height / targetHeight);
            }
            if (buildEntry.uInteriorMarginLoc) gl.uniform1f(buildEntry.uInteriorMarginLoc, interiorMargin);
            if (buildEntry.uSquircleLoc) gl.uniform1f(buildEntry.uSquircleLoc, squircleFlag);
            gl.drawArrays(gl.TRIANGLES, 0, 3);
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            gl.activeTexture(gl.TEXTURE0);
            if (storageHeight !== targetHeight) gl.viewport(0, 0, targetWidth, targetHeight);
            this.geomKeyValid = true;
            this.lastOpticalTexture = opticalTexture;
            this.lastGeomTargetW = targetWidth;
            this.lastGeomTargetH = targetHeight;
            this.lastGeomFrameW = frame.width;
            this.lastGeomFrameH = frame.height;
            this.lastGeomRadius = frame.radius;
            this.lastGeomBezel = bezel;
            this.lastGeomDirection = direction;
            this.lastGeomEdgeFade = edgeFade;
            this.lastGeomDpr = dpr;
            this.lastGeomSurface = frame.surface;
            this.lastGeomCornerStyle = cornerStyle;
            this.lastGeomIor = frame.ior;
            this.lastGeomInteriorMargin = interiorMargin;
        }

        if (this.programState.activeProgram !== sampleEntry.program) {
            gl.useProgram(sampleEntry.program);
            this.programState.activeProgram = sampleEntry.program;
        }
        if (sampleEntry.lastLayout !== layout) {
            gl.uniform4f(sampleEntry.uTransferLayoutLoc, targetWidth, targetHeight, layout.sideWidth, layout.capHeight);
            sampleEntry.lastLayout = layout;
        }
        if (!this.texturesBoundToUnits) {
            gl.activeTexture(gl.TEXTURE2);
            gl.bindTexture(gl.TEXTURE_2D, this.geometryTexture);
            gl.activeTexture(gl.TEXTURE3);
            gl.bindTexture(gl.TEXTURE_2D, this.lightingTexture);
            gl.activeTexture(gl.TEXTURE0);
            this.texturesBoundToUnits = true;
        }

        if (sampleEntry.uSizeLoc && (frame.width !== sampleEntry.lastWidth || frame.height !== sampleEntry.lastHeight)) {
            gl.uniform2f(sampleEntry.uSizeLoc, frame.width, frame.height);
        }
        if (sampleEntry.uDprLoc && dpr !== sampleEntry.lastDpr) {
            sampleEntry.lastDpr = dpr;
            gl.uniform1f(sampleEntry.uDprLoc, dpr);
        }
        const pixelSizeX = frame.width / targetWidth;
        const pixelSizeY = frame.height / targetHeight;
        if (
            sampleEntry.uPixelSizeLoc &&
            (pixelSizeX !== sampleEntry.lastPixelSizeX || pixelSizeY !== sampleEntry.lastPixelSizeY)
        ) {
            sampleEntry.lastPixelSizeX = pixelSizeX;
            sampleEntry.lastPixelSizeY = pixelSizeY;
            gl.uniform2f(sampleEntry.uPixelSizeLoc, pixelSizeX, pixelSizeY);
        }
        if (sampleEntry.uInteriorMarginLoc && interiorMargin !== sampleEntry.lastInteriorMargin) {
            sampleEntry.lastInteriorMargin = interiorMargin;
            gl.uniform1f(sampleEntry.uInteriorMarginLoc, interiorMargin);
        }
        const hollowFlag = effectiveHollow ? 1 : 0;
        if (sampleEntry.uHollowLoc && hollowFlag !== sampleEntry.lastHollow) {
            sampleEntry.lastHollow = hollowFlag;
            gl.uniform1f(sampleEntry.uHollowLoc, hollowFlag);
        }
        if (sampleEntry.uInteriorBlurScaleLoc && interiorBlurScale !== sampleEntry.lastInteriorBlurScale) {
            sampleEntry.lastInteriorBlurScale = interiorBlurScale;
            gl.uniform1f(sampleEntry.uInteriorBlurScaleLoc, interiorBlurScale);
        }
        if (
            frame.width !== sampleEntry.lastWidth ||
            frame.height !== sampleEntry.lastHeight ||
            frame.radius !== sampleEntry.lastRadius ||
            bezel !== sampleEntry.lastBezel
        ) {
            sampleEntry.lastWidth = frame.width;
            sampleEntry.lastHeight = frame.height;
            sampleEntry.lastRadius = frame.radius;
            sampleEntry.lastBezel = bezel;
            if (sampleEntry.uGeomLoc) {
                gl.uniform4f(
                    sampleEntry.uGeomLoc,
                    frame.width * 0.5,
                    frame.height * 0.5,
                    frame.radius,
                    bezel,
                );
            }
        }
        if (
            frame.ior !== sampleEntry.lastIor ||
            frame.thickness !== sampleEntry.lastThickness ||
            scaleRatio !== sampleEntry.lastScaleRatio ||
            surfaceId !== sampleEntry.lastSurfaceId
        ) {
            sampleEntry.lastIor = frame.ior;
            sampleEntry.lastThickness = frame.thickness;
            sampleEntry.lastScaleRatio = scaleRatio;
            sampleEntry.lastSurfaceId = surfaceId;
            if (sampleEntry.uOpticalLoc) {
                gl.uniform4f(sampleEntry.uOpticalLoc, frame.ior, frame.thickness, scaleRatio, surfaceId);
            }
        }
        if (
            frame.tintColor[0] !== sampleEntry.lastTintR ||
            frame.tintColor[1] !== sampleEntry.lastTintG ||
            frame.tintColor[2] !== sampleEntry.lastTintB ||
            frame.tintOpacity !== sampleEntry.lastTintA
        ) {
            sampleEntry.lastTintR = frame.tintColor[0];
            sampleEntry.lastTintG = frame.tintColor[1];
            sampleEntry.lastTintB = frame.tintColor[2];
            sampleEntry.lastTintA = frame.tintOpacity;
            if (sampleEntry.uTintLoc) {
                gl.uniform4f(
                    sampleEntry.uTintLoc,
                    frame.tintColor[0],
                    frame.tintColor[1],
                    frame.tintColor[2],
                    frame.tintOpacity,
                );
            }
        }
        if (sampleEntry.uSaturationLoc && saturation !== sampleEntry.lastSaturation) {
            sampleEntry.lastSaturation = saturation;
            gl.uniform1f(sampleEntry.uSaturationLoc, saturation);
        }
        if (sampleEntry.uSharpnessLoc && sharpness !== sampleEntry.lastSharpness) {
            sampleEntry.lastSharpness = sharpness;
            gl.uniform1f(sampleEntry.uSharpnessLoc, sharpness);
        }
        if (sampleEntry.uMediumLoc && medium && medium !== sampleEntry.lastMedium) {
            sampleEntry.lastMedium = medium;
            gl.uniform4f(sampleEntry.uMediumLoc, ...medium);
        }
        const darkRimScale = frame.darkRimScale ?? 1;
        if (
            frame.highlight !== sampleEntry.lastHighlight ||
            darkRimScale !== sampleEntry.lastDarkRimScale ||
            chromaStrength !== sampleEntry.lastChromaStrength ||
            blurRadiusPx !== sampleEntry.lastBlurRadiusPx
        ) {
            sampleEntry.lastHighlight = frame.highlight;
            sampleEntry.lastDarkRimScale = darkRimScale;
            sampleEntry.lastChromaStrength = chromaStrength;
            sampleEntry.lastBlurRadiusPx = blurRadiusPx;
            if (sampleEntry.uHighlightLoc) {
                gl.uniform4f(
                    sampleEntry.uHighlightLoc,
                    frame.highlight,
                    chromaStrength,
                    darkRimScale,
                    blurRadiusPx,
                );
            }
        }
        if (useScene && frame.sceneRect) {
            const { relX, relY, relW, relH } = frame.sceneRect;
            if (
                sampleEntry.uSceneRectLoc &&
                (relX !== sampleEntry.lastRelX ||
                    relY !== sampleEntry.lastRelY ||
                    relW !== sampleEntry.lastRelW ||
                    relH !== sampleEntry.lastRelH)
            ) {
                sampleEntry.lastRelX = relX;
                sampleEntry.lastRelY = relY;
                sampleEntry.lastRelW = relW;
                sampleEntry.lastRelH = relH;
                gl.uniform4f(sampleEntry.uSceneRectLoc, relX, relY, relW, relH);
            }
            const uvPerCssX = relW / Math.max(1, frame.width);
            const uvPerCssY = relH / Math.max(1, frame.height);
            if (
                sampleEntry.uUvPerCssPxLoc &&
                (uvPerCssX !== sampleEntry.lastUvPerCssX || uvPerCssY !== sampleEntry.lastUvPerCssY)
            ) {
                sampleEntry.lastUvPerCssX = uvPerCssX;
                sampleEntry.lastUvPerCssY = uvPerCssY;
                gl.uniform2f(sampleEntry.uUvPerCssPxLoc, uvPerCssX, uvPerCssY);
            }
            if (
                sampleEntry.uBezelBlurUvLoc &&
                (bezelBlurUvX !== sampleEntry.lastBezelBlurUvX || bezelBlurUvY !== sampleEntry.lastBezelBlurUvY)
            ) {
                sampleEntry.lastBezelBlurUvX = bezelBlurUvX;
                sampleEntry.lastBezelBlurUvY = bezelBlurUvY;
                gl.uniform2f(sampleEntry.uBezelBlurUvLoc, bezelBlurUvX, bezelBlurUvY);
            }
            if (
                sampleEntry.uBlurOffset1Loc &&
                (blurOffset1X !== sampleEntry.lastBlurOffset1X || blurOffset1Y !== sampleEntry.lastBlurOffset1Y)
            ) {
                sampleEntry.lastBlurOffset1X = blurOffset1X;
                sampleEntry.lastBlurOffset1Y = blurOffset1Y;
                gl.uniform2f(sampleEntry.uBlurOffset1Loc, blurOffset1X, blurOffset1Y);
            }
            if (
                sampleEntry.uBlurOffset2Loc &&
                (blurOffset2X !== sampleEntry.lastBlurOffset2X || blurOffset2Y !== sampleEntry.lastBlurOffset2Y)
            ) {
                sampleEntry.lastBlurOffset2X = blurOffset2X;
                sampleEntry.lastBlurOffset2Y = blurOffset2Y;
                gl.uniform2f(sampleEntry.uBlurOffset2Loc, blurOffset2X, blurOffset2Y);
            }
            const directClampFlag = clampNeeded ? 1 : 0;
            if (sampleEntry.uDirectBlurClampLoc && directClampFlag !== sampleEntry.lastDirectBlurClamp) {
                sampleEntry.lastDirectBlurClamp = directClampFlag;
                gl.uniform1f(sampleEntry.uDirectBlurClampLoc, directClampFlag);
            }
        }

        const lightTiltHorizontal = frame.lightTilt?.horizontal ?? 0;
        const lightTiltVertical = frame.lightTilt?.vertical ?? 0;
        if (
            lightTiltHorizontal !== sampleEntry.lastLightTiltHorizontal ||
            lightTiltVertical !== sampleEntry.lastLightTiltVertical
        ) {
            sampleEntry.lastLightTiltHorizontal = lightTiltHorizontal;
            sampleEntry.lastLightTiltVertical = lightTiltVertical;
            if (sampleEntry.uLightTiltLoc) {
                gl.uniform2f(sampleEntry.uLightTiltLoc, lightTiltHorizontal, lightTiltVertical);
            }
            const tiltMag = Math.min(1, Math.hypot(lightTiltHorizontal, lightTiltVertical));
            if (sampleEntry.uHalfPrimaryLoc) {
                const px = HALF_PRIMARY_X + lightTiltHorizontal * 0.30;
                const py = HALF_PRIMARY_Y + lightTiltVertical * 0.30;
                const invP = 1 / Math.hypot(px, py, HALF_PRIMARY_Z);
                gl.uniform4f(sampleEntry.uHalfPrimaryLoc, px * invP, py * invP, HALF_PRIMARY_Z * invP, tiltMag);
            }
            if (sampleEntry.uHalfSecondaryLoc) {
                const sx = HALF_SECONDARY_X - lightTiltHorizontal * 0.24;
                const sy = HALF_SECONDARY_Y - lightTiltVertical * 0.24;
                const invS = 1 / Math.hypot(sx, sy, HALF_SECONDARY_Z);
                gl.uniform4f(sampleEntry.uHalfSecondaryLoc, sx * invS, sy * invS, HALF_SECONDARY_Z * invS, 0);
            }
        }

        if (sampleEntry.uSquircleLoc && squircleFlag !== sampleEntry.lastSquircle) {
            sampleEntry.lastSquircle = squircleFlag;
            gl.uniform1f(sampleEntry.uSquircleLoc, squircleFlag);
        }

        if (sampleEntry.uUseInteriorTexLoc && interiorTexMode !== sampleEntry.lastUseInteriorTex) {
            sampleEntry.lastUseInteriorTex = interiorTexMode;
            gl.uniform1f(sampleEntry.uUseInteriorTexLoc, interiorTexMode);
        }

        gl.drawArrays(gl.TRIANGLES, 0, 3);
        return true;
    }

    invalidate(releaseTextures = false): void {
        if (releaseTextures) {
            this.releaseStorage();
        } else {
            this.geomKeyValid = false;
        }
    }

    private deleteLinkedProgram(program: WebGLProgram): void {
        // WebGL defers deletion of a current program until it is unbound.
        if (this.programState.activeProgram === program) {
            this.gl.useProgram(null);
            this.programState.activeProgram = null;
        }
        this.gl.deleteProgram(program);
    }

    dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        if (this.framebuffer) {
            this.gl.deleteFramebuffer(this.framebuffer);
            this.framebuffer = null;
        }
        this.releaseStorage();
        if (this.buildEntry) {
            this.deleteLinkedProgram(this.buildEntry.program);
            this.buildEntry = null;
        }
        if (this.pendingBuild) {
            this.gl.deleteShader(this.pendingBuild.vertexShader);
            this.gl.deleteShader(this.pendingBuild.fragmentShader);
            this.gl.deleteProgram(this.pendingBuild.program);
            this.pendingBuild = null;
        }
        for (const pending of this.pendingSampleCompiles.values()) {
            this.gl.deleteShader(pending.vertexShader);
            this.gl.deleteShader(pending.fragmentShader);
            this.gl.deleteProgram(pending.program);
        }
        this.pendingSampleCompiles.clear();
        for (const entry of this.sampleEntries.values()) {
            this.deleteLinkedProgram(entry.program);
        }
        this.sampleEntries.clear();
        this.failedVariants.clear();
    }
}

export function resetOpticalTransferForTesting(): void {
    totalAllocatedBytes = 0;
}
