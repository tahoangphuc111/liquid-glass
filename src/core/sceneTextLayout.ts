const MAX_CACHED_TEXT_LAYOUTS = 1024;
const MAX_CACHED_TEXT_LENGTH = 2048;
const MAX_CACHED_TEXT_LINES = 32;
const MAX_PROBE_LENGTH = 256;
const MAX_PROBE_WIDTHS = 64;
const WIDTH_EPSILON_PX = 0.05;

class TextLayoutCache<K, V> {
    private current = new Map<K, V>();
    private previous = new Map<K, V>();
    private readonly generationLimit: number;

    constructor(maxEntries: number) {
        this.generationLimit = Math.max(1, Math.ceil(maxEntries * 0.5));
    }

    get(key: K): V | undefined {
        const hit = this.current.get(key);
        if (hit !== undefined) return hit;
        const previousHit = this.previous.get(key);
        if (previousHit !== undefined) {
            this.set(key, previousHit);
            return previousHit;
        }
        return undefined;
    }

    set(key: K, value: V): void {
        if (this.current.size >= this.generationLimit) {
            this.previous = this.current;
            this.current = new Map();
        }
        this.current.set(key, value);
    }
}

interface CachedTextLayout {
    text: string;
    whiteSpace: string;
    font: string;
    letterSpacing: string;
    widths: readonly number[];
    lines: readonly (string | undefined)[];
    rectCount: number;
    hardBreaks?: readonly number[];
}

interface FontSnapshot {
    face: FontFace;
    status: string;
    family: string;
    style: string;
    weight: string;
    stretch: string;
    unicodeRange: string;
    featureSettings: string;
    variationSettings: string | undefined;
}

function fontsMatch(previous: readonly FontSnapshot[], fontSet: FontFaceSet | undefined): boolean {
    if (!fontSet) return previous.length === 0;
    if (previous.length !== fontSet.size) return false;
    let index = 0;
    for (const face of fontSet) {
        const snap = previous[index++]!;
        if (
            snap.face !== face ||
            snap.status !== face.status ||
            snap.family !== face.family ||
            snap.style !== face.style ||
            snap.weight !== face.weight ||
            snap.stretch !== face.stretch ||
            snap.unicodeRange !== face.unicodeRange ||
            snap.featureSettings !== face.featureSettings ||
            snap.variationSettings !== (face as FontFace & { variationSettings?: string }).variationSettings
        ) {
            return false;
        }
    }
    return true;
}

function captureFontSnapshots(fontSet: FontFaceSet | undefined): FontSnapshot[] {
    if (!fontSet) return [];
    const snapshots: FontSnapshot[] = [];
    for (const face of fontSet) {
        snapshots.push({
            face,
            status: face.status,
            family: face.family,
            style: face.style,
            weight: face.weight,
            stretch: face.stretch,
            unicodeRange: face.unicodeRange,
            featureSettings: face.featureSettings,
            variationSettings: (face as FontFace & { variationSettings?: string }).variationSettings,
        });
    }
    return snapshots;
}

export interface SceneTextLayouts {
    context: CanvasRenderingContext2D;
    measureText: CanvasRenderingContext2D["measureText"];
    shaping: string;
    fonts: readonly FontSnapshot[];
    entries: TextLayoutCache<number, CachedTextLayout>;
}

const canvasLayouts = new WeakMap<HTMLCanvasElement, SceneTextLayouts>();
const textNodeIds = new WeakMap<Node, number>();
let nextTextNodeId = 0;

export function prepareSceneTextLayouts(
    canvas: HTMLCanvasElement,
    ctx: CanvasRenderingContext2D,
): SceneTextLayouts | null {
    const fontSet = canvas.ownerDocument.fonts;
    if (fontSet?.status === "loading") {
        canvasLayouts.delete(canvas);
        return null;
    }

    const shaping = [
        ctx.direction,
        ctx.fontKerning,
        ctx.fontStretch,
        ctx.fontVariantCaps,
        ctx.textRendering,
        ctx.wordSpacing,
        (ctx as CanvasRenderingContext2D & { lang?: string }).lang,
        canvas.lang,
        canvas.ownerDocument.documentElement.lang,
        ctx.direction === "inherit" && canvas.isConnected
            ? canvas.ownerDocument.defaultView?.getComputedStyle(canvas).direction
            : canvas.dir || canvas.ownerDocument.documentElement.dir,
    ].join("|");
    const existing = canvasLayouts.get(canvas);
    if (
        existing &&
        existing.context === ctx &&
        existing.measureText === ctx.measureText &&
        existing.shaping === shaping &&
        fontsMatch(existing.fonts, fontSet)
    ) {
        return existing;
    }

    const cache: SceneTextLayouts = {
        context: ctx,
        measureText: ctx.measureText,
        shaping,
        fonts: captureFontSnapshots(fontSet),
        entries: new TextLayoutCache(MAX_CACHED_TEXT_LAYOUTS),
    };
    canvasLayouts.set(canvas, cache);
    return cache;
}

export function resolveWrappedTextLines(
    layouts: SceneTextLayouts | null,
    ctx: CanvasRenderingContext2D,
    node: Node,
    text: string,
    whiteSpace: string,
    rects: ArrayLike<Pick<DOMRect, "width">>,
    activeFont?: string,
    activeLetterSpacing?: string | null,
    maxVisibleLines?: number,
    hardBreaks?: readonly number[],
): readonly (string | undefined)[] {
    const neededLineCount =
        maxVisibleLines !== undefined ? Math.min(rects.length, maxVisibleLines) : rects.length;
    if (neededLineCount <= 0) return [];
    // Long paragraphs bypass the node cache. For clipped normal text a
    // complete word beyond the visible lines proves the prefix is sufficient.
    if (whiteSpace === "normal" && text.length > MAX_CACHED_TEXT_LENGTH && neededLineCount < rects.length) {
        const estimate = Math.max(512, neededLineCount * 64);
        const space = /[ \t\r\n]/g;
        for (let limit = estimate; limit < text.length / 2; limit *= 2) {
            space.lastIndex = limit;
            const end = space.exec(text)?.index;
            if (end === undefined || end >= text.length / 2) break;
            const prefix = layoutWrappedText(ctx, text.slice(0, end), whiteSpace, rects, activeFont, neededLineCount, true);
            if (prefix.length) return prefix;
            limit = end;
        }
    }
    if (!layouts || text.length > MAX_CACHED_TEXT_LENGTH || neededLineCount > MAX_CACHED_TEXT_LINES ||
        (hardBreaks && hardBreaks.length > MAX_CACHED_TEXT_LINES)) {
        return layoutWrappedText(ctx, text, whiteSpace, rects, activeFont, neededLineCount, false, hardBreaks);
    }

    let nodeId = textNodeIds.get(node);
    if (nodeId === undefined) {
        nodeId = ++nextTextNodeId;
        textNodeIds.set(node, nodeId);
    }
    const { entries } = layouts;
    const font = activeFont ?? ctx.font;
    const letterSpacing = activeLetterSpacing ?? ctx.letterSpacing;
    const cached = entries.get(nodeId);
    if (
        cached &&
        cached.widths.length >= neededLineCount &&
        cached.text === text &&
        cached.whiteSpace === whiteSpace &&
        cached.font === font &&
        cached.letterSpacing === letterSpacing &&
        cached.rectCount === rects.length &&
        cached.hardBreaks?.length === hardBreaks?.length &&
        (!hardBreaks || hardBreaks.every((row, i) => row === cached.hardBreaks![i]))
    ) {
        let widthsMatch = true;
        for (let index = 0; index < neededLineCount; index++) {
            if (Math.abs(cached.widths[index]! - rects[index]!.width) > WIDTH_EPSILON_PX) {
                widthsMatch = false;
                break;
            }
        }
        if (widthsMatch) {
            return cached.lines;
        }
    }

    const lines = layoutWrappedText(ctx, text, whiteSpace, rects, font, neededLineCount, false, hardBreaks);
    // Only visible widths affect the prefix. The total still determines the final line.
    const widths: number[] = [];
    for (let index = 0; index < neededLineCount; index++) {
        widths[index] = rects[index]!.width;
    }
    entries.set(nodeId, {
        text,
        whiteSpace,
        font,
        letterSpacing,
        widths,
        lines,
        rectCount: rects.length,
        hardBreaks,
    });
    return lines;
}

function findWordEnds(normalizedText: string): number[] {
    const ends: number[] = [];
    const length = normalizedText.length;
    let wordStart = 0;
    for (let index = 0; index <= length; index++) {
        if (index === length || normalizedText.charCodeAt(index) === 32) {
            if (index > wordStart) {
                ends.push(index);
            }
            wordStart = index + 1;
        }
    }
    return ends;
}

function estimateInitialCharDensity(fontSpec: string): number {
    const pxMatch = /(\d+(?:\.\d+)?)px/i.exec(fontSpec);
    if (!pxMatch) return 8;
    const fontSizePx = Number.parseFloat(pxMatch[1]!);
    if (!Number.isFinite(fontSizePx) || fontSizePx <= 0) return 8;
    return Math.min(32, Math.max(4, fontSizePx * 0.54));
}

function findWordIndexAtOrBeforeChar(
    wordEnds: readonly number[],
    minIdx: number,
    maxIdx: number,
    targetEndChar: number,
): number {
    let searchLow = minIdx;
    let searchHigh = maxIdx;
    while (searchLow < searchHigh) {
        const mid = (searchLow + searchHigh + 1) >> 1;
        if (wordEnds[mid]! <= targetEndChar) {
            searchLow = mid;
        } else {
            searchHigh = mid - 1;
        }
    }
    return searchLow;
}

let graphemeSegmenter: Intl.Segmenter | undefined;

function isAsciiOrHan(code: number): boolean {
    return code < 128 || (code >= 0x4e00 && code <= 0x9fff);
}

interface TextRun {
    measure(start: number, end: number): number;
    align(lower: number, candidate: number): number;
}

function createTextRun(ctx: CanvasRenderingContext2D, text: string, widths?: Map<string, number>): TextRun {
    let segments: Intl.Segments | undefined;
    return {
        measure(start, end) {
            const sample = text.slice(start, end);
            if (!widths || sample.length > MAX_PROBE_LENGTH) return ctx.measureText(sample).width;
            const cached = widths.get(sample);
            if (cached !== undefined) return cached;
            const width = ctx.measureText(sample).width;
            if (widths.size < MAX_PROBE_WIDTHS) widths.set(sample, width);
            return width;
        },
        // Round down inside a cluster unless that would stall the search.
        align(lower, candidate) {
            if (candidate === text.length) return candidate;
            const prev = text.charCodeAt(candidate - 1);
            const next = text.charCodeAt(candidate);
            if (isAsciiOrHan(prev) && isAsciiOrHan(next)) return candidate;
            if (typeof Intl !== "undefined" && typeof Intl.Segmenter === "function") {
                graphemeSegmenter ??= new Intl.Segmenter(undefined, { granularity: "grapheme" });
                segments ??= graphemeSegmenter.segment(text);
                const cluster = segments.containing(candidate)!;
                return cluster.index > lower ? cluster.index : cluster.index + cluster.segment.length;
            }
            if (prev >= 0xd800 && prev <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
                return candidate > lower + 1 ? candidate - 1 : candidate + 1;
            }
            return candidate;
        },
    };
}

function findCharBreakSecant(
    run: TextRun,
    lineCharStart: number,
    tokenEnd: number,
    tokenWidth: number,
    maxLineWidth: number,
    initialFitEnd = lineCharStart,
    initialFitWidth = 0,
): { charEnd: number; measuredDensity: number } {
    let fitEnd = initialFitEnd;
    let fitChars = initialFitEnd - lineCharStart;
    let fitWidth = initialFitWidth;
    let overEnd = tokenEnd;
    let overChars = tokenEnd - lineCharStart;
    let overWidth = tokenWidth;
    let measuredDensity =
        overWidth > 0 && overChars > 0
            ? overWidth / overChars
            : fitWidth > 0 && fitChars > 0
              ? fitWidth / fitChars
              : 8;
    let prevSpan = overEnd - fitEnd;
    let slowSteps = 0;

    while (fitEnd + 1 < overEnd) {
        const currentSpan = overEnd - fitEnd;
        let probeEnd: number;
        if (slowSteps >= 2 || currentSpan <= 2) {
            probeEnd = (fitEnd + overEnd) >> 1;
            slowSteps = 0;
        } else if (overWidth > fitWidth) {
            const frac = (maxLineWidth - fitWidth) / (overWidth - fitWidth);
            const interp = lineCharStart + fitChars + Math.floor(frac * (overChars - fitChars));
            probeEnd = Math.min(overEnd - 1, Math.max(fitEnd + 1, interp));
        } else {
            probeEnd = (fitEnd + overEnd) >> 1;
        }

        probeEnd = run.align(fitEnd, probeEnd);
        if (probeEnd >= overEnd) break;
        const probeChars = probeEnd - lineCharStart;
        const probeWidth = run.measure(lineCharStart, probeEnd);
        if (probeWidth > 0 && probeChars > 0) {
            measuredDensity = probeWidth / probeChars;
        }
        if (probeWidth <= maxLineWidth) {
            fitEnd = probeEnd;
            fitChars = probeChars;
            fitWidth = probeWidth;
        } else {
            overEnd = probeEnd;
            overChars = probeChars;
            overWidth = probeWidth;
        }

        const nextSpan = overEnd - fitEnd;
        slowSteps = nextSpan * 3 > prevSpan * 2 ? slowSteps + 1 : 0;
        prevSpan = nextSpan;
    }

    // Even an oversized first grapheme must advance the cursor.
    return { charEnd: fitEnd === lineCharStart ? overEnd : fitEnd, measuredDensity };
}

function findCharBreakFromDensity(
    run: TextRun,
    lineCharStart: number,
    tokenEnd: number,
    maxLineWidth: number,
    charDensity: number,
): { charEnd: number; measuredDensity: number; fitEntireToken: boolean; tokenWidth: number } {
    const estChars = Math.max(1, Math.round(maxLineWidth / Math.max(1, charDensity)));
    const initialEnd = run.align(
        lineCharStart,
        Math.min(tokenEnd, lineCharStart + estChars),
    );
    const initialWidth = run.measure(lineCharStart, initialEnd);
    const initialChars = initialEnd - lineCharStart;
    let measuredDensity = initialWidth > 0 && initialChars > 0 ? initialWidth / initialChars : charDensity;

    if (initialWidth > maxLineWidth) {
        if (initialEnd <= lineCharStart + 1) {
            return { charEnd: initialEnd, measuredDensity, fitEntireToken: false, tokenWidth: initialWidth };
        }
        const secant = findCharBreakSecant(
            run,
            lineCharStart,
            initialEnd,
            initialWidth,
            maxLineWidth,
        );
        return { ...secant, fitEntireToken: false, tokenWidth: initialWidth };
    }

    if (initialEnd >= tokenEnd) {
        return { charEnd: tokenEnd, measuredDensity, fitEntireToken: true, tokenWidth: initialWidth };
    }

    let fitEnd = initialEnd;
    let fitWidth = initialWidth;
    let expandStep = Math.max(2, Math.round(estChars * 0.5));
    while (fitEnd < tokenEnd) {
        const estTarget =
            fitWidth > 0
                ? lineCharStart + Math.max(fitEnd - lineCharStart + 1, Math.ceil((maxLineWidth * (fitEnd - lineCharStart)) / fitWidth) + 2)
                : fitEnd + expandStep;
        const probeEnd = run.align(
            fitEnd,
            Math.min(tokenEnd, Math.max(estTarget, fitEnd + expandStep)),
        );
        const probeWidth = run.measure(lineCharStart, probeEnd);
        const probeChars = probeEnd - lineCharStart;
        if (probeWidth > 0 && probeChars > 0) {
            measuredDensity = probeWidth / probeChars;
        }
        if (probeWidth > maxLineWidth) {
            if (fitEnd + 1 >= probeEnd) {
                return { charEnd: fitEnd, measuredDensity, fitEntireToken: false, tokenWidth: probeWidth };
            }
            const secant = findCharBreakSecant(
                run,
                lineCharStart,
                probeEnd,
                probeWidth,
                maxLineWidth,
                fitEnd,
                fitWidth,
            );
            return { ...secant, fitEntireToken: false, tokenWidth: probeWidth };
        }
        if (probeEnd >= tokenEnd) {
            return { charEnd: tokenEnd, measuredDensity, fitEntireToken: true, tokenWidth: probeWidth };
        }
        fitEnd = probeEnd;
        fitWidth = probeWidth;
        expandStep <<= 1;
    }

    return { charEnd: fitEnd, measuredDensity, fitEntireToken: fitEnd >= tokenEnd, tokenWidth: fitWidth };
}

// A word-based fit can miss breaks within CJK text or overflow-wrap tokens.
// Compare both layouts against the actual row widths. A local improvement
// must not push a larger error into the rest of the viewport.
export function reconcileClippedTextLines(
    ctx: CanvasRenderingContext2D,
    content: string,
    rows: ArrayLike<Pick<DOMRect, "width">>,
    original: readonly (string | undefined)[],
    limit: number,
): readonly (string | undefined)[] {
    if (limit > 24 || content.length > 16384) return original;
    function distance(lines: readonly (string | undefined)[]): number {
        let total = 0;
        for (let i = 0; i < limit; i++) {
            total += Math.abs(ctx.measureText(lines[i] ?? "").width - rows[i]!.width);
        }
        return total;
    }
    const error = distance(original);
    if (error < 4) return original;

    const text = content.replace(/[ \n\t\r]+/g, " ").replace(/^ | $/g, "");
    const run = createTextRun(ctx, text);
    const lines: string[] = [];
    let offset = 0;
    let density = estimateInitialCharDensity(ctx.font);
    for (let i = 0; i < limit && offset < text.length; i++) {
        const split = findCharBreakFromDensity(run, offset, text.length, rows[i]!.width + 4, density);
        density = split.measuredDensity;
        lines.push(text.slice(offset, split.charEnd).replace(/ $/, ""));
        offset = split.charEnd;
        if (text[offset] === " ") offset++;
    }
    // A complete range must not lose a short trailing word if the
    // character fit overestimates the number of rows.
    if (limit === rows.length && offset < text.length) return original;
    return distance(lines) < error ? lines : original;
}

function layoutWrappedText(
    ctx: CanvasRenderingContext2D,
    content: string,
    whiteSpace: string,
    rects: ArrayLike<Pick<DOMRect, "width">>,
    activeFont?: string,
    maxVisibleLines?: number,
    requireLookahead = false,
    hardBreaks?: readonly number[],
): (string | undefined)[] {
    const lines: (string | undefined)[] = [];
    const lineLimit = maxVisibleLines !== undefined ? Math.min(rects.length, maxVisibleLines) : rects.length;
    if (lineLimit <= 0) return lines;
    const preservesNewlines =
        whiteSpace === "pre" ||
        whiteSpace === "pre-wrap" ||
        whiteSpace === "pre-line" ||
        whiteSpace === "break-spaces";
    const preservesSpaces =
        whiteSpace === "pre" ||
        whiteSpace === "pre-wrap" ||
        whiteSpace === "break-spaces";
    let lineIdx = 0;
    let charDensity = estimateInitialCharDensity(activeFont ?? ctx.font);
    let hasMeasuredDensity = false;
    // Probe widths are valid only within this call, under one canvas shaping state.
    const widths = lineLimit > 2 && whiteSpace !== "pre" ? new Map<string, number>() : undefined;

    // A clipped preformatted block may contain thousands of untouched lines.
    // Scan only through the segments needed by the visible prefix.
    let start = 0;
    let breakIndex = 0;
    while (start <= content.length && lineIdx < lineLimit) {
        const newline = preservesNewlines ? content.indexOf("\n", start) : -1;
        const isLastSegment = newline === -1;
        // A soft wrap estimated one word too early must not shift every
        // later paragraph. Geometry fixes the final row of each hard line.
        const segmentEnd = isLastSegment ? rects.length : hardBreaks?.[breakIndex++];
        const end = isLastSegment ? content.length : newline;
        const rawSegment = content.slice(start, !isLastSegment && content.charCodeAt(end - 1) === 13 ? end - 1 : end);
        start = end + 1;
        const normalizedText = preservesSpaces
            ? rawSegment
            : rawSegment.replace(/[ \t\r\n]{2,}|[\t\r\n]/g, " ").replace(/^ | $/g, "");
        if (normalizedText.length === 0) {
            if (segmentEnd !== undefined && hardBreaks) lineIdx = segmentEnd;
            else if (rects[lineIdx] && rects[lineIdx]!.width <= 1) {
                lineIdx++;
            }
            continue;
        }
        if (whiteSpace === "pre" || (segmentEnd !== undefined && lineIdx === segmentEnd - 1)) {
            lines[lineIdx] = normalizedText;
            lineIdx++;
            continue;
        }
        const run = createTextRun(ctx, normalizedText, widths);
        const wordEnds = findWordEnds(normalizedText);
        const wordCount = wordEnds.length;
        let charCursor = 0;
        let wordIdx = 0;

        while (lineIdx < lineLimit && charCursor < normalizedText.length) {
            if (!preservesSpaces || charCursor > 0) {
                while (
                    charCursor < normalizedText.length &&
                    normalizedText.charCodeAt(charCursor) === 32
                ) {
                    charCursor++;
                }
            }
            if (charCursor >= normalizedText.length) break;
            const lineRect = rects[lineIdx]!;
            if (segmentEnd !== undefined && lineIdx === segmentEnd - 1) {
                lines[lineIdx] = normalizedText.slice(charCursor);
                lineIdx++;
                break;
            }
            while (wordIdx < wordCount && wordEnds[wordIdx]! <= charCursor) {
                wordIdx++;
            }
            const maxLineWidth = lineRect.width + 4;
            const lineCharStart = charCursor;
            if (wordIdx >= wordCount) {
                lines[lineIdx] = normalizedText.slice(lineCharStart);
                lineIdx++;
                break;
            }

            const lastWordIdx = wordCount - 1;
            const estLineChars = Math.max(1, Math.round(maxLineWidth / charDensity));
            const firstTokenEnd = wordEnds[wordIdx]!;
            let knownFitIdx = wordIdx - 1;
            let knownFitChars = 0;
            let knownFitWidth = 0;
            let knownOverIdx = wordCount;
            let knownOverChars = 0;
            let knownOverWidth = 0;

            if (firstTokenEnd - lineCharStart > Math.max(2, estLineChars * 1.5)) {
                const fastBreak = findCharBreakFromDensity(
                    run,
                    lineCharStart,
                    firstTokenEnd,
                    maxLineWidth,
                    charDensity,
                );
                charDensity = fastBreak.measuredDensity;
                hasMeasuredDensity = true;
                if (!fastBreak.fitEntireToken) {
                    lines[lineIdx] = normalizedText.slice(lineCharStart, fastBreak.charEnd);
                    charCursor = fastBreak.charEnd;
                    lineIdx++;
                    continue;
                }
                if (wordIdx === lastWordIdx) {
                    lines[lineIdx] = normalizedText.slice(lineCharStart, firstTokenEnd);
                    charCursor = firstTokenEnd;
                    wordIdx = lastWordIdx + 1;
                    lineIdx++;
                    continue;
                }
                knownFitIdx = wordIdx;
                knownFitChars = firstTokenEnd - lineCharStart;
                knownFitWidth = fastBreak.tokenWidth;
            }

            const targetEndChar =
                lineCharStart + estLineChars;
            let probeIdx =
                knownFitIdx >= wordIdx
                    ? Math.min(lastWordIdx, wordIdx + 1)
                    : targetEndChar >= wordEnds[lastWordIdx]!
                      ? lastWordIdx
                      : findWordIndexAtOrBeforeChar(wordEnds, wordIdx, lastWordIdx, targetEndChar);

            let prevBracketSpan = knownOverIdx - knownFitIdx;
            let slowShrinkSteps = 0;
            let expandStep = 1;

            const measureWordEnd = (candidateIdx: number): number => {
                const candidateEnd = wordEnds[candidateIdx]!;
                const width = run.measure(lineCharStart, candidateEnd);
                const measuredChars = candidateEnd - lineCharStart;
                if (width > 0 && measuredChars > 0) {
                    const localDensity = width / measuredChars;
                    charDensity = hasMeasuredDensity
                        ? charDensity * 0.25 + localDensity * 0.75
                        : localDensity;
                    hasMeasuredDensity = true;
                }
                return width;
            };

            if (knownFitIdx < wordIdx) {
                const initialWidth = measureWordEnd(probeIdx);
                if (initialWidth <= maxLineWidth) {
                    knownFitIdx = probeIdx;
                    knownFitChars = wordEnds[probeIdx]! - lineCharStart;
                    knownFitWidth = initialWidth;
                } else {
                    knownOverIdx = probeIdx;
                    knownOverChars = wordEnds[probeIdx]! - lineCharStart;
                    knownOverWidth = initialWidth;
                }
            }

            while (knownFitIdx + 1 < knownOverIdx) {
                if (knownOverIdx === wordIdx) break;
                const currentSpan = knownOverIdx - knownFitIdx;
                let nextIdx: number;

                if (knownFitIdx >= wordIdx && knownOverIdx < wordCount) {
                    if (slowShrinkSteps >= 2 || currentSpan <= 2 || knownOverWidth <= knownFitWidth) {
                        nextIdx = (knownFitIdx + knownOverIdx) >> 1;
                        slowShrinkSteps = 0;
                    } else {
                        const frac = (maxLineWidth - knownFitWidth) / (knownOverWidth - knownFitWidth);
                        const interpChar =
                            lineCharStart +
                            knownFitChars +
                            Math.floor(frac * (knownOverChars - knownFitChars));
                        const rawIdx = findWordIndexAtOrBeforeChar(
                            wordEnds,
                            knownFitIdx + 1,
                            knownOverIdx - 1,
                            interpChar,
                        );
                        nextIdx = Math.min(knownOverIdx - 1, Math.max(knownFitIdx + 1, rawIdx));
                    }
                } else if (knownFitIdx >= wordIdx) {
                    if (knownFitWidth > 0 && slowShrinkSteps < 2) {
                        const estEndChar =
                            lineCharStart +
                            Math.floor((knownFitChars * maxLineWidth) / knownFitWidth);
                        const rawIdx = findWordIndexAtOrBeforeChar(
                            wordEnds,
                            knownFitIdx + 1,
                            lastWordIdx,
                            estEndChar,
                        );
                        nextIdx = Math.min(lastWordIdx, Math.max(knownFitIdx + 1, rawIdx));
                    } else {
                        nextIdx = Math.min(lastWordIdx, knownFitIdx + expandStep);
                        expandStep <<= 1;
                    }
                } else {
                    if (knownOverWidth > 0 && slowShrinkSteps < 2) {
                        const estEndChar =
                            lineCharStart +
                            Math.max(1, Math.floor((knownOverChars * maxLineWidth) / knownOverWidth));
                        const rawIdx = findWordIndexAtOrBeforeChar(
                            wordEnds,
                            wordIdx,
                            knownOverIdx - 1,
                            estEndChar,
                        );
                        nextIdx = Math.min(knownOverIdx - 1, Math.max(wordIdx, rawIdx));
                    } else {
                        nextIdx = (wordIdx + knownOverIdx - 1) >> 1;
                        slowShrinkSteps = 0;
                    }
                }

                const nextWidth = measureWordEnd(nextIdx);
                if (nextWidth <= maxLineWidth) {
                    knownFitIdx = nextIdx;
                    knownFitChars = wordEnds[nextIdx]! - lineCharStart;
                    knownFitWidth = nextWidth;
                } else {
                    knownOverIdx = nextIdx;
                    knownOverChars = wordEnds[nextIdx]! - lineCharStart;
                    knownOverWidth = nextWidth;
                }

                const nextSpan = knownOverIdx - knownFitIdx;
                slowShrinkSteps = nextSpan * 3 > prevBracketSpan * 2 ? slowShrinkSteps + 1 : 0;
                prevBracketSpan = nextSpan;
            }

            if (knownFitIdx < wordIdx) {
                const firstWordEnd = wordEnds[wordIdx]!;
                if (firstWordEnd - lineCharStart > 1) {
                    const { charEnd, measuredDensity } = findCharBreakSecant(
                        run,
                        lineCharStart,
                        firstWordEnd,
                        knownOverWidth,
                        maxLineWidth,
                    );
                    charDensity = measuredDensity;
                    hasMeasuredDensity = true;
                    lines[lineIdx] = normalizedText.slice(lineCharStart, charEnd);
                    charCursor = charEnd;
                    lineIdx++;
                    continue;
                }
                knownFitIdx = wordIdx;
            }

            const lineEnd = wordEnds[knownFitIdx]!;
            lines[lineIdx] = normalizedText.slice(lineCharStart, lineEnd);
            charCursor = lineEnd;
            wordIdx = knownFitIdx + 1;
            lineIdx++;
        }
        if (segmentEnd !== undefined && hardBreaks) lineIdx = segmentEnd;
        if (requireLookahead && (lineIdx < lineLimit || charCursor >= normalizedText.length)) return [];
    }
    return lines;
}
