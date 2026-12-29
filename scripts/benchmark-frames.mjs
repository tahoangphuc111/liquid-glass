// Isolate document-owned scratch canvases when alternating two same-origin sources.
import assert from "node:assert/strict";
import { build } from "esbuild";
import { resolve } from "node:path";
import { launchChrome } from "./browser.mjs";

const browser = await launchChrome();
try {
    console.log("Chrome", browser.version());
    for (const root of process.argv.length > 2 ? process.argv.slice(2) : ["."]) {
        const page = await browser.newPage();
        const bundle = await build({
            entryPoints: [resolve(root, "src/core/sceneCapture.ts")], bundle: true, write: false,
            loader: { ".css": "text" }, globalName: "glass",
        });
        await page.addScriptTag({ content: bundle.outputFiles[0].text });
        const session = await page.context().newCDPSession(page);
        async function counters() {
            await session.send("HeapProfiler.collectGarbage");
            return session.send("Memory.getDOMCounters");
        }
        console.log(root, "initial", await counters());
        const result = await page.evaluate(() => {
            let allocations = 0;
            const frames = [0, 1].map(index => {
                const iframe = document.body.appendChild(document.createElement("iframe"));
                const doc = iframe.contentDocument;
                const source = doc.body.appendChild(doc.createElement("canvas"));
                const output = doc.createElement("canvas");
                const range = doc.createRange();
                source.width = source.height = 24;
                const ctx = source.getContext("2d");
                ctx.fillStyle = index ? "#ff0000" : "#00ff00";
                ctx.fillRect(0, 0, 24, 24);
                const create = doc.createElement.bind(doc);
                doc.createElement = (...args) => {
                    if (args[0] === "canvas") allocations++;
                    return create(...args);
                };
                return { iframe, source, output, range };
            });
            const samples = [];
            for (let rep = -3; rep < 11; rep++) {
                const start = performance.now();
                for (let i = 0; i < 128; i++) {
                    const { source, output, range } = frames[i % 2];
                    if (!glass.captureDomToCanvas(source, output, range, 1)) throw Error("Capture failed");
                }
                if (rep >= 0) samples.push(performance.now() - start);
            }
            const pixels = frames.map(({ output }) => [...output.getContext("2d").getImageData(12, 12, 1, 1).data]);
            for (const { iframe } of frames) iframe.remove();
            return { allocations, pixels, medianMs: samples.sort((a, b) => a - b)[5] };
        });
        assert.deepEqual(result.pixels, [[0, 255, 0, 255], [255, 0, 0, 255]]);
        await page.evaluate(() => new Promise(requestAnimationFrame));
        console.log(result, "after removal and GC", await counters());
        await page.close();
    }
} finally {
    await browser.close();
}
