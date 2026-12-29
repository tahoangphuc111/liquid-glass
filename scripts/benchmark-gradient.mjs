// Count gradient setup work and verify every pixel beyond the original 96-cycle limit.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { build } from "esbuild";
import { launchChrome } from "./browser.mjs";
import { webkit } from "playwright-core";

const args = process.argv.slice(2);
const roots = args.filter(arg => !arg.startsWith("--"));
const browser = args.includes("--webkit") ? await webkit.launch() : await launchChrome();
try {
    console.log(browser.browserType().name(), browser.version());
    for (const root of roots.length ? roots : ["."]) {
        const page = await browser.newPage();
        const bundle = await build({
            entryPoints: [resolve(root, "src/core/sceneCapture.ts")], bundle: true, write: false,
            loader: { ".css": "text" }, globalName: "capture",
        });
        await page.addScriptTag({ content: bundle.outputFiles[0].text });
        const results = await page.evaluate(curves => {
            const canvas = document.createElement("canvas");
            const ctx = canvas.getContext("2d", { willReadFrequently: true });
            const add = CanvasGradient.prototype.addColorStop;
            let stops = 0;
            CanvasGradient.prototype.addColorStop = function (...args) {
                stops++;
                return add.apply(this, args);
            };
            const rows = [];
            if (curves) {
                for (const shape of ["radial", "conic"]) {
                    const radial = shape === "radial";
                    for (const cycles of [90, 180, 360]) {
                        const width = canvas.width = radial ? 4 * cycles : 256;
                        const height = canvas.height = radial ? 48 : 256;
                        const angle = 360 / cycles;
                        const rule = radial ? "repeating-radial-gradient(circle at 0% 50%, red 0 2px, blue 2px 4px)"
                            : "repeating-conic-gradient(red 0 " + angle / 2 + "deg, blue " + angle / 2 + "deg " + angle + "deg)";
                        const draw = () => capture.drawBackgroundImageLayers(ctx, rule, 0, 0, width, height, 0);
                        stops = 0;
                        draw();
                        const first = stops;
                        function verify(w) {
                            const data = ctx.getImageData(0, 0, w, height).data;
                            let compared = 0, wrong = 0;
                            for (let i = 0; i < w * height; i++) {
                                const x = i % w + 0.5 - (radial ? 0 : w / 2);
                                const y = Math.floor(i / w) + 0.5 - height / 2;
                                const band = radial ? Math.hypot(x, y) / 2 : (Math.atan2(x, -y) / Math.PI + 2) * cycles;
                                if (Math.abs(band - Math.round(band)) < 0.1) continue;
                                compared++;
                                const index = i * 4 + (Math.floor(band) % 2 ? 2 : 0);
                                if (data[index] < 250 || data[index ^ 2] > 5 || data[i * 4 + 3] < 250) wrong++;
                            }
                            return { compared, wrong };
                        }
                        const { compared, wrong } = verify(width);
                        let resizeErrors = 0;
                        for (let w = width - 1; w >= width - 5; w--) {
                            ctx.clearRect(0, 0, width, height);
                            capture.drawBackgroundImageLayers(ctx, rule, 0, 0, w, height, 0);
                            resizeErrors += verify(w).wrong;
                        }
                        // An alternating pair tests reuse. Unique widths expose cold raster cost.
                        for (const workload of ["fixed", "pair", "resize"]) {
                            const samples = [];
                            for (let i = -2; i < 7; ++i) {
                                stops = 0;
                                const start = performance.now();
                                for (let j = 0; j < 6; ++j) {
                                    const delta = workload === "fixed" ? 0 : workload === "pair" ? j % 2 : j;
                                    capture.drawBackgroundImageLayers(ctx, rule, 0, 0, width - delta, height, 0);
                                }
                                ctx.getImageData(0, 0, 1, 1);
                                if (i >= 0) samples.push(performance.now() - start);
                            }
                            rows.push({ shape, cycles, workload, compared, wrong, resizeErrors, first, warm: stops / 6,
                                ms6: samples.sort((a, b) => a - b)[3].toFixed(2) });
                        }
                    }
                }
                return rows;
            }
            for (const length of [128, 512, 2048, 4096]) {
                for (const direction of ["right", "bottom", "left", "top"]) {
                    const horizontal = direction === "right" || direction === "left";
                    const reverse = direction === "left" || direction === "top";
                    const width = horizontal ? length : 8, height = horizontal ? 8 : length;
                    canvas.width = width + 6;
                    canvas.height = height + 6;
                    const css = `repeating-linear-gradient(to ${direction}, red 1px 3px, blue 3px 5px)`;
                    const draw = () => capture.drawBackgroundImageLayers(ctx, css, 3, 3, width, height, 0);
                    stops = 0;
                    draw();
                    const first = stops;
                    const data = ctx.getImageData(3, 3, horizontal ? width : 1, horizontal ? 1 : height).data;
                    let wrong = 0;
                    for (let i = 0; i < length; i++) {
                        const distance = reverse ? length - 1 - i : i;
                        const red = distance % 4 === 1 || distance % 4 === 2;
                        if (data[i * 4 + (red ? 0 : 2)] < 253) wrong++;
                    }
                    const samples = [];
                    for (let i = -3; i < 11; ++i) {
                        stops = 0;
                        const t = performance.now();
                        for (let j = 0; j < 50; ++j) draw();
                        ctx.getImageData(3, 3, 1, 1);
                        if (i >= 0) samples.push(performance.now() - t);
                    }
                    rows.push({ length, direction, wrong, first, warm: stops / 50,
                        ms50: samples.sort((a, b) => a - b)[5].toFixed(2) });
                }
            }
            canvas.width = 1030;
            canvas.height = 16;
            const times = [];
            for (let i = -3; i < 11; ++i) {
                stops = 0;
                const start = performance.now();
                for (let j = 0; j < 50; ++j) {
                    capture.drawBackgroundImageLayers(ctx,
                        "repeating-linear-gradient(to right, red 1px 3px, blue 3px 5px)",
                        3, 3, j % 2 ? 1024 : 512, 8, 0);
                }
                ctx.getImageData(3, 3, 1, 1);
                if (i >= 0) times.push(performance.now() - start);
            }
            const wrong = ctx.getImageData(1004, 3, 1, 1).data[0] < 253 ? 1 : 0;
            rows.push({ length: "512/1024", direction: "right", wrong, warm: stops / 50,
                ms50: times.sort((a, b) => a - b)[5].toFixed(2) });
            return rows;
        }, args.includes("--curves"));
        console.log(root);
        console.table(results);
        if (!args.includes("--baseline")) assert.ok(results.every(row => !row.wrong && !row.resizeErrors));
        await page.close();
    }
} finally {
    await browser.close();
}
