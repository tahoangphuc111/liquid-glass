// Vary both host declaration count and the number of non-custom visual overrides.
import { build } from "esbuild";
import { resolve } from "node:path";
import { launchChrome } from "./browser.mjs";

const browser = await launchChrome();
try {
    console.log("Chrome", browser.version());
    for (const root of process.argv.length > 2 ? process.argv.slice(2) : ["."]) {
        const bundle = await build({
            entryPoints: [resolve(root, "src/core/glassEffect.ts")], bundle: true, write: false,
            loader: { ".css": "text" }, globalName: "glass",
        });
        const page = await browser.newPage();
        await page.addScriptTag({ content: bundle.outputFiles[0].text });
        const rows = await page.evaluate(() => {
            const names = ["width", "height", "padding", "margin", "top", "bottom", "right", "left",
                "borderWidth", "outlineWidth", "letterSpacing", "wordSpacing", "minWidth", "maxWidth",
                "minHeight", "maxHeight", "columnGap", "rowGap", "fontSize", "textIndent",
                "scrollMargin", "scrollPadding", "flexBasis", "perspective", "outlineOffset",
                "columnWidth", "columnRuleWidth", "shapeMargin", "textUnderlineOffset", "strokeWidth",
                "borderSpacing", "verticalAlign"];
            const results = [];
            for (const host of [0, 64, 256]) {
                for (const count of [1, 8, 32]) {
                    const element = document.body.appendChild(document.createElement("div"));
                    for (let i = 0; i < host; i++) element.style.setProperty("--host" + i, String(i));
                    const states = [11, 23].map(n => ({ css: Object.fromEntries(names.slice(0, count).map(k => [k, n + "px"])) }));
                    const instance = glass.glassEffect(element, { engine: "css", injectStyles: false, ...states[0] });
                    const samples = [];
                    for (let r = -3; r < 11; r++) {
                        const start = performance.now();
                        for (let i = 0; i < 8; i++) instance.update(states[i % 2]);
                        if (r >= 0) samples.push(performance.now() - start);
                    }
                    const style = element.style;
                    const item = style.item.bind(style);
                    let reads = 0;
                    style.item = i => { reads++; return item(i); };
                    instance.update(states[0]);
                    delete style.item;
                    if (style.width !== "11px") throw Error("missed update");
                    instance.destroy();
                    if (style.width || (host && style.getPropertyValue("--host0") !== "0")) throw Error("bad rollback");
                    element.remove();
                    results.push({ host, count, median8Ms: samples.sort((a, b) => a - b)[5].toFixed(2), readsPerUpdate: reads });
                }
            }
            const item = glass.glassEffect(document.createElement("div"), { engine: "css", injectStyles: false });
            const spacing = [];
            for (const length of [1024, 2048, 4096]) {
                const css = "--gap: red" + " ".repeat(length) + "blue";
                const samples = [];
                for (let rep = -2; rep < 7; rep++) {
                    const start = performance.now();
                    item.update({ css });
                    if (rep >= 0) samples.push(performance.now() - start);
                }
                spacing.push({ length, medianMs: samples.sort((a, b) => a - b)[3].toFixed(2) });
            }
            item.destroy();
            return { results, spacing };
        });
        console.log(root);
        console.table(rows.results);
        console.table(rows.spacing);
        await page.close();
    }
} finally {
    await browser.close();
}
