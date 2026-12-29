import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { defineConfig } from "tsup";
import {
    compactCssSafely,
    ensureUseClientDirective,
    findClientBundleFiles,
} from "./scripts/build-packaging.js";

const rawCssPlugin = {
    name: "raw-css",
    setup(build: {
        onResolve: (
            options: { filter: RegExp },
            callback: (args: { path: string; resolveDir: string }) => {
                path: string;
                namespace: string;
                pluginData: { filePath: string };
            },
        ) => void;
        onLoad: (
            options: { filter: RegExp; namespace: string },
            callback: (args: { pluginData?: { filePath: string } }) => {
                contents: string;
                loader: "js";
                watchFiles: string[];
            },
        ) => void;
    }) {
        build.onResolve({ filter: /\.css\?raw$/ }, (args) => {
            const cleanPath = args.path.slice(0, -"?raw".length);
            const filePath = path.resolve(args.resolveDir, cleanPath);
            return {
                path: `${filePath}.raw-inline`,
                namespace: "raw-css",
                pluginData: { filePath },
            };
        });
        build.onLoad({ filter: /.*/, namespace: "raw-css" }, (args) => {
            const filePath = args.pluginData!.filePath;
            const css = readFileSync(filePath, "utf8");
            return {
                contents: `export default ${JSON.stringify(compactCssSafely(css))};`,
                loader: "js",
                watchFiles: [filePath],
            };
        });
    },
};

export default defineConfig({
    entry: {
        index: "src/index.ts",
        "react/index": "src/react/index.ts",
        "next/index": "src/next/index.ts",
        "vue/index": "src/vue/index.ts",
        "svelte/index": "src/svelte/index.ts",
        "alpine/index": "src/alpine/index.ts",
        "ssr/index": "src/ssr/index.ts",
        "capture/index": "src/capture/index.ts",
        "wasm/index": "src/wasm/index.ts",
        "motion/index": "src/motion/index.ts",
        "optics/index": "src/optics/index.ts",
        "color/index": "src/color/index.ts",
        "diagnostics/index": "src/diagnostics/index.ts",
    },
    format: ["esm", "cjs"],
    dts: true,
    sourcemap: true,
    clean: true,
    treeshake: {
        // tsup feeds each split file to Rollup separately. Match package.json
        // for generated chunks while keeping root setup and external imports.
        moduleSideEffects: (id, external) => !external || !/^(?:\.\.?\/)+chunk-[\w-]+\.js$/.test(id),
    },
    splitting: true,
    target: "es2022",
    external: ["next", "react", "react-dom", "react/jsx-runtime", "vue"],
    esbuildPlugins: [rawCssPlugin],
    esbuildOptions(options) {
        options.jsx = "automatic";
    },
    async onSuccess() {
        const distDir = path.resolve("dist");
        mkdirSync(distDir, { recursive: true });
        const liteCss = readFileSync("src/lite.css", "utf8");
        writeFileSync(path.join(distDir, "lite.css"), compactCssSafely(liteCss));
        writeFileSync(path.join(distDir, "styles.css"), readFileSync("src/styles.css", "utf8") + liteCss);
        for (const clientFilePath of findClientBundleFiles(distDir)) {
            ensureUseClientDirective(clientFilePath);
        }
    },
});
