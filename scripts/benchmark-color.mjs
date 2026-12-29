import {
    pathToFileURL
} from "node:url";
const {
    computeWcagContrastRatio: contrast,
    parseCssColorToRgba: parse
} = await import(pathToFileURL(process.argv[2] ?? "dist/index.js"));
const colors = Array.from({
    length: 64
}, (_, i) => '#' + (0x213141 + 0x030205 * i).toString(16));
const tuples = colors.map(c => parse(c).slice(0, 3));
const fractions = tuples.map(rgb => rgb.map(n => n * 0.91));
const rgbs = colors.map((_, i) => 'rgba(' + (32 + i) + ', 89, 213, 0.6)');
let sink = 0;

function loop(n, f) {
    let sum = 0;
    for (let i = 0; i < n; i++) sum += f(i);
    sink += sum;
}

function median(a) {
    return a.sort((a, b) => a - b)[a.length >> 1];
}

function test(name, n, fn) {
    loop(n / 2, fn);
    const times = [];
    for (let rep = 0; rep < 9; rep++) {
        const t = performance.now();
        loop(n, fn);
        times.push((performance.now() - t) * 1e6 / n);
    }
    console.log(name, median(times).toFixed(1), 'ns/call');
}
for (const [name, p] of Object.entries({
        colors,
        tuples,
        fractions
    })) {
    const f = i => contrast(p[i & 63], p[(i + 17) & 63]);
    test(name, 100000, f);
    let powers = 0;
    const orig = Math.pow;
    Math.pow = (x, y) => {
        powers++;
        return orig(x, y)
    };
    loop(100000, f);
    Math.pow = orig;
    console.log(name, 'Math.pow/100000', powers);
}
test("cached rgba", 200000, i => parse(rgbs[i & 63])[0]);
const misses = Array.from({
    length: 1024
}, (_, i) => 'rgba(' + (i % 256) + ', ' + (i >> 2) + ', 213, 0.6)');
test("uncached rgba", 100000, i => parse(misses[i & 1023])[0]);
for (const len of [1024, 2048, 4096]) {
    const times = [];
    for (let i = 0; i < 7; i++) {
        const s = 'rgb(' + '7'.repeat(len) + 'x ' + i + ' 2)';
        const t = performance.now();
        if (parse(s) !== null) throw Error();
        times.push((performance.now() - t) * 1000);
    }
    console.log('invalid', len, median(times).toFixed(1), 'us');
}
console.log('sink', sink)