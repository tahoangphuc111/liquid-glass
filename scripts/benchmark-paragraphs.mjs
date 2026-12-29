// Measure a complete warmed DOM capture, including native Range geometry.
// Compare against a full range for fixed-width rows. For mixed scripts the
// full-range approximation can drift, so compare against a fresh text node.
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
        const page = await browser.newPage();
        const bundle = await build({
            entryPoints: [resolve(root, "src/core/sceneCapture.ts")],
            bundle: true, write: false, loader: { ".css": "text" }, globalName: "capture",
        });
        const errors = [];
        page.on("pageerror", err => errors.push(err));
        await page.addScriptTag({ content: bundle.outputFiles[0].text });
        const rows = await page.evaluate(mixed => {
            const source = document.body.appendChild(document.createElement("article"));
            source.style.cssText = "font:16px/20px monospace;width:40ch;height:80px;overflow:hidden;background:white;color:black";
            if (mixed) source.style.overflowWrap = "anywhere";
            const canvas = document.createElement("canvas");
            const context = canvas.getContext("2d", { willReadFrequently: true });
            const range = document.createRange();
            const measure = range.getClientRects.bind(range);
            let probes = 0;
            let boxes = 0;
            range.getClientRects = () => {
                probes++;
                const result = measure();
                boxes += result.length;
                return result;
            };
            const full = document.createRange();
            // A non-rendering sibling disables both seeking and prefix clipping.
            // Fail if the reference ever probes a partial range.
            const guard = document.createComment("full geometry");
            const measureFull = full.getClientRects.bind(full);
            let fullBoxes = 0;
            full.getClientRects = () => {
                if (full.startOffset !== 0 || full.endOffset !== source.firstChild.length) {
                    throw Error("The reference must measure the entire paragraph");
                }
                const result = measureFull();
                fullBoxes = result.length;
                return result;
            };
            const draw = r => {
                if (!capture.captureDomToCanvas(source, canvas, r, 1)) throw Error("Capture failed");
            };
            const pixels = () => context.getImageData(0, 0, canvas.width, canvas.height).data;
            const data = [];
            const modes = mixed ? ["normal"] : ["normal", "pre", "pre-line", "pre-wrap", "break-spaces"];
            for (const mode of modes) {
                source.style.whiteSpace = mode;
                for (const count of [64, 1024, 16384]) {
                    const text = Array.from({ length: count }, (_, i) => {
                        const label = String(i % 10000).padStart(4, "0");
                        if (!mixed) return label + " word".repeat(7);
                        const tail = i % 5 ? "Hanoi" : "日本語" + "b".repeat(43);
                        return label + " Việt 🍁 😃 日本語 chào " + tail;
                    }).join(mode === "normal" ? " " : "\n");
                    source.textContent = text;
                    const bottom = mixed ? source.scrollHeight - 161 : count * 20 - 161;
                    for (const scroll of count < 1024 ? [0] : [0, 1473, bottom]) {
                        fullBoxes = 0;
                        if (mixed) {
                            source.textContent = text;
                            source.scrollTop = scroll;
                            draw(document.createRange());
                        } else {
                            source.scrollTop = scroll;
                            source.appendChild(guard);
                            draw(full);
                            guard.remove();
                            if (fullBoxes < count) throw Error("Incomplete reference geometry");
                        }
                        const expected = pixels();
                        if (!expected.some(v => v < 50)) throw Error("Empty paragraph");
                        const samples = [];
                        for (let j = -3; j < 11; ++j) {
                            probes = boxes = 0;
                            const start = performance.now();
                            draw(range);
                            const elapsed = performance.now() - start;
                            if (j >= 0) samples.push(elapsed);
                        }
                        const actual = pixels();
                        if (actual.length !== expected.length || actual.some((v, i) => v !== expected[i])) {
                            throw Error("Different pixels for " + JSON.stringify({ mode, count, scroll }));
                        }
                        data.push({ mode: mixed ? "mixed" : mode, count, scroll, fullBoxes: mixed ? null : fullBoxes,
                            boxes, probes, medianMs: samples.sort((a, b) => a - b)[5].toFixed(2) });
                    }
                }
            }
            return data;
        }, args.includes("--mixed"));
        console.log(root);
        console.table(rows);
        assert.deepEqual(errors, []);
        await page.close();
    }
} finally {
    await browser.close();
}
