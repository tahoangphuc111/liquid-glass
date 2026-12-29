// Count encoded bytes held by live browser object URLs, independently of cache statistics.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { build } from "esbuild";
import { launchChrome } from "./browser.mjs";

const browser = await launchChrome();
try {
    for (const root of process.argv.length > 2 ? process.argv.slice(2) : ["."]) {
        const { outputFiles } = await build({
            stdin: {
                resolveDir: resolve(root, "src/core"),
                contents: `
                    export { DEFAULT_GLASS_CONFIG, SVG_NS } from "./config";
                    export { acquireSharedFilter, releaseSharedFilter, sharedFilters } from "./filter";
                    export { getDisplacementCacheStats, initWasmSimdModule, onWasmReady } from "./wasm";
                    export { destroyLiquidGlass } from "./engine";
                `,
            },
            loader: { ".css": "text" }, write: false, bundle: true, globalName: "glass",
        });
        const page = await browser.newPage();
        const errors = [];
        page.on("pageerror", error => errors.push(error));
        await page.addScriptTag({ content: outputFiles[0].text });
        const data = await page.evaluate(async () => {
            Object.defineProperty(navigator, "deviceMemory", { value: 4 });
            const live = new Map();
            let created = 0, revoked = 0, decoded = 0;
            const make = URL.createObjectURL.bind(URL);
            const drop = URL.revokeObjectURL.bind(URL);
            URL.createObjectURL = blob => {
                const url = make(blob);
                created++;
                live.set(url, blob.size);
                return url;
            };
            URL.revokeObjectURL = url => {
                revoked++;
                live.delete(url);
                drop(url);
            };
            const svg = document.createElementNS(glass.SVG_NS, "svg");
            const svgDefs = svg.appendChild(document.createElementNS(glass.SVG_NS, "defs"));
            document.body.append(svg);
            glass.initWasmSimdModule();
            await new Promise(resolve => glass.onWasmReady(resolve));
            for (let i = 1; i <= 80; i++) {
                const record = glass.acquireSharedFilter({
                    sharedKey: String(i), config: glass.DEFAULT_GLASS_CONFIG, w: 400, h: 320, radius: i,
                    surface: "convex_squircle", rasterScale: 1, mapScale: 1, halfMinDim: 160, svgDefs,
                });
                await record.readyPromise;
                if (record.ready) decoded++;
                glass.releaseSharedFilter(record.key, record);
            }
            const deadline = performance.now() + 12000;
            while (glass.sharedFilters.size && performance.now() < deadline) {
                await new Promise(resolve => setTimeout(resolve, 100));
            }
            const result = {
                created, revoked, decoded, live: live.size,
                bytes: [...live.values()].reduce((sum, n) => sum + n, 0),
                filters: glass.sharedFilters.size, cache: glass.getDisplacementCacheStats(),
            };
            glass.destroyLiquidGlass();
            return { ...result, remaining: live.size, totalRevoked: revoked };
        });
        console.log(browser.version(), root, data);
        assert.equal(data.decoded, 80);
        assert.equal(data.filters, 0);
        assert.equal(data.remaining, 0);
        assert.equal(data.totalRevoked, data.created);
        if (resolve(root) === resolve(".")) assert.equal(data.bytes, data.cache.bytes);
        assert.deepEqual(errors, []);
        await page.close();
    }
} finally {
    await browser.close();
}
