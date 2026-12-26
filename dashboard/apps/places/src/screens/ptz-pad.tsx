"use client";

/**
 * The joystick for a camera that moves.
 *
 * Drawn over the picture, or under it on a phone, and only for a camera that
 * answered ONVIF or a Tapo whose motor answered: an arrow that does nothing is
 * worse than no arrow.
 *
 * Holding moves and letting go stops; a tap is one small step. A finger can
 * slide between directions, diagonals included, without lifting. The stop is
 * sent on release, when the pointer is canceled, when the window loses focus,
 * when the page is hidden and when the pad goes away. Nothing pressed here ever
 * reaches the picture underneath, so it cannot zoom or drag it.
 *
 * On a camera with no privacy mode of its own, two more buttons save where it
 * points now as the place it turns to when it goes private, and forget it.
 */

import * as actions from "./actions";
import { cn, useToast } from "@polaris/ui";
import { usePlacesT } from "./use-places-t";
import { createPtzHold, type PtzHold } from "../lib/ptz-hold";
import { axesAt, isStill, type Axis, type PtzAxes } from "../lib/ptz-vector";
import { useCallback, useEffect, useRef, useState, type SyntheticEvent } from "react";
import {
    ArrowDown,
    ArrowLeft,
    ArrowRight,
    ArrowUp,
    Bookmark,
    Minus,
    Plus,
    Shield,
    ShieldOff
} from "lucide-react";

const ARROWS = [
    { label: "up", key: "ArrowUp", icon: ArrowUp, at: "left-1/2 top-1 -translate-x-1/2" },
    { label: "left", key: "ArrowLeft", icon: ArrowLeft, at: "left-1 top-1/2 -translate-y-1/2" },
    { label: "right", key: "ArrowRight", icon: ArrowRight, at: "right-1 top-1/2 -translate-y-1/2" },
    { label: "down", key: "ArrowDown", icon: ArrowDown, at: "bottom-1 left-1/2 -translate-x-1/2" }
] as const;

const KEYS: Readonly<Record<string, readonly [Axis, Axis]>> = {
    ArrowUp: [0, 1],
    ArrowDown: [0, -1],
    ArrowLeft: [-1, 0],
    ArrowRight: [1, 0]
};

const BUTTON =
    "flex size-8 shrink-0 items-center justify-center rounded-md bg-black/50 text-white/80 backdrop-blur-sm transition-colors hover:bg-white/20 hover:text-white disabled:opacity-50 pointer-coarse:size-11";

/** The keys held, added up into one heading. */
function axesOfKeys(held: ReadonlySet<string>): PtzAxes {
    let pan = 0;
    let tilt = 0;
    for (const key of held) {
        pan += KEYS[key]?.[0] ?? 0;
        tilt += KEYS[key]?.[1] ?? 0;
    }
    return { pan: Math.sign(pan) as Axis, tilt: Math.sign(tilt) as Axis, zoom: 0 };
}

/** The arrow a key event is about: an arrow key, or Enter or Space on one of
 *  the joystick's buttons. */
function arrowOf(event: React.KeyboardEvent): string | null {
    const own = (event.target as HTMLElement).dataset.key;
    const key = event.key === "Enter" || event.key === " " ? own : event.key;
    return key && KEYS[key] ? key : null;
}

const swallow = (event: SyntheticEvent) => event.stopPropagation();

export function PtzPad({
    cameraId,
    privacyPreset = null,
    onPrivacyPreset,
    zoom = true,
    place = "overlay"
}: {
    cameraId: string;
    /** The stored privacy position ("" for none), or null on a camera whose own
     *  privacy mode is used instead - which then gets no such buttons. */
    privacyPreset?: string | null;
    /** Told the stored position once the camera took it ("" once cleared). */
    onPrivacyPreset?: (preset: string) => void;
    /** False on a camera with no lens zoom. */
    zoom?: boolean;
    place?: "overlay" | "below";
}) {
    const [preset, setPreset] = useState(privacyPreset);
    const [saving, setSaving] = useState(false);
    /** What is being held, drawn at once without waiting for the camera. */
    const [going, setGoing] = useState<PtzAxes | null>(null);
    const [positions, setPositions] = useState<{ token: string; name: string }[] | null>(null);
    const [listing, setListing] = useState(false);
    const hold = useRef<PtzHold | null>(null);
    const pointer = useRef<number | null>(null);
    const keys = useRef(new Set<string>());
    const t = usePlacesT();
    const toast = useToast();
    const say = useRef({ t, toast });
    say.current = { t, toast };

    const press = useCallback((axes: PtzAxes) => {
        if (isStill(axes)) return;
        setGoing(axes);
        hold.current?.press(axes);
    }, []);
    /** The finger or key came up: a tap still runs its one step. */
    const release = useCallback(() => {
        pointer.current = null;
        setGoing(null);
        hold.current?.release();
    }, []);
    /** The control was taken away: stop now. */
    const cancel = useCallback(() => {
        pointer.current = null;
        keys.current.clear();
        setGoing(null);
        hold.current?.cancel();
    }, []);

    useEffect(() => {
        const client = crypto.randomUUID();
        // Ever rising, so the server can tell a move that arrives after its
        // own stop.
        let seq = 0;
        const send = (command: Record<string, unknown>) => {
            seq += 1;
            const failed = (title?: string) =>
                say.current.toast.show({
                    key: `places-ptz-${cameraId}`,
                    title: title ?? say.current.t("ptz.failed")
                });
            // Never awaited before the next one: a stop goes out while the move
            // in front of it is still unanswered.
            void fetch(`/api/home/cameras/${encodeURIComponent(cameraId)}/ptz`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ ...command, client, seq }),
                // A stop sent as the page goes away still has to arrive.
                keepalive: true
            })
                .then(async (response) => {
                    if (response.ok || command.action === "stop") return;
                    const body = (await response.json().catch(() => null)) as {
                        error?: string;
                    } | null;
                    failed(body?.error);
                })
                .catch(() => failed());
        };
        hold.current = createPtzHold({
            move: (axes, held) => send({ action: "move", ...axes, held }),
            stop: () => send({ action: "stop" })
        });
        const hidden = () => {
            if (document.visibilityState === "hidden") cancel();
        };
        window.addEventListener("blur", cancel);
        window.addEventListener("pagehide", cancel);
        document.addEventListener("visibilitychange", hidden);
        return () => {
            window.removeEventListener("blur", cancel);
            window.removeEventListener("pagehide", cancel);
            document.removeEventListener("visibilitychange", hidden);
            cancel();
        };
    }, [cameraId, cancel]);

    /** The direction under the pointer, from the middle of the joystick. */
    const aim = (element: HTMLElement, clientX: number, clientY: number) => {
        const box = element.getBoundingClientRect();
        if (box.width === 0 || box.height === 0) return;
        const axes = axesAt(
            ((clientX - box.left) / box.width) * 2 - 1,
            ((clientY - box.top) / box.height) * 2 - 1
        );
        if (axes) press(axes);
    };

    const zoomButton = (direction: 1 | -1) => {
        const axes: PtzAxes = { pan: 0, tilt: 0, zoom: direction };
        const label = t(direction === 1 ? "ptz.in" : "ptz.out");
        const Icon = direction === 1 ? Plus : Minus;
        return (
            <button
                type="button"
                aria-label={label}
                title={label}
                className={cn(BUTTON, "touch-none")}
                onPointerDown={(event) => {
                    if (event.button !== 0) return;
                    event.currentTarget.setPointerCapture?.(event.pointerId);
                    press(axes);
                }}
                onPointerUp={release}
                onPointerCancel={cancel}
                onKeyDown={(event) => {
                    if ((event.key === "Enter" || event.key === " ") && !event.repeat) press(axes);
                }}
                onKeyUp={release}
                onBlur={cancel}
            >
                <Icon className="size-4 shrink-0" />
            </button>
        );
    };

    const refused = (title: string | undefined) =>
        toast.show({ key: `places-ptz-${cameraId}`, title: title ?? t("ptz.failed") });

    const togglePositions = async () => {
        const open = !listing;
        setListing(open);
        if (!open) return;
        const result = await actions.ptzPresetsAction(cameraId).catch(() => null);
        if (!result || result.error) {
            setListing(false);
            refused(result?.error);
            return;
        }
        setPositions(result.presets ?? []);
    };

    const goTo = async (token: string) => {
        setListing(false);
        const result = await actions.ptzGoToAction(cameraId, token).catch(() => null);
        if (!result || result.error) refused(result?.error);
    };

    // Shown as set at once; put back if the camera would not take it.
    const savePosition = async () => {
        if (saving) return;
        const before = preset;
        setSaving(true);
        setPreset(before || "pending");
        const key = `places-ptz-privacy-${cameraId}`;
        const result = await actions.savePrivacyPositionAction(cameraId).catch(() => null);
        setSaving(false);
        if (!result || result.error || !result.privacyPreset) {
            setPreset(before);
            toast.show({ key, title: result?.error ?? t("ptz.failed") });
            return;
        }
        setPreset(result.privacyPreset);
        onPrivacyPreset?.(result.privacyPreset);
        toast.show({ key, title: t("ptz.privacySaved") });
    };

    const clearPosition = async () => {
        if (saving) return;
        const before = preset;
        setSaving(true);
        setPreset("");
        const key = `places-ptz-privacy-${cameraId}`;
        const result = await actions.clearPrivacyPositionAction(cameraId).catch(() => null);
        setSaving(false);
        if (!result || result.error) {
            setPreset(before);
            toast.show({ key, title: result?.error ?? t("ptz.failed") });
            return;
        }
        onPrivacyPreset?.("");
    };

    return (
        <div
            data-ptz-pad
            className={cn(
                "flex select-none items-end gap-2",
                place === "overlay"
                    ? "pointer-events-none absolute bottom-2 end-2"
                    : "justify-between bg-black p-3"
            )}
            // The picture zooms, drags and toggles on these; a press on the pad
            // is none of that.
            onPointerDown={swallow}
            onPointerMove={swallow}
            onPointerUp={swallow}
            onPointerCancel={swallow}
            onClick={swallow}
            onDoubleClick={swallow}
            // A long press must not open the browser's menu, which would cancel
            // the pointer and stop the camera.
            onContextMenu={(event) => event.preventDefault()}
        >
            <div className="pointer-events-auto relative flex flex-col-reverse items-center gap-1">
                <button
                    type="button"
                    aria-label={t("ptz.positions")}
                    title={t("ptz.positions")}
                    aria-expanded={listing}
                    className={BUTTON}
                    onClick={() => void togglePositions()}
                >
                    <Bookmark className="size-4 shrink-0" />
                </button>
                {preset !== null ? (
                    <button
                        type="button"
                        disabled={saving}
                        aria-label={preset ? t("ptz.privacyMove") : t("ptz.privacySave")}
                        title={preset ? t("ptz.privacyMove") : t("ptz.privacySave")}
                        className={BUTTON}
                        onClick={() => void savePosition()}
                    >
                        <Shield className="size-4 shrink-0" />
                    </button>
                ) : null}
                {preset ? (
                    <button
                        type="button"
                        disabled={saving}
                        aria-label={t("ptz.privacyClear")}
                        title={t("ptz.privacyClear")}
                        className={BUTTON}
                        onClick={() => void clearPosition()}
                    >
                        <ShieldOff className="size-4 shrink-0" />
                    </button>
                ) : null}
                {/* Inline rather than portaled: a portal is not drawn over a
                    frame that is in full screen. */}
                {listing && positions ? (
                    <ul
                        className={cn(
                            "absolute bottom-full z-10 mb-1 max-h-32 w-44 overflow-y-auto rounded-lg bg-black/80 p-1 backdrop-blur-sm",
                            place === "below" ? "start-0" : "end-0"
                        )}
                    >
                        {positions.length === 0 ? (
                            <li className="px-2 py-1.5 text-[0.75rem] text-white/70">
                                {t("ptz.noPositions")}
                            </li>
                        ) : (
                            positions.map((position) => (
                                <li key={position.token}>
                                    <button
                                        type="button"
                                        className="block w-full truncate rounded-md px-2 py-1.5 text-start text-[0.75rem] text-white/90 hover:bg-white/15"
                                        title={position.name || position.token}
                                        onClick={() => void goTo(position.token)}
                                    >
                                        {position.name || position.token}
                                    </button>
                                </li>
                            ))
                        )}
                    </ul>
                ) : null}
            </div>
            {zoom ? (
                <div className="pointer-events-auto flex flex-col gap-1">
                    {zoomButton(1)}
                    {zoomButton(-1)}
                </div>
            ) : null}
            <div
                role="group"
                aria-label={t("ptz.joystick")}
                className={cn(
                    "pointer-events-auto relative shrink-0 touch-none rounded-full bg-black/50 ring-1 ring-white/20 backdrop-blur-sm",
                    place === "below" ? "size-44" : "size-28 pointer-coarse:size-40"
                )}
                onPointerDown={(event) => {
                    event.stopPropagation();
                    if (event.button !== 0 || pointer.current !== null) return;
                    event.preventDefault();
                    pointer.current = event.pointerId;
                    // A finger that drifts off the pad is still holding it.
                    event.currentTarget.setPointerCapture?.(event.pointerId);
                    aim(event.currentTarget, event.clientX, event.clientY);
                }}
                onPointerMove={(event) => {
                    event.stopPropagation();
                    if (event.pointerId === pointer.current)
                        aim(event.currentTarget, event.clientX, event.clientY);
                }}
                onPointerUp={(event) => {
                    event.stopPropagation();
                    if (event.pointerId === pointer.current) release();
                }}
                onPointerCancel={(event) => {
                    event.stopPropagation();
                    if (event.pointerId === pointer.current) cancel();
                }}
                onLostPointerCapture={(event) => {
                    if (event.pointerId === pointer.current) cancel();
                }}
                onKeyDown={(event) => {
                    const key = arrowOf(event);
                    if (!key) return;
                    event.preventDefault();
                    event.stopPropagation();
                    keys.current.add(key);
                    press(axesOfKeys(keys.current));
                }}
                onKeyUp={(event) => {
                    const key = arrowOf(event);
                    if (!key || !keys.current.delete(key)) return;
                    if (keys.current.size === 0) release();
                    else press(axesOfKeys(keys.current));
                }}
                onBlur={(event) => {
                    if (event.currentTarget.contains(event.relatedTarget)) return;
                    if (keys.current.size) cancel();
                }}
            >
                {ARROWS.map((arrow) => {
                    const [pan, tilt] = KEYS[arrow.key]!;
                    const on =
                        going !== null &&
                        ((pan !== 0 && going.pan === pan) || (tilt !== 0 && going.tilt === tilt));
                    return (
                        <button
                            key={arrow.key}
                            type="button"
                            data-key={arrow.key}
                            aria-label={t(`ptz.${arrow.label}`)}
                            title={t(`ptz.${arrow.label}`)}
                            aria-pressed={on}
                            className={cn(
                                "absolute flex size-8 items-center justify-center rounded-full text-white/80 pointer-coarse:size-11",
                                arrow.at,
                                on && "bg-white/30 text-white"
                            )}
                        >
                            <arrow.icon className="size-4 shrink-0" />
                        </button>
                    );
                })}
                <span
                    aria-hidden
                    className="pointer-events-none absolute left-1/2 top-1/2 size-1/4 rounded-full bg-white/40"
                    style={{
                        transform: `translate(calc(-50% + ${(going?.pan ?? 0) * 45}%), calc(-50% - ${(going?.tilt ?? 0) * 45}%))`
                    }}
                />
            </div>
        </div>
    );
}
