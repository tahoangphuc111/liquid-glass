import assert from "node:assert/strict";

// Real PNG decodes without network access. The scene is larger than the reuse cache.
export async function checkSceneAssets(page) {
    const result = await page.evaluate(async () => {
        const root = document.createElement("div");
        root.style.cssText = "width:64px;height:40px;position:relative";
        const tile = document.createElement("canvas");
        tile.width = tile.height = 4;
        const ctx = tile.getContext("2d");
        const tiles = [];
        for (let i = 0; i < 160; ++i) {
            ctx.fillStyle = `rgb(${i}, 50, 178)`;
            ctx.fillRect(0, 0, 4, 4);
            const x = 4 * (i % 16), y = 4 * Math.floor(i / 16);
            const el = root.appendChild(document.createElement("div"));
            el.style.cssText = `position:absolute;left:${x}px;top:${y}px;width:4px;height:4px;background-image:url("${tile.toDataURL()}")`;
            tiles.push([x + 2, y + 2]);
        }
        document.body.appendChild(root);
        let images = 0, frames = 0, matching = 0, stats;
        const ImageCtor = window.Image;
        window.Image = class extends ImageCtor {
            constructor(...args) {
                super(...args);
                images++;
            }
        };
        const lease = demo.api.acquireSharedSceneCapture(root, () => 1);
        let canvas;
        try {
            const ready = new Promise(resolve => {
                const timeout = setTimeout(resolve, 4000);
                lease.subscribe(surface => {
                    canvas = surface;
                    frames++;
                    const pixels = surface.getContext("2d").getImageData(0, 0, 64, 40).data;
                    matching = tiles.filter(([x, y], i) => {
                        const offset = (y * 64 + x) * 4;
                        return pixels[offset] === i && pixels[offset + 1] === 50 && pixels[offset + 2] === 178;
                    }).length;
                    if (matching === tiles.length || frames >= 5) {
                        clearTimeout(timeout);
                        resolve();
                    }
                });
            });
            await ready;
            lease.scheduleCapture();
            await new Promise(requestAnimationFrame);
            stats = demo.api.getSharedSceneCaptureStats(root);
        } finally {
            lease.destroy();
            root.remove();
            window.Image = ImageCtor;
        }
        return { images, matching, frames, stats, after: demo.api.getSharedSceneCaptureStats(root), released: canvas?.width === 0 && canvas.height === 0 };
    });
    console.log("PNG capture", result);
    assert.equal(result.matching, 160);
    assert.equal(result.images, 160);
    assert.equal(result.released, true);
    assert.equal(result.after, null);
    assert.equal(result.stats.pendingImages, 0);
    assert.equal(result.stats.urlCount, 160);
    assert.equal(result.stats.frames, result.frames);
}

// Sample deliberately overlapping layers away from antialiased edges.
export async function checkOpacityGroups(page) {
    const samples = await page.evaluate(() => {
        const scene = document.createElement("div");
        scene.style.cssText = "position:relative;background:black;width:120px;height:60px";
        scene.innerHTML = `
            <div style="position:absolute;left:10px;top:5px;width:40px;height:20px;opacity:.5;overflow:hidden;background:red">
                <div style="background:white;width:100px;height:30px">
                    <div style="background:white;width:100px;height:30px"></div>
                </div>
            </div>
            <div style="position:absolute;left:60px;top:5px;width:10px;height:30px;opacity:.5">
                <div style="position:absolute;width:45px;height:30px;background:red"></div>
                <div style="position:absolute;width:45px;height:30px;background:blue"></div>
            </div>
            <div style="position:absolute;left:10px;top:40px;visibility:hidden;opacity:.5;background:red">
                <div style="visibility:visible;opacity:.5;background:lime;width:30px;height:10px"></div>
            </div>
            <div style="position:absolute;left:50px;top:40px;opacity:.5;background:linear-gradient(blue,blue) red;width:10px;height:10px"></div>
            <div style="position:absolute;left:70px;top:40px;opacity:.5;background:red;border:4px solid blue;width:4px;height:4px"></div>
            <canvas width="10" height="10" style="position:absolute;left:90px;top:40px;opacity:.5;background:red"></canvas>`;
        document.body.appendChild(scene);
        try {
            const ctx = scene.querySelector("canvas").getContext("2d");
            ctx.fillStyle = "blue";
            ctx.fillRect(0, 0, 10, 10);
            const canvas = document.createElement("canvas");
            const paint = demo.api.captureDomToCanvas(scene, canvas, document.createRange(), 1, 0);
            if (!paint) throw new Error("No scene pixels");
            const output = canvas.getContext("2d");
            return [[20, 15], [55, 15], [95, 15], [20, 45], [95, 45], [55, 45], [72, 45]].map(([x, y]) =>
                Array.from(output.getImageData(x, y, 1, 1).data));
        } finally {
            scene.remove();
        }
    });
    const expected = [[128, 128, 128, 255], [0, 0, 0, 255], [0, 0, 128, 255], [0, 64, 0, 255], [0, 0, 128, 255], [0, 0, 128, 255], [0, 0, 128, 255]];
    console.log("Opacity and clipping", samples);
    for (const [index, pixel] of samples.entries()) {
        assert.ok(pixel.every((channel, i) => Math.abs(channel - expected[index][i]) <= 1), "sample " + index);
    }
}

// The SVG root is painted by the capture compositor, its children by the SVG decoder.
export async function checkSvgOpacity(page) {
    const samples = await page.evaluate(async () => {
        const source = document.body.appendChild(document.createElement("div"));
        source.style.cssText = "width:60px;height:20px;background:black;display:flex";
        source.innerHTML = [
            '<svg width="20" height="20" style="opacity:.5"><rect width="20" height="20" fill="blue"/></svg>',
            '<svg width="20" height="20" opacity=".5"><rect width="20" height="20" fill="lime" opacity=".5"/></svg>',
            '<svg width="20" height="20" style="background:rgba(255,0,0,.5)"></svg>',
        ].join("");
        const lease = demo.api.acquireSharedSceneCapture(source, () => 1);
        try {
            return await new Promise(resolve => {
                const timer = setTimeout(() => resolve([]), 4000);
                lease.subscribe(canvas => {
                    const ctx = canvas.getContext("2d");
                    const colors = [10, 30, 50].map(x => Array.from(ctx.getImageData(x, 10, 1, 1).data));
                    if (colors[0][2] && colors[1][1] && colors[2][0] && !demo.api.getSharedSceneCaptureStats(source).pendingImages) {
                        clearTimeout(timer);
                        resolve(colors);
                    }
                });
            });
        } finally {
            lease.destroy();
            source.remove();
        }
    });
    console.log("Inline SVG opacity", samples);
    const expected = [[0, 0, 128, 255], [0, 64, 0, 255], [128, 0, 0, 255]];
    assert.equal(samples.length, expected.length);
    for (const [index, pixel] of samples.entries()) {
        assert.ok(pixel.every((channel, i) => Math.abs(channel - expected[index][i]) <= 1), "SVG sample " + index);
    }
}

// Real Range fragments vary by browser. Check both the text sent to the
// canvas and the resulting ink, including an intentionally empty line.
export async function checkTextRows(page) {
    const results = await page.evaluate(() => {
        const element = document.body.appendChild(document.createElement("div"));
        element.style.cssText = "font:16px/24px monospace;width:160px;height:96px;color:black;background:white";
        element.textContent = "Line A\nLine B\n\nLine C";
        const canvas = document.createElement("canvas");
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        const paint = ctx.fillText.bind(ctx);
        const calls = [];
        ctx.fillText = (text, x, y) => {
            calls.push(text);
            paint(text, x, y);
        };
        try {
            return ["pre", "pre-wrap", "pre-line", "break-spaces"].map(whiteSpace => {
                element.style.whiteSpace = whiteSpace;
                calls.length = 0;
                if (!window.demo.api.captureDomToCanvas(element, canvas, document.createRange(), 1)) {
                    throw new Error("Missing text capture");
                }
                const ink = [0, 1, 2, 3].map(index => ctx.getImageData(0, index * 24, 160, 24)
                    .data.some((value, i) => i % 4 === 0 && value < 100));
                return { whiteSpace, calls: calls.slice(), ink };
            });
        } finally {
            element.remove();
        }
    });
    for (const { whiteSpace, calls, ink } of results) {
        assert.deepEqual(calls, ["Line A", "Line B", "Line C"], whiteSpace);
        assert.deepEqual(ink, [true, true, false, true], whiteSpace);
    }
    console.log("Text fragments and blank-line pixels OK", results.map(row => row.whiteSpace));
    // Wrapped text can drift by many rows if we estimate every preceding
    // break from canvas widths. Compare numeric labels to native geometry.
    const deep = await page.evaluate(() => {
        const source = document.body.appendChild(document.createElement("article"));
        source.style.cssText = "width:315px;height:90px;overflow:hidden;font:15px/19px monospace;overflow-wrap:anywhere";
        const canvas = document.createElement("canvas");
        const ctx = canvas.getContext("2d");
        const painted = new Map();
        ctx.fillText = (text, _x, y) => {
            for (const match of text.matchAll(/\d+/g)) painted.set(match[0], y);
        };
        try {
            const lines = Array.from({ length: 1200 }, (_, i) => i + " hello Việt 🍁 mango 😀 日本語");
            const text = lines.join("\n");
            source.textContent = text;
            const results = [];
            for (const mode of ["normal", "pre", "pre-line", "pre-wrap", "break-spaces"]) {
                source.style.whiteSpace = mode;
                source.scrollTop = Math.floor(source.scrollHeight * 0.9);
                painted.clear();
                const range = document.createRange();
                let boxes = 0;
                const read = range.getClientRects.bind(range);
                range.getClientRects = () => {
                    const rows = read();
                    boxes += rows.length;
                    return rows;
                };
                if (!demo.api.captureDomToCanvas(source, canvas, range, 1)) throw Error("Missing paragraph");
                const origin = source.getBoundingClientRect().top;
                const native = document.createRange();
                let visible = 0;
                let matched = 0;
                for (const { 0: label, index } of text.matchAll(/\d+/g)) {
                    native.setStart(source.firstChild, index);
                    native.setEnd(source.firstChild, index + label.length);
                    const box = native.getBoundingClientRect();
                    const center = box.top + box.height / 2 - origin;
                    if (center < 0 || center >= 90) continue;
                    visible++;
                    if (Math.abs(painted.get(label) - center) < 3) matched++;
                }
                results.push({ mode, visible, matched, boxes });
            }
            return results;
        } finally {
            source.remove();
        }
    });
    for (const result of deep) {
        assert.ok(result.visible >= 2 && result.matched === result.visible && result.boxes < 600, JSON.stringify(deep));
    }
    console.log("Scrolled paragraph labels match DOM rows", deep);
}
