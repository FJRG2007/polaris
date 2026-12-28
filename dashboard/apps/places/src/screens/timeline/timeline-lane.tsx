"use client";

/** One camera's track: what was recorded, what happened, and where it is. */

import { cn } from "@polaris/ui";
import { useMemo, useRef } from "react";
import { usePlacesT } from "../use-places-t";
import { kindLabel } from "../detection-label";
import * as model from "../../lib/timeline-model";
import { hostUi } from "@polaris/app-host/client";
import type { TimelineLane } from "../../lib/timeline";
import type { SelectionModifiers } from "../../lib/list-selection";

const { useDisplayFormat } = hostUi.displayFormat;

/** What a right click landed on. */
export interface Subject {
    readonly kind: "clip" | "event";
    readonly id: string;
    readonly cameraId: string;
}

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

/** How far a press travels before it is a scrub rather than a click. */
const DRAG_PX = 4;

export function TimelineLaneRow({
    lane,
    from,
    to,
    focused,
    playhead,
    hoverAt,
    ticks,
    selected,
    tabbable,
    onScrub,
    onHover,
    onSeek,
    onPickClip,
    onClear,
    onFocusClip,
    onMenu
}: {
    lane: TimelineLane;
    from: number;
    to: number;
    focused: boolean;
    playhead: number | null;
    hoverAt: number | null;
    ticks: readonly number[];
    selected: ReadonlySet<string>;
    /** The one recording in the tab order; arrows reach the rest. */
    tabbable: string | null;
    onScrub: (at: number | null) => void;
    onHover: (hovered: { at: number; x: number; y: number } | null) => void;
    onSeek: (at: number) => void;
    onPickClip: (id: string, modifiers: SelectionModifiers, at: number) => void;
    onClear: () => void;
    onFocusClip: (id: string) => void;
    onMenu: (subject: Subject | null) => void;
}) {
    const t = usePlacesT();
    const format = useDisplayFormat();
    const visible = useMemo(
        () => lane.clips.filter((clip) => clip.end > from && clip.start < to),
        [lane.clips, from, to]
    );
    const spans = useMemo(() => model.mergeSpans(visible, from, to), [visible, from, to]);
    const empty = model.emptyLane(lane.recording, spans, lane.detects);
    const track = useRef<HTMLDivElement | null>(null);

    const at = (clientX: number): number => {
        const box = track.current?.getBoundingClientRect();
        if (!box || box.width <= 0) return from;
        return model.instantAt((clientX - box.left) / box.width, from, to);
    };
    const preview = (instant: number, x: number) => {
        const box = track.current?.getBoundingClientRect();
        onHover({ at: instant, x, y: box?.top ?? 0 });
    };
    const left = (instant: number) => `${model.fractionOf(instant, from, to) * 100}%`;

    /** What is under a right click or a long press, if anything can be done to it. */
    const target = (event: React.SyntheticEvent): Subject | null => {
        const hit = (event.target as HTMLElement).closest<HTMLElement>(
            "[data-clip-id], [data-event-id]"
        );
        const { clipId, eventId } = hit?.dataset ?? {};
        if (clipId) return { kind: "clip", id: clipId, cameraId: lane.cameraId };
        return eventId ? { kind: "event", id: eventId, cameraId: lane.cameraId } : null;
    };

    const press = (event: React.PointerEvent) => {
        const hit = event.target as HTMLElement;
        onMenu(target(event));
        // An event marker is its own button, and only the main button scrubs.
        if (event.button !== 0 || hit.closest("[data-event-id]")) return;
        const clipId = hit.closest<HTMLElement>("[data-clip-id]")?.dataset.clipId;
        const modifiers = {
            shiftKey: event.shiftKey,
            ctrlKey: event.ctrlKey,
            metaKey: event.metaKey
        };
        const { pointerId, clientX: startX } = event;
        let moved = false;
        onScrub(at(startX));
        // Window listeners, not pointer capture: capture would retarget clicks
        // away from the markers.
        const move = (next: PointerEvent) => {
            if (next.pointerId !== pointerId) return;
            moved ||= Math.abs(next.clientX - startX) > DRAG_PX;
            onScrub(at(next.clientX));
            preview(at(next.clientX), next.clientX);
        };
        const done = () => {
            window.removeEventListener("pointermove", move);
            window.removeEventListener("pointerup", stop);
            window.removeEventListener("pointercancel", stop);
            window.removeEventListener("pointerdown", second, true);
        };
        // A second finger is a pinch, not a scrub.
        const second = (next: PointerEvent) => {
            if (next.pointerId === pointerId) return;
            done();
            onScrub(null);
            onHover(null);
        };
        const stop = (next: PointerEvent) => {
            if (next.pointerId !== pointerId) return;
            done();
            if (next.pointerType !== "mouse") onHover(null);
            if (next.type !== "pointerup") return onScrub(null);
            const instant = at(next.clientX);
            if (clipId && !moved) return onPickClip(clipId, modifiers, instant);
            if (!moved && !modifiers.ctrlKey && !modifiers.metaKey && !modifiers.shiftKey)
                onClear();
            onSeek(instant);
        };
        window.addEventListener("pointermove", move);
        window.addEventListener("pointerup", stop);
        window.addEventListener("pointercancel", stop);
        window.addEventListener("pointerdown", second, true);
    };

    return (
        <div
            className={cn("flex items-center gap-3 rounded-md px-1 py-1", focused && "bg-background")}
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
                data-track=""
                className="relative h-8 min-w-0 flex-1 cursor-pointer touch-none select-none overflow-hidden rounded bg-background"
                onPointerMove={(event) => {
                    // A finger scrubs instead: there is no hover to preview.
                    if (event.pointerType === "mouse") preview(at(event.clientX), event.clientX);
                }}
                onPointerLeave={() => onHover(null)}
                onPointerDown={press}
                onContextMenuCapture={(event) => {
                    const subject = target(event);
                    // Nothing to act on: the browser's own menu, not an empty one.
                    if (!subject) return event.stopPropagation();
                    onMenu(subject);
                }}
            >
                {ticks.map((tick) => (
                    <span
                        key={tick}
                        className="pointer-events-none absolute inset-y-0 w-px bg-border"
                        style={{ left: left(tick) }}
                    />
                ))}
                {visible.map((clip) => (
                    <button
                        key={clip.id}
                        type="button"
                        data-clip-id={clip.id}
                        tabIndex={clip.id === tabbable ? 0 : -1}
                        aria-pressed={selected.has(clip.id)}
                        aria-label={[
                            lane.name,
                            format.time(clip.start, { seconds: true }),
                            t(`timeline.why.${model.causeOf(clip)}`),
                            ...(clip.count && clip.count > 1
                                ? [t("clips.count", { count: clip.count })]
                                : [])
                        ].join(" - ")}
                        className={cn(
                            "absolute rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-foreground",
                            selected.has(clip.id)
                                ? "inset-y-0 border-2 border-foreground"
                                : "inset-y-1 border-e border-background",
                            clip.reason === "continuous" ? "bg-primary/50" : "bg-primary"
                        )}
                        style={{
                            left: left(clip.start),
                            width: `max(3px, ${(model.fractionOf(clip.end, from, to) - model.fractionOf(clip.start, from, to)) * 100}%)`
                        }}
                        onFocus={(event) => {
                            onFocusClip(clip.id);
                            // Reached by keyboard, it previews like a hover.
                            if (!event.currentTarget.matches(":hover")) {
                                const box = event.currentTarget.getBoundingClientRect();
                                preview(Math.max(clip.start, from), box.left);
                            }
                        }}
                        onBlur={() => onHover(null)}
                        // A pointer is answered by the track; this is Enter.
                        onClick={(event) => {
                            if (event.detail === 0) onPickClip(clip.id, event, clip.start);
                        }}
                    />
                ))}
                {lane.events.map((event) => {
                    const words = [
                        event.label ?? kindLabel(event.kind, t),
                        format.time(event.at, { seconds: true }),
                        event.zones.join(", "),
                        event.more ? t("timeline.moreEvents", { count: event.more }) : ""
                    ]
                        .filter(Boolean)
                        .join(" - ");
                    return (
                        <button
                            key={event.id}
                            type="button"
                            data-event-id={event.id}
                            title={words}
                            aria-label={words}
                            className={cn(
                                "absolute bottom-0 h-3 w-1 -translate-x-1/2 rounded-t-sm outline-none focus-visible:ring-2 focus-visible:ring-foreground",
                                MARK_COLOR[event.kind] ?? "bg-foreground-subtle"
                            )}
                            style={{ left: left(event.at) }}
                            onClick={() => onSeek(event.at)}
                        />
                    );
                })}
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
                {hoverAt !== null ? (
                    <span
                        className="pointer-events-none absolute inset-y-0 w-px bg-foreground-subtle"
                        style={{ left: left(hoverAt) }}
                    />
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
