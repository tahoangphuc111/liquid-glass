// Time a warmed synchronous SVG selector rebuild. Inspect DOM writes separately.
import assert from "node:assert/strict";
import { build } from "esbuild";
import { resolve } from "node:path";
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
            entryPoints: [resolve(root, "src/index.ts")], bundle: true, write: false,
            loader: { ".css": "text" }, globalName: "glass",
        });
        const errors = [];
        page.on("pageerror", error => errors.push(error));
        await page.addScriptTag({ content: bundle.outputFiles[0].text });
        const rows = await page.evaluate(async fallback => {
            const results = [];
            const config = { ...glass.resolveGlassConfig({ preset: "regular", alwaysOn: true }), selector: ".target" };
            const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
            document.head.insertAdjacentHTML("beforeend", "<style>.target{width:60px;height:24px}</style>");
            for (const count of [8, 64, 512]) {
                document.body.innerHTML = '<div class="target"></div>'.repeat(count);
                const targets = Array.from(document.querySelectorAll(".target"));
                glass.initLiquidGlass([config]);
                if (fallback) {
                    // WebKit deliberately declines SVG. Check the real fallback
                    // and keep these results separate from SVG timings.
                    await frame();
                    glass.rebuildAllLiquidGlassFilters();
                    await frame();
                    if (glass.getGlassDiagnostics().svg.reservedPixels ||
                        targets.some(el => el.hasAttribute("data-lg-refracting") ||
                            el.style.getPropertyValue("--_lg-filter").includes("url(#"))) {
                        throw Error("Unexpected SVG allocation on WebKit");
                    }
                    glass.destroyLiquidGlass();
                    if (glass.getGlassDiagnostics().svg.reservedPixels) throw Error("Retained area");
                    results.push({ count, fallback: true, reservedPixels: 0 });
                    continue;
                }
                for (let i = 0; i < 90 && !targets.at(-1).hasAttribute("data-lg-refracting"); i++) await frame();
                const check = () => {
                    for (const el of targets) {
                        if (!el.classList.contains("lg-on") || !el.style.getPropertyValue("--_lg-filter").includes("url(#")) {
                            throw Error("Missing SVG filter on " + el.outerHTML);
                        }
                    }
                    const stats = glass.getGlassDiagnostics().svg;
                    if (stats.reservedPixels !== count * 60 * 24) throw Error(JSON.stringify(stats));
                };
                check();
                const times = [];
                for (let i = -3; i < 11; ++i) {
                    const start = performance.now();
                    for (let j = 0; j < 4; j++) glass.rebuildAllLiquidGlassFilters();
                    const elapsed = performance.now() - start;
                    if (i >= 0) times.push(elapsed);
                }
                let writes = 0;
                const original = CSSStyleDeclaration.prototype.setProperty;
                CSSStyleDeclaration.prototype.setProperty = function (...args) {
                    if (args[0] === "--_lg-radius" || args[0] === "--_lg-rim-opacity") writes++;
                    return original.apply(this, args);
                };
                try { glass.rebuildAllLiquidGlassFilters(); }
                finally { CSSStyleDeclaration.prototype.setProperty = original; }
                check();
                times.sort((a, b) => a - b);
                results.push({ count, median4Ms: times[5].toFixed(2), writes });
                glass.destroyLiquidGlass();
                if (glass.getGlassDiagnostics().svg.reservedPixels) throw Error("Retained area");
            }
            return results;
        }, args.includes("--webkit"));
        assert.deepEqual(errors, []);
        console.log(root);
        console.table(rows);
        await page.close();
    }
} finally {
    await browser.close();
}
