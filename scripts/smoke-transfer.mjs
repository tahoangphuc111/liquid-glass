import assert from "node:assert/strict";

// Exercise real shader compilation, cache invalidation and teardown while
// retaining the WebGL context so a deferred program deletion stays observable.
export async function checkTransfer(page) {
    const result = await page.evaluate(async () => {
        const { GlassWebglRenderer } = window.demo.api;
        const canvas = document.createElement("canvas");
        const create = () => {
            const renderer = GlassWebglRenderer.create(canvas);
            if (!renderer) throw new Error("WebGL unavailable");
            return renderer;
        };
        const initial = create();
        const gl = canvas.getContext("webgl2");
        const active = () => gl.getParameter(gl.CURRENT_PROGRAM);
        initial.dispose();
        const released = !active();
        const renderer = create();
        const frame = {
            width: 240, height: 120, radius: 20, bezel: 14, thickness: 40, scaleRatio: 2,
            ior: 1.5, blur: 0, surface: "convex_squircle", tintColor: [1, 0, 0],
            tintOpacity: 0.75, highlight: 0.7, pixelRatio: 1,
        };
        const samples = [];
        try {
            for (const width of [240, 280, 240]) {
                frame.width = width;
                for (let i = 0; i < 60; i++) {
                    await new Promise(requestAnimationFrame);
                    renderer.render(frame);
                    if (i > 1 && renderer.hasWarmTransferCache) break;
                }
                const pixel = new Uint8Array(4);
                gl.readPixels(gl.drawingBufferWidth >> 1, gl.drawingBufferHeight >> 1,
                    1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
                samples.push([gl.drawingBufferWidth, renderer.hasWarmTransferCache, gl.getError(), ...pixel]);
            }
        } finally {
            renderer.dispose();
        }
        return { released, samples, transferReleased: !active(), error: gl.getError() };
    });
    console.log("WebGL2 transfer", result);
    assert.equal(result.released, true);
    assert.equal(result.transferReleased, true);
    assert.equal(result.error, 0);
    for (const [, , error, red, green, blue, alpha] of result.samples) {
        assert.equal(error, 0);
        assert.ok(alpha > 0 && red > green && red > blue);
    }
    assert.ok(result.samples[1][0] > result.samples[0][0]);
    assert.deepEqual(result.samples[0], result.samples[2]);
}
