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
import * as actions from "./now-playing-actions";
import * as kinds from "../../lib/now-playing-kinds";
import { useCallback, useEffect, useRef, useState } from "react";
import { Pause, Play, RotateCcw, RotateCw, Square, Tv } from "lucide-react";

const REFRESH_MS = 5_000;
const TICK_MS = 500;
/** How soon after a press the television is asked what it did. */
const SETTLE_MS = 1_200;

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
    const artwork = useRef<{ id: string; src: string } | null>(null);
    /** Counts presses, so an answer asked before one does not undo what it shows. */
    const presses = useRef(0);

    const read = useCallback(async () => {
        const asked = presses.current;
        try {
            const answer = await actions.nowPlayingAction({
                deviceId,
                artworkId: artwork.current?.id ?? null
            });
            if (asked !== presses.current || answer.playing === undefined) return;
            const playing = answer.playing;
            if (playing?.artwork && playing.artworkId) {
                artwork.current = { id: playing.artworkId, src: playing.artwork };
            }
            const at = Date.now();
            setNow(at);
            setHeld(playing ? { playing, at } : null);
        } catch {
            // The dashboard did not answer: what was drawn stays until it does.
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

    const moving = held?.playing.state === "playing";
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
        presses.current += 1;
        const at = Date.now();
        setError("");
        setNow(at);
        if (command.name !== "stop") {
            setHeld({ playing: { ...playing, positionMs: position, ...next }, at });
        }
        let refused: string;
        try {
            refused = (await actions.nowPlayingCommandAction(deviceId, command)).error ?? "";
        } catch {
            refused = t("devicePanel.tv.nowPlaying.failed");
        }
        if (refused) {
            setError(refused);
            setHeld(held);
        }
        setTimeout(() => void read(), SETTLE_MS);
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
                        disabled={!can("seek")}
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
                        variant="ghost"
                        onClick={() => void send({ name: "stop", app: playing.app }, {})}
                        aria-label={t("devicePanel.tv.nowPlaying.stop")}
                        title={t("devicePanel.tv.nowPlaying.stop")}
                    >
                        <Square className="size-4" />
                    </Button>
                )}
            </div>
            {error && (
                <p role="alert" className="text-sm text-danger">
                    {error}
                </p>
            )}
        </section>
    );
}
