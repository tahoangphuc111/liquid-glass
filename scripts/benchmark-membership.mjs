// Measure invalidation during mount/unmount churn far from stable pairs.
import assert from "node:assert/strict";
import { build } from "esbuild";
import { resolve } from "node:path";

const result = await build({
    entryPoints: [resolve(process.argv[2] ?? ".", "src/core/coalescence.ts")],
    bundle: true, format: "esm", write: false,
});
const { collectCoalescenceSnapshot: collect, registerCoalescenceParticipant: register,
    syncCoalescenceGeometry: sync, resetCoalescenceForTesting: reset } =
    await import("data:text/javascript;base64," + Buffer.from(result.outputFiles[0].contents).toString("base64"));

for (const n of [32, 256, 1024]) {
    for (const lazy of [false, true]) {
        reset();
        let probes = 0;
        const add = (left, lazy = false) => {
            const element = {
                childElementCount: 1, getRootNode() { return this; },
                contains() { probes++; return false; },
            };
            const release = register({ element, notifyPeerUpdate() {},
                readBounds: () => ({ left, top: 64, width: 40, height: 40, radius: 10, bezel: 10 }) });
            if (!lazy) sync(element, left, 64, 40, 40, 10, 10, 0, false);
            return { element, release };
        };
        const elements = [];
        for (let i = 0; i < n; i++) {
            const x = 2048 * (i + 1) + 100;
            elements.push(add(x).element, add(x + 48).element);
        }
        let checksum;
        function read() {
            for (const el of elements) checksum += Math.abs(collect(el).peers[0].relCenterX);
        }
        const samples = [];
        for (let run = -5; run < 15; run++) {
            probes = checksum = 0;
            const start = performance.now();
            for (let j = 0; j < 8; j++) {
                const transient = add(64, lazy);
                read();
                transient.release();
                read();
            }
            const elapsed = performance.now() - start;
            assert.equal(checksum, 48 * 2 * n * 16);
            if (run >= 0) samples.push(elapsed);
        }
        console.log(n, "pairs", lazy ? "lazy" : "sync", samples.sort((a,b) => a-b)[7].toFixed(3),
            "ms per 8 cycles", probes, "contains checks", checksum, "checksum");
    }
}
