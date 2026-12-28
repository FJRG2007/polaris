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
 * - The window is a day at most and zooms down to a minute, around the pointer
 *   (Ctrl+wheel, pinch) or the playhead (buttons, + and -). Drag the ruler or
 *   wheel sideways to pan. Only the window on screen is read, by the server,
 *   bounded; the last answer stays drawn while the next arrives.
 * - A lane with too many recordings to send arrives as spans (`dense`). Spans are
 *   drawn, selected, deleted and saved like recordings; what plays is always a
 *   real clip, read around the instant being played.
 * - Recordings are selected and acted on like clips in a video editor: click,
 *   Ctrl or Shift click, Ctrl+A, Escape, Delete, right-click.
 * - Keys on the tracks: arrows step ten seconds (shift: a minute), [ and ] jump to
 *   the previous and next event, + and - zoom. On a recording, arrows walk the
 *   recordings and Space selects.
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
    Trash2,
    Video,
    ZoomIn,
    ZoomOut
} from "lucide-react";
import {
    Badge,
    Button,
    ConfirmDeleteDialog,
    ContextMenu,
    ContextMenuContent,
    ContextMenuTrigger,
    shortcutPressed,
    useCopied,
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
import { TimelineLaneRow, type Subject } from "./timeline-lane";
import { TimelineMenu, type Doomed } from "./timeline-menu";
import { useTrackGestures } from "./use-track-gestures";
import { PlayerBox, useCameraShapes } from "./player-shape";
import { saveClips } from "./save-footage";
import { afterClick, afterMove, type SelectionModifiers } from "../../lib/list-selection";

const { runAction } = hostUi.runAction;
const { FramePreview } = hostUi.mediaPlayer;
const { useAppUrl } = hostUi.appUrl;
const { useDisplayFormat } = hostUi.displayFormat;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** The most one delete call removes on the server. */
const DELETE_PASS = 5_000;

const KINDS = ["", "person", "face", "vehicle", "animal", "package", "motion", "tamper"] as const;

/** Where the pointer is over a track, and the instant under it. */
interface Hover {
    readonly cameraId: string;
    readonly at: number;
    readonly x: number;
    readonly y: number;
}

/** How much is left of a cut read when the next one is asked for. */
const AHEAD_MS = MINUTE;
/** The reads kept per camera: the one playing, one hovered, one more. */
const STRETCHES = 3;

/** The real recordings read for each dense camera. */
type Detail = Readonly<Record<string, readonly model.Stretch[]>>;

/** The lanes as a player sees them at an instant: a dense one holds the real
 *  clips read around it instead of its spans. */
function playable(
    lanes: readonly TimelineLane[],
    detail: Detail,
    gone: ReadonlySet<string>,
    at: number
): TimelineLane[] {
    return lanes.map((lane) => {
        if (!lane.dense) return lane;
        const stretches = detail[lane.cameraId] ?? [];
        const stretch = model.covering(stretches, at) ?? stretches[stretches.length - 1];
        const clips = (stretch?.clips ?? []) as TimelineLane["clips"];
        return { ...lane, clips: clips.filter((clip) => !gone.has(clip.id)) };
    });
}

/** The width of the preview, `w-56`, for keeping it on the screen. */
const PREVIEW_WIDTH = 224;

export function TimelineView({
    canControl = false,
    canManage = false,
    link = null
}: {
    canControl?: boolean;
    canManage?: boolean;
    /** The camera and instant a copied link asks for. */
    link?: { camera: string; at: number } | null;
}) {
    const t = usePlacesT();
    const appUrl = useAppUrl();
    const format = useDisplayFormat();
    const [now] = useState(() => Date.now());
    const [cameras, setCameras] = useState<CameraView[] | null>(null);
    const [cameraId, setCameraId] = useState("");
    const [window_, setWindow] = useState<model.TimeWindow>(() =>
        link
            ? model.windowAround(link.at, HOUR, Math.max(now, link.at))
            : model.dayWindow(now, now)
    );
    const [fetched, setLanes] = useState<TimelineLane[] | null>(null);
    /** Deleted here: hidden at once, and shown again if the server refuses. */
    const [gone, setGone] = useState<ReadonlySet<string>>(() => new Set());
    const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
    const [cursor, setCursor] = useState<string | null>(null);
    const anchor = useRef<string | null>(null);
    const [removing, setRemoving] = useState<Doomed | null>(null);
    const [menu, setMenu] = useState<Subject | null>(null);
    const [tracks, setTracks] = useState<HTMLDivElement | null>(null);
    const playheadRef = useRef<number | null>(null);
    const shapes = useCameraShapes();
    const clipboard = useCopied();
    const lanes = useMemo(
        () =>
            fetched && gone.size > 0
                ? fetched.map((item) => ({
                      ...item,
                      clips: item.clips.filter((clip) => !gone.has(clip.id)),
                      events: item.events.filter((event) => !gone.has(event.id))
                  }))
                : fetched,
        [fetched, gone]
    );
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
    const [detail, setDetail] = useState<Detail>({});
    const detailRef = useRef<Detail>(detail);
    const goneRef = useRef(gone);
    goneRef.current = gone;
    const asked = useRef(new Map<string, Promise<boolean>>());
    const seekTurn = useRef(0);
    /** Span deletes the server answered, shown again once the lanes are read anew. */
    const settled = useRef<string[]>([]);
    const [reload, setReload] = useState(0);
    // Rounded, so a resize of a few pixels reads nothing again.
    const drawn = Math.ceil(width / 200) * 200;

    /** The dense cameras among these whose clips at an instant are not read. */
    const unread = useCallback(
        (ids: readonly string[], at: number) =>
            lanesRef.current
                .filter(
                    (item) =>
                        item.dense &&
                        ids.includes(item.cameraId) &&
                        !model.covering(detailRef.current[item.cameraId] ?? [], at)
                )
                .map((item) => item.cameraId),
        []
    );

    /** Read the real clips around an instant; false when it could not be. */
    const load = useCallback((ids: readonly string[], at: number): Promise<boolean> => {
        const key = `${ids.join()}@${Math.round(at)}`;
        const running = asked.current.get(key);
        if (running) return running;
        const request = (async () => {
            const result = await runAction(
                () => actions.clipsAroundAction({ at: Math.round(at), cameraIds: ids }),
                setError
            );
            if (!result?.cameras) {
                if (result?.error) setError(result.error);
                // Not at once again: a playing picture asks on every tick.
                setTimeout(() => asked.current.delete(key), 5_000);
                return false;
            }
            const next: Record<string, readonly model.Stretch[]> = { ...detailRef.current };
            for (const { cameraId, ...stretch } of result.cameras)
                next[cameraId] = [...(next[cameraId] ?? []), stretch].slice(-STRETCHES);
            detailRef.current = next;
            setDetail(next);
            asked.current.delete(key);
            return true;
        })();
        asked.current.set(key, request);
        return request;
    }, []);

    /** Run once the clips at an instant are read; at once when they already are. */
    const withClips = useCallback(
        (ids: readonly string[], at: number, run: () => void) => {
            const turn = ++seekTurn.current;
            const missing = unread(ids, at);
            if (missing.length === 0) return run();
            void load(missing, at).then((read) => {
                if (read && turn === seekTurn.current) run();
            });
        },
        [load, unread]
    );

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
                    cameraIds: cameraId ? [cameraId] : null,
                    width: drawn
                });
                if (cancelled) return;
                setLoading(false);
                if (result.error) setError(result.error);
                else {
                    setError(null);
                    const done = settled.current.splice(0);
                    if (done.length)
                        setGone(
                            (current) => new Set([...current].filter((id) => !done.includes(id)))
                        );
                    const at = playheadRef.current;
                    setLanes((previous) =>
                        withPlaying(
                            previous && at !== null
                                ? playable(previous, detailRef.current, goneRef.current, at)
                                : previous,
                            result.lanes ?? [],
                            at,
                            window_
                        )
                    );
                }
            })();
        }, 120);
        return () => {
            cancelled = true;
            clearTimeout(timer);
        };
    }, [cameraId, window_.from, window_.to, drawn, reload]);

    useEffect(() => {
        const element = axis.current;
        if (!element) return;
        const observer = new ResizeObserver(() => setWidth(element.clientWidth || 800));
        observer.observe(element);
        return () => observer.disconnect();
    }, []);

    const scale = window_.to - window_.from;
    playheadRef.current = playhead;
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
            if (!lanesRef.current.some((item) => item.cameraId === id)) return;
            withClips([id, ...slotsRef.current], at, () => {
                const read = playable(lanesRef.current, detailRef.current, goneRef.current, at);
                const lane = read.find((item) => item.cameraId === id);
                if (!lane) return;
                const go = (instant: number) => {
                    // A camera that is not on screen takes its place again.
                    if (!slotsRef.current.includes(id)) setPicks([]);
                    setFocus(id);
                    setPlayhead(instant);
                    setSeekSignal((signal) => signal + 1);
                    setPlaying(true);
                };
                const elsewhere = read.some(
                    (item) =>
                        slotsRef.current.includes(item.cameraId) && model.clipAt(item.clips, at)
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
            });
        },
        [t, withClips]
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
    const [pending, setPending] = useState<{ id: string; at: number } | null>(() =>
        link ? { id: link.camera, at: link.at } : null
    );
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
    const played = useMemo(
        () =>
            lanes && playhead !== null ? playable(lanes, detail, gone, playhead) : (lanes ?? []),
        [lanes, detail, gone, playhead]
    );
    // Ahead of the picture: what it is about to run into.
    useEffect(() => {
        if (playhead === null) return;
        const missing = (lanes ?? [])
            .filter((item) => item.dense && slotsRef.current.includes(item.cameraId))
            .filter((item) => {
                const stretch = model.covering(detailRef.current[item.cameraId] ?? [], playhead);
                return !stretch || (stretch.partial && stretch.to - playhead < AHEAD_MS);
            })
            .map((item) => item.cameraId);
        if (missing.length) void load(missing, playhead);
    }, [playhead, lanes, slots.join(), load]);
    // The preview under the pointer, once it rests.
    useEffect(() => {
        if (!hover) return;
        const missing = unread([hover.cameraId], hover.at);
        if (!missing.length) return;
        const timer = setTimeout(() => void load(missing, hover.at), 250);
        return () => clearTimeout(timer);
    }, [hover, load, unread]);
    // The tile that plays and says where the playhead is: the focused one while it
    // has footage there, otherwise the first that does.
    const leader =
        playhead === null
            ? undefined
            : [focused, ...slots].find((id) => {
                  const item = played.find((entry) => entry.cameraId === id);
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
        // The player answers its own keys, and so do the menus and dialogs, whose
        // events bubble here through their portals.
        const target = event.target as HTMLElement;
        if (!event.currentTarget.contains(target)) return;
        if (target.closest(".plyr, [data-player-tool], input")) return;
        if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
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

    // Around the playhead while it is on screen, around the middle otherwise.
    const zoom = (direction: "in" | "out") =>
        setWindow((current) =>
            model.zoomAt(
                current,
                direction === "in" ? 0.5 : 2,
                playhead !== null && playhead >= current.from && playhead <= current.to
                    ? model.fractionOf(playhead, current.from, current.to)
                    : 0.5
            )
        );

    const shift = (direction: -1 | 1) =>
        setWindow((current) =>
            model.panBy(current, (direction * (current.to - current.from)) / 2, Date.now())
        );

    useTrackGestures(tracks, {
        zoom: (factor, fraction) => setWindow((current) => model.zoomAt(current, factor, fraction)),
        pan: (part) =>
            setWindow((current) =>
                model.panBy(current, part * (current.to - current.from), Date.now())
            )
    });

    /** The recordings on screen, lane by lane and in time: the order a range is
     *  taken in. */
    const shown = (lanes ?? []).flatMap((item) =>
        item.clips
            .filter((clip) => clip.end > window_.from && clip.start < window_.to)
            .map((clip) => ({ ...clip, cameraId: item.cameraId }))
    );
    const keys = shown.map((clip) => clip.id);
    const chosen = shown.filter((clip) => selected.has(clip.id));
    const tabbable = cursor !== null && keys.includes(cursor) ? cursor : (keys[0] ?? null);
    const indexOf = (id: string | null) => {
        const index = id === null ? -1 : keys.indexOf(id);
        return index < 0 ? null : index;
    };
    const keyAt = (index: number | null) => (index === null ? null : (keys[index] ?? null));

    const pickClip = (cameraId: string, id: string, mods: SelectionModifiers, at: number) => {
        const index = indexOf(id);
        if (index === null) return;
        const next = afterClick(selected, keys, index, indexOf(anchor.current), mods);
        setSelected(next.selected);
        anchor.current = keyAt(next.anchor);
        setCursor(id);
        if (!mods.shiftKey && !mods.ctrlKey && !mods.metaKey) seek(cameraId, at);
    };

    const clearSelection = () => {
        setSelected(new Set());
        anchor.current = null;
    };

    const onTracksKey = (event: React.KeyboardEvent) => {
        const target = event.target as HTMLElement;
        if (!event.currentTarget.contains(target)) return;
        const id = target.dataset.clipId ?? null;
        const take = () => event.preventDefault();
        if (shortcutPressed(event, "places.clips.selectAll")) {
            take();
            setSelected(new Set(keys));
        } else if (shortcutPressed(event, "places.clips.clearSelection") && selected.size > 0) {
            take();
            clearSelection();
        } else if (shortcutPressed(event, "places.clips.delete") && canManage && chosen.length) {
            take();
            if (chosen.some((clip) => !clip.pinned))
                setRemoving({ kind: "clips", ids: chosen.map((clip) => clip.id) });
        } else if (id && event.key === " ") {
            take();
            pickClip("", id, { ctrlKey: true }, 0);
        } else if (id && ["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
            take();
            const delta =
                event.key === "ArrowLeft"
                    ? -1
                    : event.key === "ArrowRight"
                      ? 1
                      : event.key === "Home"
                        ? -keys.length
                        : keys.length;
            const next = afterMove(
                selected,
                keys,
                indexOf(id),
                indexOf(anchor.current),
                delta,
                event.shiftKey
            );
            // Walking moves the focus; only Shift changes what is selected.
            if (event.shiftKey) setSelected(next.selected);
            anchor.current = keyAt(event.shiftKey ? next.anchor : next.cursor);
            const key = keyAt(next.cursor);
            if (!key) return;
            setCursor(key);
            [...event.currentTarget.querySelectorAll<HTMLElement>("[data-clip-id]")]
                .find((node) => node.dataset.clipId === key)
                ?.focus();
        }
    };

    const rangesOf = (items: typeof shown): model.ClipRange[] =>
        items.map((item) => ({
            cameraId: item.cameraId,
            from: item.start,
            to: item.lastStart ?? item.start
        }));

    const save = (ids: readonly string[], more = false) => {
        if (more || ids.length > model.SAVE_CEILING)
            setNote(t("timeline.downloadLimit", { count: model.SAVE_CEILING }));
        void saveClips(ids.slice(0, model.SAVE_CEILING));
    };

    const download = async (ids: readonly string[]) => {
        const items = shown.filter((clip) => ids.includes(clip.id));
        // Not on the tracks (the footage of an event), or recordings one by one.
        if (!items.some((item) => item.count !== undefined)) return save(ids);
        const result = await runAction(
            () =>
                actions.clipIdsAction({
                    ranges: rangesOf(items).slice(0, model.RANGE_CEILING)
                }),
            setError
        );
        if (result?.error) setError(result.error);
        else if (result?.ids) save(result.ids, items.length > model.RANGE_CEILING);
    };

    /** Save the recording that holds an instant of a dense lane. */
    const downloadAt = async (id: string, at: number) => {
        // Not through `withClips`: saving must not call off a seek on its way.
        const missing = unread([id], at);
        if (missing.length && !(await load(missing, at))) return;
        const read = playable(lanesRef.current, detailRef.current, goneRef.current, at);
        const clip = model.clipAt(read.find((item) => item.cameraId === id)?.clips ?? [], at);
        if (clip) save([clip.id]);
    };

    const copyLink = async (cameraId: string, at: number) => {
        const query = new URLSearchParams({ camera: cameraId, at: String(Math.round(at)) });
        const copied = await clipboard.copy(`${appUrl}/places/timeline?${query}`);
        setNote(t(copied ? "timeline.linkCopied" : "timeline.linkFailed"));
    };

    /** The recordings of a delete that a delete takes: kept ones stay. */
    const deletable = (ids: readonly string[]) =>
        shown.filter((clip) => ids.includes(clip.id) && !clip.pinned);

    /** Delete recordings and spans, a bounded request at a time. */
    const deleteItems = async (items: typeof shown): Promise<{ error?: string }> => {
        const spans = items.filter((item) => item.count !== undefined);
        const ids = items.filter((item) => item.count === undefined).map((item) => item.id);
        if (spans.length === 0) return actions.deleteClipsAction({ ids });
        const ranges = rangesOf(spans);
        for (let index = 0; index < ranges.length; index += model.RANGE_CEILING) {
            const chunk = ranges.slice(index, index + model.RANGE_CEILING);
            const named = index === 0 && ids.length ? { ids } : {};
            // The server stops at its own ceiling: the same ones again for the rest.
            for (;;) {
                const result = await actions.deleteClipsAction({ ...named, ranges: chunk });
                if (result.error) return result;
                if ((result.removed ?? 0) < DELETE_PASS) break;
            }
        }
        return {};
    };

    const remove = async () => {
        const doomed = removing;
        setRemoving(null);
        if (!doomed) return;
        const items = doomed.kind === "clips" ? deletable(doomed.ids) : [];
        const ids = doomed.kind === "clips" ? items.map((item) => item.id) : [doomed.id];
        if (ids.length === 0) return;
        const before = selected;
        setError(null);
        setGone((current) => new Set([...current, ...ids]));
        setSelected((current) => new Set([...current].filter((id) => !ids.includes(id))));
        const result = await runAction(
            () =>
                doomed.kind === "event"
                    ? actions.deleteEventAction(doomed.id)
                    : deleteItems(items),
            setError
        );
        if (result?.error) setError(result.error);
        // Spans change shape once deleted from, part way included: read again.
        if (items.some((item) => item.count !== undefined)) {
            detailRef.current = {};
            setDetail({});
            settled.current.push(...ids);
            setReload((turn) => turn + 1);
            return;
        }
        if (result && !result.error) return;
        setGone((current) => new Set([...current].filter((id) => !ids.includes(id))));
        setSelected(before);
    };

    const ticks = useMemo(() => {
        const every = model.tickEvery(scale, width);
        const first = Math.ceil(window_.from / every) * every;
        const list: number[] = [];
        for (let at = first; at < window_.to && list.length < 60; at += every) list.push(at);
        return list;
    }, [scale, width, window_.from, window_.to]);

    /** The leading recording ran out: on with whatever the grid still has. */
    const onEnded = (_cameraId: string, clip: model.ClipSpan) => {
        const after = clip.end + 1;
        withClips(slotsRef.current, after, () => {
            const shown = playable(
                lanesRef.current,
                detailRef.current,
                goneRef.current,
                after
            ).filter((item) => slotsRef.current.includes(item.cameraId));
            const next = shown.some((item) => model.clipAt(item.clips, after))
                ? after
                : Math.min(
                      ...shown.map(
                          (item) =>
                              model.nextRecording(item.clips, clip.end - 1)?.start ??
                              Number.POSITIVE_INFINITY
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
        });
    };

    const onTime = (at: number) => {
        // Followed while it plays: a playhead running off the edge takes the
        // window with it - unless the window was already moved elsewhere.
        const was = playheadRef.current;
        const watching = was !== null && was >= window_.from && was <= window_.to;
        setPlayhead(at);
        if (watching && (at > window_.to || at < window_.from)) centerOn(at, scale);
    };

    const playheadFraction =
        scrub !== null
            ? model.fractionOf(scrub, window_.from, window_.to)
            : playhead !== null
              ? model.fractionOf(playhead, window_.from, window_.to)
              : null;

    /** What the delete dialog calls what it is about to remove. */
    const deleteName = (doomed: Doomed): string => {
        const items = doomed.kind === "clips" ? deletable(doomed.ids) : [];
        const ids = doomed.kind === "clips" ? items.map((item) => item.id) : [doomed.id];
        const total = items.reduce((sum, item) => sum + (item.count ?? 1) - (item.kept ?? 0), 0);
        if (ids.length !== 1 || total > 1)
            return t("clips.count", { count: doomed.kind === "clips" ? total : 1 });
        for (const item of lanes ?? []) {
            const at =
                item.clips.find((entry) => entry.id === ids[0])?.start ??
                item.events.find((entry) => entry.id === ids[0])?.at;
            if (at !== undefined) return `${item.name} - ${format.dateTime(at, { seconds: true })}`;
        }
        return t("clips.count", { count: 1 });
    };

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
                        disabled={scale >= model.MAX_SCALE}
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
                        disabled={scale <= model.MIN_SCALE}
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
                        const item = played.find((entry) => entry.cameraId === id);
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
                                shape={shapes.of(id)}
                                onShape={shapes.learn}
                            />
                        ) : null;
                    })}
                </div>
            ) : (
                // The room the player takes, so the first press moves nothing.
                <div className="flex min-w-0 flex-col gap-1">
                    <PlayerBox shape={shapes.of(focused)} maxHeight={60}>
                        <div className="flex h-full w-full items-center justify-center px-4 text-center text-sm text-white/70">
                            {t("timeline.pressATrack")}
                        </div>
                    </PlayerBox>
                    <div className="h-4" />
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
            <p role="status" className="min-h-4 text-xs text-foreground-subtle">
                {note}
            </p>

            <div
                ref={setTracks}
                tabIndex={0}
                role="group"
                aria-label={t("timeline.tracks")}
                onKeyDown={onTracksKey}
                className="flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-card p-3 outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
                {/* A fixed height, so selecting something moves nothing. */}
                <div className="flex h-9 min-w-0 items-center gap-2 overflow-x-auto">
                    {chosen.length > 0 ? (
                        <>
                            <span className="shrink-0 text-xs text-foreground-subtle">
                                {t("clips.selected", {
                                    count: model.recordingsIn(chosen)
                                })}
                            </span>
                            <Button
                                variant="ghost"
                                size="sm"
                                onClick={() =>
                                    void download(chosen.map((clip) => clip.id))
                                }
                            >
                                <Download className="size-4 shrink-0" />
                                {t("clips.download")}
                            </Button>
                            {canManage ? (
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    disabled={chosen.every((clip) => clip.pinned)}
                                    title={
                                        chosen.every((clip) => clip.pinned)
                                            ? t("timeline.keptStay")
                                            : undefined
                                    }
                                    onClick={() =>
                                        setRemoving({
                                            kind: "clips",
                                            ids: chosen.map((clip) => clip.id)
                                        })
                                    }
                                >
                                    <Trash2 className="size-4 shrink-0" />
                                    {t("clips.delete")}
                                </Button>
                            ) : null}
                            <Button variant="ghost" size="sm" onClick={clearSelection}>
                                {t("timeline.clearSelection")}
                            </Button>
                        </>
                    ) : (
                        <span className="truncate text-xs text-foreground-subtle">
                            {t("timeline.gestures")}
                        </span>
                    )}
                </div>
                <div className="flex items-center gap-3 px-1">
                    <span className="w-20 shrink-0 text-xs text-foreground-subtle sm:w-32">
                        {format.date(window_.from)}
                        {loading ? <Loader2 className="ms-1 inline size-3 animate-spin" /> : null}
                    </span>
                    {/* The ruler: dragging it, or wheeling over it, pans. */}
                    <div
                        ref={axis}
                        data-ruler=""
                        className="relative h-4 min-w-0 flex-1 cursor-grab touch-none select-none"
                    >
                        {ticks.map((at) => (
                            <span
                                key={at}
                                className="absolute -translate-x-1/2 whitespace-nowrap text-xs text-foreground-subtle"
                                style={{ left: `${model.fractionOf(at, window_.from, window_.to) * 100}%` }}
                            >
                                {format.time(at, {
                                    seconds: model.tickEvery(scale, width) < MINUTE
                                })}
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
                    <ContextMenu>
                        <ContextMenuTrigger asChild>
                            <div className="flex min-w-0 flex-col gap-2">
                                {lanes.map((item) => (
                                    <TimelineLaneRow
                                        key={item.cameraId}
                                        lane={item}
                                        from={window_.from}
                                        to={window_.to}
                                        focused={item.cameraId === focused}
                                        playhead={playheadFraction}
                                        hoverAt={
                                            hover?.cameraId === item.cameraId ? hover.at : null
                                        }
                                        ticks={ticks}
                                        selected={selected}
                                        tabbable={tabbable}
                                        onScrub={setScrub}
                                        onHover={(hovered) =>
                                            setHover(
                                                hovered
                                                    ? { cameraId: item.cameraId, ...hovered }
                                                    : null
                                            )
                                        }
                                        onSeek={(at) => {
                                            setScrub(null);
                                            seek(item.cameraId, at);
                                        }}
                                        onPickClip={(id, mods, at) => {
                                            setScrub(null);
                                            pickClip(item.cameraId, id, mods, at);
                                        }}
                                        onClear={clearSelection}
                                        onFocusClip={setCursor}
                                        onMenu={(subject) => {
                                            setMenu(subject);
                                            if (subject) setHover(null);
                                        }}
                                    />
                                ))}
                            </div>
                        </ContextMenuTrigger>
                        {menu ? (
                            <ContextMenuContent>
                                <TimelineMenu
                                    subject={menu}
                                    lane={lanes.find((item) => item.cameraId === menu.cameraId)}
                                    selected={chosen}
                                    canControl={canControl}
                                    canManage={canManage}
                                    onPlay={(at) => seek(menu.cameraId, at)}
                                    onDownload={(ids) => void download(ids)}
                                    onDownloadAt={(at) => void downloadAt(menu.cameraId, at)}
                                    onCopyLink={(at) => void copyLink(menu.cameraId, at)}
                                    onSelectAll={() => setSelected(new Set(keys))}
                                    onDelete={setRemoving}
                                />
                            </ContextMenuContent>
                        ) : null}
                    </ContextMenu>
                )}
                <Legend />
                <p className="min-h-4 text-xs text-foreground-subtle">
                    {scrub !== null
                        ? format.dateTime(scrub, { seconds: true })
                        : playhead !== null
                          ? `${lane?.name} - ${format.dateTime(playhead, { seconds: true })}`
                          : null}
                </p>
            </div>

            {removing ? (
                <ConfirmDeleteDialog
                    open
                    onOpenChange={(open) => !open && setRemoving(null)}
                    name={deleteName(removing)}
                    kind="clip"
                    title={t(
                        removing.kind === "event" ? "timeline.deleteEventTitle" : "clips.deleteTitle"
                    )}
                    question={t.rich("common.deleteQuestion", {
                        name: deleteName(removing),
                        em: (chunks) => <span className="font-medium text-foreground">{chunks}</span>
                    })}
                    requireTyping={false}
                    description={t(
                        removing.kind === "event"
                            ? "timeline.deleteEventBody"
                            : "clips.deleteBody"
                    )}
                    confirmLabel={t("clips.delete")}
                    onConfirm={() => void remove()}
                />
            ) : null}
            {hover ? (
                <TrackPreview
                    hover={hover}
                    lanes={playable(lanes ?? [], detail, gone, hover.at)}
                />
            ) : null}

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

/**
 * A new window's recordings, keeping the one being played when the window was
 * moved away from it: zooming or panning elsewhere must not stop the picture.
 */
function withPlaying(
    previous: readonly TimelineLane[] | null,
    next: readonly TimelineLane[],
    playhead: number | null,
    window_: model.TimeWindow
): TimelineLane[] {
    if (playhead === null || !previous) return [...next];
    return next.map((lane) => {
        const held = previous
            .find((item) => item.cameraId === lane.cameraId)
            ?.clips.filter(
                (clip) =>
                    clip.start <= playhead &&
                    playhead <= clip.end &&
                    (clip.end <= window_.from || clip.start >= window_.to) &&
                    !lane.clips.some((other) => other.id === clip.id)
            );
        return held?.length ? { ...lane, clips: [...held, ...lane.clips] } : lane;
    });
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
                className="w-56"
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
            const saved = clips.slice(0, model.SAVE_CEILING);
            await saveClips(saved.map((clip) => clip.id));
            setMessage(
                clips.length > saved.length
                    ? t("timeline.downloadLimit", { count: model.SAVE_CEILING })
                    : t("timeline.exportDone", { count: saved.length })
            );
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
