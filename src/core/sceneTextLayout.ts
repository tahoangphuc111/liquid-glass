const MAX_CACHED_TEXT_LAYOUTS = 1024;
const MAX_CACHED_TEXT_LENGTH = 2048;
const MAX_CACHED_TEXT_LINES = 32;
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
    computedLineCount: number;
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
    rects: DOMRectList,
    activeFont?: string,
    activeLetterSpacing?: string | null,
    maxVisibleLines?: number,
): readonly (string | undefined)[] {
    const neededLineCount =
        maxVisibleLines !== undefined ? Math.min(rects.length, maxVisibleLines) : rects.length;
    if (neededLineCount <= 0) return [];
    if (!layouts || text.length > MAX_CACHED_TEXT_LENGTH || rects.length > MAX_CACHED_TEXT_LINES) {
        return layoutWrappedText(ctx, text, whiteSpace, rects, activeFont, neededLineCount);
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
        cached.computedLineCount >= neededLineCount &&
        cached.text === text &&
        cached.whiteSpace === whiteSpace &&
        cached.font === font &&
        cached.letterSpacing === letterSpacing &&
        cached.widths.length === rects.length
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

    const lines = layoutWrappedText(ctx, text, whiteSpace, rects, font, neededLineCount);
    const widths = new Array<number>(rects.length);
    for (let index = 0; index < rects.length; index++) {
        widths[index] = rects[index]!.width;
    }
    entries.set(nodeId, {
        text,
        whiteSpace,
        font,
        letterSpacing,
        widths,
        lines,
        computedLineCount: neededLineCount,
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

function findCharBreakSecant(
    ctx: CanvasRenderingContext2D,
    normalizedText: string,
    lineCharStart: number,
    tokenEnd: number,
    tokenWidth: number,
    maxLineWidth: number,
    initialFitEnd = lineCharStart + 1,
    initialFitWidth = -1,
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

    while (fitEnd < overEnd) {
        const currentSpan = overEnd - fitEnd;
        let probeEnd: number;
        if (slowSteps >= 2 || currentSpan <= 2) {
            probeEnd = (fitEnd + overEnd) >> 1;
            if (fitWidth >= 0 && probeEnd === fitEnd) probeEnd = fitEnd + 1;
            slowSteps = 0;
        } else if (fitWidth >= 0 && overWidth > fitWidth) {
            const frac = (maxLineWidth - fitWidth) / (overWidth - fitWidth);
            const interp = lineCharStart + fitChars + Math.floor(frac * (overChars - fitChars));
            probeEnd = Math.min(overEnd - 1, Math.max(fitEnd + 1, interp));
        } else if (overWidth > 0) {
            const estChars = Math.max(1, Math.floor((overChars * maxLineWidth) / overWidth));
            probeEnd = Math.min(overEnd - 1, Math.max(fitEnd, lineCharStart + estChars));
        } else {
            probeEnd = (fitEnd + overEnd) >> 1;
        }

        const probeChars = probeEnd - lineCharStart;
        const probeWidth = ctx.measureText(normalizedText.slice(lineCharStart, probeEnd)).width;
        if (probeWidth > 0 && probeChars > 0) {
            measuredDensity = probeWidth / probeChars;
        }
        if (probeWidth <= maxLineWidth) {
            fitEnd = probeEnd;
            fitChars = probeChars;
            fitWidth = probeWidth;
            if (fitEnd + 1 >= overEnd) break;
        } else {
            if (probeEnd <= lineCharStart + 1) {
                fitEnd = lineCharStart + 1;
                break;
            }
            overEnd = probeEnd;
            overChars = probeChars;
            overWidth = probeWidth;
            if (fitWidth >= 0 && fitEnd + 1 >= overEnd) break;
        }

        const nextSpan = overEnd - fitEnd;
        slowSteps = nextSpan * 3 > prevSpan * 2 ? slowSteps + 1 : 0;
        prevSpan = nextSpan;
    }

    if (fitEnd > lineCharStart && fitEnd < tokenEnd) {
        const prevCode = normalizedText.charCodeAt(fitEnd - 1);
        const nextCode = normalizedText.charCodeAt(fitEnd);
        if (
            prevCode >= 0xd800 &&
            prevCode <= 0xdbff &&
            nextCode >= 0xdc00 &&
            nextCode <= 0xdfff
        ) {
            fitEnd =
                fitEnd > lineCharStart + 1
                    ? fitEnd - 1
                    : Math.min(tokenEnd, fitEnd + 1);
        }
    }
    return { charEnd: fitEnd, measuredDensity };
}

function adjustSurrogateBoundary(text: string, lineCharStart: number, tokenEnd: number, candidateEnd: number): number {
    if (candidateEnd > lineCharStart && candidateEnd < tokenEnd) {
        const prevCode = text.charCodeAt(candidateEnd - 1);
        const nextCode = text.charCodeAt(candidateEnd);
        if (prevCode >= 0xd800 && prevCode <= 0xdbff && nextCode >= 0xdc00 && nextCode <= 0xdfff) {
            return candidateEnd > lineCharStart + 1 ? candidateEnd - 1 : Math.min(tokenEnd, candidateEnd + 1);
        }
    }
    return candidateEnd;
}

function findCharBreakFromDensity(
    ctx: CanvasRenderingContext2D,
    normalizedText: string,
    lineCharStart: number,
    tokenEnd: number,
    maxLineWidth: number,
    charDensity: number,
): { charEnd: number; measuredDensity: number; fitEntireToken: boolean; tokenWidth: number } {
    const estChars = Math.max(1, Math.round(maxLineWidth / Math.max(1, charDensity)));
    const initialEnd = adjustSurrogateBoundary(
        normalizedText,
        lineCharStart,
        tokenEnd,
        Math.min(tokenEnd, lineCharStart + estChars),
    );
    const initialWidth = ctx.measureText(normalizedText.slice(lineCharStart, initialEnd)).width;
    const initialChars = initialEnd - lineCharStart;
    let measuredDensity = initialWidth > 0 && initialChars > 0 ? initialWidth / initialChars : charDensity;

    if (initialWidth > maxLineWidth) {
        if (initialEnd <= lineCharStart + 1) {
            return { charEnd: initialEnd, measuredDensity, fitEntireToken: false, tokenWidth: initialWidth };
        }
        const secant = findCharBreakSecant(
            ctx,
            normalizedText,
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
        const probeEnd = adjustSurrogateBoundary(
            normalizedText,
            lineCharStart,
            tokenEnd,
            Math.min(tokenEnd, Math.max(estTarget, fitEnd + expandStep)),
        );
        const probeWidth = ctx.measureText(normalizedText.slice(lineCharStart, probeEnd)).width;
        const probeChars = probeEnd - lineCharStart;
        if (probeWidth > 0 && probeChars > 0) {
            measuredDensity = probeWidth / probeChars;
        }
        if (probeWidth > maxLineWidth) {
            if (fitEnd + 1 >= probeEnd) {
                return { charEnd: fitEnd, measuredDensity, fitEntireToken: false, tokenWidth: probeWidth };
            }
            const secant = findCharBreakSecant(
                ctx,
                normalizedText,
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

function layoutWrappedText(
    ctx: CanvasRenderingContext2D,
    content: string,
    whiteSpace: string,
    rects: DOMRectList,
    activeFont?: string,
    maxVisibleLines?: number,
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
    const segments =
        preservesNewlines && content.includes("\n")
            ? content.split(/\r?\n/)
            : [content];
    let lineIdx = 0;
    let charDensity = estimateInitialCharDensity(activeFont ?? ctx.font);
    let hasMeasuredDensity = false;

    for (let segIdx = 0; segIdx < segments.length && lineIdx < lineLimit; segIdx++) {
        const rawSegment = segments[segIdx]!;
        const normalizedText = preservesSpaces
            ? rawSegment
            : rawSegment.replace(/\s+/g, " ").trim();
        const isLastSegment = segIdx === segments.length - 1;
        if (normalizedText.length === 0) {
            if (rects[lineIdx] && rects[lineIdx]!.width <= 1) {
                lineIdx++;
            }
            continue;
        }
        if (whiteSpace === "pre" || (isLastSegment && lineIdx === rects.length - 1)) {
            lines[lineIdx] = normalizedText;
            lineIdx++;
            continue;
        }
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
            if (isLastSegment && lineIdx === rects.length - 1) {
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
                    ctx,
                    normalizedText,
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
                const width = ctx.measureText(
                    normalizedText.slice(lineCharStart, candidateEnd),
                ).width;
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
                        ctx,
                        normalizedText,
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
    }
    return lines;
}
