// Local headless Chrome. Time synchronous JS and DOM work separately from layout,
// painting and asynchronous cleanup. Supply any number of dist/index.js builds.
import assert from "node:assert/strict";
import { build } from "esbuild";
import { gzipSync } from "node:zlib";
import { launchChrome } from "./browser.mjs";

const browser = await launchChrome();
console.log("Chrome", browser.version());
try {
    for (const file of process.argv.length > 2 ? process.argv.slice(2) : ["dist/index.js"]) {
        const bundle = await build({
            entryPoints: [file], write: false, bundle: true, minify: true, globalName: "glass",
        });
        const js = bundle.outputFiles[0];
        console.log(file, "minified", js.contents.length, "gzip", gzipSync(js.contents).length);
        const page = await browser.newPage();
        const errors = [];
        page.on("pageerror", e => errors.push(String(e)));
        await page.setContent('<main style="width:200px;height:100px;background:blue"></main>');
        await page.addScriptTag({ content: js.text });
        const timings = await page.evaluate(async () => {
            const api = window.glass;
            const results = [];
            const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
            const measure = async (name, setup) => {
                const samples = [];
                for (let iteration = -3; iteration < 11; ++iteration) {
                    const { run, finish } = await setup();
                    const start = performance.now();
                    run();
                    const elapsed = performance.now() - start;
                    await finish?.();
                    if (iteration >= 0) samples.push(elapsed);
                }
                samples.sort((a, b) => a - b);
                results.push([name, samples[5].toFixed(2), samples[9].toFixed(2)]);
            };
            if (api.isWasmReady()) throw new Error("Expected deferred WASM initialization");
            await measure("cancel/16000", () => {
                const handles = Array.from({ length: 16000 }, () => api.onWasmReady(() => {}));
                return { run() { for (let i = handles.length - 1; i >= 0; --i) handles[i](); } };
            });
            const source = document.querySelector("main");
            await measure("leases/2048", async () => {
                const leases = Array.from({ length: 2048 }, () => api.acquireSharedSceneCapture(source, () => 1));
                await frame();
                if (leases[0].canvas?.width !== 200) throw new Error("Real capture failed");
                return {
                    run() {
                        for (const lease of leases) lease.setActive(false);
                        for (const lease of leases) lease.setActive(true);
                        for (const lease of leases) lease.destroy();
                    },
                    finish() { if (leases[0].canvas) throw new Error("Canvas retained"); },
                };
            });
            for (const change of [true, false]) {
                await measure("vars/256/" + (change ? "change" : "repeat"), () => {
                    const el = document.body.appendChild(document.createElement("div"));
                    const vars = n => Object.fromEntries(Array.from({ length: 256 }, (_, i) => ["--v" + i, n]));
                    const item = api.glassEffect(el, { engine: "css", css: vars(1), injectStyles: false });
                    const css = vars(change ? 2 : 1);
                    return {
                        run() { item.update({ css }); },
                        finish() {
                            if (el.style.getPropertyValue("--v255") !== String(css["--v255"])) throw new Error("Incorrect CSS");
                            item.destroy();
                            el.remove();
                        },
                    };
                });
            }
            return results;
        });
        console.log("name, median ms, p90 ms", timings);
        const session = await page.context().newCDPSession(page);
        for (let batch = 0; batch <= 3; ++batch) {
            await page.evaluate(async () => {
                for (let i = 0; i < 250; i++) {
                    const el = document.body.appendChild(document.createElement("button"));
                    const card = window.glass.createLiquidGlass(el, { engine: "css", interactive: true });
                    card.update({ radius: 4 });
                    card.destroy();
                    el.remove();
                }
                await new Promise(resolve => requestAnimationFrame(resolve));
            });
            await session.send("HeapProfiler.collectGarbage");
            const { usedSize } = await session.send("Runtime.getHeapUsage");
            const dom = await session.send("Memory.getDOMCounters");
            console.log("mounts", 250 * (batch + 1), "heap", usedSize, dom);
        }
        assert.deepEqual(errors, []);
        await page.close();
    }
} finally {
    await browser.close();
}
