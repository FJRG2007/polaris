"use client";

/**
 * One camera of the timeline's picture grid.
 *
 * Every tile shows the same instant. One of them - the leader - plays and says
 * where the playhead is; the others follow it, and are moved only when they have
 * drifted far enough to notice. Pressing play, pause or a speed on any of them
 * is pressing it on all of them.
 */

import { Select } from "@polaris/ui";
import { PlayerBox } from "./player-shape";
import { usePlacesT } from "../use-places-t";
import { kindLabel } from "../detection-label";
import * as model from "../../lib/timeline-model";
import { hostUi } from "@polaris/app-host/client";
import { useEffect, useRef, useState } from "react";
import type { TimelineLane } from "../../lib/timeline";

const { MediaPlayer } = hostUi.mediaPlayer;
const { useDisplayFormat } = hostUi.displayFormat;

/** How long after a press on the bar its seek may still be arriving. */
const BY_HAND_MS = 1000;

export function TimelineTile({
    lane,
    cameras,
    onPick,
    at,
    seekSignal,
    leader,
    single,
    playing,
    speed,
    onTime,
    onSeek,
    onEnded,
    onPlayingChange,
    onSpeedChange,
    shape,
    onShape
}: {
    lane: TimelineLane;
    /** What this slot can show instead. */
    cameras: readonly { value: string; label: string }[];
    onPick: (cameraId: string) => void;
    at: number;
    /** Changes each time somebody asked for an instant, so every tile goes there. */
    seekSignal: number;
    leader: boolean;
    single: boolean;
    playing: boolean;
    speed: number;
    onTime: (at: number) => void;
    onSeek: (cameraId: string, at: number) => void;
    onEnded: (cameraId: string, clip: model.ClipSpan) => void;
    onPlayingChange: (playing: boolean) => void;
    onSpeedChange: (speed: number) => void;
    /** Width over height of this camera's footage, as last seen. */
    shape: number;
    onShape: (cameraId: string, shape: number) => void;
}) {
    const t = usePlacesT();
    const format = useDisplayFormat();
    const element = useRef<HTMLMediaElement | null>(null);
    const [held, setHeld] = useState(() => ({
        signal: seekSignal,
        clip: model.clipAt(lane.clips, at)
    }));
    const clip = model.heldClip(lane.clips, held.signal === seekSignal ? held.clip : null, at);
    if (held.signal !== seekSignal || held.clip?.id !== clip?.id)
        setHeld({ signal: seekSignal, clip });
    const offset = clip ? Math.max(0, (at - clip.start) / 1000) : 0;

    // Whether somebody has hold of this tile's bar. A follower also seeks on its
    // own - clamped by a file a little shorter than its row says - and that must
    // not drag everybody back.
    const grip = useRef({ down: false, until: 0 });
    const byHand = (event: React.SyntheticEvent) => {
        if (!(event.target as HTMLElement).closest(".plyr__progress")) return;
        grip.current = { down: event.type === "pointerdown", until: Date.now() + BY_HAND_MS };
    };

    // A follower is kept within reach of the leader; the leader only moves when
    // an instant was asked for.
    const offsetRef = useRef(offset);
    offsetRef.current = offset;
    // Asked for an instant: go there, however close it already is.
    useEffect(() => {
        const media = element.current;
        if (media && media.readyState >= 1) media.currentTime = offsetRef.current;
    }, [seekSignal]);
    useEffect(() => {
        const media = element.current;
        if (leader || !media || media.readyState < 1) return;
        if (model.drifted(media.currentTime, offsetRef.current, speed))
            media.currentTime = offsetRef.current;
    }, [offset]);

    useEffect(() => {
        const media = element.current;
        if (!media) return;
        if (playing && media.paused && !media.ended) void media.play()?.catch(() => undefined);
        else if (!playing && !media.paused) media.pause();
    }, [playing, clip?.id]);

    const cause = clip ? model.causeOf(clip) : null;
    return (
        <figure
            className="flex min-w-0 flex-col gap-1"
            data-timeline-tile={lane.cameraId}
            onPointerDownCapture={byHand}
            onPointerUpCapture={byHand}
            onKeyDownCapture={byHand}
        >
            {single ? null : (
                <Select
                    value={lane.cameraId}
                    onValueChange={onPick}
                    className="w-full"
                    aria-label={t("cameras.columns.camera")}
                    options={[...cameras]}
                />
            )}
            <PlayerBox shape={shape} maxHeight={single ? 60 : 40}>
                {clip ? (
                    <MediaPlayer
                        // One player per recording: the next one is a new file.
                        key={clip.id}
                        kind="video"
                        src={`/api/home/clips/${clip.id}/video`}
                        download={`/api/home/clips/${clip.id}/video?download=1`}
                        name={lane.name}
                        adjustKey={lane.cameraId}
                        gestureZoom
                        preload="auto"
                        autoPlay={playing}
                        muted={!leader}
                        startAt={offset}
                        speed={speed}
                        fill
                        className="h-full"
                        onShape={(seen) => onShape(lane.cameraId, seen)}
                        elementRef={(node) => {
                            element.current = node;
                        }}
                        onTimeUpdate={(seconds) => {
                            if (leader) onTime(Math.min(clip.end, clip.start + seconds * 1000));
                        }}
                        onSeeked={(seconds) => {
                            // A bar dragged on a follower moves everybody.
                            const dragged = grip.current.down || Date.now() < grip.current.until;
                            if (!leader && dragged && Math.abs(seconds - offsetRef.current) > 0.25)
                                onSeek(lane.cameraId, clip.start + seconds * 1000);
                        }}
                        onEnded={() => {
                            if (leader) onEnded(lane.cameraId, clip);
                        }}
                        onPlayingChange={onPlayingChange}
                        onSpeedChange={onSpeedChange}
                    />
                ) : (
                    <div className="flex h-full w-full items-center justify-center px-4 text-center text-sm text-white/70">
                        {t("timeline.nothingHereNow")}
                    </div>
                )}
            </PlayerBox>
            {/* One line whatever it says, so the next recording moves nothing. */}
            <figcaption className="h-4 min-w-0 truncate text-xs text-foreground-subtle">
                <span className="font-medium text-foreground">{lane.name}</span>
                {clip && cause ? (
                    <>
                        {" - "}
                        {t(`timeline.why.${cause}`)}
                        {clip.cause
                            ? `. ${t("timeline.startedBy", {
                                  what: [
                                      clip.cause.label ?? kindLabel(clip.cause.kind, t),
                                      ...clip.cause.zones
                                  ].join(", "),
                                  time: format.time(clip.cause.at, { seconds: true })
                              })}`
                            : null}
                    </>
                ) : null}
            </figcaption>
        </figure>
    );
}
