import { readFileSync } from "node:fs";
import path from "node:path";
import { defineConfig } from "vitest/config";
import { compactCssSafely } from "./scripts/build-packaging.js";

export default defineConfig({
    plugins: [
        {
            name: "vitest-raw-css",
            enforce: "pre",
            resolveId(source, importer) {
                if (!source.endsWith(".css?raw") || !importer) return null;
                const cleanPath = source.slice(0, -"?raw".length);
                return `\0raw-css:${path.resolve(path.dirname(importer), cleanPath)}.js`;
            },
            load(id) {
                if (!id.startsWith("\0raw-css:")) return null;
                const filePath = id.slice("\0raw-css:".length, -".js".length);
                const compactedCss = compactCssSafely(readFileSync(filePath, "utf8"));
                return `export default ${JSON.stringify(compactedCss)};`;
            },
        },
    ],
    test: {
        environment: "jsdom",
        globals: false,
        include: ["tests/**/*.test.{ts,tsx}"],
    },
});
