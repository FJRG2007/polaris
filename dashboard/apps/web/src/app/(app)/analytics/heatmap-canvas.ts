/**
 * Drawing a heatmap onto a canvas: no dependency, the classic two passes.
 *
 * Every cell adds a soft round blob to an alpha layer (the more clicks, the more
 * opaque, capped at one); the layer is then colored through a 256-step palette from
 * cool to hot. Scroll depth is simpler: a band per step, colored by the share of
 * views that got that far.
 */

/** Blue, green, yellow, red, as the stops of the palette. */
const STOPS: readonly (readonly [number, readonly [number, number, number]])[] = [
    [0, [35, 70, 255]],
    [0.4, [30, 200, 120]],
    [0.7, [255, 220, 40]],
    [1, [255, 40, 30]]
];

/** The 256 colors a heat value from 0 to 1 maps to, as flat RGB triples. */
export function paletteLookup(): Uint8ClampedArray {
    const table = new Uint8ClampedArray(256 * 3);
    for (let step = 0; step < 256; step++) {
        const heat = step / 255;
        let upper = STOPS.findIndex(([at]) => at >= heat);
        if (upper <= 0) upper = 1;
        const [from, low] = STOPS[upper - 1]!;
        const [to, high] = STOPS[upper]!;
        const mix = to === from ? 0 : Math.min(1, Math.max(0, (heat - from) / (to - from)));
        for (let channel = 0; channel < 3; channel++) table[step * 3 + channel] = Math.round(low[channel]! + (high[channel]! - low[channel]!) * mix);
    }
    return table;
}

/** Color of the heat value in the palette, as `r, g, b`. */
export function heatColor(heat: number): string {
    const table = paletteLookup();
    const index = Math.min(255, Math.max(0, Math.round(heat * 255))) * 3;
    return `${table[index]}, ${table[index + 1]}, ${table[index + 2]}`;
}

export interface BlobCell {
    readonly x: number;
    readonly y: number;
    readonly count: number;
}

/**
 * Blobs on an alpha layer then colored. `cells` are already in canvas pixels. The
 * result is written onto the canvas as it is, so the page underneath shows through
 * wherever nothing was clicked.
 */
export function drawBlobs(canvas: HTMLCanvasElement, cells: readonly BlobCell[], radius: number): void {
    const context = canvas.getContext("2d");
    if (!context || canvas.width === 0 || canvas.height === 0) return;
    context.clearRect(0, 0, canvas.width, canvas.height);
    const peak = cells.reduce((best, cell) => Math.max(best, cell.count), 0);
    if (peak === 0) return;
    // The alpha pass: black blobs whose opacity is the heat, added together.
    for (const cell of cells) {
        const weight = Math.min(1, 0.15 + (cell.count / peak) * 0.85);
        const gradient = context.createRadialGradient(cell.x, cell.y, 0, cell.x, cell.y, radius);
        gradient.addColorStop(0, `rgba(0, 0, 0, ${weight})`);
        gradient.addColorStop(1, "rgba(0, 0, 0, 0)");
        context.fillStyle = gradient;
        context.fillRect(cell.x - radius, cell.y - radius, radius * 2, radius * 2);
    }
    // The color pass: the alpha becomes a point on the palette.
    const palette = paletteLookup();
    const image = context.getImageData(0, 0, canvas.width, canvas.height);
    const pixels = image.data;
    for (let at = 0; at < pixels.length; at += 4) {
        const heat = pixels[at + 3]!;
        if (heat === 0) continue;
        pixels[at] = palette[heat * 3]!;
        pixels[at + 1] = palette[heat * 3 + 1]!;
        pixels[at + 2] = palette[heat * 3 + 2]!;
        pixels[at + 3] = Math.min(220, 60 + heat * 0.65);
    }
    context.putImageData(image, 0, 0);
}

/** A band per scroll step, hotter where more of the views got that far. */
export function drawScroll(canvas: HTMLCanvasElement, reach: readonly { percent: number; views: number }[]): void {
    const context = canvas.getContext("2d");
    if (!context || canvas.width === 0 || canvas.height === 0) return;
    context.clearRect(0, 0, canvas.width, canvas.height);
    const total = reach[0]?.views ?? 0;
    if (total === 0) return;
    const step = reach.length > 1 ? (reach[1]!.percent - reach[0]!.percent) / 100 : 0.05;
    for (const band of reach) {
        const top = (band.percent / 100) * canvas.height;
        context.fillStyle = `rgba(${heatColor(band.views / total)}, 0.38)`;
        context.fillRect(0, top, canvas.width, Math.ceil(step * canvas.height) + 1);
    }
}

/** Where cells of the page's grid fall on a canvas of this size. */
export function clickPixels(cells: readonly (readonly [number, number, number])[], width: number): BlobCell[] {
    return cells.map(([bx, by, count]) => ({ x: ((bx + 0.5) / 100) * width, y: by * 10 + 5, count }));
}

export function movePixels(cells: readonly (readonly [number, number, number])[], width: number): BlobCell[] {
    return cells.map(([bx, by, count]) => ({ x: ((bx + 0.5) * 2 / 100) * width, y: by * 20 + 10, count }));
}
