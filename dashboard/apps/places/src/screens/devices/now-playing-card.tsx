"use client";

/**
 * What is playing on a television, like a phone's media notification: the
 * picture, the title, where it is, and the transport buttons.
 *
 * Drawn only when the Polaris TV on that television says something is playing;
 * otherwise nothing. The position moves here, from the speed it was reported
 * with, so the server is only asked every few seconds.
 */

import { usePlacesT } from "../use-places-t";
import { Button, Slider } from "@polaris/ui";
import { whereNow } from "@polaris/core";
import * as actions from "./now-playing-actions";
import * as kinds from "../../lib/now-playing-kinds";
import { useCallback, useEffect, useRef, useState } from "react";
import { Pause, Play, RotateCcw, RotateCw, Square, Tv } from "lucide-react";

const REFRESH_MS = 5_000;
const TICK_MS = 500;
/** How long after an accepted press the television is asked what it did. It
 *  reports at most every 2.5 s, so an earlier answer still says the old state. */
const SETTLE_MS = 3_500;
/** Reads that may go unanswered before the card stops looking live. */
const FAILURES_MAX = 2;

const itemOf = (playing: kinds.NowPlaying) =>
    [playing.app, playing.title, playing.subtitle].join("\n");

interface Held {
    readonly playing: kinds.NowPlaying;
    readonly at: number;
}

export function NowPlayingCard({ deviceId }: { deviceId: string }) {
    const t = usePlacesT();
    const [held, setHeld] = useState<Held | null>(null);
    const [now, setNow] = useState(() => Date.now());
    const [drag, setDrag] = useState<number | null>(null);
    const [error, setError] = useState("");
    /** The television stopped answering: what is drawn is old. */
    const [lost, setLost] = useState(false);
    const artwork = useRef<{ id: string; src: string } | null>(null);
    /** Counts presses, so only the last one decides when to listen again. */
    const presses = useRef(0);
    /** An answer asked before this does not know about the last press. */
    const listenAt = useRef(0);
    const failures = useRef(0);
    const item = useRef<string | null>(null);

    const read = useCallback(async () => {
        const asked = Date.now();
        /** `atOnce` for a refusal; a request that got lost is given one more try. */
        const fail = (atOnce: boolean) => {
            failures.current += 1;
            if (!atOnce && failures.current < FAILURES_MAX) return;
            setNow(Date.now());
            setDrag(null);
            setLost(true);
        };
        try {
            const answer = await actions.nowPlayingAction({
                deviceId,
                artworkId: artwork.current?.id ?? null
            });
            if (answer.playing === undefined) return fail(true);
            failures.current = 0;
            if (asked < listenAt.current) return;
            const playing = answer.playing;
            if (playing?.artwork && playing.artworkId) {
                artwork.current = { id: playing.artworkId, src: playing.artwork };
            }
            const next = playing ? itemOf(playing) : null;
            if (next !== item.current) setError("");
            item.current = next;
            const at = Date.now();
            setNow(at);
            setLost(false);
            setHeld(playing ? { playing, at } : null);
        } catch {
            fail(false);
        }
    }, [deviceId]);

    useEffect(() => {
        let timer: ReturnType<typeof setTimeout>;
        let gone = false;
        const loop = async () => {
            if (!document.hidden) await read();
            if (!gone) timer = setTimeout(loop, REFRESH_MS);
        };
        void loop();
        return () => {
            gone = true;
            clearTimeout(timer);
        };
    }, [read]);

    const moving = !lost && held?.playing.state === "playing";
    useEffect(() => {
        if (!moving) return;
        const timer = setInterval(() => setNow(Date.now()), TICK_MS);
        return () => clearInterval(timer);
    }, [moving]);

    if (!held) return null;
    const { playing } = held;
    const position = kinds.positionAt(playing, now - held.at);
    const duration = playing.durationMs;
    const can = (action: (typeof playing.actions)[number]) => playing.actions.includes(action);
    const title = playing.title || t("devicePanel.tv.nowPlaying.untitled");
    const picture = artwork.current?.id === playing.artworkId ? artwork.current?.src : null;

    /** Draws what the press should do at once, and puts it back if it was refused. */
    const send = async (command: kinds.NowPlayingCommand, next: Partial<kinds.NowPlaying>) => {
        const press = ++presses.current;
        const at = Date.now();
        listenAt.current = Number.POSITIVE_INFINITY;
        setError("");
        setNow(at);
        if (command.name !== "stop") {
            setHeld({ playing: { ...playing, positionMs: position, ...next }, at });
        }
        let refused: string;
        try {
            let answer = await actions.nowPlayingCommandAction(deviceId, command);
            // As with any press on a grant fenced to the place: the location is
            // asked for only once the server says it needs it.
            if (answer.nearby === "unasked") {
                const where = await whereNow();
                if (where) {
                    answer = await actions.nowPlayingCommandAction(deviceId, command, where);
                }
            }
            refused = answer.error ?? "";
        } catch {
            refused = t("devicePanel.tv.nowPlaying.failed");
        }
        if (refused) {
            setError(refused);
            setHeld(held);
        }
        if (press !== presses.current) return;
        const wait = refused ? 0 : SETTLE_MS;
        listenAt.current = Date.now() + wait;
        setTimeout(() => void read(), wait);
    };

    const seek = () => {
        if (drag === null) return;
        setDrag(null);
        void send({ name: "seek", app: playing.app, positionMs: drag }, { positionMs: drag });
    };

    const skip = (deltaMs: number) => {
        const to = Math.max(0, Math.min((position ?? 0) + deltaMs, duration ?? Infinity));
        void send({ name: "skip", app: playing.app, deltaMs }, { positionMs: to });
    };

    const paused = playing.state === "paused";
    const toggle = paused ? "play" : "pause";
    const where = [playing.appName, t(`devicePanel.tv.nowPlaying.${playing.state}`)]
        .filter(Boolean)
        .join(" - ");

    return (
        <section
            aria-label={t("devicePanel.tv.nowPlaying.title")}
            className="flex min-w-0 flex-col gap-3 rounded-lg border border-border p-3"
        >
            <div className="flex min-w-0 items-center gap-3">
                {picture ? (
                    <img
                        src={picture}
                        alt=""
                        className="size-16 shrink-0 rounded-md object-cover"
                    />
                ) : (
                    <span className="flex size-16 shrink-0 items-center justify-center rounded-md bg-muted">
                        <Tv className="size-6 text-muted-foreground" />
                    </span>
                )}
                <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium" title={title}>
                        {title}
                    </p>
                    {playing.subtitle && (
                        <p
                            className="truncate text-sm text-muted-foreground"
                            title={playing.subtitle}
                        >
                            {playing.subtitle}
                        </p>
                    )}
                    <p className="truncate text-xs text-muted-foreground" title={where}>
                        {where}
                    </p>
                </div>
            </div>
            {position !== null && duration !== null && duration > 0 && (
                <div className="flex min-w-0 flex-col" onPointerUp={seek} onKeyUp={seek}>
                    <Slider
                        value={drag ?? position}
                        min={0}
                        max={duration}
                        step={1000}
                        disabled={lost || !can("seek")}
                        onValueChange={setDrag}
                        format={(value) =>
                            `${kinds.clockText(value)} / ${kinds.clockText(duration)}`
                        }
                        aria-label={t("devicePanel.tv.nowPlaying.position")}
                    />
                </div>
            )}
            <div className="flex flex-wrap items-center justify-center gap-2">
                {can("seek") && position !== null && (
                    <Button
                        type="button"
                        disabled={lost}
                        variant="ghost"
                        onClick={() => skip(-kinds.SKIP_MS)}
                        aria-label={t("devicePanel.tv.nowPlaying.back")}
                        title={t("devicePanel.tv.nowPlaying.back")}
                    >
                        <RotateCcw className="size-4" />
                    </Button>
                )}
                {can(toggle) && (
                    <Button
                        type="button"
                        disabled={lost}
                        onClick={() =>
                            void send(
                                { name: toggle, app: playing.app },
                                { state: paused ? "playing" : "paused" }
                            )
                        }
                        aria-label={t(`devicePanel.tv.nowPlaying.${toggle}`)}
                        title={t(`devicePanel.tv.nowPlaying.${toggle}`)}
                    >
                        {paused ? <Play className="size-4" /> : <Pause className="size-4" />}
                    </Button>
                )}
                {can("seek") && position !== null && (
                    <Button
                        type="button"
                        disabled={lost}
                        variant="ghost"
                        onClick={() => skip(kinds.SKIP_MS)}
                        aria-label={t("devicePanel.tv.nowPlaying.forward")}
                        title={t("devicePanel.tv.nowPlaying.forward")}
                    >
                        <RotateCw className="size-4" />
                    </Button>
                )}
                {can("stop") && (
                    <Button
                        type="button"
                        disabled={lost}
                        variant="ghost"
                        onClick={() => void send({ name: "stop", app: playing.app }, {})}
                        aria-label={t("devicePanel.tv.nowPlaying.stop")}
                        title={t("devicePanel.tv.nowPlaying.stop")}
                    >
                        <Square className="size-4" />
                    </Button>
                )}
            </div>
            {(lost || error) && (
                <p role="alert" className="text-sm text-danger">
                    {lost ? t("devicePanel.tv.nowPlaying.lost") : error}
                </p>
            )}
        </section>
    );
}
