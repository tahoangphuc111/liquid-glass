// Compare two group compositors. Each group paints overlapping children at 50% opacity.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { build } from "esbuild";
import { launchChrome } from "./browser.mjs";

const browser = await launchChrome();
try {
    console.log(browser.version());
    for (const root of process.argv.length > 2 ? process.argv.slice(2) : ["."]) {
        const page = await browser.newPage();
        const bundle = await build({
            entryPoints: [resolve(root, "src/core/sceneCapture.ts")], bundle: true, write: false,
            loader: { ".css": "text" }, globalName: "capture",
        });
        await page.addScriptTag({ content: bundle.outputFiles[0].text });
        await page.setContent(`<style>
            main { width: 768px; height: 512px; background: black; display: grid;
                   grid-template-columns: repeat(8, 1fr); grid-auto-rows: 64px; }
            section { opacity: .5; overflow: hidden; width: 60px; height: 40px; position: relative }
            i, b { position: absolute; inset: 0; background: white; }
        </style><main></main>`);
        // setContent resets the document but the page global remains the same.
        for (const count of [1, 16, 64]) {
            const result = await page.evaluate(count => {
                const source = document.querySelector("main");
                source.innerHTML = "<section><i></i><b></b></section>".repeat(count);
                const out = document.createElement("canvas");
                const range = document.createRange();
                const ctx = out.getContext("2d", { willReadFrequently: true });
                const draw = ctx.drawImage;
                let pixels = 0;
                ctx.drawImage = function (image, ...args) {
                    pixels += image.width * image.height;
                    draw.call(this, image, ...args);
                };
                const samples = [];
                let first, last;
                for (let i = -3; i < 11; i++) {
                    pixels = 0;
                    const t = performance.now();
                    capture.captureDomToCanvas(source, out, range, 1, 0);
                    const sample = (x, y) => ctx.getImageData(x, y, 1, 1).data[0];
                    first = sample(20, 20);
                    last = sample(((count - 1) % 8) * 96 + 20, Math.floor((count - 1) / 8) * 64 + 20);
                    if (i >= 0) samples.push(performance.now() - t);
                }
                return { ms: samples.sort((a, b) => a - b)[5], pixels, first, last };
            }, count);
            console.log(root, count, result);
            assert.ok(Math.abs(result.first - 128) <= 1 && result.first === result.last);
        }
        await page.close();
    }
} finally {
    await browser.close();
}
