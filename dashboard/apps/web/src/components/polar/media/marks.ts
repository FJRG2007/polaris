/**
 * What the editor draws on a picture, and the images it sends for it: the
 * picture itself, a mask of the marked area, or a copy with the marks on it.
 * All coordinates are in the picture's own pixels.
 */

export type Point = { x: number; y: number };

export type Stroke =
    | { kind: "brush" | "erase"; size: number; points: Point[] }
    | { kind: "box"; from: Point; to: Point };

export interface Pin extends Point {
    text: string;
}

/** The size a picture is sent at: its own, unless it is longer than the model takes. */
export function sendSize(width: number, height: number, maxSide: number) {
    const scale = Math.min(1, maxSide / Math.max(width, height));
    return {
        width: Math.round(width * scale),
        height: Math.round(height * scale),
        scale
    };
}

/** Paint the marked area in one color; erasing takes it back. */
export function paintArea(
    context: CanvasRenderingContext2D,
    strokes: readonly Stroke[],
    color: string,
    scale = 1
): void {
    context.save();
    context.lineCap = "round";
    context.lineJoin = "round";
    context.fillStyle = color;
    context.strokeStyle = color;
    for (const stroke of strokes) {
        context.globalCompositeOperation =
            stroke.kind === "erase" ? "destination-out" : "source-over";
        if (stroke.kind === "box") {
            context.fillRect(
                stroke.from.x * scale,
                stroke.from.y * scale,
                (stroke.to.x - stroke.from.x) * scale,
                (stroke.to.y - stroke.from.y) * scale
            );
            continue;
        }
        const [first, ...rest] = stroke.points;
        if (!first) continue;
        context.lineWidth = stroke.size * scale;
        context.beginPath();
        context.moveTo(first.x * scale, first.y * scale);
        // A tap is a dot: a line that ends where it starts.
        for (const point of rest.length > 0 ? rest : [first]) {
            context.lineTo(point.x * scale, point.y * scale);
        }
        context.stroke();
    }
    context.restore();
}

/** The words that go with the pins, so the model knows what each one asks. */
export function withPins(
    prompt: string,
    pins: readonly Pin[],
    width: number,
    height: number
): string {
    const lines = pins.map(
        (pin, index) =>
            `Mark ${index + 1} (${Math.round((pin.x / width) * 100)}% from the left, ${Math.round((pin.y / height) * 100)}% from the top): ${pin.text.trim() || prompt.trim()}`
    );
    return [prompt.trim(), ...lines].filter(Boolean).join("\n");
}

function canvasOf(width: number, height: number) {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    return { canvas, context: canvas.getContext("2d", { willReadFrequently: true })! };
}

const base64Of = (canvas: HTMLCanvasElement) => canvas.toDataURL("image/png").split(",")[1]!;

/** Whether anything is left marked after erasing. */
function anyPainted(context: CanvasRenderingContext2D, width: number, height: number): boolean {
    const { data } = context.getImageData(0, 0, width, height);
    for (let at = 3; at < data.length; at += 4) if (data[at]! > 0) return true;
    return false;
}

/**
 * The images to send. `mask` is the model's own convention ("alpha": the area
 * is transparent; "white": the area is white on black) and is used when there
 * are no pins, which a mask cannot carry; otherwise the marks go drawn on a
 * copy of the picture.
 */
export function drawEdit(
    image: HTMLImageElement,
    strokes: readonly Stroke[],
    pins: readonly Pin[],
    model: { mask?: "alpha" | "white"; maxSide?: number }
): { base: string; mask: string | null; marked: string | null } {
    const size = sendSize(image.naturalWidth, image.naturalHeight, model.maxSide ?? 2048);
    const { width, height, scale } = size;
    const base = canvasOf(width, height);
    base.context.drawImage(image, 0, 0, width, height);
    const picture = base64Of(base.canvas);

    const area = canvasOf(width, height);
    paintArea(area.context, strokes, "white", scale);
    const painted = strokes.length > 0 && anyPainted(area.context, width, height);
    if (!painted && pins.length === 0) return { base: picture, mask: null, marked: null };

    if (model.mask && pins.length === 0) {
        const mask = canvasOf(width, height);
        mask.context.fillStyle = model.mask === "white" ? "black" : "white";
        mask.context.fillRect(0, 0, width, height);
        if (model.mask === "alpha") mask.context.globalCompositeOperation = "destination-out";
        mask.context.drawImage(area.canvas, 0, 0);
        return { base: picture, mask: base64Of(mask.canvas), marked: null };
    }

    // Marks a model reads off the picture: fixed colors, never the theme's.
    const marked = base;
    if (painted) {
        const tint = canvasOf(width, height);
        paintArea(tint.context, strokes, "rgb(255, 0, 80)", scale);
        marked.context.globalAlpha = 0.45;
        marked.context.drawImage(tint.canvas, 0, 0);
        marked.context.globalAlpha = 1;
    }
    const radius = Math.max(12, Math.round(Math.min(width, height) * 0.025));
    pins.forEach((pin, index) => {
        const x = pin.x * scale;
        const y = pin.y * scale;
        marked.context.beginPath();
        marked.context.arc(x, y, radius, 0, Math.PI * 2);
        marked.context.fillStyle = "rgb(255, 0, 80)";
        marked.context.fill();
        marked.context.fillStyle = "white";
        marked.context.font = `bold ${radius}px sans-serif`;
        marked.context.textAlign = "center";
        marked.context.textBaseline = "middle";
        marked.context.fillText(String(index + 1), x, y);
    });
    return { base: picture, mask: null, marked: base64Of(marked.canvas) };
}
