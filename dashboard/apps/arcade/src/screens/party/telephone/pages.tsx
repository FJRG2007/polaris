"use client";

/** A page of a book: a sentence, or a drawing that draws itself; and a whole
 *  book saved as one image. */

import { paint } from "../draw/paint";
import { useArcadeT } from "../../i18n";
import { useLanguage } from "../mini-common";
import { DrawingCanvas } from "../draw/canvas";
import { useEffect, useMemo, useState } from "react";
import { IDEAS } from "../../../lib/party/telephone/ideas";
import type { Page } from "../../../lib/party/telephone/game";
import { CANVAS_HEIGHT, CANVAS_WIDTH, type InkOp } from "../../../lib/party/draw/ink";

const REPLAY_MS = 1800;
const PEN = { color: 1, size: 1, fill: false };

export function useSentence(): (page: Page | null) => string {
    const t = useArcadeT();
    const language = useLanguage();
    return (page) => {
        if (!page || page.type !== "text") return "";
        if (page.text) return page.text;
        if (page.idea !== undefined) return IDEAS[language][page.idea] ?? "";
        return t("party.telephone.nothing");
    };
}

const weight = (op: InkOp) => (op.do === "line" ? op.points.length / 2 : 1);

/** The first `points` of a drawing, cutting the stroke they end in. */
export function upTo(ops: readonly InkOp[], points: number): InkOp[] {
    const shown: InkOp[] = [];
    let left = points;
    for (const op of ops) {
        if (left <= 0) break;
        const size = weight(op);
        shown.push(
            size <= left || op.do !== "line"
                ? op
                : { ...op, points: op.points.slice(0, Math.max(1, Math.floor(left)) * 2) }
        );
        left -= size;
    }
    return shown;
}

/** A drawing shown stroke by stroke, unless less motion was asked for. */
export function Replay({ ops }: { ops: readonly InkOp[] }) {
    const total = useMemo(() => ops.reduce((sum, op) => sum + weight(op), 0), [ops]);
    const [points, setPoints] = useState(0);
    useEffect(() => {
        const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
        if (still || !window.requestAnimationFrame) return setPoints(total);
        const from = performance.now();
        let frame = requestAnimationFrame(function step(now) {
            const part = Math.min(1, (now - from) / REPLAY_MS);
            setPoints(Math.ceil(total * part));
            if (part < 1) frame = requestAnimationFrame(step);
        });
        return () => cancelAnimationFrame(frame);
    }, [total]);
    const shown = useMemo(() => upTo(ops, points), [ops, points]);
    return <DrawingCanvas ops={shown} pen={PEN} />;
}

export function BookPage({ page, by }: { page: Page; by: string }) {
    const sentence = useSentence();
    return (
        <figure className="kit-pop flex w-full min-w-0 flex-col items-center gap-1">
            {page.type === "drawing" ? (
                <div className="w-full max-w-md">
                    <Replay ops={page.ops} />
                </div>
            ) : (
                <blockquote className="max-w-full break-words rounded-xl border border-border bg-muted px-4 py-3 text-center text-xl font-semibold">
                    {sentence(page)}
                </blockquote>
            )}
            <figcaption className="max-w-full truncate text-sm text-muted-foreground">
                {by}
            </figcaption>
        </figure>
    );
}

const WIDTH = 800;
const DRAWING = (WIDTH * CANVAS_HEIGHT) / CANVAS_WIDTH;
const LINE = 40;

function wrap(context: CanvasRenderingContext2D, text: string): string[] {
    const lines: string[] = [];
    let line = "";
    for (const word of text.split(" ")) {
        const longer = line ? `${line} ${word}` : word;
        if (line && context.measureText(longer).width > WIDTH - 40) {
            lines.push(line);
            line = word;
        } else line = longer;
    }
    return [...lines, line];
}

/** The book as one tall image, downloaded. */
export function saveBook(
    title: string,
    pages: readonly Page[],
    sentence: (page: Page) => string
): void {
    const measure = document.createElement("canvas").getContext("2d");
    if (!measure) return;
    measure.font = "28px system-ui, sans-serif";
    const blocks = pages.map((page) =>
        page.type === "drawing"
            ? { page, lines: [], height: DRAWING }
            : { page, lines: wrap(measure, sentence(page)), height: 0 }
    );
    const tall = (block: (typeof blocks)[number]) =>
        block.height || block.lines.length * LINE + 20;
    const canvas = document.createElement("canvas");
    canvas.width = WIDTH + 40;
    canvas.height = blocks.reduce((sum, block) => sum + tall(block) + 20, 100);
    const context = canvas.getContext("2d");
    if (!context) return;
    context.fillStyle = "#fef3c7";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.textAlign = "center";
    context.fillStyle = "#111827";
    context.font = "bold 36px system-ui, sans-serif";
    context.fillText(title, canvas.width / 2, 60, WIDTH);
    let top = 100;
    for (const block of blocks) {
        if (block.page.type === "drawing") {
            const sheet = document.createElement("canvas");
            sheet.width = CANVAS_WIDTH;
            sheet.height = CANVAS_HEIGHT;
            const pen = sheet.getContext("2d", { willReadFrequently: true });
            if (pen) {
                paint(pen, [], block.page.ops);
                context.drawImage(sheet, 20, top, WIDTH, DRAWING);
            }
        } else {
            context.fillStyle = "#111827";
            context.font = "28px system-ui, sans-serif";
            block.lines.forEach((line, index) =>
                context.fillText(line, canvas.width / 2, top + 30 + index * LINE, WIDTH)
            );
        }
        top += tall(block) + 20;
    }
    canvas.toBlob((blob) => {
        if (!blob) return;
        const link = document.createElement("a");
        link.href = URL.createObjectURL(blob);
        link.download = "scribble-chain.png";
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 0);
    }, "image/png");
}
