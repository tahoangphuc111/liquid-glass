// Reproducible differential test against exhaustive selection without spatial indexing.
import assert from "node:assert/strict";
import { build } from "esbuild";

const output = await build({ entryPoints: ["src/core/coalescence.ts"], bundle: true, write: false, format: "esm" });
const api = await import("data:text/javascript;base64," + Buffer.from(output.outputFiles[0].contents).toString("base64"));
const initialSeed = Number(process.argv[2] ?? 93817);
assert(Number.isInteger(initialSeed) && initialSeed >= 0 && initialSeed <= 0xffffffff,
    "Expected an unsigned 32-bit seed");
let seed = initialSeed;
const random = n => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % n);
const pick = values => values[random(values.length)];
const parent = {};
let order = 0;
let checked = 0;
const members = [];
function place(node, lazy = false) {
    const size = pick([12, 24, 40, 72, 136, 256, 768, 3200]);
    node.width = size;
    node.height = pick([16, 32, 48, 144, 768]);
    node.radius = Math.min(size / 2, node.height / 2, random(26));
    node.left = pick([4, 64, 72, -32, -512, 4096]) + random(32) + node.id / 65536;
    node.top = pick([-24, 16, 72, 256, 4096]) + random(16);
    if (!lazy) sync(node);
}
function sync(node) {
    api.syncCoalescenceGeometry(node.element, node.left, node.top, node.width, node.height, node.radius, 12,
        0, random(7) > 2);
}
function add() {
    const node = { id: ++order, element: { parentNode: parent } };
    node.release = api.registerCoalescenceParticipant({ element: node.element, readBounds: () => ({ ...node, bezel: 12 }),
        notifyPeerUpdate() {} });
    place(node, random(5) === 0);
    members.push(node);
}
function check(a) {
    // An unmeasured subject cannot query yet. Explicitly synchronize it before reading.
    sync(a);
    const actual = api.collectCoalescenceSnapshot(a.element);
    const peers = [];
    const ax = a.left + a.width / 2, ay = a.top + a.height / 2;
    for (const b of members) {
        if (a === b || !a.width || !b.width) continue;
        const x = b.left + b.width / 2 - ax;
        const y = b.top + b.height / 2 - ay;
        const radii = a.radius + b.radius;
        const dx = Math.max(0, Math.abs(x) - (a.width + b.width) / 2 + radii);
        const dy = Math.max(0, Math.abs(y) - (a.height + b.height) / 2 + radii);
        const gap = Math.max(0, Math.sqrt(dx * dx + dy * dy) - radii);
        if (gap <= 42) peers.push({ gap, x, y, id: b.id });
    }
    const expected = peers.sort((a,b) => a.gap - b.gap || a.id - b.id).slice(0, 4)
        .map(p => [p.x, p.y, a.id < p.id]);
    const matches = actual.peers.map(p => [p.relCenterX, p.relCenterY, p.priorityWinsTie]);
    assert.deepEqual(matches, expected, JSON.stringify({ seed, node: a.id, matches, expected, checked }));
    checked++;
}
for (let i = 0; i < 12; i++) add();
for (let step = 0; step < 6000; step++) {
    const index = random(members.length);
    const node = members[index];
    const op = random(11);
    if (op <= 2 && members.length < 112) add();
    else if (op <= 4 && members.length > 4) members.splice(index, 1)[0].release();
    else if (op === 5) {
        api.clearCoalescenceGeometry(node.element);
        node.width = node.height = 0;
    } else if (op === 6) {
        node.left += 0.125;
        sync(node);
    } else place(node);
    for (let i = 0; i < 8; i++) check(pick(members));
}
for (const node of members) node.release();
console.log(checked, "snapshots matched exhaustive top-four selection, seed", initialSeed);
