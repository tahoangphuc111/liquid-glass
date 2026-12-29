// One color ramp per period, sampled at pixel centers in polar coordinates.
// Bound both the cold raster work and retained backing store per document.
const MAX_TILE_PIXELS = 262144;
const MAX_TILES = 4;
const RAMP_SAMPLES = 1024;

interface RepeatTile {
    key: object;
    width: number;
    height: number;
    cx: number;
    cy: number;
    pixelsX: number;
    pixelsY: number;
    pattern: CanvasPattern;
}

const tiles = new WeakMap<Document, RepeatTile[]>();

export function curvedRepeatPattern(
    ctx: CanvasRenderingContext2D,
    rule: { tokens: readonly { color: string }[]; startAngleRad?: number },
    positions: readonly number[],
    period: number,
    x: number, y: number, width: number, height: number,
    centerX: number, centerY: number,
    scaleY: number,
    allowDownsampling: boolean,
): CanvasPattern | null {
    const doc = ctx.canvas?.ownerDocument;
    if (!doc || !ctx.createPattern || !ctx.getTransform) return null;
    const transform = ctx.getTransform();
    let pixelsX = Math.ceil(width * transform.a);
    let pixelsY = Math.ceil(height * transform.d);
    if (transform.b || transform.c || !(pixelsX > 0 && pixelsY > 0)) return null;
    if (pixelsX * pixelsY > MAX_TILE_PIXELS || pixelsX > 4096 || pixelsY > 4096) {
        if (!allowDownsampling) return null;
        const scale = Math.min(4096 / Math.max(pixelsX, pixelsY), Math.sqrt(MAX_TILE_PIXELS / (pixelsX * pixelsY)));
        if (!scale) return null;
        pixelsX = Math.max(1, Math.floor(pixelsX * scale));
        pixelsY = Math.max(1, Math.floor(pixelsY * scale));
    }
    const dx = width / pixelsX;
    const dy = height / pixelsY;
    try {
        // The compiled rule and box size determine both the center and radii.
        // Translation changes only the pattern matrix.
        const recent = tiles.get(doc) ?? [];
        const cx = centerX - x;
        const cy = centerY - y;
        const found = recent.findIndex(tile => {
            if (tile.key !== rule) return false;
            if (tile.width === width && tile.height === height &&
                tile.pixelsX === pixelsX && tile.pixelsY === pixelsY) return true;
            // Conic stops depend only on angle. A smaller box at the same
            // resolution can use a pixel-aligned crop of a larger sweep.
            if (rule.startAngleRad === undefined || tile.width / tile.pixelsX !== dx ||
                tile.height / tile.pixelsY !== dy) return false;
            const left = tile.cx - cx;
            const top = tile.cy - cy;
            return left >= 0 && top >= 0 && left + width <= tile.width && top + height <= tile.height &&
                Number.isInteger(left / dx) && Number.isInteger(top / dy);
        });
        let hit = recent[found];
        if (hit) {
            if (found > 0) recent.unshift(...recent.splice(found, 1));
        } else {
            const { tokens: stops, startAngleRad: angle } = rule;
            const tile = doc.createElement("canvas");
            tile.height = 1;
            tile.width = RAMP_SAMPLES;
            const paint = tile.getContext("2d", { willReadFrequently: true });
            if (!paint) return null;
            const first = positions[0]!;
            const gradient = paint.createLinearGradient(0, 0, RAMP_SAMPLES, 0);
            for (let i = 0; i < stops.length; i++) {
                gradient.addColorStop((positions[i]! - first) / period, stops[i]!.color);
            }
            paint.fillStyle = gradient;
            paint.fillRect(0, 0, RAMP_SAMPLES, 1);
            const ramp = new Uint32Array(paint.getImageData(0, 0, RAMP_SAMPLES, 1).data.buffer);
            const image = paint.createImageData(pixelsX, pixelsY);
            const pixels = new Uint32Array(image.data.buffer);
            const phase = first % period;
            for (let row = 0, index = 0; row < pixelsY; row++) {
                const v = ((row + 0.5) * dy - cy) / scaleY;
                for (let column = 0; column < pixelsX; column++) {
                    const u = (column + 0.5) * dx - cx;
                    let distance: number;
                    if (angle === undefined) distance = Math.sqrt(u * u + v * v);
                    else {
                        const turns = (Math.atan2(v, u) - angle) / (2 * Math.PI);
                        distance = turns - Math.floor(turns);
                    }
                    const cycle = (distance - phase) / period;
                    pixels[index++] = ramp[Math.floor((cycle - Math.floor(cycle)) * RAMP_SAMPLES)]!;
                }
            }
            tile.width = pixelsX;
            tile.height = pixelsY;
            paint.putImageData(image, 0, 0);
            const pattern = ctx.createPattern(tile, "no-repeat");
            if (!pattern?.setTransform) return null;
            hit = { key: rule, width, height, cx, cy, pixelsX, pixelsY, pattern };
            recent.unshift(hit);
            let remaining = MAX_TILE_PIXELS;
            for (let i = 0; i < recent.length; i++) {
                remaining -= recent[i]!.pixelsX * recent[i]!.pixelsY;
                if (remaining < 0 || i >= MAX_TILES) {
                    recent.length = i;
                    break;
                }
            }
            tiles.set(doc, recent);
        }
        hit.pattern.setTransform({ a: dx, d: dy, e: centerX - hit.cx, f: centerY - hit.cy });
        return hit.pattern;
    } catch {
        // A restricted canvas may not allow even local ramp readback.
        return null;
    }
}
