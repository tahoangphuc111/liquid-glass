import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const CLIENT_ENTRY_FILES = [
    "react/index.js",
    "react/index.cjs",
    "next/index.js",
    "next/index.cjs",
];

const CLIENT_CHUNK_FILE_PATTERN = /^chunk-.*\.(?:js|cjs)$/;
const REACT_IMPORT_PATTERN =
    /\bfrom\s+["']react(?:\/[^"']*)?["']|\brequire\(\s*["']react(?:\/[^"']*)?["']\s*\)/;
const USE_CLIENT_DIRECTIVE_PATTERN = /^(?:\uFEFF)?\s*["']use client["'];?(?:\r?\n|$)/;
const CSS_IDENT_CHAR_PATTERN = /[A-Za-z0-9_-]/;
const CSS_PREV_TOKEN_CHAR_PATTERN = /[A-Za-z0-9_%-]/;
const CSS_NEXT_TOKEN_CHAR_PATTERN = /[A-Za-z0-9_-]/;

export function shiftSourceMapLinesByOne(sourceMapContent: string): string {
    const sourceMap = JSON.parse(sourceMapContent) as { mappings?: unknown };
    if (typeof sourceMap.mappings === "string") {
        sourceMap.mappings = `;${sourceMap.mappings}`;
    }
    return JSON.stringify(sourceMap);
}

export function isReactClientChunk(content: string): boolean {
    return REACT_IMPORT_PATTERN.test(content);
}

export function findClientBundleFiles(distDir: string): string[] {
    const clientFiles = new Set<string>();
    for (const relativePath of CLIENT_ENTRY_FILES) {
        const entryPath = path.join(distDir, relativePath);
        if (existsSync(entryPath)) {
            clientFiles.add(entryPath);
        }
    }
    if (existsSync(distDir)) {
        for (const entry of readdirSync(distDir, { withFileTypes: true })) {
            if (!entry.isFile() || !CLIENT_CHUNK_FILE_PATTERN.test(entry.name)) {
                continue;
            }
            const chunkPath = path.join(distDir, entry.name);
            const chunkContent = readFileSync(chunkPath, "utf8");
            if (isReactClientChunk(chunkContent)) {
                clientFiles.add(chunkPath);
            }
        }
    }
    return Array.from(clientFiles);
}

export function ensureUseClientDirective(filePath: string): boolean {
    const content = readFileSync(filePath, "utf8");
    if (USE_CLIENT_DIRECTIVE_PATTERN.test(content)) {
        return false;
    }
    writeFileSync(filePath, `"use client";\n${content}`, "utf8");
    const sourceMapPath = `${filePath}.map`;
    if (existsSync(sourceMapPath)) {
        const sourceMapContent = readFileSync(sourceMapPath, "utf8");
        writeFileSync(sourceMapPath, shiftSourceMapLinesByOne(sourceMapContent), "utf8");
    }
    return true;
}

function isUnquotedUrlStart(source: string, index: number): boolean {
    if (index + 3 >= source.length) return false;
    if (source.slice(index, index + 4).toLowerCase() !== "url(") return false;
    if (index > 0 && CSS_IDENT_CHAR_PATTERN.test(source[index - 1]!)) return false;

    let lookahead = index + 4;
    while (lookahead < source.length && /\s/.test(source[lookahead]!)) {
        lookahead += 1;
    }
    if (lookahead >= source.length) return false;
    const firstTokenChar = source[lookahead]!;
    return firstTokenChar !== '"' && firstTokenChar !== "'";
}

export function stripCssCommentsSafely(source: string): string {
    const output: string[] = [];
    const length = source.length;
    let index = 0;

    while (index < length) {
        const currentChar = source[index]!;

        if (currentChar === '"' || currentChar === "'") {
            const quoteChar = currentChar;
            output.push(quoteChar);
            index += 1;
            while (index < length) {
                const stringChar = source[index]!;
                if (stringChar === "\\" && index + 1 < length) {
                    output.push(stringChar, source[index + 1]!);
                    index += 2;
                    continue;
                }
                output.push(stringChar);
                index += 1;
                if (stringChar === quoteChar) {
                    break;
                }
            }
            continue;
        }

        if (isUnquotedUrlStart(source, index)) {
            output.push(source.slice(index, index + 4));
            index += 4;
            while (index < length) {
                const urlChar = source[index]!;
                if (urlChar === "\\" && index + 1 < length) {
                    output.push(urlChar, source[index + 1]!);
                    index += 2;
                    continue;
                }
                output.push(urlChar);
                index += 1;
                if (urlChar === ")") {
                    break;
                }
            }
            continue;
        }

        if (currentChar === "/" && index + 1 < length && source[index + 1] === "*") {
            const previousChunk = output.length > 0 ? output[output.length - 1]! : "";
            const previousChar =
                previousChunk.length > 0 ? previousChunk[previousChunk.length - 1]! : "";
            index += 2;
            while (index < length) {
                if (source[index] === "*" && index + 1 < length && source[index + 1] === "/") {
                    index += 2;
                    break;
                }
                index += 1;
            }
            const nextChar = index < length ? source[index]! : "";
            const needsSeparator =
                Boolean(previousChar && nextChar) &&
                ((CSS_PREV_TOKEN_CHAR_PATTERN.test(previousChar) &&
                    CSS_NEXT_TOKEN_CHAR_PATTERN.test(nextChar)) ||
                    (/[0-9]/.test(previousChar) && nextChar === "."));
            if (needsSeparator) {
                output.push(" ");
            }
            continue;
        }

        output.push(currentChar);
        index += 1;
    }

    return output.join("");
}

export function compactCssSafely(source: string): string {
    return stripCssCommentsSafely(source)
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0)
        .join("\n");
}
