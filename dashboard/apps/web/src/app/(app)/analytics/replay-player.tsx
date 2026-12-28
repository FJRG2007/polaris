"use client";

/**
 * Watching one recording.
 *
 * The chunks are streamed from storage, unpacked in the browser with the platform's
 * own gzip, and played by rrweb's replayer (vendored under /vendor/rrweb, loaded
 * only when somebody opens a recording). The timeline marks page changes, clicks,
 * rage clicks and dead clicks, all derived from the events with the same function
 * the server used for the list; the player can skip idle time and play at up to 8x.
 */

import { duration } from "./analytics-format";
import { Pause, Play, Trash2 } from "lucide-react";
import type { ReplayRow } from "@/lib/analytics-replay";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { deleteReplayAction, getReplayChunksAction } from "./recording-actions";
import { deriveSignals, type MarkerKind, type ReplayEvent } from "@/lib/analytics-replay-model";
import { Button, cn, Dialog, DialogContent, DialogHeader, DialogTitle, SegmentedControl, Skeleton, Switch, useToast, createDepartures } from "@polaris/ui";

interface Replayer {
    play(offset?: number): void;
    pause(offset?: number): void;
    destroy?(): void;
    setConfig(config: Record<string, unknown>): void;
    getMetaData(): { startTime: number; endTime: number; totalTime: number };
    getCurrentTime(): number;
    on(event: string, handler: (payload: never) => void): void;
    wrapper: HTMLElement;
}
interface RrwebGlobal {
    Replayer: new (events: unknown[], config: Record<string, unknown>) => Replayer;
}

let library: Promise<RrwebGlobal> | null = null;

/** The vendored player, fetched once per page load and only when a recording is opened. */
function loadLibrary(): Promise<RrwebGlobal> {
    library ??= new Promise<RrwebGlobal>((resolve, reject) => {
        const style = document.createElement("link");
        style.rel = "stylesheet";
        style.href = "/vendor/rrweb/rrweb-replay.css";
        document.head.appendChild(style);
        const script = document.createElement("script");
        script.src = "/vendor/rrweb/rrweb-replay.min.js";
        script.async = true;
        script.onload = () => {
            const found = (window as unknown as { rrweb?: RrwebGlobal }).rrweb;
            if (found) resolve(found);
            else reject(new Error("player"));
        };
        script.onerror = () => {
            library = null;
            reject(new Error("player"));
        };
        document.head.appendChild(script);
    });
    return library;
}

async function readChunk(scope: string, siteId: string, id: string, seq: number): Promise<ReplayEvent[]> {
    const query = new URLSearchParams({ scopeType: scope, scopeId: siteId, id, seq: String(seq) });
    const response = await fetch(`/api/analytics/replay/chunk?${query}`, { credentials: "same-origin" });
    if (!response.ok || !response.body) throw new Error("chunk");
    const text = await new Response(response.body.pipeThrough(new DecompressionStream("gzip"))).text();
    return JSON.parse(text) as ReplayEvent[];
}

const SPEEDS = ["1", "2", "4", "8"] as const;

const MARKER_STYLE: Readonly<Record<MarkerKind, string>> = {
    page: "bg-primary",
    click: "bg-muted-foreground/60",
    rage: "bg-danger",
    dead: "bg-warning"
};

/** Recordings being deleted, left out of the list meanwhile. */
export const replayDepartures = createDepartures();

export function ReplayPlayer({
    scope,
    siteId,
    replay,
    canEdit,
    onClose,
    onDeleted
}: {
    scope: string;
    siteId: string;
    replay: ReplayRow;
    canEdit: boolean;
    onClose: () => void;
    onDeleted: () => void;
}) {
    const t = useTranslations("analytics");
    const stage = useRef<HTMLDivElement | null>(null);
    const holder = useRef<HTMLDivElement | null>(null);
    const player = useRef<Replayer | null>(null);
    const [status, setStatus] = useState<"loading" | "ready" | "gone" | "failed">("loading");
    const [events, setEvents] = useState<ReplayEvent[]>([]);
    const [playing, setPlaying] = useState(false);
    const [speed, setSpeed] = useState<(typeof SPEEDS)[number]>("1");
    const [skipIdle, setSkipIdle] = useState(true);
    const [now, setNow] = useState(0);
    const [total, setTotal] = useState(0);
    const [confirming, setConfirming] = useState(false);
    const toast = useToast();
    const [problem, setProblem] = useState<string | null>(null);

    useEffect(() => {
        let live = true;
        let replayer: Replayer | null = null;
        (async () => {
            try {
                const listed = await getReplayChunksAction({ scopeType: scope, scopeId: siteId, id: replay.id });
                if (!live) return;
                if (listed.error) return setStatus("failed");
                if (!listed.chunks || listed.chunks.length === 0) return setStatus("gone");
                const [rrweb, ...parts] = await Promise.all([
                    loadLibrary(),
                    ...listed.chunks.map((chunk) => readChunk(scope, siteId, replay.id, chunk.seq))
                ]);
                if (!live) return;
                const all = (parts as ReplayEvent[][]).flat().sort((a, b) => a.timestamp - b.timestamp);
                if (all.length < 2) return setStatus("gone");
                const root = holder.current;
                if (!root) return;
                replayer = new rrweb.Replayer(all, { root, skipInactive: true, speed: 1, showWarning: false, mouseTail: { strokeStyle: "#e5484d" } });
                player.current = replayer;
                const fit = (dimension?: { width: number; height: number }) => {
                    const box = stage.current;
                    if (!box || !replayer) return;
                    const width = dimension?.width || replay.width || 1280;
                    const height = dimension?.height || replay.height || 720;
                    const scale = Math.min(1, box.clientWidth / width, (window.innerHeight * 0.55) / height);
                    replayer.wrapper.style.transform = `scale(${scale})`;
                    replayer.wrapper.style.transformOrigin = "top left";
                    root.style.width = `${width * scale}px`;
                    root.style.height = `${height * scale}px`;
                };
                replayer.on("resize", fit as (payload: never) => void);
                replayer.on("finish", (() => setPlaying(false)) as (payload: never) => void);
                fit();
                setEvents(all);
                setTotal(replayer.getMetaData().totalTime);
                setStatus("ready");
                replayer.play();
                setPlaying(true);
            } catch {
                if (live) setStatus("failed");
            }
        })();
        return () => {
            live = false;
            try {
                replayer?.pause();
                replayer?.destroy?.();
            } catch {
                /* already gone */
            }
            player.current = null;
        };
    }, [scope, siteId, replay.id, replay.width, replay.height]);

    useEffect(() => {
        if (status !== "ready") return;
        const tick = setInterval(() => player.current && setNow(player.current.getCurrentTime()), 200);
        return () => clearInterval(tick);
    }, [status]);

    useEffect(() => {
        player.current?.setConfig({ speed: Number(speed), skipInactive: skipIdle });
    }, [speed, skipIdle, status]);

    const signals = useMemo(() => (events.length ? deriveSignals(events) : null), [events]);
    const start = events[0]?.timestamp ?? 0;

    const toggle = useCallback(() => {
        const current = player.current;
        if (!current) return;
        if (playing) current.pause();
        else current.play(now >= total ? 0 : now);
        setPlaying(!playing);
    }, [playing, now, total]);

    const seek = (offset: number) => {
        const current = player.current;
        if (!current) return;
        const bounded = Math.min(Math.max(offset, 0), total);
        if (playing) current.play(bounded);
        else current.pause(bounded);
        setNow(bounded);
    };

    const remove = async () => {
        // The player closes and the recording leaves the list at once.
        const { id } = replay;
        void replayDepartures
            .leave(id, () => deleteReplayAction({ scopeType: scope, scopeId: siteId, id }))
            .then((refused) => {
                if (refused === null) return onDeleted();
                toast.show({ title: refused || t("replays.notDeleted") });
            });
        onClose();
    };

    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent className="flex max-h-[92vh] w-[min(100vw-2rem,72rem)] max-w-none flex-col gap-3 overflow-hidden">
                <DialogHeader>
                    <DialogTitle className="min-w-0 truncate" title={replay.entryPath}>
                        {replay.entryPath}
                    </DialogTitle>
                </DialogHeader>
                <div ref={stage} className={cn("relative flex min-h-48 min-w-0 justify-center overflow-hidden rounded-md border border-border bg-muted/30", confirming && "hidden")}>
                    <div ref={holder} className={cn("origin-top-left", status !== "ready" && "hidden")} />
                    {status === "loading" ? <Skeleton className="absolute inset-0" /> : null}
                    {status === "gone" ? <p className="self-center px-4 py-10 text-sm text-muted-foreground">{t("replays.gone")}</p> : null}
                    {status === "failed" ? <p className="self-center px-4 py-10 text-sm text-danger-ink">{t("replays.playerFailed")}</p> : null}
                </div>
                {status === "ready" && !confirming ? (
                    <div className="flex min-w-0 flex-col gap-2">
                        <div className="flex min-w-0 items-center gap-3">
                            <Button type="button" size="icon" variant="secondary" onClick={toggle} aria-label={playing ? t("replays.pause") : t("replays.play")}>
                                {playing ? <Pause aria-hidden /> : <Play aria-hidden />}
                            </Button>
                            <div className="relative h-6 min-w-0 flex-1">
                                <input
                                    type="range"
                                    min={0}
                                    max={Math.max(total, 1)}
                                    value={Math.min(now, total)}
                                    onChange={(event) => seek(Number(event.target.value))}
                                    aria-label={t("replays.timeline")}
                                    className="absolute inset-x-0 top-2 h-2 w-full cursor-pointer accent-primary"
                                />
                                {signals?.markers.map((marker, index) => (
                                    <button
                                        key={`${marker.at}-${index}`}
                                        type="button"
                                        onClick={() => seek(marker.at - start)}
                                        title={`${t(`replays.marker.${marker.kind}`)} - ${duration(Math.round((marker.at - start) / 1000))}`}
                                        aria-label={t(`replays.marker.${marker.kind}`)}
                                        className={cn("absolute top-0 h-1.5 w-1 -translate-x-1/2 rounded-sm", MARKER_STYLE[marker.kind])}
                                        style={{ left: `${total > 0 ? Math.min(100, Math.max(0, ((marker.at - start) / total) * 100)) : 0}%` }}
                                    />
                                ))}
                            </div>
                            <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                                {duration(Math.round(now / 1000))} / {duration(Math.round(total / 1000))}
                            </span>
                        </div>
                        <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2">
                            <div className="flex min-w-0 flex-wrap items-center gap-3">
                                <SegmentedControl
                                    size="sm"
                                    value={speed}
                                    onValueChange={(next) => setSpeed(next as (typeof SPEEDS)[number])}
                                    aria-label={t("replays.speed")}
                                    options={SPEEDS.map((value) => ({ value, label: `${value}x` }))}
                                />
                                <label className="flex items-center gap-2 text-sm">
                                    <Switch checked={skipIdle} onChange={setSkipIdle} aria-label={t("replays.skipIdle")} />
                                    {t("replays.skipIdle")}
                                </label>
                            </div>
                            <div className="flex min-w-0 flex-wrap items-center gap-3 text-xs text-muted-foreground">
                                {signals ? (
                                    <>
                                        <span>{t("replays.pagesCount", { count: String(signals.pages) })}</span>
                                        <span>{t("replays.clicksCount", { count: String(signals.clicks) })}</span>
                                        <span className={cn(signals.rageClicks > 0 && "text-danger-ink")}>{t("replays.rageCount", { count: String(signals.rageClicks) })}</span>
                                        <span>{t("replays.deadCount", { count: String(signals.deadClicks) })}</span>
                                    </>
                                ) : null}
                                {canEdit ? (
                                    <Button type="button" size="sm" variant="ghost" onClick={() => setConfirming(true)}>
                                        <Trash2 aria-hidden />
                                        {t("replays.delete")}
                                    </Button>
                                ) : null}
                            </div>
                        </div>
                    </div>
                ) : canEdit && status !== "loading" && !confirming ? (
                    <div className="flex justify-end">
                        <Button type="button" size="sm" variant="ghost" onClick={() => setConfirming(true)}>
                            <Trash2 aria-hidden />
                            {t("replays.delete")}
                        </Button>
                    </div>
                ) : null}
                {confirming ? (
                    <div className="flex min-w-0 flex-col gap-3 rounded-md border border-border p-4">
                        <p className="text-sm font-medium">{t("replays.deleteTitle")}</p>
                        <p className="text-sm text-muted-foreground">{t("replays.deleteBody")}</p>
                        {problem ? <p className="text-sm text-danger-ink">{problem}</p> : null}
                        <div className="flex flex-wrap justify-end gap-2">
                            <Button type="button" variant="ghost" onClick={() => setConfirming(false)}>
                                {t("replays.cancel")}
                            </Button>
                            <Button type="button" variant="danger" onClick={remove}>
                                {t("replays.delete")}
                            </Button>
                        </div>
                    </div>
                ) : null}
            </DialogContent>
        </Dialog>
    );
}
