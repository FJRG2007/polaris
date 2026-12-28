"use client";

/**
 * What is on the TV: a file or somebody's screen, full screen, driven by the TV's
 * remote and by the sender's controls.
 *
 * It checks in about once a second, saying what it is doing and collecting what
 * was asked of it. When the show is over it leaves for `polaris-tv://close`,
 * which the TV app takes as "go back Home" without the page holding any bridge
 * into the app.
 */

import { useEffect, useRef, useState } from "react";
import { clearWindowControls } from "@polaris/ui";
import { callServerUrl } from "@/app/(app)/chat/call-address";
import { MeetingRoom, type MeetingWords } from "./meeting-view";
import type { Player } from "./player";
import { BLANK_POSTER, playAtOnce } from "./tv-video";
import { TvSlides } from "./tv-slides";
import type { ShowCommand, ShowKind, ShowMedia } from "@/lib/tv/show/shows";

interface Words {
    readonly opening: string;
    readonly waiting: string;
    readonly failed: string;
    readonly meeting: MeetingWords;
    readonly end: string;
}

interface Opened {
    readonly kind: ShowKind;
    readonly media: ShowMedia | null;
    readonly title: string;
    readonly call: { url: string; token: string } | null;
    readonly room: { url: string; token: string; room: string; encrypted: boolean } | null;
    readonly game?: Sent | null;
}

interface Sent {
    readonly id: string;
    readonly match: { code: string; token: string } | null;
}

const MEDIA_URL = "/api/tv/show/media";
const SYNC_MS = 1_000;
/** A presenter pressing next expects the room to see it at once. */
const SLIDES_SYNC_MS = 400;
const SEEK_S = 10;
const FAILED_MS = 6_000;

const close = (): void => window.location.assign("polaris-tv://close");
/** The same, telling the TV (and so the sender) that it could not be shown. */
const closeFailed = (): void => window.location.assign("polaris-tv://failed");

export function TvShowView({ words }: { words: Words }) {
    const [opened, setOpened] = useState<Opened | null>(null);
    const [failed, setFailed] = useState(false);
    const player = useRef<Player | null>(null);
    const asked = useRef(false);

    useEffect(() => {
        if (asked.current) return;
        asked.current = true;
        const ticket = window.location.hash.slice(1);
        // Out of the address at once: the ticket works once and has been read.
        window.history.replaceState(null, "", window.location.pathname);
        void fetch("/api/tv/show/open", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ ticket })
        })
            .then(async (response) => {
                if (!response.ok) return setFailed(true);
                setOpened((await response.json()) as Opened);
            })
            .catch(() => setFailed(true));
    }, []);

    useEffect(() => {
        if (!failed) return;
        const timer = setTimeout(closeFailed, FAILED_MS);
        return () => clearTimeout(timer);
    }, [failed]);

    useEffect(() => {
        if (!opened) return;
        let live = true;
        let ack = 0;
        let timer: ReturnType<typeof setTimeout>;
        const tick = async (): Promise<void> => {
            try {
                const response = await fetch("/api/tv/show/sync", {
                    method: "POST",
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify({ ack, report: player.current?.report() ?? null })
                });
                if (response.ok) {
                    const answer = (await response.json()) as {
                        ended: boolean;
                        commands: { seq: number; command: ShowCommand }[];
                    };
                    for (const one of answer.commands) {
                        if (one.seq <= ack) continue;
                        if (!player.current?.run(one.command)) break;
                        ack = one.seq;
                    }
                    if (answer.ended) return close();
                }
            } catch {
                // A dropped packet: the next check-in says the same again.
            }
            if (live) {
                timer = setTimeout(
                    () => void tick(),
                    opened.media === "slides" ? SLIDES_SYNC_MS : SYNC_MS
                );
            }
        };
        void tick();
        return () => {
            live = false;
            clearTimeout(timer);
        };
    }, [opened]);

    return (
        <main
            className={clearWindowControls(
                "fixed inset-0 flex items-center justify-center overflow-hidden bg-black text-white"
            )}
        >
            {failed ? (
                <p className="px-12 text-center text-2xl">{words.failed}</p>
            ) : !opened ? (
                <p className="text-2xl">{words.opening}</p>
            ) : opened.kind === "meeting" ? (
                <MeetingRoom
                    ticket={opened.room}
                    player={player}
                    words={words.meeting}
                    onFail={setFailed}
                />
            ) : opened.kind === "game" && opened.game ? (
                <Game game={opened.game} title={opened.title} player={player} onFail={setFailed} />
            ) : opened.kind === "screen" ? (
                <Screen call={opened.call} player={player} words={words} onFail={setFailed} />
            ) : opened.media === "image" ? (
                <Picture title={opened.title} player={player} onFail={setFailed} />
            ) : opened.media === "pdf" ? (
                <Pages player={player} onFail={setFailed} />
            ) : opened.media === "slides" ? (
                <TvSlides player={player} end={words.end} onFail={setFailed} />
            ) : (
                <Playing opened={opened} player={player} />
            )}
        </main>
    );
}

type PlayerRef = React.RefObject<Player | null>;

/** A key of the TV remote, as a WebView names it. */
function useKeys(onKey: (key: string) => void): void {
    const handler = useRef(onKey);
    handler.current = onKey;
    useEffect(() => {
        const listen = (event: KeyboardEvent): void => handler.current(event.key);
        window.addEventListener("keydown", listen);
        return () => window.removeEventListener("keydown", listen);
    }, []);
}

/**
 * A game: the Games app's own TV page in a frame, which takes the whole screen
 * and the remote's keys. What it may use travels in the fragment, which no
 * server or log ever sees.
 */
export function gameAddress(game: Sent): string {
    const held = new URLSearchParams({ game: game.id, ...(game.match ?? {}) });
    return `/play/tv#${held.toString()}`;
}

function Game({
    game,
    title,
    player,
    onFail
}: {
    game: Sent;
    title: string;
    player: PlayerRef;
    onFail: (failed: boolean) => void;
}) {
    const loaded = useRef(false);
    useEffect(() => {
        player.current = {
            report: () => ({ phase: loaded.current ? "playing" : "loading" }),
            run: () => true
        };
    }, [player]);
    return (
        <iframe
            src={gameAddress(game)}
            title={title}
            allow="fullscreen; gamepad; autoplay"
            className="size-full border-0"
            onLoad={(event) => {
                loaded.current = true;
                event.currentTarget.focus();
            }}
            onError={() => onFail(true)}
        />
    );
}

function Picture({
    title,
    player,
    onFail
}: {
    title: string;
    player: PlayerRef;
    onFail: (failed: boolean) => void;
}) {
    const loaded = useRef(false);
    useEffect(() => {
        player.current = {
            report: () => ({ phase: loaded.current ? "playing" : "loading" }),
            run: () => true
        };
    }, [player]);
    return (
        // eslint-disable-next-line @next/next/no-img-element
        <img
            src={MEDIA_URL}
            alt={title}
            className="size-full object-contain"
            onLoad={() => (loaded.current = true)}
            onError={() => onFail(true)}
        />
    );
}

function clock(seconds: number): string {
    const whole = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
    const h = Math.floor(whole / 3600);
    const m = Math.floor((whole % 3600) / 60);
    const s = String(whole % 60).padStart(2, "0");
    return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

/** How long the title and position stay up after a press or a pause. */
const BAR_MS = 4_000;

function Playing({ opened, player }: { opened: Opened; player: PlayerRef }) {
    const element = useRef<HTMLVideoElement>(null);
    const [at, setAt] = useState({ position: 0, duration: 0, paused: true });
    const [touched, setTouched] = useState(() => Date.now());
    const [bar, setBar] = useState(true);
    const broken = useRef(false);

    useEffect(() => {
        setBar(true);
        const timer = setTimeout(() => setBar(false), BAR_MS);
        return () => clearTimeout(timer);
    }, [touched]);

    const play = (): void => void element.current?.play().catch(() => undefined);
    const toggle = (): void => (element.current?.paused ? play() : element.current?.pause());
    const seek = (to: number): void => {
        const media = element.current;
        if (media) media.currentTime = Math.max(0, Math.min(to, media.duration || to));
    };

    useEffect(() => {
        player.current = {
            report: () => {
                const media = element.current;
                if (broken.current) return { phase: "failed" };
                if (!media || media.readyState === 0) return { phase: "loading" };
                const duration = Number.isFinite(media.duration) ? media.duration : null;
                return {
                    phase: media.ended
                        ? "ended"
                        : media.paused
                          ? "paused"
                          : media.readyState < 3
                            ? "buffering"
                            : "playing",
                    position: media.currentTime,
                    duration,
                    volume: Math.round(media.volume * 100),
                    muted: media.muted
                };
            },
            run: (command) => {
                const media = element.current;
                if (!media || media.readyState === 0) return false;
                setTouched(Date.now());
                if (command.command === "play") play();
                else if (command.command === "pause") media.pause();
                else if (command.command === "seek") seek(command.to);
                else if (command.command === "volume") media.volume = command.level / 100;
                else if (command.command === "mute") media.muted = command.muted;
                return true;
            }
        };
    });

    useKeys((key) => {
        const media = element.current;
        if (!media) return;
        setTouched(Date.now());
        if (key === "Enter" || key === " " || key === "MediaPlayPause") toggle();
        else if (key === "MediaPlay") play();
        else if (key === "MediaPause") media.pause();
        else if (key === "ArrowLeft" || key === "MediaRewind") seek(media.currentTime - SEEK_S);
        else if (key === "ArrowRight" || key === "MediaFastForward") {
            seek(media.currentTime + SEEK_S);
        }
    });

    const follow = (): void => {
        const media = element.current;
        if (!media) return;
        setAt({
            position: media.currentTime,
            duration: Number.isFinite(media.duration) ? media.duration : 0,
            paused: media.paused
        });
    };
    const shown = bar || at.paused || opened.media === "audio";
    return (
        <>
            <video
                ref={element}
                src={MEDIA_URL}
                autoPlay
                playsInline
                poster={BLANK_POSTER}
                className="size-full bg-black"
                onTimeUpdate={follow}
                onPlay={follow}
                onPause={follow}
                onLoadedMetadata={follow}
                onError={() => (broken.current = true)}
            />
            {shown ? (
                <div className="absolute inset-x-0 bottom-0 flex flex-col gap-2 bg-black/70 px-12 py-8">
                    <p className="truncate text-2xl" title={opened.title}>
                        {opened.title}
                    </p>
                    {at.duration > 0 ? (
                        <>
                            <div className="h-2 w-full overflow-hidden rounded-full bg-white/25">
                                <div
                                    className="h-full bg-white"
                                    style={{ width: `${(at.position / at.duration) * 100}%` }}
                                />
                            </div>
                            <p className="text-lg tabular-nums">
                                {clock(at.position)} / {clock(at.duration)}
                            </p>
                        </>
                    ) : null}
                </div>
            ) : null}
        </>
    );
}

/** A PDF, one page at a time, fitted to the screen. */
function Pages({ player, onFail }: { player: PlayerRef; onFail: (failed: boolean) => void }) {
    const canvas = useRef<HTMLCanvasElement>(null);
    const [doc, setDoc] = useState<
        import("pdfjs-dist/types/src/display/api").PDFDocumentProxy | null
    >(null);
    const [page, setPage] = useState(1);

    useEffect(() => {
        let live = true;
        let task: { destroy: () => Promise<void> } | null = null;
        void (async () => {
            // The build for older engines: a television's WebView trails a browser.
            const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
            pdfjs.GlobalWorkerOptions.workerSrc = "/pdfjs/pdf.worker.legacy.min.mjs";
            const loading = pdfjs.getDocument({
                url: MEDIA_URL,
                cMapUrl: "/pdfjs/cmaps/",
                cMapPacked: true,
                standardFontDataUrl: "/pdfjs/standard_fonts/",
                wasmUrl: "/pdfjs/wasm/"
            });
            task = loading;
            const opened = await loading.promise;
            if (live) setDoc(opened);
        })().catch(() => live && onFail(true));
        return () => {
            live = false;
            void task?.destroy();
        };
    }, [onFail]);

    useEffect(() => {
        const target = canvas.current;
        if (!doc || !target) return;
        let live = true;
        let drawing: { cancel: () => void; promise: Promise<unknown> } | null = null;
        void (async () => {
            const sheet = await doc.getPage(page);
            if (!live) return;
            const natural = sheet.getViewport({ scale: 1 });
            const fit = Math.min(
                window.innerWidth / natural.width,
                window.innerHeight / natural.height
            );
            const viewport = sheet.getViewport({ scale: fit * window.devicePixelRatio });
            target.width = viewport.width;
            target.height = viewport.height;
            target.style.width = `${viewport.width / window.devicePixelRatio}px`;
            target.style.height = `${viewport.height / window.devicePixelRatio}px`;
            drawing = sheet.render({ canvas: target, viewport });
            await drawing.promise;
        })().catch(() => live && onFail(true));
        return () => {
            live = false;
            drawing?.cancel();
        };
    }, [doc, page, onFail]);

    const turn = (by: number): void =>
        setPage((now) => Math.max(1, Math.min(now + by, doc?.numPages ?? 1)));

    useEffect(() => {
        player.current = {
            report: () =>
                doc ? { phase: "playing", page, pages: doc.numPages } : { phase: "loading" },
            run: (command) => {
                if (!doc) return false;
                if (command.command === "next") turn(1);
                else if (command.command === "previous") turn(-1);
                return true;
            }
        };
    });

    useKeys((key) => {
        if (key === "ArrowRight" || key === "ArrowDown" || key === "Enter") turn(1);
        else if (key === "ArrowLeft" || key === "ArrowUp") turn(-1);
    });

    return (
        <>
            <canvas ref={canvas} className="bg-white" />
            {doc ? (
                <p className="absolute bottom-4 end-6 rounded-md bg-black/70 px-3 py-1 text-lg tabular-nums">
                    {page} / {doc.numPages}
                </p>
            ) : null}
        </>
    );
}

/** Somebody's screen, received from the call server. This seat only watches. */
function Screen({
    call,
    player,
    words,
    onFail
}: {
    call: Opened["call"];
    player: PlayerRef;
    words: Words;
    onFail: (failed: boolean) => void;
}) {
    const video = useRef<HTMLVideoElement>(null);
    const audio = useRef<HTMLAudioElement>(null);
    const [seen, setSeen] = useState(false);
    const playing = useRef(false);
    playing.current = seen;

    useEffect(() => {
        player.current = {
            report: () => ({ phase: playing.current ? "playing" : "loading" }),
            run: () => true
        };
    }, [player]);

    useEffect(() => {
        if (!call) return onFail(true);
        let live = true;
        let leave: (() => void) | null = null;
        void (async () => {
            const { Room, RoomEvent, Track } = await import("livekit-client");
            if (!live) return;
            const room = new Room({ adaptiveStream: false });
            leave = () => void room.disconnect();
            room.on(RoomEvent.TrackSubscribed, (track) => {
                const target = track.kind === Track.Kind.Video ? video.current : audio.current;
                if (!target) return;
                track.attach(target);
                playAtOnce(track.receiver);
                if (track.kind === Track.Kind.Video) setSeen(true);
            });
            room.on(RoomEvent.TrackUnsubscribed, (track) => {
                track.detach();
                if (track.kind === Track.Kind.Video) setSeen(false);
            });
            await room.connect(callServerUrl(call.url), call.token);
        })().catch(() => live && onFail(true));
        return () => {
            live = false;
            leave?.();
        };
    }, [call, onFail]);

    return (
        <>
            <video
                ref={video}
                autoPlay
                playsInline
                muted
                poster={BLANK_POSTER}
                className="size-full bg-black object-contain"
            />
            <audio ref={audio} autoPlay />
            {seen ? null : <p className="absolute text-2xl">{words.waiting}</p>}
        </>
    );
}
