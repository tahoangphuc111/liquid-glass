import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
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
    },
    format: ["esm", "cjs"],
    dts: true,
    sourcemap: true,
    clean: true,
    treeshake: true,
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
        copyFileSync(path.resolve("src/styles.css"), path.join(distDir, "styles.css"));
        for (const clientFilePath of findClientBundleFiles(distDir)) {
            ensureUseClientDirective(clientFilePath);
        }
    },
});
