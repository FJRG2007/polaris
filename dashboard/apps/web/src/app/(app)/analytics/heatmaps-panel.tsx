"use client";

/**
 * Analytics, heatmaps: the site's own page behind a canvas of where visitors clicked
 * and how far they got.
 *
 * Left, the pages that have counts (a cursor list); right, one page at a window size
 * with a layer of clicks, scroll depth or pointer movement over the live page in a
 * frame. The frame is the page opened with `?polaris-heatmap=preview`, which the
 * tracker answers by reporting the page's size and recording nothing. A page that
 * will not be framed, or that sits behind a sign-in, never answers - the viewer says
 * so after a few seconds and draws the counts over an empty page of the right height.
 */

import { LoadMore } from "./load-more";
import { grouped } from "./analytics-format";
import type { PanelProps } from "./analytics-reports";
import { useCursorList } from "../telemetry/use-cursor-list";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { ExternalLink, Flame, MousePointerClick } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { HeatmapPageRow, HeatmapRead } from "@/lib/analytics-heatmap";
import { clickPixels, drawBlobs, drawScroll, movePixels } from "./heatmap-canvas";
import { CollectingOff, TurnOnRecording } from "./turn-on-recording";
import {
    getRecordingStateAction,
    listHeatmapPagesAction,
    readHeatmapAction,
    type RecordingState
} from "./recording-actions";
import {
    Badge,
    Button,
    Card,
    CardBody,
    CardHeader,
    CardTitle,
    EmptyState,
    Select,
    SegmentedControl,
    Skeleton,
    cn
} from "@polaris/ui";

/** The width each window size is drawn at, as a visitor with that screen saw the page. */
const WIDTH = { mobile: 390, tablet: 768, desktop: 1280 } as const;
type Viewport = keyof typeof WIDTH;
type Layer = "click" | "scroll" | "move";

/** How long a page gets to answer from its frame before the viewer says it will not. */
const FRAME_WAIT_MS = 8000;

/** The state of a site's switches, kept for the visit so going back draws at once. */
const kept = new Map<string, RecordingState>();

/** Every mounted reader of a site's switches, so turning one on redraws all of them. */
const readers = new Map<string, Set<(state: RecordingState) => void>>();

function share(key: string, state: RecordingState): void {
    kept.set(key, state);
    for (const read of readers.get(key) ?? []) read(state);
}

export function useRecordingState(
    scope: string,
    siteId: string
): { state: RecordingState | null; error: boolean; update: (next: RecordingState) => void } {
    const key = `${scope}:${siteId}`;
    const [state, setState] = useState<RecordingState | null>(kept.get(key) ?? null);
    const [error, setError] = useState(false);
    useEffect(() => {
        const set = readers.get(key) ?? new Set<(state: RecordingState) => void>();
        set.add(setState);
        readers.set(key, set);
        return () => {
            set.delete(setState);
            if (set.size === 0) readers.delete(key);
        };
    }, [key]);
    useEffect(() => {
        let live = true;
        setState(kept.get(key) ?? null);
        setError(false);
        void getRecordingStateAction({ scopeType: scope, scopeId: siteId }).then((result) => {
            if (!live) return;
            if (result.state) share(key, result.state);
            else setError(true);
        });
        return () => {
            live = false;
        };
    }, [key, scope, siteId]);
    const update = useCallback((next: RecordingState) => share(key, next), [key]);
    return { state, error, update };
}

export function HeatmapsPanel(props: PanelProps) {
    const t = useTranslations("analytics");
    const { scope, siteId } = props;
    const { state, error, update } = useRecordingState(scope, siteId);
    const [chosen, setChosen] = useState<{ path: string; viewport: string } | null>(null);

    if (error) return <p className="text-sm text-danger-ink">{t("heatmaps.failed")}</p>;
    if (!state) return <Skeleton className="h-64 w-full" />;
    if (!state.heatmaps) {
        return (
            <EmptyState
                bare
                icon={<Flame className="size-5" />}
                title={t("heatmaps.off")}
                description={t("heatmaps.offHint")}
                action={
                    <TurnOnRecording
                        scope={scope}
                        siteId={siteId}
                        feature="heatmaps"
                        state={state}
                        onOn={update}
                        label={t("heatmaps.turnOn")}
                    />
                }
            />
        );
    }

    return (
        <div className="flex min-w-0 flex-col gap-3">
            <CollectingOff scope={scope} siteId={siteId} state={state} onOn={update} />
            <div className="grid min-w-0 grid-cols-1 gap-4 xl:grid-cols-[18rem_minmax(0,1fr)]">
                <PageList {...props} chosen={chosen} onChoose={setChosen} />
                {chosen ? (
                    <Viewer
                        key={`${chosen.path}|${chosen.viewport}`}
                        {...props}
                        state={state}
                        page={chosen}
                    />
                ) : (
                    <Card className="hidden min-w-0 xl:block">
                        <CardBody className="py-10">
                            <EmptyState
                                bare
                                icon={<MousePointerClick className="size-5" />}
                                title={t("heatmaps.pick")}
                            />
                        </CardBody>
                    </Card>
                )}
            </div>
        </div>
    );
}

function PageList({
    scope,
    siteId,
    chosen,
    onChoose
}: PanelProps & {
    chosen: { path: string; viewport: string } | null;
    onChoose: (page: { path: string; viewport: string }) => void;
}) {
    const t = useTranslations("analytics");
    const list = useCursorList<HeatmapPageRow>(
        async (cursor) => {
            const result = await listHeatmapPagesAction({
                scopeType: scope,
                scopeId: siteId,
                cursor
            });
            if (result.error || !result.rows)
                return { error: result.error ?? t("heatmaps.failed") };
            return { data: { items: result.rows, next: result.next ?? null } };
        },
        `${scope}:${siteId}`,
        undefined,
        "analytics-heatmap-pages"
    );
    return (
        <Card className="min-w-0 self-start">
            <CardHeader className="pb-2">
                <CardTitle className="text-sm">{t("heatmaps.pages")}</CardTitle>
            </CardHeader>
            <CardBody className="pt-0">
                {list.items === null ? (
                    <div className="flex flex-col gap-2">
                        {[0, 1, 2, 3].map((row) => (
                            <Skeleton key={row} className="h-10 w-full" />
                        ))}
                    </div>
                ) : list.items.length === 0 ? (
                    <p className="px-2 py-6 text-center text-sm text-muted-foreground">
                        {list.error || t("heatmaps.none")}
                    </p>
                ) : (
                    <ul className="flex flex-col">
                        {list.items.map((row) => {
                            const active =
                                chosen?.path === row.path && chosen.viewport === row.viewport;
                            return (
                                <li key={`${row.path}|${row.viewport}`}>
                                    <button
                                        type="button"
                                        onClick={() =>
                                            onChoose({ path: row.path, viewport: row.viewport })
                                        }
                                        aria-pressed={active}
                                        className={cn(
                                            "flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-2 text-start text-sm hover:bg-muted/60",
                                            active && "bg-muted"
                                        )}
                                    >
                                        <span
                                            className="min-w-0 flex-1 truncate font-medium"
                                            title={row.path}
                                        >
                                            {row.path}
                                        </span>
                                        <Badge variant="neutral" className="shrink-0">
                                            {t(`heatmaps.viewport.${row.viewport as Viewport}`)}
                                        </Badge>
                                        <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                                            {t("heatmaps.views", { count: grouped(row.views) })}
                                        </span>
                                    </button>
                                </li>
                            );
                        })}
                    </ul>
                )}
                {list.more ? (
                    <LoadMore
                        onMore={list.loadMore}
                        loading={list.paging}
                        label={t("sessions.more")}
                    />
                ) : null}
            </CardBody>
        </Card>
    );
}

function Viewer({
    scope,
    siteId,
    state,
    page
}: PanelProps & { state: RecordingState; page: { path: string; viewport: string } }) {
    const t = useTranslations("analytics");
    const viewport = (page.viewport in WIDTH ? page.viewport : "desktop") as Viewport;
    const [days, setDays] = useState("30");
    const [layer, setLayer] = useState<Layer>("click");
    const [heat, setHeat] = useState<HeatmapRead | null | undefined>(undefined);
    const [failed, setFailed] = useState(false);
    const [size, setSize] = useState<{ width: number; height: number } | null>(null);
    const [blocked, setBlocked] = useState(false);
    const frame = useRef<HTMLIFrameElement | null>(null);
    const canvas = useRef<HTMLCanvasElement | null>(null);
    const box = useRef<HTMLDivElement | null>(null);
    const [available, setAvailable] = useState(0);

    useEffect(() => {
        let live = true;
        setHeat(undefined);
        setFailed(false);
        void readHeatmapAction({
            scopeType: scope,
            scopeId: siteId,
            path: page.path,
            viewport,
            days: Number(days)
        }).then((result) => {
            if (!live) return;
            if (result.error) setFailed(true);
            else setHeat(result.heatmap ?? null);
        });
        return () => {
            live = false;
        };
    }, [scope, siteId, page.path, viewport, days]);

    // The frame answers with the page's size; no answer is the page refusing to be shown.
    useEffect(() => {
        const listen = (event: MessageEvent) => {
            const data = event.data as {
                polarisHeatmap?: number;
                width?: number;
                height?: number;
            } | null;
            if (event.source !== frame.current?.contentWindow || !data || data.polarisHeatmap !== 1)
                return;
            setSize({
                width: Number(data.width) || WIDTH[viewport],
                height: Math.min(Number(data.height) || 0, 60_000)
            });
            setBlocked(false);
        };
        addEventListener("message", listen);
        const wait = setTimeout(() => setBlocked(true), FRAME_WAIT_MS);
        return () => {
            removeEventListener("message", listen);
            clearTimeout(wait);
        };
    }, [viewport, page.path]);

    useEffect(() => {
        const node = box.current;
        if (!node || typeof ResizeObserver === "undefined") return;
        const watch = new ResizeObserver(() => setAvailable(node.clientWidth));
        watch.observe(node);
        setAvailable(node.clientWidth);
        return () => watch.disconnect();
    }, []);

    const width = WIDTH[viewport];
    const height = Math.max(size?.height ?? 0, heat?.height ?? 0, 600);
    const scale = available > 0 ? Math.min(1, available / width) : 1;
    const origin = state.origin;
    const address = origin && heat ? `${origin}${heat.sample}` : null;
    const src = address
        ? `${address}${address.includes("?") ? "&" : "?"}polaris-heatmap=preview`
        : null;

    const draw = useCallback(() => {
        const target = canvas.current;
        if (!target || !heat) return;
        target.width = width;
        target.height = height;
        if (layer === "scroll") drawScroll(target, heat.reach);
        else if (layer === "move") drawBlobs(target, movePixels(heat.moves, width), 40);
        else drawBlobs(target, clickPixels(heat.clicks, width), 26);
    }, [heat, layer, width, height]);
    useEffect(draw, [draw]);

    const layers = useMemo(
        () => [
            { value: "click", label: t("heatmaps.layerClick") },
            { value: "scroll", label: t("heatmaps.layerScroll") },
            ...(heat && heat.moves.length > 0
                ? [{ value: "move", label: t("heatmaps.layerMove") }]
                : [])
        ],
        [heat, t]
    );

    return (
        <Card className="min-w-0">
            <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 pb-2">
                <CardTitle className="min-w-0 truncate text-sm" title={page.path}>
                    {page.path}
                </CardTitle>
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <SegmentedControl
                        size="sm"
                        value={layer}
                        onValueChange={(next) => setLayer(next as Layer)}
                        aria-label={t("heatmaps.layer")}
                        options={layers}
                    />
                    <Select
                        value={days}
                        aria-label={t("heatmaps.window")}
                        className="h-8 w-36"
                        options={["7", "30", "90"].map((value) => ({
                            value,
                            label: t("heatmaps.days", { days: value })
                        }))}
                        onValueChange={setDays}
                    />
                    {address ? (
                        <Button asChild size="icon" variant="ghost" title={t("heatmaps.open")}>
                            <a
                                href={address}
                                target="_blank"
                                rel="noreferrer noopener"
                                aria-label={t("heatmaps.open")}
                            >
                                <ExternalLink aria-hidden />
                            </a>
                        </Button>
                    ) : null}
                </div>
            </CardHeader>
            <CardBody className="flex min-w-0 flex-col gap-3 pt-0">
                {failed ? (
                    <p className="text-sm text-danger-ink">{t("heatmaps.failed")}</p>
                ) : heat === undefined ? (
                    <Skeleton className="h-96 w-full" />
                ) : heat === null ? (
                    <p className="px-2 py-6 text-center text-sm text-muted-foreground">
                        {t("heatmaps.none")}
                    </p>
                ) : (
                    <>
                        <p className="text-xs text-muted-foreground">
                            {t("heatmaps.summary", {
                                views: grouped(heat.views),
                                clicks: grouped(heat.clicks.reduce((sum, cell) => sum + cell[2], 0))
                            })}
                        </p>
                        {blocked || !src ? (
                            <p
                                role="status"
                                className="rounded-md border border-dashed border-border px-3 py-2 text-xs text-muted-foreground"
                            >
                                {origin ? t("heatmaps.blocked") : t("heatmaps.noAddress")}
                            </p>
                        ) : null}
                        <div
                            ref={box}
                            className="min-w-0 overflow-x-hidden rounded-md border border-border bg-background"
                        >
                            <div
                                style={{ width: width * scale, height: height * scale }}
                                className="relative overflow-hidden"
                            >
                                <div
                                    style={{
                                        width,
                                        height,
                                        transform: `scale(${scale})`,
                                        transformOrigin: "top left"
                                    }}
                                    className="relative"
                                >
                                    {src && !blocked ? (
                                        <iframe
                                            ref={frame}
                                            src={src}
                                            title={page.path}
                                            // The page runs its own scripts, so the tracker can answer; it gets no more of this origin than that.
                                            sandbox="allow-scripts allow-same-origin"
                                            referrerPolicy="no-referrer"
                                            scrolling="no"
                                            style={{ width, height }}
                                            className="absolute inset-0 border-0"
                                        />
                                    ) : null}
                                    <canvas
                                        ref={canvas}
                                        aria-hidden
                                        className="pointer-events-none absolute inset-0"
                                        style={{ width, height }}
                                    />
                                </div>
                            </div>
                        </div>
                        {heat.targets.length > 0 && layer === "click" ? (
                            <div className="flex flex-col gap-1">
                                <span className="text-xs font-medium text-muted-foreground">
                                    {t("heatmaps.targets")}
                                </span>
                                <ul className="flex flex-col text-sm">
                                    {heat.targets.slice(0, 8).map((target) => (
                                        <li
                                            key={target.hash}
                                            className="flex min-w-0 items-center gap-2 py-0.5"
                                        >
                                            <code className="shrink-0 rounded bg-muted px-1.5 text-xs">
                                                {target.tag || "?"}
                                            </code>
                                            <span
                                                className="min-w-0 flex-1 truncate text-xs text-muted-foreground"
                                                title={target.hash}
                                            >
                                                {target.hash}
                                            </span>
                                            <span className="shrink-0 tabular-nums">
                                                {grouped(target.count)}
                                            </span>
                                        </li>
                                    ))}
                                </ul>
                            </div>
                        ) : null}
                    </>
                )}
            </CardBody>
        </Card>
    );
}
