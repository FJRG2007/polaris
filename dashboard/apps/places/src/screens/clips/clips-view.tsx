"use client";

/**
 * The footage the house kept.
 *
 * A list of segments, newest first, each one playable where it sits. Pinning is
 * the important control and is why this screen exists at all: retention drops
 * everything eventually, and the clip somebody actually needs is the one they
 * have to be able to hold on to before it goes.
 *
 * It behaves like a file list because that is what it is. A night of motion is
 * forty rows and the person looking at them wants to keep six and throw the rest
 * away, which one row at a time is not a feature - it is a chore. So: click,
 * ctrl+click, shift+click, Ctrl+A, right-click, Delete. Nothing here is taught,
 * and the same three gestures work in Drive.
 *
 * A clip has no name, so there is no rename and no F2: it is a camera and a
 * moment, and both are already written on the row.
 *
 * What the camera found is drawn over the footage as it plays, which is what a
 * recording is watched for: a two minute segment of a garden with somebody in it
 * for six seconds is a segment nobody finds the six seconds in. Fetched once
 * when a clip is opened rather than followed live - it is a recording, so
 * everything about it was written down before anybody pressed play.
 */

import * as actions from "../actions";
import { useEffect, useRef, useState } from "react";
import type { ClipView } from "../../lib/recording";
import type { CameraView } from "../../lib/cameras";
import { afterClick, afterMove } from "../../lib/list-selection";
import { DetectionBox } from "../detection-box";
import { boxLabel } from "../detection-label";
import { marksAt, type ClipMark } from "@polaris/core";
import { Download, Loader2, Pin, PinOff, Play, Square, Trash2, Video, X } from "lucide-react";
import {
    cn,
    Badge,
    Button,
    Skeleton,
    EmptyState,
    ContextMenu,
    ContextMenuItem,
    ContextMenuLabel,
    ContextMenuContent,
    ContextMenuTrigger,
    ContextMenuSeparator,
    ConfirmDeleteDialog,
    Select,
    shortcutPressed,
    ShortcutHint,
    useOptimisticRemove
} from "@polaris/ui";
import { hostUi } from "@polaris/app-host/client";
import { usePlacesT } from "../use-places-t";
import type { PlacesKey } from "../../../messages";

const { runAction } = hostUi.runAction;
const { MediaPlayer } = hostUi.mediaPlayer;
const { useDisplayFormat } = hostUi.displayFormat;

const REASONS = new Set(["motion", "continuous", "manual"]);

/** Bytes as somebody reads them. Kept here rather than pulled from a formatter,
 *  because this is the only screen that says it. */
function size(bytes: number): string {
    if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function duration(ms: number): string {
    const seconds = Math.round(ms / 1000);
    if (seconds < 60) return `${seconds}s`;
    return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
}

/** Save a clip to the machine the browser is on. Same origin, so the name given
 *  here is the name the file lands under. */
function download(clip: ClipView, when: string) {
    const anchor = document.createElement("a");
    anchor.href = `/api/home/clips/${clip.id}/video`;
    anchor.download = `${clip.cameraName} ${when}.mp4`.replace(/[\\/:*?"<>|]/g, "-");
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
}

export function ClipsView({ canManage }: { canManage: boolean }) {
    const format = useDisplayFormat();
    const t = usePlacesT();
    const [clips, setClips] = useState<ClipView[] | null>(null);
    const [cameras, setCameras] = useState<CameraView[]>([]);
    const [cameraId, setCameraId] = useState("");
    const [playing, setPlaying] = useState<string | null>(null);
    /** What the camera found during the clip being played, timed from its start. */
    const [marks, setMarks] = useState<ClipMark[]>([]);
    const [selected, setSelected] = useState<Set<string>>(new Set());
    const [removing, setRemoving] = useState<ClipView[] | null>(null);
    const [loadingMore, setLoadingMore] = useState(false);
    const [done, setDone] = useState(false);
    const [error, setError] = useState<string | null>(null);
    // The row a shift extends from, and the one the arrows are on. Refs rather
    // than state: neither changes what is drawn on its own.
    const anchor = useRef<number | null>(null);
    const cursor = useRef<number | null>(null);

    useEffect(() => {
        let cancelled = false;
        void (async () => {
            const list = await actions.listCamerasAction();
            if (!cancelled) setCameras(list.cameras ?? []);
        })();
        return () => {
            cancelled = true;
        };
    }, []);

    // What to draw over the clip being played. Cleared first, so the boxes of the
    // clip before it are never briefly on top of this one.
    useEffect(() => {
        setMarks([]);
        if (!playing) return;
        let cancelled = false;
        void (async () => {
            const result = await actions.clipDetectionsAction(playing);
            if (!cancelled) setMarks(result.marks ?? []);
        })();
        return () => {
            cancelled = true;
        };
    }, [playing]);

    useEffect(() => {
        let cancelled = false;
        setClips(null);
        setDone(false);
        setSelected(new Set());
        anchor.current = null;
        cursor.current = null;
        void (async () => {
            const result = await actions.listClipsAction({ cameraId: cameraId || null });
            if (cancelled) return;
            if (result.error) setError(result.error);
            setClips(result.clips ?? []);
        })();
        return () => {
            cancelled = true;
        };
    }, [cameraId]);

    const removal = useOptimisticRemove(clips ?? [], (clip) => clip.id);
    const rows = removal.items;
    const keys = rows.map((clip) => clip.id);
    const chosen = rows.filter((clip) => selected.has(clip.id));

    const loadMore = async () => {
        if (!rows.length) return;
        setLoadingMore(true);
        const result = await runAction(
            () =>
                actions.listClipsAction({
                    cameraId: cameraId || null,
                    before: rows[rows.length - 1]?.startedAt ?? null
                }),
            setError
        );
        setLoadingMore(false);
        if (!result?.clips) return;
        if (result.clips.length === 0) setDone(true);
        setClips((current) => [...(current ?? []), ...(result.clips ?? [])]);
    };

    /** Keep, or stop keeping, every clip given. Applied on screen first and put
     *  back one by one if the server disagrees. */
    const keep = async (targets: ClipView[], next: boolean) => {
        const ids = new Set(targets.filter((clip) => clip.pinned !== next).map((clip) => clip.id));
        if (ids.size === 0) return;
        setClips((current) =>
            (current ?? []).map((item) => (ids.has(item.id) ? { ...item, pinned: next } : item))
        );
        const failed: string[] = [];
        for (const id of ids) {
            const result = await runAction(() => actions.pinClipAction(id, next), setError);
            if (!result || result.error) failed.push(id);
        }
        if (failed.length === 0) return;
        const back = new Set(failed);
        setClips((current) =>
            (current ?? []).map((item) => (back.has(item.id) ? { ...item, pinned: !next } : item))
        );
    };

    /**
     * Delete every clip given, in one call.
     *
     * It used to be one call per clip, which on a few hundred rows is a few
     * hundred round trips and a request that gives up before it finishes - so
     * pressing it on a long list looked like it did nothing at all. A kept clip
     * is never taken; that is what keeping one is for.
     */
    const remove = async (targets: ClipView[]) => {
        setRemoving(null);
        const doomed = targets.filter((clip) => !clip.pinned);
        if (doomed.length === 0) return;
        const ids = new Set(doomed.map((clip) => clip.id));

        setSelected((current) => new Set([...current].filter((id) => !ids.has(id))));
        if (playing && ids.has(playing)) setPlaying(null);
        await removal.remove(
            [...ids],
            () => actions.deleteClipsAction({ ids: [...ids], cameraId: cameraId || null }),
            {
                onRefused: setError,
                onRemoved: () =>
                    setClips((current) => (current ?? []).filter((item) => !ids.has(item.id)))
            }
        );
    };

    const clickRow = (event: React.MouseEvent, index: number) => {
        const next = afterClick(selected, keys, index, anchor.current, event);
        setSelected(next.selected);
        anchor.current = next.anchor;
        cursor.current = index;
    };

    /** What a menu acts on: the whole selection when the row is part of it, and
     *  that row alone when it is not - which is also what right-clicking it
     *  selects, so the menu never acts on something off screen. */
    const targetsFor = (clip: ClipView, index: number): ClipView[] => {
        if (selected.has(clip.id)) return chosen;
        setSelected(new Set([clip.id]));
        anchor.current = index;
        cursor.current = index;
        return [clip];
    };

    // The shared table's `places.clips.*`; the arrows, Home and End are the
    // list's own.
    const onKeyDown = (event: React.KeyboardEvent) => {
        if (shortcutPressed(event, "places.clips.selectAll")) {
            event.preventDefault();
            setSelected(new Set(keys));
            return;
        }
        if (shortcutPressed(event, "places.clips.clearSelection") && selected.size > 0) {
            event.preventDefault();
            setSelected(new Set());
            cursor.current = null;
            return;
        }
        if (shortcutPressed(event, "places.clips.delete") && canManage && chosen.length > 0) {
            event.preventDefault();
            setRemoving(chosen);
            return;
        }
        if (shortcutPressed(event, "places.clips.open") && chosen.length === 1 && chosen[0]) {
            event.preventDefault();
            const only = chosen[0];
            setPlaying((current) => (current === only.id ? null : only.id));
            return;
        }
        if (
            event.key === "ArrowDown" ||
            event.key === "ArrowUp" ||
            event.key === "Home" ||
            event.key === "End"
        ) {
            event.preventDefault();
            const delta =
                event.key === "ArrowDown"
                    ? 1
                    : event.key === "ArrowUp"
                      ? -1
                      : event.key === "End"
                        ? rows.length
                        : -rows.length;
            const next = afterMove(
                selected,
                keys,
                cursor.current,
                anchor.current,
                delta,
                event.shiftKey
            );
            setSelected(next.selected);
            anchor.current = next.anchor;
            cursor.current = next.cursor;
        }
    };

    // Only the list waits. The camera picker used to wait with it, so choosing a
    // camera took the picker off the screen until that camera's footage came in.
    const allKept = chosen.length > 0 && chosen.every((clip) => clip.pinned);

    return (
        <div className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center gap-2">
                <Select
                    value={cameraId}
                    onValueChange={setCameraId}
                    className="w-52"
                    aria-label={t("cameras.columns.camera")}
                    options={[
                        { value: "", label: t("clips.everyCamera") },
                        ...cameras.map((camera) => ({ value: camera.id, label: camera.name }))
                    ]}
                />
                {chosen.length > 0 ? (
                    <div className="flex items-center gap-1 rounded-md border border-border bg-surface px-2 py-1">
                        <span className="text-[0.75rem] text-foreground-subtle">
                            {t("clips.selected", { count: chosen.length })}
                        </span>
                        <Button
                            variant="ghost"
                            size="icon"
                            aria-label={allKept ? t("clips.unkeepThese") : t("clips.keepThese")}
                            title={allKept ? t("clips.unkeepThese") : t("clips.keepThese")}
                            onClick={() => keep(chosen, !allKept)}
                        >
                            {allKept ? (
                                <PinOff className="size-4 shrink-0" />
                            ) : (
                                <Pin className="size-4 shrink-0" />
                            )}
                        </Button>
                        {canManage ? (
                            <Button
                                variant="ghost"
                                size="icon"
                                aria-label={t("clips.deleteThese")}
                                title={t("clips.delete")}
                                onClick={() => setRemoving(chosen)}
                            >
                                <Trash2 className="size-4 shrink-0" />
                            </Button>
                        ) : null}
                        <Button
                            variant="ghost"
                            size="icon"
                            aria-label={t("clips.clearSelection")}
                            title={t("clips.clear")}
                            onClick={() => setSelected(new Set())}
                        >
                            <X className="size-4 shrink-0" />
                        </Button>
                    </div>
                ) : null}
            </div>

            {error ? <p className="text-[0.75rem] text-danger">{error}</p> : null}

            {clips === null ? (
                <Skeleton className="h-64 w-full" />
            ) : rows.length === 0 ? (
                <EmptyState
                    icon={<Video />}
                    title={t("clips.emptyTitle")}
                    description={t("clips.emptyBody")}
                />
            ) : (
                <>
                    <ul
                        tabIndex={0}
                        onKeyDown={onKeyDown}
                        aria-label={t("clips.footage")}
                        aria-multiselectable
                        className="flex flex-col divide-y divide-border rounded-lg border border-border"
                    >
                        {rows.map((clip, index) => {
                            const when = format.dateTime(clip.startedAt);
                            const isSelected = selected.has(clip.id);
                            return (
                                <ContextMenu key={clip.id}>
                                    <ContextMenuTrigger asChild>
                                        <li
                                            aria-selected={isSelected}
                                            onClick={(event) => clickRow(event, index)}
                                            onDoubleClick={() =>
                                                setPlaying((current) =>
                                                    current === clip.id ? null : clip.id
                                                )
                                            }
                                            className={cn(
                                                "flex cursor-default flex-col gap-3 px-3 py-2",
                                                isSelected && "bg-primary/10"
                                            )}
                                        >
                                            <div className="flex items-center justify-between gap-3">
                                                <div className="min-w-0 flex-1">
                                                    <p className="truncate text-[0.8125rem] text-foreground">
                                                        {clip.cameraName}
                                                        <span className="hidden sm:inline">
                                                            {" "}
                                                            - {when}
                                                        </span>
                                                    </p>
                                                    <p className="text-[0.6875rem] text-foreground-subtle sm:truncate">
                                                        {/* On a phone the time moves here, or the
                                                            name would cut it off. */}
                                                        <span className="block sm:hidden">
                                                            {when}
                                                        </span>
                                                        {REASONS.has(clip.reason)
                                                            ? t(
                                                                  `clips.reasons.${clip.reason}` as PlacesKey
                                                              )
                                                            : clip.reason}{" "}
                                                        - {duration(clip.durationMs)} -{" "}
                                                        {size(clip.bytes)}
                                                    </p>
                                                </div>
                                                <div className="flex shrink-0 items-center gap-1">
                                                    {clip.pinned ? (
                                                        <Badge variant="neutral">
                                                            {t("clips.kept")}
                                                        </Badge>
                                                    ) : null}
                                                    <Button
                                                        variant="ghost"
                                                        size="icon"
                                                        aria-label={
                                                            playing === clip.id
                                                                ? t("clips.stop")
                                                                : t("clips.playThis")
                                                        }
                                                        title={
                                                            playing === clip.id
                                                                ? t("clips.stop")
                                                                : t("clips.play")
                                                        }
                                                        onClick={(event) => {
                                                            event.stopPropagation();
                                                            setPlaying((current) =>
                                                                current === clip.id ? null : clip.id
                                                            );
                                                        }}
                                                    >
                                                        {playing === clip.id ? (
                                                            <Square className="size-4 shrink-0" />
                                                        ) : (
                                                            <Play className="size-4 shrink-0" />
                                                        )}
                                                    </Button>
                                                    <Button
                                                        variant="ghost"
                                                        size="icon"
                                                        aria-label={
                                                            clip.pinned
                                                                ? t("clips.unkeepThis")
                                                                : t("clips.keepThis")
                                                        }
                                                        title={
                                                            clip.pinned
                                                                ? t("clips.unkeepThis")
                                                                : t("clips.keepThis")
                                                        }
                                                        onClick={(event) => {
                                                            event.stopPropagation();
                                                            keep([clip], !clip.pinned);
                                                        }}
                                                    >
                                                        {clip.pinned ? (
                                                            <PinOff className="size-4 shrink-0" />
                                                        ) : (
                                                            <Pin className="size-4 shrink-0" />
                                                        )}
                                                    </Button>
                                                    {canManage ? (
                                                        <Button
                                                            variant="ghost"
                                                            size="icon"
                                                            aria-label={t("clips.deleteThis")}
                                                            title={t("clips.delete")}
                                                            onClick={(event) => {
                                                                event.stopPropagation();
                                                                setRemoving([clip]);
                                                            }}
                                                        >
                                                            <Trash2 className="size-4 shrink-0" />
                                                        </Button>
                                                    ) : null}
                                                </div>
                                            </div>
                                            {playing === clip.id ? (
                                                <MediaPlayer
                                                    kind="video"
                                                    autoPlay
                                                    src={`/api/home/clips/${clip.id}/video`}
                                                    // Saving it from the player
                                                    // as well as from the menu:
                                                    // the moment somebody wants
                                                    // a copy of what a camera
                                                    // caught is the moment they
                                                    // are watching it, and a
                                                    // right-click is not where
                                                    // anybody looks for that.
                                                    download={`/api/home/clips/${clip.id}/video`}
                                                    className="overflow-hidden rounded-md border border-border bg-background"
                                                    onClick={(event) => event.stopPropagation()}
                                                    overlay={({ atMs, picture, surface }) =>
                                                        marksAt(marks, atMs).map((mark) => (
                                                            <DetectionBox
                                                                key={mark.id}
                                                                box={mark.box}
                                                                label={boxLabel(
                                                                    mark.label,
                                                                    mark.score
                                                                )}
                                                                picture={picture}
                                                                tile={surface}
                                                            />
                                                        ))
                                                    }
                                                />
                                            ) : null}
                                        </li>
                                    </ContextMenuTrigger>
                                    <ContextMenuContent>
                                        <ContextMenuLabel>
                                            {selected.has(clip.id) && chosen.length > 1
                                                ? t("clips.clipsSelected", { count: chosen.length })
                                                : `${clip.cameraName} - ${when}`}
                                        </ContextMenuLabel>
                                        <ContextMenuItem
                                            onSelect={() =>
                                                setPlaying((current) =>
                                                    current === clip.id ? null : clip.id
                                                )
                                            }
                                        >
                                            <Play className="size-4 shrink-0" />
                                            {playing === clip.id
                                                ? t("clips.stop")
                                                : t("clips.play")}
                                            <ShortcutHint id="places.clips.open" />
                                        </ContextMenuItem>
                                        <ContextMenuItem
                                            onSelect={() => {
                                                const targets = targetsFor(clip, index);
                                                keep(
                                                    targets,
                                                    !targets.every((item) => item.pinned)
                                                );
                                            }}
                                        >
                                            <Pin className="size-4 shrink-0" />
                                            {clip.pinned ? t("clips.unkeep") : t("clips.keep")}
                                        </ContextMenuItem>
                                        <ContextMenuItem
                                            onSelect={() => {
                                                for (const target of targetsFor(clip, index)) {
                                                    download(
                                                        target,
                                                        format.dateTime(target.startedAt)
                                                    );
                                                }
                                            }}
                                        >
                                            <Download className="size-4 shrink-0" />
                                            {t("clips.download")}
                                        </ContextMenuItem>
                                        <ContextMenuSeparator />
                                        <ContextMenuItem
                                            onSelect={() => setSelected(new Set(keys))}
                                        >
                                            {t("clips.selectAll")}
                                            <ShortcutHint id="places.clips.selectAll" />
                                        </ContextMenuItem>
                                        {canManage ? (
                                            <>
                                                <ContextMenuSeparator />
                                                <ContextMenuItem
                                                    variant="danger"
                                                    onSelect={() =>
                                                        setRemoving(targetsFor(clip, index))
                                                    }
                                                >
                                                    <Trash2 className="size-4 shrink-0" />
                                                    {t("clips.delete")}
                                                    <ShortcutHint id="places.clips.delete" />
                                                </ContextMenuItem>
                                            </>
                                        ) : null}
                                    </ContextMenuContent>
                                </ContextMenu>
                            );
                        })}
                    </ul>
                    {!done ? (
                        <div className="flex justify-center">
                            <Button
                                variant="secondary"
                                size="sm"
                                onClick={loadMore}
                                disabled={loadingMore}
                            >
                                {loadingMore ? (
                                    <Loader2 className="size-4 shrink-0 animate-spin" />
                                ) : null}
                                {t("clips.older")}
                            </Button>
                        </div>
                    ) : null}
                </>
            )}

            {removing?.length ? (
                <ConfirmDeleteDialog
                    open
                    onOpenChange={(open) => !open && setRemoving(null)}
                    name={
                        removing.length === 1 && removing[0]
                            ? `${removing[0].cameraName} - ${format.dateTime(removing[0].startedAt)}`
                            : t("clips.count", { count: removing.length })
                    }
                    kind="clip"
                    title={t("clips.deleteTitle")}
                    question={t.rich("common.deleteQuestion", {
                        name:
                            removing.length === 1 && removing[0]
                                ? `${removing[0].cameraName} - ${format.dateTime(removing[0].startedAt)}`
                                : t("clips.count", { count: removing.length }),
                        em: (chunks) => (
                            <span className="font-medium text-foreground">{chunks}</span>
                        )
                    })}
                    requireTyping={false}
                    description={t("clips.deleteBody")}
                    confirmLabel={t("clips.delete")}
                    onConfirm={() => remove(removing)}
                />
            ) : null}
        </div>
    );
}
