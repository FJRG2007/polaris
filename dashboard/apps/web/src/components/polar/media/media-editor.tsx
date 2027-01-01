"use client";

/**
 * A picture opened large: mark an area with a brush or a box, or drop pins with
 * a comment each, say what to change and pick the model. Every send makes a
 * version; step between them, compare with the original and edit from any.
 */

import * as catalog from "@/lib/polar/media/catalog";
import * as marks from "@/components/polar/media/marks";
import * as api from "@/components/polar/media/media-api";
import type { MediaItem } from "@/lib/polar/media/shared";
import { ModelPick } from "@/components/polar/media/model-pick";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useEffect, useRef, useState, type PointerEvent } from "react";
import { MediaActions, MediaProblem } from "@/components/polar/media/media-card";
import {
    Brush,
    ChevronLeft,
    ChevronRight,
    Clapperboard,
    Columns2,
    Eraser,
    LoaderCircle,
    MapPin,
    Square,
    Trash2,
    Undo2,
    X
} from "lucide-react";
import {
    Button,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogTitle,
    Input,
    Skeleton,
    Slider,
    Textarea
} from "@polaris/ui";

type Tool = "brush" | "box" | "erase" | "pin";

const TOOLS = [
    { id: "brush", icon: Brush },
    { id: "box", icon: Square },
    { id: "erase", icon: Eraser },
    { id: "pin", icon: MapPin }
] as const;

export function MediaEditor({ mediaId, onClose }: { mediaId: string; onClose: () => void }) {
    const t = useTranslations("polar");
    const { detail, error, reload } = api.useMediaDetail(mediaId);
    const models = api.useMediaModels();
    const [versionId, setVersionId] = useState(mediaId);
    const [tool, setTool] = useState<Tool>("brush");
    /** Brush width as a share of the picture's longer side, in percent. */
    const [width, setWidth] = useState(5);
    const [strokes, setStrokes] = useState<marks.Stroke[]>([]);
    const [pins, setPins] = useState<marks.Pin[]>([]);
    /** The marks before each change, for undo. */
    const [history, setHistory] = useState<{ strokes: marks.Stroke[]; pins: marks.Pin[] }[]>([]);
    const [prompt, setPrompt] = useState("");
    const [model, setModel] = useState<string | null>(null);
    const [videoModel, setVideoModel] = useState<string | null>(null);
    const [comparing, setComparing] = useState(false);
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);
    const [videoStarted, setVideoStarted] = useState(false);
    const [size, setSize] = useState<{ width: number; height: number } | null>(null);
    const image = useRef<HTMLImageElement>(null);
    const canvas = useRef<HTMLCanvasElement>(null);
    const drawing = useRef<marks.Stroke | null>(null);

    const versions = (detail?.versions ?? []).filter((entry) => entry.status === "done");
    const at = Math.max(
        0,
        versions.findIndex((entry) => entry.id === versionId)
    );
    const current: MediaItem | undefined = versions[at];
    const original = versions[0];
    const shown = comparing ? original : current;

    const held = models.data?.models ?? [];
    const editors = held.filter((entry) => entry.kind === "image" && entry.edits);
    const chosen = catalog.pickMediaModel(
        editors,
        model,
        models.data?.settings.editModel,
        models.data?.settings.imageModel,
        current ? `${current.provider}/${current.model}` : null
    );
    const videos = held.filter((entry) => entry.kind === "video");
    const marked = strokes.length > 0 || pins.length > 0;
    const ready =
        (prompt.trim() !== "" || pins.some((pin) => pin.text.trim())) && !busy && !comparing;

    const repaint = (list: readonly marks.Stroke[]) => {
        const surface = canvas.current;
        const context = surface?.getContext("2d");
        if (!surface || !context) return;
        context.clearRect(0, 0, surface.width, surface.height);
        // The theme's own accent, read off the element so it follows the theme.
        marks.paintArea(context, list, getComputedStyle(surface).color);
    };
    useEffect(() => repaint(strokes), [strokes, size, comparing]);

    const reset = () => {
        setStrokes([]);
        setPins([]);
        setHistory([]);
    };
    const open = (id: string) => {
        setVersionId(id);
        setSize(null);
        setComparing(false);
        setProblem(null);
        reset();
    };
    const remember = () => setHistory((list) => [...list.slice(-50), { strokes, pins }]);
    const undo = () => {
        const last = history.at(-1);
        if (!last) return;
        setStrokes(last.strokes);
        setPins(last.pins);
        setHistory((list) => list.slice(0, -1));
    };

    const pointOf = (event: PointerEvent): marks.Point => {
        const box = event.currentTarget.getBoundingClientRect();
        return {
            x: ((event.clientX - box.left) / box.width) * size!.width,
            y: ((event.clientY - box.top) / box.height) * size!.height
        };
    };
    const down = (event: PointerEvent<HTMLCanvasElement>) => {
        if (!size || busy) return;
        const point = pointOf(event);
        remember();
        if (tool === "pin") {
            if (pins.length < catalog.MEDIA_PINS_MAX) setPins([...pins, { ...point, text: "" }]);
            return;
        }
        event.currentTarget.setPointerCapture(event.pointerId);
        drawing.current =
            tool === "box"
                ? { kind: "box", from: point, to: point }
                : {
                      kind: tool,
                      size: (Math.max(size.width, size.height) * width) / 100,
                      points: [point]
                  };
        repaint([...strokes, drawing.current]);
    };
    const move = (event: PointerEvent<HTMLCanvasElement>) => {
        const stroke = drawing.current;
        if (!stroke || !size) return;
        const point = pointOf(event);
        if (stroke.kind === "box") stroke.to = point;
        else stroke.points.push(point);
        repaint([...strokes, stroke]);
    };
    const up = () => {
        const stroke = drawing.current;
        drawing.current = null;
        if (stroke) setStrokes((list) => [...list, stroke]);
    };

    const send = async () => {
        if (!current || !chosen || !image.current || !size || !ready) return;
        setBusy(true);
        setProblem(null);
        const drawn = marks.drawEdit(image.current, strokes, pins, chosen);
        const answer = await api.post<{ item: MediaItem }>(`/api/polar/media/${current.id}/edit`, {
            prompt: marks
                .withPins(prompt, pins, size.width, size.height)
                .slice(0, catalog.MEDIA_PROMPT_MAX),
            model: catalog.mediaModelId(chosen),
            ...drawn
        });
        setBusy(false);
        if (!answer.ok) {
            setProblem(answer.code);
            return;
        }
        setPrompt("");
        open(answer.data.item.id);
        reload();
    };
    const animate = async () => {
        if (!current || !prompt.trim()) return;
        setBusy(true);
        setProblem(null);
        const answer = await api.post("/api/polar/media", {
            action: "video",
            prompt: prompt.trim(),
            model: videoModel,
            sourceId: current.id
        });
        setBusy(false);
        if (!answer.ok) return setProblem(answer.code);
        setVideoStarted(true);
        setPrompt("");
    };

    return (
        <Dialog open onOpenChange={(next) => (next ? undefined : onClose())}>
            <DialogContent
                showClose={false}
                swipeToClose={false}
                className="flex h-[100dvh] max-h-[100dvh] w-screen max-w-none flex-col gap-0 overflow-hidden p-0 sm:h-[92dvh] sm:w-[94vw] sm:max-w-6xl"
            >
                <header className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
                    <DialogTitle className="min-w-0 flex-[1_1_8rem] truncate text-sm">
                        {t("media.editorTitle")}
                    </DialogTitle>
                    <DialogDescription className="sr-only">
                        {current?.prompt ?? t("media.editorTitle")}
                    </DialogDescription>
                    {versions.length > 1 ? (
                        <div className="flex items-center gap-1">
                            <Button
                                variant="ghost"
                                size="icon-sm"
                                aria-label={t("media.previous")}
                                disabled={at === 0 || busy}
                                onClick={() => open(versions[at - 1]!.id)}
                            >
                                <ChevronLeft />
                            </Button>
                            <span className="text-xs tabular-nums text-muted-foreground">
                                {t("media.versionOf", { at: at + 1, count: versions.length })}
                            </span>
                            <Button
                                variant="ghost"
                                size="icon-sm"
                                aria-label={t("media.next")}
                                disabled={at >= versions.length - 1 || busy}
                                onClick={() => open(versions[at + 1]!.id)}
                            >
                                <ChevronRight />
                            </Button>
                            <Button
                                variant={comparing ? "secondary" : "ghost"}
                                size="sm"
                                aria-pressed={comparing}
                                disabled={at === 0}
                                onClick={() => {
                                    // Nothing is sent until its own pixels are drawn again.
                                    if (comparing) setSize(null);
                                    setComparing(!comparing);
                                }}
                            >
                                <Columns2 />
                                <span className="sr-only sm:not-sr-only">
                                    {t("media.original")}
                                </span>
                            </Button>
                        </div>
                    ) : null}
                    {current ? <MediaActions item={current} /> : null}
                    <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={t("media.close")}
                        onClick={onClose}
                    >
                        <X />
                    </Button>
                </header>

                <div className="flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-muted/40 p-3 [container-type:size]">
                    {!shown?.url ? (
                        error && error !== "failed" ? (
                            <MediaProblem code={error} />
                        ) : (
                            <Skeleton className="aspect-square h-full max-w-full" />
                        )
                    ) : (
                        <div
                            className="relative"
                            // As wide as fits both ways, so the marks sit on the
                            // picture and never on the space beside it.
                            style={
                                size
                                    ? {
                                          aspectRatio: `${size.width} / ${size.height}`,
                                          width: `min(100cqw, ${(size.width / size.height) * 100}cqh)`
                                      }
                                    : { width: "100%", height: "100%" }
                            }
                        >
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                                ref={image}
                                key={shown.id}
                                src={shown.url}
                                alt={shown.prompt}
                                draggable={false}
                                className="size-full object-contain"
                                onLoad={(event) => {
                                    const { naturalWidth, naturalHeight } = event.currentTarget;
                                    if (!comparing) {
                                        setSize({ width: naturalWidth, height: naturalHeight });
                                    }
                                }}
                            />
                            {size && !comparing ? (
                                <>
                                    <canvas
                                        ref={canvas}
                                        width={size.width}
                                        height={size.height}
                                        aria-label={t("media.canvas")}
                                        onPointerDown={down}
                                        onPointerMove={move}
                                        onPointerUp={up}
                                        onPointerCancel={up}
                                        className="absolute inset-0 size-full cursor-crosshair touch-none text-primary opacity-50"
                                    />
                                    {pins.map((pin, index) => (
                                        <span
                                            key={index}
                                            aria-hidden
                                            className="pointer-events-none absolute flex size-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-background bg-primary text-xs font-semibold text-primary-foreground"
                                            style={{
                                                left: `${(pin.x / size.width) * 100}%`,
                                                top: `${(pin.y / size.height) * 100}%`
                                            }}
                                        >
                                            {index + 1}
                                        </span>
                                    ))}
                                </>
                            ) : null}
                            {busy ? (
                                <span
                                    role="status"
                                    className="absolute inset-0 flex items-center justify-center gap-2 bg-background/70 text-sm"
                                >
                                    <LoaderCircle className="size-4 animate-spin" />
                                    {t("media.working")}
                                </span>
                            ) : null}
                        </div>
                    )}
                </div>

                <footer className="max-h-[45%] space-y-2 overflow-y-auto overscroll-contain border-t border-border p-3">
                    <div className="flex flex-wrap items-center gap-1">
                        {TOOLS.map(({ id, icon: Icon }) => (
                            <Button
                                key={id}
                                variant={tool === id ? "secondary" : "ghost"}
                                size="sm"
                                aria-pressed={tool === id}
                                title={t(`media.tools.${id}`)}
                                onClick={() => setTool(id)}
                            >
                                <Icon />
                                <span className="sr-only sm:not-sr-only">
                                    {t(`media.tools.${id}`)}
                                </span>
                            </Button>
                        ))}
                        {tool === "brush" || tool === "erase" ? (
                            <Slider
                                value={width}
                                min={1}
                                max={20}
                                onValueChange={setWidth}
                                format={(value) => `${value}%`}
                                aria-label={t("media.size")}
                                className="w-28 sm:w-40"
                            />
                        ) : null}
                        <span className="ms-auto flex shrink-0 items-center">
                            <Button
                                variant="ghost"
                                size="icon-sm"
                                aria-label={t("media.undo")}
                                title={t("media.undo")}
                                disabled={history.length === 0}
                                onClick={undo}
                            >
                                <Undo2 />
                            </Button>
                            <Button
                                variant="ghost"
                                size="icon-sm"
                                aria-label={t("media.clear")}
                                title={t("media.clear")}
                                disabled={!marked}
                                onClick={() => {
                                    remember();
                                    setStrokes([]);
                                    setPins([]);
                                }}
                            >
                                <Trash2 />
                            </Button>
                        </span>
                    </div>

                    {pins.map((pin, index) => (
                        <div key={index} className="flex items-center gap-2">
                            <span className="w-5 shrink-0 text-center text-xs tabular-nums">
                                {index + 1}
                            </span>
                            <Input
                                value={pin.text}
                                maxLength={300}
                                placeholder={t("media.pinText")}
                                aria-label={t("media.pinLabel", { number: index + 1 })}
                                onChange={(event) =>
                                    setPins(
                                        pins.map((entry, i) =>
                                            i === index
                                                ? { ...entry, text: event.target.value }
                                                : entry
                                        )
                                    )
                                }
                            />
                            <Button
                                variant="ghost"
                                size="icon-sm"
                                aria-label={t("media.removePin", { number: index + 1 })}
                                onClick={() => {
                                    remember();
                                    setPins(pins.filter((_, i) => i !== index));
                                }}
                            >
                                <X />
                            </Button>
                        </div>
                    ))}

                    <Textarea
                        value={prompt}
                        rows={2}
                        maxLength={catalog.MEDIA_PROMPT_MAX}
                        placeholder={t("media.change")}
                        aria-label={t("media.change")}
                        onChange={(event) => setPrompt(event.target.value)}
                        onKeyDown={(event) => {
                            if (event.key === "Enter" && !event.shiftKey) {
                                event.preventDefault();
                                void send();
                            }
                        }}
                    />
                    {marked && chosen ? (
                        <p className="text-xs text-muted-foreground">
                            {t(chosen.mask && pins.length === 0 ? "media.masked" : "media.guided")}
                        </p>
                    ) : null}
                    {problem ? <MediaProblem code={problem} /> : null}
                    {videoStarted ? (
                        <p role="status" className="text-sm text-muted-foreground">
                            {t("media.videoStarted")}
                        </p>
                    ) : null}
                    {models.data && !chosen ? <MediaProblem code="no_model" /> : null}
                    <div className="flex flex-wrap items-center justify-end gap-2">
                        <span className="me-auto flex min-w-0">
                            <ModelPick
                                models={held}
                                kind="image"
                                edit
                                value={model}
                                fallback={chosen ? catalog.mediaModelId(chosen) : null}
                                onChange={setModel}
                                label={t("media.editModel")}
                            />
                        </span>
                        {videos.length > 0 ? (
                            <>
                                <ModelPick
                                    models={held}
                                    kind="video"
                                    value={videoModel}
                                    fallback={models.data?.settings.videoModel}
                                    onChange={setVideoModel}
                                    label={t("media.videoModel")}
                                />
                                <Button
                                    variant="outline"
                                    size="sm"
                                    disabled={!current || !prompt.trim() || busy}
                                    onClick={() => void animate()}
                                >
                                    <Clapperboard />
                                    {t("media.animate")}
                                </Button>
                            </>
                        ) : null}
                        <Button size="sm" disabled={!ready || !chosen} onClick={() => void send()}>
                            {t("media.apply")}
                        </Button>
                    </div>
                </footer>
            </DialogContent>
        </Dialog>
    );
}
