"use client";

/**
 * Pointing at the session browser's page for the agent: elements picked, each
 * with an optional note, held until they are added to the next message; and a
 * copy of the page to draw on, added as a picture.
 */

import * as ui from "@polaris/ui";
import { copyText } from "@polaris/ui/clipboard";
import { Copy, MousePointer2, Trash2, Undo2 } from "lucide-react";
import type { PickedElement } from "@/lib/agents/preview-picker";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useEffect, useRef, useState, type RefObject } from "react";
import { BROWSER_VIEWPORT } from "@/lib/agents/session-browser-protocol";

export interface Annotated {
    readonly key: number;
    readonly element: PickedElement;
    readonly intent: "change" | "question";
    readonly note: string;
    /** What it looked like, sent along with it. */
    readonly picture?: File | null;
}

/** An element as it was drawn, with a little of what is around it. */
export async function cutOut(
    source: HTMLCanvasElement | null,
    box: PickedElement["box"],
    number: number
): Promise<File | null> {
    const around = 12;
    const left = Math.max(0, Math.floor(box.x - around));
    const top = Math.max(0, Math.floor(box.y - around));
    const width = Math.min(source?.width ?? 0, Math.ceil(box.x + box.width + around)) - left;
    const height = Math.min(source?.height ?? 0, Math.ceil(box.y + box.height + around)) - top;
    if (!source || width < 1 || height < 1) return null;
    const cut = document.createElement("canvas");
    cut.width = width;
    cut.height = height;
    cut.getContext("2d")?.drawImage(source, left, top, width, height, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) => cut.toBlob(resolve, "image/png"));
    return blob && new File([blob], `element-${number}.png`, { type: "image/png" });
}

/** Where the agent is pointing, moving there as it does. */
export function AgentCursor({ at }: { at: { readonly x: number; readonly y: number } }) {
    return (
        <MousePointer2
            aria-hidden
            className="pointer-events-none absolute size-5 fill-primary text-primary-foreground transition-[left,top] duration-300 motion-reduce:transition-none"
            style={{
                left: `${(at.x / BROWSER_VIEWPORT.width) * 100}%`,
                top: `${(at.y / BROWSER_VIEWPORT.height) * 100}%`
            }}
        />
    );
}

/** The picks' outlines over the page, in the page's own proportions. */
export function PickOutlines({ picks }: { picks: readonly Annotated[] }) {
    const part = (value: number, size: number) => `${(value / size) * 100}%`;
    return (
        <>
            {picks.map(({ key, element: { box } }, index) => (
                <span
                    key={key}
                    aria-hidden
                    className="pointer-events-none absolute rounded-sm border-2 border-primary"
                    style={{
                        left: part(box.x, BROWSER_VIEWPORT.width),
                        top: part(box.y, BROWSER_VIEWPORT.height),
                        width: part(box.width, BROWSER_VIEWPORT.width),
                        height: part(box.height, BROWSER_VIEWPORT.height)
                    }}
                >
                    <span className="absolute start-0 top-0 rounded-sm bg-primary px-1 text-xs text-primary-foreground">
                        {index + 1}
                    </span>
                </span>
            ))}
        </>
    );
}

export function AnnotationTray({
    picks,
    onChange,
    onSend,
    onClear
}: {
    picks: readonly Annotated[];
    onChange: (picks: readonly Annotated[]) => void;
    onSend: () => void;
    onClear: () => void;
}) {
    const t = useTranslations("polar");
    if (picks.length === 0) return null;
    const patch = (key: number, change: Partial<Annotated>) =>
        onChange(picks.map((one) => (one.key === key ? { ...one, ...change } : one)));
    return (
        <div className="flex max-h-48 min-w-0 flex-col gap-2 overflow-y-auto overscroll-contain rounded-md border bg-card p-2 text-xs">
            <ol className="flex min-w-0 flex-col gap-2">
                {picks.map((pick, index) => (
                    <li key={pick.key} className="flex min-w-0 flex-wrap items-center gap-1">
                        <span className="min-w-0 flex-1 basis-40 truncate font-mono" title={pick.element.selector}>
                            {index + 1}. {`<${pick.element.tag}>`} {pick.element.selector}
                        </span>
                        <ui.Button
                            type="button"
                            size="icon-sm"
                            variant="ghost"
                            aria-label={t("code.browser.copyHtml")}
                            onClick={() => void copyText(pick.element.html)}
                        >
                            <Copy className="size-3.5 shrink-0" />
                        </ui.Button>
                        <ui.Button
                            type="button"
                            size="icon-sm"
                            variant="ghost"
                            aria-label={t("code.browser.removePick")}
                            onClick={() => onChange(picks.filter((one) => one.key !== pick.key))}
                        >
                            <Trash2 className="size-3.5 shrink-0" />
                        </ui.Button>
                        <ui.Select
                            aria-label={t("code.browser.intent")}
                            className="w-32 max-w-full"
                            value={pick.intent}
                            options={(["change", "question"] as const).map((value) => ({
                                value,
                                label: t(`code.browser.intents.${value}`)
                            }))}
                            onValueChange={(intent) => patch(pick.key, { intent: intent as Annotated["intent"] })}
                        />
                        <ui.Input
                            className="min-w-0 flex-1 basis-40"
                            value={pick.note}
                            maxLength={500}
                            aria-label={t("code.browser.note")}
                            placeholder={t("code.browser.note")}
                            onChange={(event) => patch(pick.key, { note: event.target.value })}
                        />
                    </li>
                ))}
            </ol>
            <div className="flex flex-wrap items-center gap-2">
                <ui.Button type="button" size="sm" onClick={onSend}>
                    {t("code.browser.addPicks", { count: picks.length })}
                </ui.Button>
                <ui.Button type="button" size="sm" variant="ghost" onClick={onClear}>
                    {t("code.browser.clearPicks")}
                </ui.Button>
            </div>
        </div>
    );
}

/** Ink the page is marked with: data drawn on a picture, not the theme's. */
const INKS = [
    { name: "red", value: "#e5484d" },
    { name: "yellow", value: "#f5c400" },
    { name: "blue", value: "#2f6fed" }
] as const;

type Stroke = { readonly ink: string; readonly points: [number, number][] };

/** A still copy of the page to draw on; `onDone` gets it as a picture. */
export function DrawBoard({
    source,
    onDone,
    onDiscard
}: {
    source: RefObject<HTMLCanvasElement | null>;
    onDone: (file: File) => void;
    onDiscard: () => void;
}) {
    const t = useTranslations("polar");
    const board = useRef<HTMLCanvasElement>(null);
    const still = useRef<HTMLCanvasElement | null>(null);
    const [strokes, setStrokes] = useState<readonly Stroke[]>([]);
    const [ink, setInk] = useState<string>(INKS[0].value);
    const drawing = useRef<Stroke | null>(null);

    const paint = (all: readonly Stroke[]) => {
        const canvas = board.current;
        const context = canvas?.getContext("2d");
        if (!canvas || !context || !still.current) return;
        context.drawImage(still.current, 0, 0);
        context.lineWidth = 4;
        context.lineCap = "round";
        context.lineJoin = "round";
        for (const stroke of all) {
            context.strokeStyle = stroke.ink;
            context.beginPath();
            stroke.points.forEach(([x, y], at) => (at === 0 ? context.moveTo(x, y) : context.lineTo(x, y)));
            context.stroke();
        }
    };

    useEffect(() => {
        const from = source.current;
        const canvas = board.current;
        if (!from || !canvas) return;
        const copy = document.createElement("canvas");
        copy.width = canvas.width = from.width;
        copy.height = canvas.height = from.height;
        copy.getContext("2d")?.drawImage(from, 0, 0);
        still.current = copy;
        canvas.getContext("2d")?.drawImage(copy, 0, 0);
        canvas.focus();
    }, [source]);

    const at = (event: { clientX: number; clientY: number }): [number, number] => {
        const canvas = board.current!;
        const box = canvas.getBoundingClientRect();
        return [
            ((event.clientX - box.left) / box.width) * canvas.width,
            ((event.clientY - box.top) / box.height) * canvas.height
        ];
    };
    const undo = () => {
        const next = strokes.slice(0, -1);
        setStrokes(next);
        paint(next);
    };

    return (
        <div
            className="flex min-w-0 flex-col gap-2"
            onKeyDown={(event) => {
                if (event.key === "Escape") onDiscard();
                if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
                    event.preventDefault();
                    undo();
                }
            }}
        >
            <div className="flex flex-wrap items-center gap-1">
                {INKS.map((one) => (
                    <button
                        key={one.name}
                        type="button"
                        aria-label={t(`code.browser.inks.${one.name}`)}
                        aria-pressed={ink === one.value}
                        className={`flex size-7 items-center justify-center rounded-md [@media(pointer:coarse)]:size-11 ${ink === one.value ? "ring-2 ring-ring" : ""}`}
                        onClick={() => setInk(one.value)}
                    >
                        <span className="size-4 rounded-full" style={{ backgroundColor: one.value }} />
                    </button>
                ))}
                <ui.Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    disabled={strokes.length === 0}
                    aria-label={t("code.browser.undo")}
                    onClick={undo}
                >
                    <Undo2 className="size-4 shrink-0" />
                </ui.Button>
                <ui.Button type="button" size="sm" variant="ghost" className="ms-auto" onClick={onDiscard}>
                    {t("code.browser.discard")}
                </ui.Button>
                <ui.Button
                    type="button"
                    size="sm"
                    onClick={() =>
                        board.current?.toBlob((blob) => {
                            if (blob) onDone(new File([blob], "page-markup.png", { type: "image/png" }));
                        }, "image/png")
                    }
                >
                    {t("code.browser.addDrawing")}
                </ui.Button>
            </div>
            <canvas
                ref={board}
                tabIndex={0}
                aria-label={t("code.browser.drawing")}
                className="block h-auto w-full touch-none cursor-crosshair rounded-md border outline-none focus-visible:ring-2 focus-visible:ring-ring"
                onPointerDown={(event) => {
                    event.currentTarget.setPointerCapture(event.pointerId);
                    drawing.current = { ink, points: [at(event)] };
                }}
                onPointerMove={(event) => {
                    if (!drawing.current) return;
                    drawing.current.points.push(at(event));
                    paint([...strokes, drawing.current]);
                }}
                onPointerUp={() => {
                    const done = drawing.current;
                    drawing.current = null;
                    if (done) setStrokes([...strokes, done]);
                }}
            />
        </div>
    );
}
