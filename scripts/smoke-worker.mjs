import assert from "node:assert/strict";
import { build } from "esbuild";

export async function checkWorker(page, location, lib) {
    const worker = await build({
        stdin: {
            resolveDir: location,
            contents: `import { createDisplacementMap, preloadGlassWasm, getDisplacementCacheStats } from "${lib}/wasm";
                async function run() {
                    const first = preloadGlassWasm();
                    const second = preloadGlassWasm();
                    if (first !== second || !await first) throw Error("Expected one async initialization");
                    const outputs = [];
                    for (const options of [{ preset: "regular" }, { refractionDirection: "vertical" }]) {
                        const map = createDisplacementMap(81, 41, options);
                        const bytes = new DataView(await map.blob.arrayBuffer());
                        outputs.push([map.layout, map.bitmapWidth, map.bitmapHeight, bytes.getUint16(0),
                            bytes.getInt32(18, true), Math.abs(bytes.getInt32(22, true)), bytes.getUint16(28, true),
                            map.blob === createDisplacementMap(81, 41, options).blob]);
                    }
                    postMessage({ outputs, entries: getDisplacementCacheStats().entries });
                }
                run().catch(error => postMessage({ error: String(error) }));`,
        },
        bundle: true, write: false, minify: true,
    });
    const result = await page.evaluate(async script => {
        const url = URL.createObjectURL(new Blob([script], { type: "text/javascript" }));
        let worker, timer;
        try {
            return await new Promise((resolve, reject) => {
                worker = new Worker(url);
                worker.onmessage = event => resolve(event.data);
                worker.onerror = event => reject(new Error(event.message));
                timer = setTimeout(() => reject(new Error("Worker timeout")), 10000);
            });
        } finally {
            clearTimeout(timer);
            worker?.terminate();
            URL.revokeObjectURL(url);
        }
    }, worker.outputFiles[0].text);
    assert.deepEqual(result, {
        entries: 2,
        outputs: [["material", 81, 123, 0x424d, 81, 123, 8, true], ["rgba", 81, 41, 0x424d, 81, 41, 32, true]],
    });
    console.log("Worker WASM preload, both BMP layouts and cache reuse OK");
}
