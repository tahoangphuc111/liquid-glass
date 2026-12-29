// Compare the cost of detecting an external marker while sheets remain installed.
import { build } from "esbuild";
import { resolve } from "node:path";
import { launchChrome } from "./browser.mjs";

const browser = await launchChrome();
try {
    console.log("Chrome", browser.version());
    for (const root of process.argv.length > 2 ? process.argv.slice(2) : ["."]) {
        const bundle = await build({
            entryPoints: [resolve(root, "src/core/styles.ts")], bundle: true, write: false,
            loader: { ".css": "text" }, globalName: "glass",
        });
        const page = await browser.newPage();
        await page.addScriptTag({ content: bundle.outputFiles[0].text });
        const rows = await page.evaluate(() => {
            const sheet = new CSSStyleSheet();
            sheet.replaceSync(":root { --lg-styles-loaded: 1 }");
            const results = [];
            for (const count of [1, 32, 512]) {
                document.adoptedStyleSheets = [sheet, ...Array.from({ length: count - 1 }, () => new CSSStyleSheet())];
                for (const dirty of [false, true]) {
                    const samples = [];
                    const el = document.body.appendChild(document.createElement("div"));
                    for (let r = -3; r < 13; r++) {
                        const start = performance.now();
                        for (let j = 0; j < 256; j++) {
                            if (dirty) el.style.width = j + "px";
                            if (glass.ensureGlassStyles(document)) throw Error("Duplicate injected style");
                        }
                        if (r >= 0) samples.push(performance.now() - start);
                    }
                    samples.sort((a, b) => a - b);
                    results.push({ count, dirty, medianMs: samples[6].toFixed(2), p90Ms: samples[11].toFixed(2) });
                    el.remove();
                }
            }
            return results;
        });
        console.log(root, "256 lookups");
        console.table(rows);
        await page.close();
    }
} finally {
    await browser.close();
}
