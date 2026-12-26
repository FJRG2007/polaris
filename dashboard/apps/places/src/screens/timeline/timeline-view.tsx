"use client";

/**
 * What was recorded, laid out along time.
 *
 * The way every recorder answers "what happened at 03:12": one track per camera,
 * recording drawn as bars, detections as marks on it, and the whole thing
 * scrubbable - press anywhere on a track and the footage plays from there.
 *
 * - Nothing is drawn for a camera that keeps nothing, and the lane says so
 *   instead of looking like a quiet night.
 * - Motion recording draws as marks (a clip each time something moved);
 *   continuous recording draws as a solid bar.
 * - The picture can be split into 2, 4 or 9 cameras that show the same instant,
 *   and every recording says why it was kept.
 * - The window is a day at most and zooms down to ten minutes. Only the window on
 *   screen is read, by the server, bounded; the last answer stays drawn while the
 *   next arrives, so zooming never blanks the tracks.
 * - Keys on the tracks: arrows step ten seconds (shift: a minute), [ and ] jump to
 *   the previous and next event, + and - zoom.
 */

import * as actions from "../actions";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
    ChevronLeft,
    ChevronRight,
    Download,
    Loader2,
    Search,
    SkipBack,
    SkipForward,
    Video,
    ZoomIn,
    ZoomOut
} from "lucide-react";
import {
    Badge,
    Button,
    DateInput,
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    EmptyState,
    Select,
    Skeleton,
    cn
} from "@polaris/ui";
import { hostUi } from "@polaris/app-host/client";
import type { EventView } from "../../lib/events";
import type { CameraView } from "../../lib/cameras";
import type { TimelineLane } from "../../lib/timeline";
import * as model from "../../lib/timeline-model";
import { usePlacesT } from "../use-places-t";
import { kindLabel } from "../detection-label";
import { TimelineTile } from "./timeline-tile";

const { runAction } = hostUi.runAction;
const { FramePreview } = hostUi.mediaPlayer;
const { useDisplayFormat } = hostUi.displayFormat;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** The kinds a mark can be, colored so a person at the door reads differently
 *  from the wind in the hedge. */
const MARK_COLOR: Readonly<Record<string, string>> = {
    person: "bg-primary",
    face: "bg-primary",
    vehicle: "bg-warning",
    animal: "bg-success",
    package: "bg-warning",
    tamper: "bg-danger",
    offline: "bg-danger",
    motion: "bg-foreground-subtle"
};

const KINDS = ["", "person", "face", "vehicle", "animal", "package", "motion", "tamper"] as const;

/** Where the pointer is over a track, and the instant under it. */
interface Hover {
    readonly cameraId: string;
    readonly at: number;
    readonly x: number;
    readonly y: number;
}

/** The width of the preview, `w-40`, for keeping it on the screen. */
const PREVIEW_WIDTH = 160;

export function TimelineView() {
    const t = usePlacesT();
    const format = useDisplayFormat();
    const [now] = useState(() => Date.now());
    const [cameras, setCameras] = useState<CameraView[] | null>(null);
    const [cameraId, setCameraId] = useState("");
    const [window_, setWindow] = useState(() => model.dayWindow(now, now));
    const [lanes, setLanes] = useState<TimelineLane[] | null>(null);
    const [loading, setLoading] = useState(false);
    const [playhead, setPlayhead] = useState<number | null>(null);
    const [scrub, setScrub] = useState<number | null>(null);
    const [focus, setFocus] = useState("");
    const [seekSignal, setSeekSignal] = useState(0);
    const [playing, setPlaying] = useState(true);
    const [speed, setSpeed] = useState<number>(1);
    const [count, setCount] = useState<number>(1);
    const [picks, setPicks] = useState<readonly string[]>([]);
    const [hover, setHover] = useState<Hover | null>(null);
    const [note, setNote] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [finding, setFinding] = useState(false);
    const [exporting, setExporting] = useState(false);
    const [width, setWidth] = useState(800);
    const slotsRef = useRef<readonly string[]>([]);
    const axis = useRef<HTMLDivElement | null>(null);
    const lanesRef = useRef<TimelineLane[]>([]);
    lanesRef.current = lanes ?? [];

    useEffect(() => {
        let cancelled = false;
        void actions.listCamerasAction().then((list) => {
            if (!cancelled) setCameras(list.cameras ?? []);
        });
        return () => {
            cancelled = true;
        };
    }, []);

    // The window on screen, and nothing else. The previous answer stays drawn
    // while the next one is on its way.
    useEffect(() => {
        let cancelled = false;
        setLoading(true);
        const timer = setTimeout(() => {
            void (async () => {
                const result = await actions.timelineAction({
                    from: window_.from,
                    to: window_.to,
                    cameraIds: cameraId ? [cameraId] : null
                });
                if (cancelled) return;
                setLoading(false);
                if (result.error) setError(result.error);
                else {
                    setError(null);
                    setLanes([...(result.lanes ?? [])]);
                }
            })();
        }, 120);
        return () => {
            cancelled = true;
            clearTimeout(timer);
        };
    }, [cameraId, window_.from, window_.to]);

    useEffect(() => {
        const element = axis.current;
        if (!element) return;
        const observer = new ResizeObserver(() => setWidth(element.clientWidth || 800));
        observer.observe(element);
        return () => observer.disconnect();
    }, []);

    const scale = window_.to - window_.from;
    const cameraIds = useMemo(() => (cameraId ? [cameraId] : null), [cameraId]);

    const centerOn = useCallback(
        (center: number, size: number) =>
            setWindow(model.windowAround(center, size, Math.max(Date.now(), center))),
        []
    );

    /** Show an instant on every tile. A gap on all of them says so and plays what
     *  comes next on this camera. */
    const seek = useCallback(
        (id: string, at: number, silent = false) => {
            const lane = lanesRef.current.find((item) => item.cameraId === id);
            if (!lane) return;
            const go = (instant: number) => {
                // A camera that is not on screen takes its place again.
                if (!slotsRef.current.includes(id)) setPicks([]);
                setFocus(id);
                setPlayhead(instant);
                setSeekSignal((signal) => signal + 1);
                setPlaying(true);
            };
            const elsewhere = lanesRef.current.some(
                (item) => slotsRef.current.includes(item.cameraId) && model.clipAt(item.clips, at)
            );
            if (model.clipAt(lane.clips, at) || elsewhere) {
                setNote(null);
                go(at);
                return;
            }
            const next = model.nextRecording(lane.clips, at);
            if (next) {
                if (!silent) setNote(t("timeline.nothingThen"));
                go(next.start);
                return;
            }
            go(at);
            setNote(t("timeline.nothingAfter"));
        },
        [t]
    );

    /** Show an instant: the window moves if it is outside, and it plays. */
    const goTo = useCallback(
        (id: string, at: number) => {
            if (at < window_.from || at > window_.to) centerOn(at, scale);
            setCameraId((current) => (current && current !== id ? id : current));
            // The lane may not be loaded for this window yet: asked for it, and
            // played once it arrives.
            setPending({ id, at });
        },
        [centerOn, scale, window_.from, window_.to]
    );
    const [pending, setPending] = useState<{ id: string; at: number } | null>(null);
    useEffect(() => {
        if (!pending || !lanes) return;
        const lane = lanes.find((item) => item.cameraId === pending.id);
        if (!lane || pending.at < window_.from || pending.at > window_.to) return;
        setPending(null);
        seek(pending.id, pending.at, true);
    }, [pending, lanes, seek, window_.from, window_.to]);

    const focused = focus || lanes?.[0]?.cameraId || "";
    const lane = lanes?.find((item) => item.cameraId === focused);
    const slots = model.gridCameras(
        (lanes ?? []).map((item) => item.cameraId),
        focused,
        picks,
        count
    );
    slotsRef.current = slots;
    // The tile that plays and says where the playhead is: the focused one while it
    // has footage there, otherwise the first that does.
    const leader =
        playhead === null
            ? undefined
            : [focused, ...slots].find((id) => {
                  const item = lanes?.find((entry) => entry.cameraId === id);
                  return slots.includes(id) && item && model.clipAt(item.clips, playhead);
              });

    const pick = (index: number, id: string) =>
        setPicks(slots.map((current, at) => (at === index ? id : current === id ? slots[index]! : current)));

    const step = async (direction: "previous" | "next") => {
        const at = playhead ?? (direction === "next" ? window_.from : window_.to);
        const ids = cameraId ? [cameraId] : null;
        // The server answers it, so the event may be well outside the window
        // on screen.
        const result = await runAction(
            () => actions.neighborEventAction({ at, direction, cameraIds: ids }),
            setError
        );
        const found = result?.event;
        if (!found) {
            setNote(t(direction === "next" ? "timeline.noNextEvent" : "timeline.noPreviousEvent"));
            return;
        }
        goTo(found.cameraId, found.at);
    };

    const onKey = (event: React.KeyboardEvent) => {
        // The player answers its own keys.
        if ((event.target as HTMLElement).closest(".plyr, [data-player-tool], input")) return;
        const at = playhead ?? window_.to;
        const id = focused;
        const move = (ms: number) => {
            event.preventDefault();
            if (id) seek(id, at + ms);
        };
        if (event.key === "ArrowLeft") move(event.shiftKey ? -MINUTE : -10_000);
        else if (event.key === "ArrowRight") move(event.shiftKey ? MINUTE : 10_000);
        else if (event.key === "[") void step("previous");
        else if (event.key === "]") void step("next");
        else if (event.key === "+" || event.key === "=") zoom("in");
        else if (event.key === "-") zoom("out");
    };

    const zoom = (direction: "in" | "out") =>
        centerOn(playhead ?? (window_.from + window_.to) / 2, model.stepScale(scale, direction));

    const shift = (direction: -1 | 1) =>
        setWindow((current) => {
            const size = current.to - current.from;
            const nextFrom = current.from + (direction * size) / 2;
            const nextTo = nextFrom + size;
            const limit = Date.now();
            return nextTo > limit
                ? { from: limit - size, to: limit }
                : { from: Math.round(nextFrom), to: Math.round(nextTo) };
        });

    const ticks = useMemo(() => {
        const every = model.tickEvery(scale, width);
        const first = Math.ceil(window_.from / every) * every;
        const list: number[] = [];
        for (let at = first; at < window_.to && list.length < 60; at += every) list.push(at);
        return list;
    }, [scale, width, window_.from, window_.to]);

    /** The leading recording ran out: on with whatever the grid still has. */
    const onEnded = (_cameraId: string, clip: model.ClipSpan) => {
        const shown = lanesRef.current.filter((item) => slotsRef.current.includes(item.cameraId));
        const after = clip.end + 1;
        const next = shown.some((item) => model.clipAt(item.clips, after))
            ? after
            : Math.min(
                  ...shown.map(
                      (item) =>
                          model.nextRecording(item.clips, clip.end - 1)?.start ?? Number.POSITIVE_INFINITY
                  )
              );
        if (!Number.isFinite(next)) {
            setPlaying(false);
            return;
        }
        // The focus stays where it is, so no tile changes place.
        if (next - clip.end > model.JOIN_GAP_MS) setNote(t("timeline.nothingThen"));
        setPlayhead(next);
        setSeekSignal((signal) => signal + 1);
    };

    const onTime = (at: number) => {
        setPlayhead(at);
        // Followed while it plays: a playhead running off the right edge takes
        // the window with it.
        if (at > window_.to || at < window_.from) centerOn(at, scale);
    };

    const playheadFraction =
        scrub !== null
            ? model.fractionOf(scrub, window_.from, window_.to)
            : playhead !== null
              ? model.fractionOf(playhead, window_.from, window_.to)
              : null;

    if (cameras && cameras.length === 0) {
        return (
            <EmptyState
                icon={<Video />}
                title={t("timeline.noCamerasTitle")}
                description={t("timeline.noCamerasBody")}
            />
        );
    }

    return (
        <div className="flex min-w-0 flex-col gap-4" onKeyDown={onKey}>
            <div className="flex flex-wrap items-center gap-2">
                <Select
                    value={cameraId}
                    onValueChange={(value) => {
                        setCameraId(value);
                        setFocus(value);
                        setPicks([]);
                        setPlayhead(null);
                    }}
                    className="w-full sm:w-52"
                    aria-label={t("cameras.columns.camera")}
                    options={[
                        { value: "", label: t("timeline.everyCamera") },
                        ...(cameras ?? []).map((camera) => ({
                            value: camera.id,
                            label: camera.name
                        }))
                    ]}
                />
                <DateInput
                    mode="date"
                    value={model.toInputValue(window_.from, "date")}
                    max={model.toInputValue(now, "date")}
                    clearable={false}
                    onChange={(event) => {
                        const day = model.fromInputValue(event.target.value);
                        if (day !== null) {
                            setWindow(model.dayWindow(day, Date.now()));
                            setPlayhead(null);
                        }
                    }}
                    aria-label={t("timeline.day")}
                    className="w-full sm:w-44"
                />
                <DateInput
                    mode="datetime"
                    value={playhead === null ? "" : model.toInputValue(playhead, "datetime")}
                    max={model.toInputValue(Date.now(), "datetime")}
                    onChange={(event) => {
                        const at = model.fromInputValue(event.target.value);
                        const id = focused || lanes?.[0]?.cameraId;
                        if (at !== null && id) goTo(id, at);
                    }}
                    placeholder={t("timeline.goTo")}
                    aria-label={t("timeline.goTo")}
                    className="w-full sm:w-56"
                />
                <Button variant="secondary" size="sm" onClick={() => setFinding(true)}>
                    <Search className="size-4 shrink-0" />
                    {t("timeline.find")}
                </Button>
                <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setWindow(model.dayWindow(Date.now(), Date.now()))}
                >
                    {t("timeline.today")}
                </Button>
                <div className="ms-auto flex items-center gap-1">
                    <Button
                        variant="ghost"
                        size="icon"
                        aria-label={t("timeline.earlier")}
                        title={t("timeline.earlier")}
                        onClick={() => shift(-1)}
                    >
                        <ChevronLeft className="size-4 shrink-0" />
                    </Button>
                    <Button
                        variant="ghost"
                        size="icon"
                        aria-label={t("timeline.later")}
                        title={t("timeline.later")}
                        onClick={() => shift(1)}
                    >
                        <ChevronRight className="size-4 shrink-0" />
                    </Button>
                    <Button
                        variant="ghost"
                        size="icon"
                        aria-label={t("timeline.zoomOut")}
                        title={t("timeline.zoomOut")}
                        disabled={scale >= 24 * HOUR - 1}
                        onClick={() => zoom("out")}
                    >
                        <ZoomOut className="size-4 shrink-0" />
                    </Button>
                    <Badge variant="neutral" title={t("timeline.scale")}>
                        {scale >= HOUR
                            ? t("timeline.hours", { count: Math.round((scale / HOUR) * 10) / 10 })
                            : t("timeline.minutes", { count: Math.round(scale / MINUTE) })}
                    </Badge>
                    <Button
                        variant="ghost"
                        size="icon"
                        aria-label={t("timeline.zoomIn")}
                        title={t("timeline.zoomIn")}
                        disabled={scale <= 10 * MINUTE + 1}
                        onClick={() => zoom("in")}
                    >
                        <ZoomIn className="size-4 shrink-0" />
                    </Button>
                </div>
            </div>

            {error ? <p className="text-xs text-danger">{error}</p> : null}

            {slots.length > 0 && playhead !== null ? (
                <div
                    className={cn(
                        "grid min-w-0 gap-2",
                        count > 1 && "sm:grid-cols-2",
                        count > 4 && "lg:grid-cols-3"
                    )}
                >
                    {slots.map((id, index) => {
                        const item = lanes?.find((entry) => entry.cameraId === id);
                        return item ? (
                            <TimelineTile
                                key={id}
                                lane={item}
                                cameras={(lanes ?? []).map((entry) => ({
                                    value: entry.cameraId,
                                    label: entry.name
                                }))}
                                onPick={(next) => pick(index, next)}
                                at={playhead}
                                seekSignal={seekSignal}
                                leader={id === leader}
                                single={slots.length === 1}
                                playing={playing}
                                speed={speed}
                                onTime={onTime}
                                onSeek={seek}
                                onEnded={onEnded}
                                onPlayingChange={setPlaying}
                                onSpeedChange={setSpeed}
                            />
                        ) : null;
                    })}
                </div>
            ) : (
                <div className="flex aspect-video max-h-[60vh] w-full items-center justify-center rounded-lg border border-border bg-black px-4 text-center text-sm text-white/70">
                    {t("timeline.pressATrack")}
                </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
                <Button variant="secondary" size="sm" onClick={() => void step("previous")}>
                    <SkipBack className="size-4 shrink-0" />
                    {t("timeline.previousEvent")}
                </Button>
                <Button variant="secondary" size="sm" onClick={() => void step("next")}>
                    <SkipForward className="size-4 shrink-0" />
                    {t("timeline.nextEvent")}
                </Button>
                <div className="flex items-center gap-1" role="group" aria-label={t("timeline.views")}>
                    {model.TILE_COUNTS.map((value) => (
                        <Button
                            key={value}
                            variant={count === value ? "secondary" : "ghost"}
                            size="sm"
                            aria-pressed={count === value}
                            disabled={value > 1 && (lanes?.length ?? 0) < 2}
                            title={t("timeline.viewsOf", { count: value })}
                            aria-label={t("timeline.viewsOf", { count: value })}
                            onClick={() => setCount(value)}
                        >
                            {value}
                        </Button>
                    ))}
                </div>
                <Button
                    variant="ghost"
                    size="sm"
                    className="ms-auto"
                    disabled={!focused}
                    onClick={() => setExporting(true)}
                >
                    <Download className="size-4 shrink-0" />
                    {t("timeline.export")}
                </Button>
            </div>
            {note ? (
                <p role="status" className="text-xs text-foreground-subtle">
                    {note}
                </p>
            ) : null}

            <div
                tabIndex={0}
                role="group"
                aria-label={t("timeline.tracks")}
                className="flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-card p-3 outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
                <div className="flex items-center gap-3">
                    <span className="w-20 shrink-0 text-xs text-foreground-subtle sm:w-32">
                        {format.date(window_.from)}
                        {loading ? <Loader2 className="ms-1 inline size-3 animate-spin" /> : null}
                    </span>
                    <div ref={axis} className="relative h-4 min-w-0 flex-1">
                        {ticks.map((at) => (
                            <span
                                key={at}
                                className="absolute -translate-x-1/2 text-xs text-foreground-subtle"
                                style={{ left: `${model.fractionOf(at, window_.from, window_.to) * 100}%` }}
                            >
                                {format.time(at)}
                            </span>
                        ))}
                    </div>
                </div>
                {lanes === null ? (
                    <div className="flex flex-col gap-2">
                        {[0, 1, 2].map((index) => (
                            <div key={index} className="flex items-center gap-3">
                                <Skeleton className="h-3 w-20 shrink-0 sm:w-32" />
                                <Skeleton className="h-8 min-w-0 flex-1" />
                            </div>
                        ))}
                    </div>
                ) : (
                    lanes.map((item) => (
                        <Lane
                            key={item.cameraId}
                            lane={item}
                            from={window_.from}
                            to={window_.to}
                            selected={item.cameraId === focused}
                            playhead={playheadFraction}
                            ticks={ticks}
                            onScrub={setScrub}
                            onHover={(hovered) =>
                                setHover(hovered ? { cameraId: item.cameraId, ...hovered } : null)
                            }
                            onSeek={(at) => {
                                setScrub(null);
                                seek(item.cameraId, at);
                            }}
                            describe={(event) =>
                                [
                                    event.label ?? kindLabel(event.kind, t),
                                    format.time(event.at, { seconds: true }),
                                    event.zones.join(", ")
                                ]
                                    .filter(Boolean)
                                    .join(" - ")
                            }
                        />
                    ))
                )}
                <Legend />
                {scrub !== null ? (
                    <p className="text-xs text-foreground-subtle">
                        {format.dateTime(scrub, { seconds: true })}
                    </p>
                ) : playhead !== null ? (
                    <p className="text-xs text-foreground-subtle">
                        {lane?.name} - {format.dateTime(playhead, { seconds: true })}
                    </p>
                ) : null}
            </div>

            {hover ? <TrackPreview hover={hover} lanes={lanes ?? []} /> : null}

            {finding ? (
                <FindDialog
                    cameraIds={cameraIds}
                    onClose={() => setFinding(false)}
                    onPick={(event) => {
                        setFinding(false);
                        goTo(event.cameraId, new Date(event.at).getTime());
                    }}
                />
            ) : null}
            {exporting && focused ? (
                <ExportDialog
                    cameraId={focused}
                    center={playhead ?? Date.now()}
                    onClose={() => setExporting(false)}
                />
            ) : null}
        </div>
    );
}

/** One camera's track: what was recorded, what happened, and where it is. */
function Lane({
    lane,
    from,
    to,
    selected,
    playhead,
    ticks,
    onScrub,
    onHover,
    onSeek,
    describe
}: {
    lane: TimelineLane;
    from: number;
    to: number;
    selected: boolean;
    playhead: number | null;
    ticks: readonly number[];
    onScrub: (at: number | null) => void;
    onHover: (hovered: { at: number; x: number; y: number } | null) => void;
    onSeek: (at: number) => void;
    describe: (event: TimelineLane["events"][number]) => string;
}) {
    const t = usePlacesT();
    const spans = useMemo(
        () =>
            model.mergeSpans(
                lane.clips.map((clip) => ({
                    id: clip.id,
                    start: clip.start,
                    end: clip.end,
                    reason: clip.reason
                })),
                from,
                to
            ),
        [lane.clips, from, to]
    );
    const empty = model.emptyLane(lane.recording, spans, lane.detects);
    const track = useRef<HTMLDivElement | null>(null);
    const pressed = useRef(false);

    const at = (clientX: number): number => {
        const box = track.current?.getBoundingClientRect();
        if (!box || box.width <= 0) return from;
        return model.instantAt((clientX - box.left) / box.width, from, to);
    };

    return (
        <div
            className={cn(
                "flex items-center gap-3 rounded-md px-1 py-1",
                selected && "bg-background"
            )}
            // Off-screen lanes of a long list cost nothing to lay out.
            style={{ contentVisibility: "auto", containIntrinsicSize: "auto 2.5rem" }}
        >
            <span
                className="w-20 shrink-0 truncate text-sm text-foreground sm:w-32"
                title={lane.name}
            >
                {lane.name}
            </span>
            <div
                ref={track}
                className="relative h-8 min-w-0 flex-1 cursor-pointer touch-none overflow-hidden rounded bg-background"
                onPointerMove={(event) => {
                    // A finger scrubs instead: there is no hover to preview.
                    if (event.pointerType !== "mouse") return;
                    const box = event.currentTarget.getBoundingClientRect();
                    onHover({ at: at(event.clientX), x: event.clientX, y: box.top });
                }}
                onPointerLeave={() => onHover(null)}
                onPointerDown={(event) => {
                    // An event marker inside the track is its own button.
                    if ((event.target as HTMLElement).closest("button")) return;
                    pressed.current = true;
                    onScrub(at(event.clientX));
                    // Window listeners, not pointer capture: capture would
                    // retarget clicks away from the markers.
                    const move = (next: PointerEvent) => pressed.current && onScrub(at(next.clientX));
                    const stop = (next: PointerEvent) => {
                        window.removeEventListener("pointermove", move);
                        window.removeEventListener("pointerup", stop);
                        window.removeEventListener("pointercancel", stop);
                        if (!pressed.current) return;
                        pressed.current = false;
                        if (next.type === "pointerup") onSeek(at(next.clientX));
                        else onScrub(null);
                    };
                    window.addEventListener("pointermove", move);
                    window.addEventListener("pointerup", stop);
                    window.addEventListener("pointercancel", stop);
                }}
            >
                {ticks.map((tick) => (
                    <span
                        key={tick}
                        className="absolute inset-y-0 w-px bg-border"
                        style={{ left: `${model.fractionOf(tick, from, to) * 100}%` }}
                    />
                ))}
                {spans.map((span) => (
                    <span
                        key={span.start}
                        className={cn(
                            "absolute inset-y-1 rounded-sm",
                            span.continuous ? "bg-primary/50" : "bg-primary"
                        )}
                        style={{
                            left: `${model.fractionOf(span.start, from, to) * 100}%`,
                            width: `max(3px, ${(model.fractionOf(span.end, from, to) - model.fractionOf(span.start, from, to)) * 100}%)`
                        }}
                    />
                ))}
                {lane.events.map((event) => (
                    <button
                        key={event.id}
                        type="button"
                        title={describe(event)}
                        aria-label={describe(event)}
                        className={cn(
                            "absolute bottom-0 h-3 w-1 -translate-x-1/2 rounded-t-sm",
                            MARK_COLOR[event.kind] ?? "bg-foreground-subtle"
                        )}
                        style={{ left: `${model.fractionOf(event.at, from, to) * 100}%` }}
                        onPointerDown={(press) => press.stopPropagation()}
                        onClick={() => onSeek(event.at)}
                    />
                ))}
                {empty ? (
                    <span className="pointer-events-none absolute inset-0 flex items-center px-2 text-xs text-foreground-subtle">
                        {t(
                            empty === "recordingOff"
                                ? "timeline.recordingOff"
                                : empty === "noDetector"
                                  ? "timeline.noDetector"
                                  : "timeline.nothingHere"
                        )}
                    </span>
                ) : null}
                {playhead !== null ? (
                    <span
                        className="pointer-events-none absolute inset-y-0 w-0.5 bg-foreground"
                        style={{ left: `${playhead * 100}%` }}
                    />
                ) : null}
            </div>
        </div>
    );
}

/** The picture of the instant under the pointer, over the track it is on. */
function TrackPreview({ hover, lanes }: { hover: Hover; lanes: readonly TimelineLane[] }) {
    const t = usePlacesT();
    const format = useDisplayFormat();
    const lane = lanes.find((item) => item.cameraId === hover.cameraId);
    const clip = lane ? model.clipAt(lane.clips, hover.at) : null;
    const time = format.time(hover.at, { seconds: true });
    const left = Math.min(
        window.innerWidth - PREVIEW_WIDTH - 8,
        Math.max(8, hover.x - PREVIEW_WIDTH / 2)
    );
    return (
        <div
            className="fixed z-50 -translate-y-full pb-2"
            style={{ left, top: hover.y }}
        >
            <FramePreview
                src={clip ? `/api/home/clips/${clip.id}/video` : null}
                atSeconds={clip ? (hover.at - clip.start) / 1000 : 0}
                label={clip ? time : t("timeline.previewNothing", { time })}
            />
        </div>
    );
}

function Legend() {
    const t = usePlacesT();
    return (
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-foreground-subtle">
            <li className="flex items-center gap-1.5">
                <span className="size-2.5 rounded-sm bg-primary/50" />
                {t("timeline.legendContinuous")}
            </li>
            <li className="flex items-center gap-1.5">
                <span className="size-2.5 rounded-sm bg-primary" />
                {t("timeline.legendMotion")}
            </li>
            <li className="flex items-center gap-1.5">
                <span className="h-3 w-1 rounded-t-sm bg-foreground-subtle" />
                {t("timeline.legendEvents")}
            </li>
        </ul>
    );
}

/** Find a moment by what happened rather than when. */
function FindDialog({
    cameraIds,
    onClose,
    onPick
}: {
    cameraIds: readonly string[] | null;
    onClose: () => void;
    onPick: (event: EventView) => void;
}) {
    const t = usePlacesT();
    const format = useDisplayFormat();
    const [kind, setKind] = useState("");
    const [label, setLabel] = useState("");
    const [zone, setZone] = useState("");
    const [people, setPeople] = useState<{ id: string; name: string; subjectId: string }[]>([]);
    const [zones, setZones] = useState<string[]>([]);
    const [found, setFound] = useState<EventView[] | null>(null);

    useEffect(() => {
        let cancelled = false;
        void Promise.all([actions.listPeopleAction(), actions.listPlaceZoneNamesAction()]).then(
            ([known, areas]) => {
                if (cancelled) return;
                setPeople(known.people ?? []);
                setZones(areas.zones ?? []);
            }
        );
        return () => {
            cancelled = true;
        };
    }, []);

    useEffect(() => {
        let cancelled = false;
        setFound(null);
        void actions
            .listEventsAction({
                cameraId: cameraIds?.[0] ?? null,
                kind: kind || null,
                label: label || null,
                zone: zone || null
            })
            .then((result) => {
                if (!cancelled) setFound(result.events ?? []);
            });
        return () => {
            cancelled = true;
        };
    }, [cameraIds, kind, label, zone]);

    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent className="max-w-lg">
                <DialogHeader>
                    <DialogTitle>{t("timeline.findTitle")}</DialogTitle>
                </DialogHeader>
                <div className="flex min-w-0 flex-col gap-3">
                    <div className="flex flex-wrap gap-2">
                        <Select
                            value={kind}
                            onValueChange={setKind}
                            className="w-40"
                            aria-label={t("events.what")}
                            options={KINDS.map((value) => ({
                                value,
                                label: t(`events.kinds.${value || "all"}`)
                            }))}
                        />
                        {people.length > 0 ? (
                            <Select
                                value={label}
                                onValueChange={setLabel}
                                className="w-40"
                                aria-label={t("events.who")}
                                options={[
                                    { value: "", label: t("events.anybody") },
                                    ...people.map((person) => ({
                                        value: person.subjectId,
                                        label: person.name
                                    }))
                                ]}
                            />
                        ) : null}
                        {zones.length > 0 ? (
                            <Select
                                value={zone}
                                onValueChange={setZone}
                                className="w-40"
                                aria-label={t("events.where")}
                                options={[
                                    { value: "", label: t("events.anywhere") },
                                    ...zones.map((name) => ({ value: name, label: name }))
                                ]}
                            />
                        ) : null}
                    </div>
                    <ul className="flex max-h-80 min-w-0 flex-col gap-1 overflow-y-auto overscroll-contain">
                        {found === null ? (
                            [0, 1, 2].map((index) => <Skeleton key={index} className="h-9 w-full" />)
                        ) : found.length === 0 ? (
                            <li className="text-sm text-foreground-subtle">
                                {t("timeline.findNone")}
                            </li>
                        ) : (
                            found.map((event) => (
                                <li key={event.id} className="min-w-0">
                                    <button
                                        type="button"
                                        className="flex w-full min-w-0 flex-col rounded-md px-2 py-1.5 text-start hover:bg-background"
                                        onClick={() => onPick(event)}
                                    >
                                        <span className="truncate text-sm text-foreground">
                                            {kindLabel(event.kind, t)}
                                            {event.zones.length > 0
                                                ? ` - ${event.zones.join(", ")}`
                                                : ""}
                                        </span>
                                        <span className="truncate text-xs text-foreground-subtle">
                                            {event.cameraName} - {format.dateTime(event.at)}
                                        </span>
                                    </button>
                                </li>
                            ))
                        )}
                    </ul>
                </div>
            </DialogContent>
        </Dialog>
    );
}

/** Save the recordings covering a range of one camera. */
function ExportDialog({
    cameraId,
    center,
    onClose
}: {
    cameraId: string;
    center: number;
    onClose: () => void;
}) {
    const t = usePlacesT();
    const [from, setFrom] = useState(() => model.toInputValue(center - 2 * MINUTE, "datetime"));
    const [to, setTo] = useState(() => model.toInputValue(center + 2 * MINUTE, "datetime"));
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState<string | null>(null);

    const start = async () => {
        const first = model.fromInputValue(from);
        const last = model.fromInputValue(to);
        if (first === null || last === null || last <= first) {
            setMessage(t("timeline.exportRange"));
            return;
        }
        setBusy(true);
        const result = await runAction(
            () => actions.exportRangeAction({ cameraId, from: first, to: last }),
            setMessage
        );
        setBusy(false);
        const clips = result?.clips ?? [];
        if (result?.error) setMessage(result.error);
        else if (clips.length === 0) setMessage(t("timeline.exportNone"));
        else {
            // One after another: browsers drop a burst of downloads.
            for (const clip of clips) {
                const link = document.createElement("a");
                link.href = `/api/home/clips/${clip.id}/video?download=1`;
                link.download = clip.fileName;
                document.body.appendChild(link);
                link.click();
                link.remove();
                await new Promise((done) => setTimeout(done, 600));
            }
            setMessage(t("timeline.exportDone", { count: clips.length }));
        }
    };

    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent className="max-w-md">
                <DialogHeader>
                    <DialogTitle>{t("timeline.exportTitle")}</DialogTitle>
                </DialogHeader>
                <div className="flex min-w-0 flex-col gap-3">
                    <p className="text-sm text-foreground-subtle">
                        {t("timeline.exportBody")}
                    </p>
                    <div className="flex flex-wrap gap-2">
                        <DateInput
                            mode="datetime"
                            value={from}
                            onChange={(event) => setFrom(event.target.value)}
                            aria-label={t("events.from")}
                            className="w-52"
                        />
                        <DateInput
                            mode="datetime"
                            value={to}
                            onChange={(event) => setTo(event.target.value)}
                            aria-label={t("events.to")}
                            className="w-52"
                        />
                    </div>
                    {message ? (
                        <p role="status" className="text-xs text-foreground-subtle">
                            {message}
                        </p>
                    ) : null}
                    <div className="flex flex-wrap justify-end gap-2">
                        <Button size="sm" variant="ghost" onClick={onClose}>
                            {t("timeline.close")}
                        </Button>
                        <Button size="sm" disabled={busy} onClick={() => void start()}>
                            {busy ? <Loader2 className="size-4 shrink-0 animate-spin" /> : null}
                            {t("timeline.exportStart")}
                        </Button>
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
}
