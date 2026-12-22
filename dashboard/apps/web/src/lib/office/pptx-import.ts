/**
 * A presentation file, as the slide editor keeps a deck.
 *
 * The reading is `@polaris/pptx`'s, which resolves the whole master and layout
 * chain, so a box arrives with the size, color and face it is drawn with rather
 * than with what its own XML happens to say. What is done here is the other
 * half: those elements, measured in EMU, become the editor's boxes, measured in
 * fractions of a 16:9 slide.
 *
 * The editor's model is smaller than the format, so some things do not come
 * across: rotation, animations, transitions, per-word formatting, and anything
 * with no box to be (embedded objects, vector metafiles). What is left out of a
 * page is counted and said to the reader rather than dropped in silence.
 */

import * as Y from "yjs";
import * as deck from "./deck";
import * as tables from "./slide-table";
import { OFFICE_FIELDS } from "./content";
import type { ChartKind, SlideChart } from "./slide-chart";
import { getSlideNotes, makeMediaResolvers, openPptx } from "@polaris/pptx";
import type { Fill, SlideElement, Stroke, TextBody, TextRun } from "@polaris/pptx";

/** How far a deck goes before it is refused by name: the document is held in
 *  one row and handed to a browser whole. */
export const MAX_SLIDES = 500;
export const MAX_BOXES = 10_000;

/** The largest one picture is kept as, and all of them together, as the text
 *  they are stored as. The single ceiling is the editor's own (`image-file`). */
const LARGEST_PICTURE_CHARS = 2_500_000;
const ALL_PICTURES_CHARS = 24_000_000;
const LONGEST_SIDE_PX = 1920;

const EMU_PER_POINT = 12_700;
const DRAWN_PICTURE = /^data:image\/(?:png|jpeg|gif|webp|svg\+xml);/;

/** Raised for a deck past what is opened, with the limit it is past. */
export class DeckTooLargeError extends Error {}

export interface ImportedDeck {
    readonly update: Uint8Array;
    /** Things on the pages that did not come across. */
    readonly skipped: number;
}

/** Where a group's children are drawn: child units to slide EMU. */
interface Space {
    readonly x: number;
    readonly y: number;
    readonly sx: number;
    readonly sy: number;
}

const SLIDE_SPACE: Space = { x: 0, y: 0, sx: 1, sy: 1 };

/** Where slide EMU land on the editor's 16:9 canvas: a deck of another shape is
 *  centered on it, its proportions kept. */
interface Canvas {
    readonly left: number;
    readonly top: number;
    readonly perX: number;
    readonly perY: number;
    /** A point of the file's type, as a fraction of the canvas height. */
    readonly point: number;
}

function canvasFor(cx: number, cy: number): Canvas {
    const ratio = cx / cy;
    const width = Math.min(1, ratio / deck.SLIDE_RATIO);
    const height = Math.min(1, deck.SLIDE_RATIO / ratio);
    return {
        left: (1 - width) / 2,
        top: (1 - height) / 2,
        perX: width / cx,
        perY: height / cy,
        point: (EMU_PER_POINT * height) / cy
    };
}

/** A fill as the one solid color the editor can hold, or "" for none. */
function colorOf(fill: Fill | undefined): string {
    const color =
        fill?.type === "solid"
            ? fill.color
            : fill?.type === "gradient"
              ? (fill.stops[0]?.color ?? "")
              : fill?.type === "pattern"
                ? fill.fg
                : "";
    return color.startsWith("#") ? color : "";
}

const SHAPE_OF: Readonly<Record<string, deck.ShapeKind>> = {
    rect: "rect",
    roundRect: "rounded",
    ellipse: "ellipse",
    triangle: "triangle",
    rtTriangle: "triangle",
    diamond: "diamond",
    rightArrow: "arrowRight"
};

const LINE_PRESET = /^(?:line|straightConnector\d|bentConnector\d|curvedConnector\d)$/;

/** What a box's words are wearing, read off its first run with words in it:
 *  the editor styles a box as a whole. */
function wordsOf(body: TextBody | undefined, canvas: Canvas) {
    const paragraphs = body?.paragraphs ?? [];
    const text = paragraphs
        .map((paragraph) => paragraph.runs.map((run) => run.text).join(""))
        .join("\n")
        .replace(/\n+$/, "");
    const paragraph = paragraphs.find((one) => one.runs.some((run) => run.text.trim()));
    const run: TextRun | undefined = paragraph?.runs.find((one) => one.text.trim());
    const bullet = paragraph?.bullet?.type;
    const align = paragraph?.align;
    const font = run?.fontFamily ?? "";
    return {
        text,
        size: Math.max(0.001, (run?.fontSize ?? 18) * (body?.fontScale ?? 1) * canvas.point),
        color: deck.readColor(run?.color, ""),
        bold: run?.bold === true,
        italic: run?.italic === true,
        underline: run?.underline === true,
        font: (deck.SLIDE_FONTS as readonly string[]).includes(font) ? font : "",
        align: align === "center" || align === "right" ? align : ("left" as const),
        valign: body?.anchor ?? ("top" as const),
        list:
            bullet === "char"
                ? ("bullet" as const)
                : bullet === "number"
                  ? ("number" as const)
                  : ("none" as const)
    };
}

function roleOf(placeholder: string | undefined): deck.BoxRole {
    if (placeholder === "title" || placeholder === "ctrTitle") return "title";
    if (placeholder === "subTitle") return "subtitle";
    if (placeholder === "body" || placeholder === "obj") return "body";
    return "";
}

function chartKindOf(kind: string, barDir: string | undefined): ChartKind {
    if (kind === "line" || kind === "area" || kind === "pie") return kind;
    return kind === "bar" && barDir === "bar" ? "bar" : "column";
}

/** An outline's color and width; widths are a fraction of the height, as type is. */
function strokeOf(stroke: Stroke | undefined, canvas: Canvas) {
    const color = colorOf(stroke?.fill);
    if (!stroke || !color) return { stroke: "", strokeWidth: 0 };
    return { stroke: color, strokeWidth: Math.min(0.2, (stroke.width / EMU_PER_POINT) * canvas.point) };
}

/** A picture small enough to keep, drawn again at a slide's size when it is
 *  not. Null when it cannot be made to fit. */
async function fitPicture(url: string): Promise<string | null> {
    if (!DRAWN_PICTURE.test(url)) return null;
    if (url.length <= LARGEST_PICTURE_CHARS) return url;
    try {
        const sharp = (await import("sharp")).default;
        const bytes = Buffer.from(url.slice(url.indexOf(",") + 1), "base64");
        const smaller = await sharp(bytes)
            .resize(LONGEST_SIDE_PX, LONGEST_SIDE_PX, { fit: "inside", withoutEnlargement: true })
            .webp({ quality: 80 })
            .toBuffer();
        const kept = `data:image/webp;base64,${smaller.toString("base64")}`;
        return kept.length <= LARGEST_PICTURE_CHARS ? kept : null;
    } catch {
        return null;
    }
}

export async function importPptx(bytes: Uint8Array): Promise<ImportedDeck> {
    const opened = await openPptx(bytes);
    const { slides, size } = opened.deck;
    if (slides.length > MAX_SLIDES) throw new DeckTooLargeError(`more than ${MAX_SLIDES} slides`);

    const canvas = canvasFor(size.cx, size.cy);
    const media = makeMediaResolvers(opened);
    const doc = new Y.Doc();
    const boxes = doc.getMap<deck.Box>(OFFICE_FIELDS.slides.boxes);
    const images = doc.getMap<string>(OFFICE_FIELDS.slides.images);
    const notes = doc.getMap<string>(OFFICE_FIELDS.slides.notes);
    const backgrounds = doc.getMap<string>(OFFICE_FIELDS.slides.backgrounds);

    /** Each picture kept once, however many pages it is on. */
    const kept = new Map<string, string | null>();
    let pictureChars = 0;
    let skipped = 0;
    let count = 0;

    async function keepPicture(url: string | undefined): Promise<string | null> {
        if (!url) return null;
        const already = kept.get(url);
        if (already !== undefined) return already;
        const fitted = await fitPicture(url);
        let src: string | null = null;
        if (fitted && pictureChars + fitted.length <= ALL_PICTURES_CHARS) {
            const key = `p${images.size + 1}`;
            images.set(key, fitted);
            pictureChars += fitted.length;
            src = `${deck.IMAGE_PREFIX}${key}`;
        }
        kept.set(url, src);
        return src;
    }

    for (const [index, slide] of slides.entries()) {
        const slideId = `s${index + 1}`;
        const resolve = media(slide.path);
        let z = 0;

        const add = (patch: Partial<deck.Box> & Pick<deck.Box, "kind" | "x" | "y" | "w" | "h">): void => {
            count += 1;
            if (count > MAX_BOXES) throw new DeckTooLargeError(`more than ${MAX_BOXES} objects`);
            z += 1;
            const id = `b${count}`;
            boxes.set(deck.boxKey(slideId, id), { ...deck.newBox(patch.kind, id), fill: "", ...patch, z });
        };

        const walk = async (element: SlideElement, space: Space, group: string): Promise<void> => {
            const { offset, flipH, flipV } = element.transform;
            const left = space.x + offset.x * space.sx;
            const top = space.y + offset.y * space.sy;
            const width = offset.cx * space.sx;
            const height = offset.cy * space.sy;
            const frame = {
                x: canvas.left + left * canvas.perX,
                y: canvas.top + top * canvas.perY,
                w: width * canvas.perX,
                h: height * canvas.perY,
                group,
                role: roleOf(element.placeholder)
            };

            if (element.type === "group") {
                const child = element.childOffset ?? offset;
                const sx = child.cx > 0 ? width / child.cx : space.sx;
                const sy = child.cy > 0 ? height / child.cy : space.sy;
                const inner = { x: left - child.x * sx, y: top - child.y * sy, sx, sy };
                const name = group || `${slideId}g${count + 1}`;
                for (const one of element.children) await walk(one, inner, name);
                return;
            }

            if (element.type === "picture") {
                const src = await keepPicture(element.dataUrl ?? resolve(element.mediaRef));
                if (!src) skipped += 1;
                else add({ ...frame, kind: "image", src, ...strokeOf(element.stroke, canvas) });
                return;
            }

            if (element.type === "table") {
                const rows = element.rows.map((row) =>
                    row.map((cell) => (cell.merged ? "" : wordsOf(cell.text, canvas).text))
                );
                if (rows.length > tables.TABLE_MAX || element.colWidths.length > tables.TABLE_MAX) skipped += 1;
                const total = element.colWidths.reduce((sum, one) => sum + one, 0) || 1;
                const first = element.rows.flat().find((cell) => wordsOf(cell.text, canvas).text);
                const words = wordsOf(first?.text, canvas);
                add({
                    ...frame,
                    kind: "table",
                    table: tables.readTable({
                        rows,
                        cols: element.colWidths.map((one) => one / total),
                        header: element.styleFlags?.firstRow ?? false,
                        banded: element.styleFlags?.bandRow ?? false
                    }),
                    size: words.size,
                    color: words.color,
                    fill: deck.SHAPE_FILL,
                    stroke: deck.TABLE_BORDER,
                    strokeWidth: deck.fractionOfPoints(1),
                    valign: "middle"
                });
                return;
            }

            if (element.type === "chart") {
                const model = element.chart;
                const chart: SlideChart = {
                    kind: chartKindOf(model.kind, model.barDir),
                    categories: model.categories,
                    series: model.series.map((series) => ({
                        name: series.name ?? "",
                        values: series.values.map((value) => value ?? 0)
                    })),
                    legend: model.legendPos !== undefined,
                    labels: false
                };
                add({ ...frame, kind: "chart", chart, size: deck.fractionOfPoints(14) });
                return;
            }

            if (element.type === "passthrough") {
                if (element.previewShapes?.length) {
                    const inner = { x: left, y: top, sx: space.sx, sy: space.sy };
                    const name = group || `${slideId}g${count + 1}`;
                    for (const one of element.previewShapes) await walk(one, inner, name);
                } else if (element.previewPicture) {
                    const preview = element.previewPicture;
                    const src = await keepPicture(preview.dataUrl ?? resolve(preview.mediaRef));
                    if (!src) skipped += 1;
                    else add({ ...frame, kind: "image", src });
                } else if (!element.noChip) skipped += 1;
                return;
            }

            const words = wordsOf(element.text, canvas);
            const preset = element.presetGeometry ?? "rect";
            const line = strokeOf(element.stroke, canvas);

            if (LINE_PRESET.test(preset)) {
                const headed = (end: Stroke["headEnd"]): boolean => Boolean(end && end.type !== "none");
                const atEnd = headed(element.stroke?.tailEnd);
                const atStart = headed(element.stroke?.headEnd);
                add({
                    ...frame,
                    kind: "shape",
                    shape: atEnd || atStart ? "arrow" : "line",
                    stroke: line.stroke || deck.LINE_STROKE,
                    strokeWidth: line.strokeWidth || deck.fractionOfPoints(1),
                    // Rising from bottom-left when exactly one axis is mirrored.
                    flip: flipH !== flipV,
                    // The end the head is on, when the line runs right to left.
                    reversed: atStart && !atEnd ? !flipH : flipH
                });
                return;
            }

            const pictured =
                element.fill?.type === "image" ? await keepPicture(resolve(element.fill.mediaRef)) : null;
            if (pictured) add({ ...frame, kind: "image", src: pictured });
            const fill = colorOf(element.fill);
            const plain = preset === "rect" && !fill && !line.stroke;
            // An empty placeholder is a prompt to type, not something on the page.
            if (plain && !words.text) return;
            add({
                ...frame,
                ...words,
                ...line,
                kind: plain ? "text" : "shape",
                shape: SHAPE_OF[preset] ?? "rect",
                fill: fill || (plain ? "" : "transparent")
            });
        };

        if (slide.background?.type === "image") {
            const src = await keepPicture(resolve(slide.background.mediaRef));
            if (src) {
                const whole = { x: canvas.left, y: canvas.top, w: 1 - 2 * canvas.left, h: 1 - 2 * canvas.top };
                add({ ...whole, kind: "image", src });
            } else skipped += 1;
        } else {
            const color = colorOf(slide.background);
            if (color) backgrounds.set(slideId, color);
        }

        // The master's and layout's own drawings, under everything on the page.
        for (const element of slide.decorations ?? []) await walk(element, SLIDE_SPACE, "");
        for (const element of slide.elements) await walk(element, SLIDE_SPACE, "");

        const said = getSlideNotes(opened.archive, slide.path);
        if (said) notes.set(slideId, said);
    }

    doc.getArray<deck.Slide>(OFFICE_FIELDS.slides.slides).push(
        slides.map((_, index) => ({ id: `s${index + 1}`, notes: "" }))
    );
    return { update: Y.encodeStateAsUpdate(doc), skipped };
}
