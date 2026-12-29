import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { LIQUID_GLASS_STYLES } from "../src/index.js";
import {
    compactCssSafely,
    ensureUseClientDirective,
    findClientBundleFiles,
    isReactClientChunk,
    shiftSourceMapLinesByOne,
} from "../scripts/build-packaging.js";

describe("Build packaging helpers", () => {
    it("strips CSS comments safely without corrupting strings, escapes, or url() tokens", () => {
        const inputCss = [
            "/* Banner comment */",
            ".lg-test {",
            '    content: "/* preserved double */ \\" /* still inside */ \\\\"; /* trailing */',
            "    --single: '/* preserved single */ \\' /* still single */';",
            "    background: url(https://cdn.example.com/a/*keep*/b.svg);",
            "    mask-image: URL(  https://cdn.example.com/x\\)/*still-url*/y.svg  );",
            '    --quoted-url: url("https://cdn.example.com/q/*keep*/.svg");',
            "    /* multi-line",
            "       block comment */",
            "    margin: 10px/*gap*/20px;",
            "    padding: 0;/*after-semi*/",
            "}",
            ".card/*no-descendant*/.active {",
            "    color: red;",
            "}",
            "div/*no-space*/#hero {",
            "    opacity: 1;",
            "}",
            "/* unterminated comment at end",
        ].join("\n");

        const compacted = compactCssSafely(inputCss);

        expect(compacted).not.toContain("Banner comment");
        expect(compacted).not.toContain("trailing");
        expect(compacted).not.toContain("multi-line");
        expect(compacted).not.toContain("after-semi");
        expect(compacted).not.toContain("unterminated comment");

        expect(compacted).toContain(
            'content: "/* preserved double */ \\" /* still inside */ \\\\";',
        );
        expect(compacted).toContain("--single: '/* preserved single */ \\' /* still single */';");
        expect(compacted).toContain("background: url(https://cdn.example.com/a/*keep*/b.svg);");
        expect(compacted).toContain(
            "mask-image: URL(  https://cdn.example.com/x\\)/*still-url*/y.svg  );",
        );
        expect(compacted).toContain(
            '--quoted-url: url("https://cdn.example.com/q/*keep*/.svg");',
        );
        expect(compacted).toContain("margin: 10px 20px;");
        expect(compacted).toContain("padding: 0;");
        expect(compacted).toContain(".card.active {");
        expect(compacted).toContain("div#hero {");
    });

    it("keeps Vitest LIQUID_GLASS_STYLES in exact parity with tsup CSS compaction", () => {
        const core = compactCssSafely(readFileSync("src/styles.css", "utf8"));
        const lite = compactCssSafely(readFileSync("src/lite.css", "utf8"));
        expect(LIQUID_GLASS_STYLES).toBe(core + lite);
        expect(lite).toContain("[data-lg-lite]");
        expect(lite).not.toMatch(/@import|url\(|blur\(|mask-image|--lg-styles-loaded/);
    });

    it("detects React client chunks and ignores core non-React chunks", () => {
        expect(isReactClientChunk("import { useEffect } from 'react';\n")).toBe(true);
        expect(isReactClientChunk('import { jsx } from "react/jsx-runtime";\n')).toBe(true);
        expect(isReactClientChunk("var react = require('react');\n")).toBe(true);
        expect(isReactClientChunk('var runtime = require("react/jsx-runtime");\n')).toBe(true);
        expect(isReactClientChunk("import { defineComponent } from 'vue';\n")).toBe(false);
        expect(isReactClientChunk("export function createLiquidGlass() {}\n")).toBe(false);
    });

    it("shifts source map VLQ mappings by one line when prepending use client and stays idempotent", () => {
        const tempDistDir = mkdtempSync(path.join(os.tmpdir(), "liquid-glass-pack-"));
        try {
            mkdirSync(path.join(tempDistDir, "react"), { recursive: true });
            mkdirSync(path.join(tempDistDir, "next"), { recursive: true });

            const writeBundleWithMap = (relativePath: string, code: string, mappings: string) => {
                const fullPath = path.join(tempDistDir, relativePath);
                writeFileSync(fullPath, code, "utf8");
                writeFileSync(
                    `${fullPath}.map`,
                    JSON.stringify({
                        version: 3,
                        file: path.basename(relativePath),
                        sources: ["../src/example.ts"],
                        names: ["Example"],
                        mappings,
                    }),
                    "utf8",
                );
                return fullPath;
            };

            const reactEntry = writeBundleWithMap(
                "react/index.js",
                "import { LiquidGlass } from '../chunk-REACT1.js';\nexport { LiquidGlass };\n",
                "AAAA;AACA",
            );
            const reactCjs = writeBundleWithMap(
                "react/index.cjs",
                "'use strict';\nvar react = require('react');\n",
                ";AAAA",
            );
            const nextEntry = writeBundleWithMap(
                "next/index.js",
                "export { LiquidGlass } from '../chunk-REACT1.js';\n",
                "AAAA",
            );
            const nextCjs = writeBundleWithMap(
                "next/index.cjs",
                "'use strict';\nvar react = require('react');\n",
                ";AAAA",
            );
            const reactEsmChunk = writeBundleWithMap(
                "chunk-REACT1.js",
                "import { createContext } from 'react';\nexport var Ctx = createContext(null);\n",
                ";AACA",
            );
            const reactCjsChunk = writeBundleWithMap(
                "chunk-REACT2.cjs",
                "'use strict';\nvar react = require('react');\nexports.Ctx = react.createContext(null);\n",
                ";;AACA",
            );
            const coreEsmChunk = writeBundleWithMap(
                "chunk-CORE1.js",
                "export function resolveSurfaceId() { return 0; }\n",
                "AAAA",
            );
            const coreCjsChunk = writeBundleWithMap(
                "chunk-CORE2.cjs",
                "'use strict';\nexports.resolveSurfaceId = () => 0;\n",
                ";AAAA",
            );

            const discovered = findClientBundleFiles(tempDistDir);
            expect(discovered).toHaveLength(6);
            expect(discovered).toContain(reactEntry);
            expect(discovered).toContain(reactCjs);
            expect(discovered).toContain(nextEntry);
            expect(discovered).toContain(nextCjs);
            expect(discovered).toContain(reactEsmChunk);
            expect(discovered).toContain(reactCjsChunk);
            expect(discovered).not.toContain(coreEsmChunk);
            expect(discovered).not.toContain(coreCjsChunk);

            for (const clientFilePath of discovered) {
                expect(ensureUseClientDirective(clientFilePath)).toBe(true);
                expect(readFileSync(clientFilePath, "utf8").startsWith('"use client";\n')).toBe(
                    true,
                );
            }

            const shiftedReactMap = JSON.parse(readFileSync(`${reactEntry}.map`, "utf8")) as {
                mappings: string;
                sources: string[];
                names: string[];
            };
            expect(shiftedReactMap.mappings).toBe(";AAAA;AACA");
            expect(shiftedReactMap.sources).toEqual(["../src/example.ts"]);
            expect(shiftedReactMap.names).toEqual(["Example"]);

            const shiftedChunkMap = JSON.parse(readFileSync(`${reactEsmChunk}.map`, "utf8")) as {
                mappings: string;
            };
            expect(shiftedChunkMap.mappings).toBe(";;AACA");

            const coreChunkMap = JSON.parse(readFileSync(`${coreEsmChunk}.map`, "utf8")) as {
                mappings: string;
            };
            expect(coreChunkMap.mappings).toBe("AAAA");

            expect(ensureUseClientDirective(reactEntry)).toBe(false);
            expect(readFileSync(reactEntry, "utf8").startsWith('"use client";\nimport')).toBe(true);
            const idempotentMap = JSON.parse(readFileSync(`${reactEntry}.map`, "utf8")) as {
                mappings: string;
            };
            expect(idempotentMap.mappings).toBe(";AAAA;AACA");

            const singleQuotedFile = writeBundleWithMap(
                "chunk-ALREADY.js",
                "'use client';\nimport { useRef } from 'react';\n",
                ";AAAA",
            );
            expect(ensureUseClientDirective(singleQuotedFile)).toBe(false);
            expect(
                (JSON.parse(readFileSync(`${singleQuotedFile}.map`, "utf8")) as { mappings: string })
                    .mappings,
            ).toBe(";AAAA");

            expect(
                JSON.parse(
                    shiftSourceMapLinesByOne(JSON.stringify({ version: 3, mappings: "AACA,IAAI" })),
                ),
            ).toEqual({
                version: 3,
                mappings: ";AACA,IAAI",
            });
        } finally {
            rmSync(tempDistDir, { recursive: true, force: true });
        }
    });
});
