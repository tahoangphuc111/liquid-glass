// Time synchronous submission of 12 canvas updates. No GPU fence on the default path.
import { build } from "esbuild";
import { resolve } from "node:path";
import { launchChrome } from "./browser.mjs";

const browser = await launchChrome();
try {
    console.log("Chrome", browser.version());
    for (const root of process.argv.length > 2 ? process.argv.slice(2) : ["."]) {
        const page = await browser.newPage();
        const bundle = await build({
            entryPoints: [resolve(root, "src/core/webglRenderer.ts")],
            loader: { ".css": "text" }, write: false, bundle: true, globalName: "glass",
        });
        await page.addScriptTag({ content: bundle.outputFiles[0].text });
        const rows = await page.evaluate(async () => {
            const renderer = glass.GlassWebglRenderer.create(document.createElement("canvas"));
            if (!renderer) throw Error("WebGL unavailable");
            const input = document.createElement("canvas");
            const ctx = input.getContext("2d");
            const rows = [];
            for (const side of [64, 256, 1024]) {
                for (const resize of [false, true]) {
                    for (const validate of [false, true]) {
                        const options = validate ? { validateUpload: true } : undefined;
                        input.width = input.height = side;
                        const times = [];
                        for (let r = -3; r < 13; r++) {
                            await new Promise(requestAnimationFrame);
                            const start = performance.now();
                            for (let i = 0; i < 12; i++) {
                                if (resize) input.width = side + (i % 2);
                                ctx.fillStyle = i % 2 ? "red" : "blue";
                                ctx.fillRect(0, 0, input.width, side);
                                renderer.setSceneCanvas(input, 0, options);
                                if (!renderer.hasSceneTexture) throw Error("Missing texture");
                            }
                            if (r >= 0) times.push(performance.now() - start);
                        }
                        times.sort((a, b) => a - b);
                        rows.push({ side, resize, validate, medianMs: times[6].toFixed(2), p90Ms: times[11].toFixed(2) });
                    }
                }
            }
            renderer.dispose();
            return rows;
        });
        console.log(root);
        console.table(rows);
        await page.close();
    }
} finally {
    await browser.close();
}
