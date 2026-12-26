"use client";

/**
 * Analytics, heatmaps: the site's own page behind a canvas of where visitors clicked
 * and how far they got.
 *
 * Left, a searchable picker of the pages that have counts; right, one page at a
 * window size with a layer of clicks, scroll depth or pointer movement over the live
 * page in a frame. The frame is the page opened with `?polaris-heatmap=preview`,
 * which the tracker answers by reporting the page's size and recording nothing. A
 * page that will not be framed, or that sits behind a sign-in, never answers - the
 * viewer says so after a few seconds and draws the counts over an empty page.
 */

import { LoadMore } from "./load-more";
import { grouped } from "./analytics-format";
import type { PanelProps } from "./analytics-reports";
import { useCursorList } from "../telemetry/use-cursor-list";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { averageDepth, halfReach, shareAt } from "./heatmap-stats";
import { CollectingOff, TurnOnRecording } from "./turn-on-recording";
import type { HeatmapPageRow, HeatmapRead } from "@/lib/analytics-heatmap";
import { ExternalLink, Flame, Monitor, Search, Smartphone, Tablet } from "lucide-react";
import { clickPixels, drawBlobs, drawScroll, heatColor, movePixels } from "./heatmap-canvas";
import {
    getRecordingStateAction,
    listHeatmapPagesAction,
    readHeatmapAction,
    type RecordingState
} from "./recording-actions";
import {
    Button,
    Card,
    CardBody,
    CardHeader,
    CardTitle,
    EmptyState,
    Input,
    Select,
    SegmentedControl,
    Skeleton,
    Switch,
    cn
} from "@polaris/ui";

/** The width each window size is drawn at, as a visitor with that screen saw the page. */
const WIDTH = { mobile: 390, tablet: 768, desktop: 1280 } as const;
type Viewport = keyof typeof WIDTH;
type Layer = "click" | "scroll" | "move";
const VIEWPORTS = [
    ["desktop", Monitor],
    ["tablet", Tablet],
    ["mobile", Smartphone]
] as const;

/** How long a page gets to answer from its frame before the viewer says it will not. */
const FRAME_WAIT_MS = 8000;

/** The tallest canvas browsers still draw. */
const MAX_HEIGHT = 30_000;

/** Reads already answered this visit, drawn at once while they are asked again. */
const reads = new Map<string, HeatmapRead | null>();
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

    if (error) return <p role="alert" className="text-sm text-danger-ink">{t("heatmaps.failed")}</p>;
    if (!state) return <HeatmapSkeleton />;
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
            <Workspace key={`${scope}:${siteId}`} {...props} state={state} />
        </div>
    );
}

/** The picker and the stage, in the shape they take, while the first answer is on its way. */
function HeatmapSkeleton() {
    return (
        <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-[16rem_minmax(0,1fr)]">
            <Skeleton className="h-48 w-full lg:h-[32rem]" />
            <div className="flex min-w-0 flex-col gap-3">
                <Skeleton className="h-9 w-full" />
                <Skeleton className="h-[28rem] w-full" />
            </div>
        </div>
    );
}

interface PageChoice {
    readonly path: string;
    readonly views: number;
    readonly clicks: number;
    readonly viewports: readonly string[];
}

/** One row per page, its window sizes added together, in the order first seen. */
function byPath(rows: readonly HeatmapPageRow[]): PageChoice[] {
    const pages = new Map<string, PageChoice>();
    for (const row of rows) {
        const held = pages.get(row.path);
        pages.set(row.path, {
            path: row.path,
            views: (held?.views ?? 0) + row.views,
            clicks: (held?.clicks ?? 0) + row.clicks,
            viewports: [...(held?.viewports ?? []), row.viewport]
        });
    }
    return [...pages.values()];
}

function Workspace(props: PanelProps & { state: RecordingState }) {
    const t = useTranslations("analytics");
    const { scope, siteId } = props;
    const [typed, setTyped] = useState("");
    const [query, setQuery] = useState("");
    const [path, setPath] = useState<string | null>(null);
    const [viewport, setViewport] = useState<Viewport>("desktop");

    useEffect(() => {
        const wait = setTimeout(() => setQuery(typed.trim()), 250);
        return () => clearTimeout(wait);
    }, [typed]);

    const list = useCursorList<HeatmapPageRow>(
        async (cursor) => {
            const result = await listHeatmapPagesAction({ scopeType: scope, scopeId: siteId, cursor, query });
            if (result.error || !result.rows) return { error: result.error ?? t("heatmaps.failed") };
            return { data: { items: result.rows, next: result.next ?? null } };
        },
        `${scope}:${siteId}:${query}`,
        undefined,
        "analytics-heatmap-pages"
    );
    const pages = byPath(list.items ?? []);

    const choose = useCallback((page: PageChoice) => {
        setPath(page.path);
        setViewport((current) => (page.viewports.includes(current) ? current : (page.viewports[0] as Viewport)));
    }, []);

    // The most recently seen page is opened without being asked for.
    const first = pages[0];
    useEffect(() => {
        if (path === null && first) choose(first);
    }, [path, first, choose]);

    if (list.items !== null && list.items.length === 0 && !query && !typed) {
        if (list.error) {
            return (
                <EmptyState
                    icon={<Flame className="size-5" />}
                    title={t("heatmaps.failed")}
                    action={<Button size="sm" variant="outline" onClick={list.reload}>{t("sessions.retry")}</Button>}
                />
            );
        }
        return <EmptyState icon={<Flame className="size-5" />} title={t("heatmaps.emptyTitle")} description={t("heatmaps.none")} />;
    }

    return (
        <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-[16rem_minmax(0,1fr)]">
            <Card className="min-w-0 self-start">
                <CardHeader className="pb-2">
                    <CardTitle className="text-sm">{t("heatmaps.pages")}</CardTitle>
                </CardHeader>
                <CardBody className="flex flex-col gap-2 pt-0">
                    <div className="relative">
                        <Search className="pointer-events-none absolute start-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
                        <Input
                            type="search"
                            value={typed}
                            onChange={(event) => setTyped(event.target.value)}
                            placeholder={t("heatmaps.search")}
                            aria-label={t("heatmaps.search")}
                            maxLength={200}
                            className="h-8 ps-8"
                        />
                    </div>
                    {list.items === null ? (
                        <div className="flex flex-col gap-2" data-testid="heatmap-pages-loading">
                            {[0, 1, 2, 3].map((row) => (
                                <Skeleton key={row} className="h-11 w-full" />
                            ))}
                        </div>
                    ) : pages.length === 0 ? (
                        <p className="px-2 py-6 text-center text-sm text-muted-foreground">{list.error || t("heatmaps.noMatch")}</p>
                    ) : (
                        <ul className="flex max-h-64 flex-col overflow-y-auto overscroll-contain lg:max-h-[36rem]">
                            {pages.map((page) => (
                                <li key={page.path}>
                                    <button
                                        type="button"
                                        onClick={() => choose(page)}
                                        aria-pressed={path === page.path}
                                        className={cn(
                                            "flex w-full min-w-0 flex-col rounded-md px-2 py-1.5 text-start hover:bg-muted/60",
                                            path === page.path && "bg-muted"
                                        )}
                                    >
                                        <span className="w-full truncate text-sm font-medium" title={page.path}>
                                            {page.path}
                                        </span>
                                        <span className="w-full truncate text-xs tabular-nums text-muted-foreground">
                                            {t("heatmaps.summary", { views: grouped(page.views), clicks: grouped(page.clicks) })}
                                        </span>
                                    </button>
                                </li>
                            ))}
                        </ul>
                    )}
                    {list.more ? <LoadMore onMore={list.loadMore} loading={list.paging} label={t("sessions.more")} /> : null}
                </CardBody>
            </Card>
            {path ? (
                <Viewer {...props} path={path} viewport={viewport} onViewport={setViewport} />
            ) : (
                <Skeleton className="h-[28rem] w-full" />
            )}
        </div>
    );
}

function Viewer({
    scope,
    siteId,
    state,
    path,
    viewport,
    onViewport
}: PanelProps & { state: RecordingState; path: string; viewport: Viewport; onViewport: (next: Viewport) => void }) {
    const t = useTranslations("analytics");
    const [days, setDays] = useState("30");
    const [layer, setLayer] = useState<Layer>("click");
    const [zoom, setZoom] = useState<"fit" | "full">("fit");
    const [overlay, setOverlay] = useState(true);
    const [round, setRound] = useState(0);
    const key = `${scope}:${siteId}:${path}:${viewport}:${days}`;
    const [answer, setAnswer] = useState<{ key: string; heat?: HeatmapRead | null; failed?: boolean }>({ key });

    useEffect(() => {
        let live = true;
        setAnswer({ key, heat: reads.get(key) });
        void readHeatmapAction({ scopeType: scope, scopeId: siteId, path, viewport, days: Number(days) })
            .then((result) => {
                if (!live) return;
                if (result.error) return setAnswer({ key, failed: true });
                reads.set(key, result.heatmap ?? null);
                if (reads.size > 50) reads.delete(reads.keys().next().value!);
                setAnswer({ key, heat: result.heatmap ?? null });
            })
            .catch(() => {
                if (live) setAnswer({ key, failed: true });
            });
        return () => {
            live = false;
        };
    }, [key, scope, siteId, path, viewport, days, round]);

    // An answer for the page shown before is never drawn over this one.
    const current = answer.key === key ? answer : { key, heat: reads.get(key), failed: false };
    const heat = current.heat;
    const clicks = heat ? heat.clicks.reduce((sum, cell) => sum + cell[2], 0) : 0;
    const address = state.origin && heat ? `${state.origin}${heat.sample}` : null;

    return (
        <div className="flex min-w-0 flex-col gap-3">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
                <SegmentedControl
                    size="sm"
                    value={viewport}
                    onValueChange={(next) => onViewport(next as Viewport)}
                    aria-label={t("heatmaps.device")}
                    options={VIEWPORTS.map(([value, Icon]) => ({
                        value,
                        label: (
                            <span className="inline-flex items-center gap-1.5">
                                <Icon className="size-3.5 shrink-0" aria-hidden />
                                <span className="sr-only sm:not-sr-only">{t(`heatmaps.viewport.${value}`)}</span>
                            </span>
                        )
                    }))}
                />
                <SegmentedControl
                    size="sm"
                    value={layer}
                    onValueChange={(next) => setLayer(next as Layer)}
                    aria-label={t("heatmaps.layer")}
                    options={[
                        { value: "click", label: t("heatmaps.layerClick") },
                        { value: "scroll", label: t("heatmaps.layerScroll") },
                        { value: "move", label: t("heatmaps.layerMove") }
                    ]}
                />
                <Select
                    value={days}
                    aria-label={t("heatmaps.window")}
                    className="h-8 w-40"
                    options={["7", "30", "90"].map((value) => ({ value, label: t("heatmaps.days", { days: value }) }))}
                    onValueChange={setDays}
                />
            </div>
            {current.failed ? (
                <EmptyState
                    icon={<Flame className="size-5" />}
                    title={t("heatmaps.failed")}
                    action={<Button size="sm" variant="outline" onClick={() => setRound((value) => value + 1)}>{t("sessions.retry")}</Button>}
                />
            ) : heat === undefined ? (
                <div className="flex flex-col gap-3" data-testid="heatmap-loading">
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                        {[0, 1, 2, 3].map((tile) => (
                            <Skeleton key={tile} className="h-16 w-full" />
                        ))}
                    </div>
                    <Skeleton className="h-[28rem] w-full" />
                </div>
            ) : heat === null || heat.views === 0 ? (
                <EmptyState icon={<Flame className="size-5" />} title={t("heatmaps.noDevice")} description={t("heatmaps.noDeviceHint")} />
            ) : (
                <>
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                        <Figure label={t("heatmaps.statViews")} value={grouped(heat.views)} />
                        <Figure label={t("heatmaps.statClicks")} value={grouped(clicks)} />
                        <Figure label={t("heatmaps.statDepth")} value={`${averageDepth(heat.reach)}%`} />
                        <Figure label={t("heatmaps.statHalf")} value={`${halfReach(heat.reach)}%`} />
                    </div>
                    <Stage
                        key={`${path}|${viewport}`}
                        heat={heat}
                        path={path}
                        address={address}
                        hasOrigin={Boolean(state.origin)}
                        width={WIDTH[viewport]}
                        layer={layer}
                        zoom={zoom}
                        onZoom={setZoom}
                        overlay={overlay}
                        onOverlay={setOverlay}
                    />
                    {layer === "scroll" ? <ReachList heat={heat} /> : layer === "click" ? <TargetList heat={heat} clicks={clicks} /> : null}
                </>
            )}
        </div>
    );
}

function Figure({ label, value }: { label: string; value: string }) {
    return (
        <Card className="min-w-0">
            <CardBody className="flex flex-col gap-0.5 p-3">
                <span className="truncate text-xs text-muted-foreground" title={label}>
                    {label}
                </span>
                <span className="truncate text-lg font-semibold tabular-nums">{value}</span>
            </CardBody>
        </Card>
    );
}

/** The page in its frame at the chosen size, with the layer drawn over it. */
function Stage({
    heat,
    path,
    address,
    hasOrigin,
    width,
    layer,
    zoom,
    onZoom,
    overlay,
    onOverlay
}: {
    heat: HeatmapRead;
    path: string;
    address: string | null;
    hasOrigin: boolean;
    width: number;
    layer: Layer;
    zoom: "fit" | "full";
    onZoom: (next: "fit" | "full") => void;
    overlay: boolean;
    onOverlay: (next: boolean) => void;
}) {
    const t = useTranslations("analytics");
    const [size, setSize] = useState<{ height: number } | null>(null);
    const [blocked, setBlocked] = useState(false);
    const [available, setAvailable] = useState(0);
    const [depth, setDepth] = useState<number | null>(null);
    const frame = useRef<HTMLIFrameElement | null>(null);
    const canvas = useRef<HTMLCanvasElement | null>(null);
    const box = useRef<HTMLDivElement | null>(null);
    const src = address ? `${address}${address.includes("?") ? "&" : "?"}polaris-heatmap=preview` : null;

    // The frame answers with the page's size; no answer is the page refusing to be shown.
    useEffect(() => {
        if (!src) return;
        let answered = false;
        const listen = (event: MessageEvent) => {
            const data = event.data as { polarisHeatmap?: number; height?: number } | null;
            if (event.source !== frame.current?.contentWindow || !data || data.polarisHeatmap !== 1) return;
            answered = true;
            setSize({ height: Number(data.height) || 0 });
            setBlocked(false);
        };
        addEventListener("message", listen);
        const wait = setTimeout(() => {
            if (!answered) setBlocked(true);
        }, FRAME_WAIT_MS);
        return () => {
            removeEventListener("message", listen);
            clearTimeout(wait);
        };
    }, [src]);

    useEffect(() => {
        const node = box.current;
        if (!node || typeof ResizeObserver === "undefined") return;
        const watch = new ResizeObserver(() => setAvailable(node.clientWidth));
        watch.observe(node);
        setAvailable(node.clientWidth);
        return () => watch.disconnect();
    }, []);

    const height = Math.min(MAX_HEIGHT, Math.max(size?.height ?? 0, heat.height, 600));
    const scale = zoom === "fit" && available > 0 ? Math.min(1, available / width) : 1;
    const peak = (layer === "move" ? heat.moves : heat.clicks).reduce((best, cell) => Math.max(best, cell[2]), 0);

    useEffect(() => {
        const target = canvas.current;
        if (!target) return;
        target.width = width;
        target.height = height;
        if (layer === "scroll") drawScroll(target, heat.reach);
        else if (layer === "move") drawBlobs(target, movePixels(heat.moves, width), 40);
        else drawBlobs(target, clickPixels(heat.clicks, width), 26);
    }, [heat, layer, width, height]);

    const gradient = [0, 0.4, 0.7, 1].map((stop) => `rgb(${heatColor(stop)})`).join(", ");

    return (
        <Card className="min-w-0 overflow-hidden">
            <div className="flex min-w-0 flex-wrap items-center gap-2 border-b border-border px-3 py-2">
                <span className="min-w-0 flex-1 basis-40 truncate rounded-md bg-muted px-2 py-1 font-mono text-xs text-muted-foreground" title={address ?? path}>
                    {address ?? path}
                </span>
                <label className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
                    <Switch checked={overlay} onChange={onOverlay} aria-label={t("heatmaps.overlay")} />
                    {t("heatmaps.overlay")}
                </label>
                <SegmentedControl
                    size="sm"
                    value={zoom}
                    onValueChange={(next) => onZoom(next === "full" ? "full" : "fit")}
                    aria-label={t("heatmaps.zoom")}
                    options={[
                        { value: "fit", label: t("heatmaps.fit") },
                        { value: "full", label: "100%" }
                    ]}
                />
                {address ? (
                    <Button asChild size="icon" variant="ghost" title={t("heatmaps.open")}>
                        <a href={address} target="_blank" rel="noreferrer noopener" aria-label={t("heatmaps.open")}>
                            <ExternalLink aria-hidden />
                        </a>
                    </Button>
                ) : null}
            </div>
            {blocked || !src ? (
                <p role="status" className="border-b border-border px-3 py-2 text-xs text-muted-foreground">
                    {hasOrigin ? t("heatmaps.blocked") : t("heatmaps.noAddress")}
                </p>
            ) : null}
            {layer === "move" && heat.moves.length === 0 ? (
                <p role="status" className="border-b border-border px-3 py-2 text-xs text-muted-foreground">
                    {t("heatmaps.noMoves")}
                </p>
            ) : null}
            <div ref={box} className="max-h-[70vh] min-w-0 overflow-auto overscroll-contain bg-muted/40">
                <div style={{ width: width * scale, height: height * scale }} className="relative mx-auto overflow-hidden bg-background">
                    <div style={{ width, height, transform: `scale(${scale})`, transformOrigin: "top left" }} className="relative">
                        {src && !blocked ? (
                            <iframe
                                ref={frame}
                                src={src}
                                title={path}
                                // The page runs its own scripts, so the tracker can answer; it gets no more of this origin than that.
                                sandbox="allow-scripts allow-same-origin"
                                referrerPolicy="no-referrer"
                                scrolling="no"
                                tabIndex={-1}
                                style={{ width, height }}
                                className="absolute inset-0 border-0"
                            />
                        ) : null}
                        <canvas
                            ref={canvas}
                            aria-hidden
                            className={cn("pointer-events-none absolute inset-0", !overlay && "hidden")}
                            style={{ width, height }}
                        />
                    </div>
                    {layer === "scroll" && overlay ? (
                        <div
                            aria-hidden
                            className="absolute inset-0"
                            onMouseMove={(event) => {
                                const bounds = event.currentTarget.getBoundingClientRect();
                                setDepth(Math.min(100, Math.max(0, Math.floor(((event.clientY - bounds.top) / bounds.height) * 20) * 5)));
                            }}
                            onMouseLeave={() => setDepth(null)}
                        >
                            {depth !== null ? (
                                <div className="pointer-events-none absolute inset-x-0 border-t border-foreground" style={{ top: `${depth}%` }}>
                                    <span className="ms-2 inline-block rounded bg-background px-2 py-0.5 text-xs font-medium text-foreground shadow">
                                        {t("heatmaps.reached", { share: String(shareAt(heat.reach, depth)), depth: String(depth) })}
                                    </span>
                                </div>
                            ) : null}
                        </div>
                    ) : null}
                </div>
            </div>
            <div className="flex min-w-0 flex-wrap items-center justify-end gap-2 border-t border-border px-3 py-2 text-xs text-muted-foreground">
                <span>{layer === "scroll" ? t("heatmaps.legendFewViews") : t("heatmaps.legendLow")}</span>
                <span aria-hidden className="h-2 w-32 rounded-full" style={{ background: `linear-gradient(to right, ${gradient})` }} />
                <span className="tabular-nums">
                    {layer === "scroll" ? t("heatmaps.legendAllViews") : t("heatmaps.legendHigh", { count: grouped(peak) })}
                </span>
            </div>
        </Card>
    );
}

function TargetList({ heat, clicks }: { heat: HeatmapRead; clicks: number }) {
    const t = useTranslations("analytics");
    return (
        <Card className="min-w-0">
            <CardHeader className="pb-2">
                <CardTitle className="text-sm">{t("heatmaps.targets")}</CardTitle>
            </CardHeader>
            <CardBody className="pt-0">
                {heat.targets.length === 0 ? (
                    <p className="px-2 py-4 text-center text-sm text-muted-foreground">{t("heatmaps.noTargets")}</p>
                ) : (
                    <ol className="flex flex-col text-sm">
                        {heat.targets.slice(0, 10).map((target) => (
                            <li key={`${target.hash}:${target.tag}`} className="relative flex min-w-0 items-center gap-2 py-1.5">
                                <span
                                    aria-hidden
                                    className="absolute inset-y-0.5 start-0 rounded bg-primary/10"
                                    style={{ width: `${clicks > 0 ? Math.min(100, (target.count / clicks) * 100) : 0}%` }}
                                />
                                <code className="relative shrink-0 rounded bg-muted px-1.5 text-xs">{target.tag || "?"}</code>
                                <span className="relative min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground" title={target.hash}>
                                    {target.hash}
                                </span>
                                <span className="relative shrink-0 tabular-nums">{grouped(target.count)}</span>
                                <span className="relative w-12 shrink-0 pe-1 text-end text-xs tabular-nums text-muted-foreground">
                                    {clicks > 0 ? `${Math.round((target.count / clicks) * 100)}%` : "-"}
                                </span>
                            </li>
                        ))}
                    </ol>
                )}
            </CardBody>
        </Card>
    );
}

/** The scroll layer in numbers, for whoever cannot hover the page. */
function ReachList({ heat }: { heat: HeatmapRead }) {
    const t = useTranslations("analytics");
    return (
        <Card className="min-w-0">
            <CardHeader className="pb-2">
                <CardTitle className="text-sm">{t("heatmaps.reachTitle")}</CardTitle>
            </CardHeader>
            <CardBody className="pt-0">
                <ul className="flex flex-col text-sm">
                    {[25, 50, 75, 100].map((depth) => (
                        <li key={depth} className="flex min-w-0 items-center gap-3 py-1.5">
                            <span className="w-12 shrink-0 tabular-nums">{depth}%</span>
                            <span className="h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-muted">
                                <span className="block h-full rounded-full bg-primary" style={{ width: `${shareAt(heat.reach, depth)}%` }} />
                            </span>
                            <span className="w-12 shrink-0 text-end tabular-nums">{shareAt(heat.reach, depth)}%</span>
                        </li>
                    ))}
                </ul>
            </CardBody>
        </Card>
    );
}
