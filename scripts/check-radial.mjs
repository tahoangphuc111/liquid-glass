// Compare hard-stop geometry against native CSS, excluding antialiased edges.
import assert from "node:assert/strict";
import { build } from "esbuild";
import { resolve } from "node:path";
import { webkit } from "playwright-core";
import { launchChrome } from "./browser.mjs";

const args = process.argv.slice(2);
const root = args.find(arg => !arg.startsWith("--")) ?? ".";
const browser = args.includes("--webkit") ? await webkit.launch() : await launchChrome();
try {
    const css = [
        "radial-gradient(red 45%, blue 45%)",
        "radial-gradient(circle closest-side, red 145%, blue 145%)",
        "radial-gradient(ellipse closest-side at 30% 60%, red 70%, blue 70%)",
        "radial-gradient(ellipse farthest-side at 30% 60%, red 42%, blue 42%)",
        "radial-gradient(closest-corner at 40% 60%, red 60%, blue 60%)",
        "radial-gradient(circle farthest-corner at 75% 50%, red 30%, blue 30%)",
        "radial-gradient(circle 32px at 115px 50px, red 85%, blue 85%)",
        "radial-gradient(80px 32px, red 60%, blue 60%)",
        "radial-gradient(36% 25%, red 80%, blue 80%)",
        "repeating-radial-gradient(circle closest-side, red 0 10px, blue 10px 20px)",
        "repeating-radial-gradient(ellipse closest-side at 30% 60%, red 0 25%, blue 25% 50%)",
    ];
    const width = 256, height = 96;
    const page = await browser.newPage({ viewport: { width, height: height * css.length } });
    const bundle = await build({
        entryPoints: [resolve(root, "src/core/sceneCapture.ts")], bundle: true, write: false,
        loader: { ".css": "text" }, globalName: "capture",
    });
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    await page.evaluate(({ css, height }) => {
        document.body.style.margin = "0";
        for (const rule of css) {
            const card = document.body.appendChild(document.createElement("div"));
            card.style.cssText = "height:" + height + "px;background:" + rule;
            if (getComputedStyle(card).backgroundImage === "none") throw Error(rule);
        }
    }, { css, height });
    const reference = (await page.screenshot()).toString("base64");
    const results = await page.evaluate(async ({ reference, width, height }) => {
        const img = new Image();
        img.src = "data:image/png;base64," + reference;
        await img.decode();
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        const read = () => ctx.getImageData(0, 0, width, height).data;
        return Array.from(document.querySelectorAll("div"), (el, i) => {
            const rule = getComputedStyle(el).backgroundImage;
            ctx.drawImage(img, 0, -i * height);
            const expected = read();
            ctx.clearRect(0, 0, width, height);
            capture.drawBackgroundImageLayers(ctx, rule, 0, 0, width, height, 0);
            const actual = read();
            let compared = 0, wrong = 0, nativeDifferences = 0;
            for (let y = 1; y < height - 1; y++) {
                for (let x = 1; x < width - 1; x++) {
                    const p = 4 * (x + y * width);
                    const red = expected[p];
                    if (red !== 0 && red !== 255) continue;
                    if (expected[p - 4] !== red || expected[p + 4] !== red ||
                        expected[p - width * 4] !== red || expected[p + width * 4] !== red) continue;
                    if (actual[p + 3] !== 255 || Math.abs(actual[p] - red) > 2) nativeDifferences++;
                    let referenceRed = red;
                    // WebKit ends the final off-center ellipse repeat early.
                    // Check it independently using the two closest sides as
                    // axes and the distance of each pixel center from the origin.
                    if (rule.startsWith("repeating-radial-gradient(") && rule.includes("30% 60%")) {
                        const dx = (x + 0.5 - width * 0.3) / (width * 0.3);
                        const dy = (y + 0.5 - height * 0.6) / (height * 0.4);
                        const band = 4 * Math.hypot(dx, dy);
                        if (Math.abs(band - Math.round(band)) < 0.05) continue;
                        referenceRed = Math.floor(band) % 2 === 0 ? 255 : 0;
                    }
                    compared++;
                    if (actual[p + 3] !== 255 || Math.abs(actual[p] - referenceRed) > 2 ||
                        Math.abs(actual[p + 2] - (255 - referenceRed)) > 2) wrong++;
                }
            }
            return { rule, compared, wrong, nativeDifferences };
        });
    }, { reference, width, height });
    console.log(browser.browserType().name(), browser.version(), root);
    for (const { rule, compared, wrong, nativeDifferences } of results) {
        console.log(wrong, "/", compared, "wrong,", nativeDifferences, "native differences", rule);
    }
    if (!args.includes("--baseline")) assert.ok(results.every(row => row.compared > 10000 && row.wrong === 0));
} finally {
    await browser.close();
}
