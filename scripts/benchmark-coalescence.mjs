// Run with node scripts/benchmark-coalescence.mjs. An optional path selects a saved coalescence.ts.
import { readFileSync } from "node:fs";
import { build } from "esbuild";
import { performance } from "node:perf_hooks";

const { outputFiles } = await build({
    stdin: {
        contents: readFileSync(process.argv[2] ?? "src/core/coalescence.ts", "utf8"),
        resolveDir: "src/core",
        loader: "ts",
    },
    bundle: true,
    write: false,
    format: "esm",
    platform: "node",
});
const {
    collectCoalescenceSnapshot,
    getLastCoalescenceSearchStatsForTesting,
    registerCoalescenceParticipant,
    resetCoalescenceForTesting,
    syncCoalescenceGeometry,
} = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64"));

// Isolate selection and grid maintenance from rendering and DOM layout.
function benchmark(name, count, spacing, travel, oneMover = false, clusters = 1) {
    resetCoalescenceForTesting();
    const parentNode = {};
    const elements = Array.from({ length: count }, () => {
        const element = { parentNode };
        registerCoalescenceParticipant({ element, notifyPeerUpdate() {}, readBounds: () => null });
        return element;
    });
    function frame(step) {
        // Either move all silently or notify the whole overlapping cluster from one mover.
        const offset = step % 2 * travel;
        const moving = oneMover && step > 0 ? 1 : count;
        for (let i = 0; i < moving; i++) {
            // Alternate between disjoint stacks in one 128px cell. The small
            // offset within each stack makes the tie order visible in the checksum.
            const stack = i % clusters;
            const x = clusters === 1
                ? 16 + (i % 13) + i * spacing + offset
                : 4 + (stack % 2) * 72 + (Math.floor(i / clusters) % 9) + offset;
            const y = 16 + Math.floor(stack / 2) * 64;
            syncCoalescenceGeometry(elements[i], x, y, 40, 40, 10, 10, 0, oneMover && step > 0);
        }
        let evaluated = 0;
        let checksum = 0;
        for (const element of elements) {
            const { peers } = collectCoalescenceSnapshot(element);
            evaluated += getLastCoalescenceSearchStatsForTesting().evaluatedNodes;
            for (let j = 0; j < peers.length; j++) {
                checksum += (j + 1) * (peers[j].relCenterX + 128 * peers[j].relCenterY);
            }
        }
        return { evaluated, checksum };
    }
    const samples = [];
    let result;
    for (let step = 0; step < 25; step++) {
        const start = performance.now();
        result = frame(step);
        if (step >= 10) samples.push(performance.now() - start);
    }
    const median = samples.sort((a, b) => a - b)[samples.length >> 1];
    console.log(name, count, median.toFixed(3), "ms/frame", result.evaluated, "evaluations", result.checksum, "checksum");
}

for (const n of [128, 512, 1024]) {
    benchmark("overlap", n, 0, 1);
    benchmark("one-mover", n, 0, 1, true);
    benchmark("cross-cell", n, 0, 128);
    benchmark("spaced", n, 60, 1);
    benchmark("two-clusters", n, 0, 1, false, 2);
    benchmark("four-clusters", n, 0, 1, false, 4);
}
