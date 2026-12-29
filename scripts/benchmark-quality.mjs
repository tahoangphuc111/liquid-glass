// Compare layout and paint work during lease churn. Drive RAF manually to
// isolate synchronous work. Each sample checks size, content and cleanup.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { build } from "esbuild";
import { webkit } from "playwright-core";
import { launchChrome } from "./browser.mjs";

const args = process.argv.slice(2);
const roots = args.filter(arg => !arg.startsWith("--"));
const browser = args.includes("--webkit") ? await webkit.launch() : await launchChrome();
try {
    console.log(browser.browserType().name(), browser.version());
    for (const root of roots.length ? roots : ["."]) {
        const bundle = await build({
            entryPoints: [resolve(root, "src/core/sceneCapture.ts")],
            bundle: true, write: false, loader: { ".css": "text" }, globalName: "glass",
        });
        const page = await browser.newPage();
        const errors = [];
        page.on("pageerror", error => errors.push(String(error)));
        page.on("console", message => {
            if (message.type() === "error") errors.push(message.text());
        });
        await page.addScriptTag({ content: bundle.outputFiles[0].text });
        const rows = await page.evaluate(() => {
            const frames = new Map();
            let id = 0;
            window.requestAnimationFrame = fn => (frames.set(++id, fn), id);
            window.cancelAnimationFrame = token => frames.delete(token);
            function flush() {
                const batch = Array.from(frames.values());
                frames.clear();
                for (const fn of batch) fn(performance.now());
            }
            const result = [];
            for (const children of [0, 32, 256]) {
                const source = document.body.appendChild(document.createElement("main"));
                source.style.cssText = "width:200px;height:100px;background:blue";
                source.innerHTML = '<div style="float:left;width:4px;height:4px;background:red"></div>'.repeat(children);
                let layouts = 0;
                const rect = source.getBoundingClientRect.bind(source);
                source.getBoundingClientRect = () => { layouts++; return rect(); };
                const { texWidth } = glass.resolveCaptureDimensions(200, 100, undefined, 12);
                const owner = glass.acquireSharedSceneCapture(source, () => ({ radius: 12 }));
                let paints = 0;
                owner.subscribe(() => { paints++; });
                flush();
                for (const dirty of [false, true]) {
                    const samples = [];
                    for (let rep = -2; rep < 9; rep++) {
                        paints = layouts = 0;
                        const start = performance.now();
                        for (let i = 0; i < 8; i++) {
                            const low = glass.acquireSharedSceneCapture(source, () => 0.5);
                            if (dirty) owner.scheduleCapture();
                            flush();
                            low.destroy();
                            flush();
                        }
                        const elapsed = performance.now() - start;
                        if (rep >= 0) samples.push(elapsed);
                        const canvas = owner.canvas;
                        const pixel = canvas.getContext("2d").getImageData(0, 0, 1, 1).data;
                        if (canvas.width !== texWidth || pixel[children ? 0 : 2] !== 255 ||
                            pixel[3] !== 255 || (dirty && paints < 8)) throw new Error("Stale or incorrect capture");
                    }
                    samples.sort((a, b) => a - b);
                    result.push({ children, dirty, medianMs: samples[4].toFixed(2), layouts, paints });
                }
                owner.destroy();
                if (owner.canvas || frames.size) throw new Error("Pending capture after destroy");
                source.remove();
            }
            return result;
        });
        assert.deepEqual(errors, []);
        console.log(root);
        console.table(rows);
        await page.close();
    }
} finally {
    await browser.close();
}
