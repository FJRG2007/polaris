"use client";

/** What can be done to the recording or event under a right click. */

import { saveUrl } from "./save-footage";
import { usePlacesT } from "../use-places-t";
import { kindLabel } from "../detection-label";
import type { Subject } from "./timeline-lane";
import * as model from "../../lib/timeline-model";
import { hostUi } from "@polaris/app-host/client";
import type { TimelineLane } from "../../lib/timeline";
import { Camera, Download, Link2, Play, Trash2 } from "lucide-react";
import {
    ContextMenuItem,
    ContextMenuLabel,
    ContextMenuSeparator,
    ShortcutHint
} from "@polaris/ui";

const { useDisplayFormat } = hostUi.displayFormat;

/** What a delete was asked to remove. */
export type Doomed = Subject | { readonly kind: "clips"; readonly ids: readonly string[] };

export function TimelineMenu({
    subject,
    lane,
    selected,
    canControl,
    canManage,
    onPlay,
    onDownload,
    onDownloadAt,
    onCopyLink,
    onSelectAll,
    onDelete
}: {
    subject: Subject;
    lane: TimelineLane | undefined;
    selected: readonly { id: string; pinned?: boolean; count?: number }[];
    canControl: boolean;
    canManage: boolean;
    onPlay: (at: number) => void;
    onDownload: (ids: readonly string[]) => void;
    /** The recording of an instant whose lane holds only spans. */
    onDownloadAt: (at: number) => void;
    onCopyLink: (at: number) => void;
    onSelectAll: () => void;
    onDelete: (doomed: Doomed) => void;
}) {
    const t = usePlacesT();
    const format = useDisplayFormat();
    const clip =
        subject.kind === "clip" ? lane?.clips.find((item) => item.id === subject.id) : undefined;
    const event =
        subject.kind === "event" ? lane?.events.find((item) => item.id === subject.id) : undefined;
    const at = clip?.start ?? event?.at;
    if (!lane || at === undefined) return null;
    // On a selected recording the menu is for the whole selection.
    const targets =
        clip && selected.some((item) => item.id === clip.id) ? selected : clip ? [clip] : [];
    const several = model.recordingsIn(targets) > 1;
    const footage = event ? model.clipAt(lane.clips, event.at) : null;
    const allKept = targets.length > 0 && targets.every((item) => item.pinned);

    return (
        <>
            <ContextMenuLabel>
                {several
                    ? t("clips.clipsSelected", { count: model.recordingsIn(targets) })
                    : `${event ? (event.label ?? kindLabel(event.kind, t)) : lane.name} - ${format.time(at, { seconds: true })}`}
            </ContextMenuLabel>
            <ContextMenuItem onSelect={() => onPlay(at)}>
                <Play className="size-4 shrink-0" />
                {t("clips.play")}
            </ContextMenuItem>
            {clip || footage ? (
                <ContextMenuItem
                    onSelect={() => {
                        if (clip) onDownload(targets.map((item) => item.id));
                        else if (lane.dense) onDownloadAt(at);
                        else onDownload([footage!.id]);
                    }}
                >
                    <Download className="size-4 shrink-0" />
                    {t("clips.download")}
                </ContextMenuItem>
            ) : null}
            {event?.still ? (
                <ContextMenuItem
                    onSelect={() =>
                        saveUrl(`/api/home/events/${encodeURIComponent(event.id)}/still?download=1`)
                    }
                >
                    <Camera className="size-4 shrink-0" />
                    {t("timeline.downloadStill")}
                </ContextMenuItem>
            ) : null}
            {several ? null : (
                <ContextMenuItem onSelect={() => onCopyLink(at)}>
                    <Link2 className="size-4 shrink-0" />
                    {t("timeline.copyLink")}
                </ContextMenuItem>
            )}
            {clip ? (
                <ContextMenuItem onSelect={onSelectAll}>
                    {t("clips.selectAll")}
                    <ShortcutHint id="places.clips.selectAll" />
                </ContextMenuItem>
            ) : null}
            {(clip && canManage) || (event && !event.more && canControl) ? (
                <>
                    <ContextMenuSeparator />
                    <ContextMenuItem
                        variant="danger"
                        disabled={allKept}
                        onSelect={() =>
                            onDelete(
                                clip
                                    ? { kind: "clips", ids: targets.map((item) => item.id) }
                                    : subject
                            )
                        }
                    >
                        <Trash2 className="size-4 shrink-0" />
                        {allKept ? t("timeline.keptStay") : t("clips.delete")}
                        {clip && !allKept ? <ShortcutHint id="places.clips.delete" /> : null}
                    </ContextMenuItem>
                </>
            ) : null}
        </>
    );
}
