"use client";

/**
 * The player Polaris draws for a recording, wherever one is played.
 *
 * Plyr rather than the browser's own controls, and one component rather than one
 * per screen. Native controls are a different shape and a different set of
 * affordances in every browser - Safari's have no speed control, Firefox's put
 * the fullscreen button somewhere else - so a product that uses them looks
 * borrowed and behaves differently depending on where it is opened. This is one
 * set of controls, in Polaris' own color, everywhere: a clip in a conversation,
 * a recording in Drive, a camera's footage, and the preview of something that
 * has not been sent yet.
 *
 * Loaded on demand: the player is a couple of hundred kilobytes and most screens
 * never draw one, so it is imported when an element actually exists rather than
 * bundled into every page that might.
 *
 * Two things it does that the raw element does not:
 *
 * - **It offers the file.** A player with no way to save what it is playing
 *   sends people to a context menu that Polaris has replaced. Where the caller
 *   passes an address to save from, the control is there.
 * - **It lets a caller draw on the picture.** A recording from a camera has
 *   boxes around what the camera found, and they belong over the frame they
 *   describe rather than beside it. The caller is handed where the playhead is
 *   and both shapes needed to place something against the picture, and draws
 *   whatever it likes; nothing here knows what a detection is.
 * - **It repairs a duration nobody wrote down.** Anything a browser recorded -
 *   a voice message, a screen clip - comes out of MediaRecorder with no duration
 *   in its container, so the counter reads `00:-2` and the bar refuses to seek:
 *   the player cannot know where the end is. Seeking past the end once makes the
 *   browser work it out, and from then on both behave.
 *
 * Every video also gets the picture adjustments and digital zoom (drawn by this
 * browser only), and a still of the moment under the pointer on the progress bar.
 *
 * What this deliberately does NOT cover:
 *
 * - the signed-in live camera wall and viewer. Their picture has its own controls
 *   over it, and the stream is swapped between transports by re-creating the
 *   element (MSE is fed by hand) - which is exactly what a player wrapped around
 *   it would fight. A plain live address plays here with `live`.
 * - a call. Those are `MediaStream` tiles, not files somebody plays.
 * - a voice message, which is a waveform and a play button on purpose: what a
 *   recording sounds like is the thing worth drawing.
 */

import "plyr/dist/plyr.css";
import { cn } from "@polaris/ui";
import { createPortal } from "react-dom";
import { useZoomPan } from "@polaris/ui/use-zoom-pan";
import type { CastSource } from "@/lib/cast/grant";
import { CastButton } from "@/components/cast/cast-button";
import { FramePreview } from "@/components/frame-preview";
import { ClientMessages } from "@/components/i18n/client-namespaces";
import { useTranslations } from "@/components/i18n/i18n-provider";
import * as adjust from "@/components/view-adjustments";
import {
    useCallback,
    useEffect,
    useId,
    useRef,
    useState,
    type CSSProperties,
    type ReactNode
} from "react";

/** The controls every player in Polaris carries. Download is added by the caller
 *  passing somewhere to download from - what may be saved is the screen's
 *  decision, not the player's. */
const CONTROLS = [
    "play-large",
    "play",
    "progress",
    "current-time",
    "mute",
    "volume",
    "settings",
    "fullscreen"
];

/** A live picture has nothing to seek and no length to count. */
const LIVE_CONTROLS = ["play-large", "play", "mute", "volume", "fullscreen"];

/** The speeds every player offers, up to what skimming a day of footage needs. */
export const PLAYER_SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2, 4, 8, 16];

/** The words Plyr draws, keyed as it and the catalog both name them. */
const PLYR_WORDS = [
    "play",
    "pause",
    "mute",
    "unmute",
    "settings",
    "speed",
    "normal",
    "menuBack",
    "download",
    "enterFullscreen",
    "exitFullscreen",
    "seek",
    "volume"
] as const;

/**
 * Teach the browser where the end is.
 *
 * A file a browser recorded carries no duration: MediaRecorder writes the
 * container header before it knows how long the recording will be, and never
 * goes back to fix it. The element reports `Infinity`, the counter subtracts
 * from it and prints nonsense, and the seek bar has nothing to map a position
 * onto - dragging it snaps back, which reads as a broken player.
 *
 * The way out is the one every player uses: ask to seek somewhere no recording
 * reaches. The browser walks to the end to answer, learns the real duration on
 * the way, and reports it - after which everything works normally. Done once,
 * and put back to where it was, so nobody sees it happen.
 *
 * Needs the file to be seekable at all, which for anything served by Polaris
 * means the route has to answer a range request. It does; see the attachment
 * route.
 */
function repairDuration(media: HTMLMediaElement): () => void {
    let repairing = false;

    const settle = () => {
        if (repairing || Number.isFinite(media.duration)) return;
        repairing = true;
        // Said on the element, so the seek this makes is not reported as one.
        media.dataset.repairing = "";
        const at = media.currentTime;
        const done = () => {
            media.removeEventListener("durationchange", done);
            // Back where they were, and never past the end - a repaired duration
            // with the head parked on it is a player that looks finished before
            // it has started.
            media.currentTime = Number.isFinite(at) ? at : 0;
            repairing = false;
            setTimeout(() => delete media.dataset.repairing, 0);
        };
        media.addEventListener("durationchange", done);
        try {
            media.currentTime = 1e101;
        } catch {
            // A source that refuses to seek at all: nothing to repair, and the
            // player is no worse off than it was.
            done();
        }
    };

    media.addEventListener("loadedmetadata", settle);
    if (media.readyState >= 1) settle();
    return () => media.removeEventListener("loadedmetadata", settle);
}

/** What a caller drawing over the picture is told about it. */
export interface PlayerSurface {
    /** Where the playhead is, in milliseconds from the start of the file. */
    readonly atMs: number;
    /** The picture's own shape, width over height, once the file has said. */
    readonly picture: number | null;
    /** The shape of the box it is being drawn in. */
    readonly surface: number | null;
}

export function MediaPlayer({
    src,
    kind,
    name,
    overlay,
    autoPlay = false,
    download,
    poster,
    preload = "metadata",
    keyboard = "focused",
    maxVideoHeight,
    onShape,
    className,
    onClick,
    live = false,
    fill = false,
    muted = false,
    restricted = false,
    cast,
    startAt,
    speed,
    adjustKey,
    gestureZoom = false,
    preview = true,
    elementRef,
    onTimeUpdate,
    onSeeked,
    onPlayingChange,
    onSpeedChange,
    onEnded,
    onError
}: {
    src: string;
    kind: "video" | "audio";
    /**
     * What the file is called.
     *
     * Put on the element rather than drawn, because that is where the menu over
     * it looks: a right-click on a video asks the DOM what it is about, and an
     * address ending in a uuid is not a name anybody wants a download called.
     */
    name?: string;
    autoPlay?: boolean;
    /**
     * Where to save it from, when the screen allows saving it.
     *
     * Its own address rather than `src`, because they are rarely the same: what
     * is played is served to be played, and what is saved is served as a file
     * to save - see the `?download=1` the attachment route answers to.
     */
    download?: string;
    /** A still to show before anything is fetched. */
    poster?: string;
    /**
     * How much to fetch before somebody presses play.
     *
     * `metadata` by default: enough to know how long it is and to draw the bar,
     * and not the file. `none` for a player that is only mounted once somebody
     * has decided to watch - see `VideoPreview`, which is what a list of
     * messages uses so that opening a conversation full of clips downloads none
     * of them.
     */
    preload?: "none" | "metadata" | "auto";
    /**
     * The tallest a video may be drawn, as a CSS length. A player is as wide as
     * its box and as tall as the picture's shape makes it, so an upright video,
     * or any video in a short window, ran off the bottom of a screen that holds
     * it and was cut there (BUG-0327). Capped, the picture keeps its shape
     * inside the box - never stretched or cropped - and the controls stay on
     * screen. Full screen is not capped.
     */
    maxVideoHeight?: string;
    /** Told the video's shape, width over height, once the file says it - for
     *  a screen that sizes its box to the picture, as every messenger does. */
    onShape?: (shape: number) => void;
    /**
     * Which keys the player answers to.
     *
     * `focused` by default, and it has to be: a player halfway down a list of
     * messages must not take the space bar, which is how a page scrolls, from
     * the conversation around it.
     *
     * `global` for a player that IS the screen - one opened over everything
     * else, where space means play and nothing else on the page is listening.
     * Without it, opening a video and pressing space scrolls the conversation
     * underneath instead of pausing what is being watched.
     */
    keyboard?: "focused" | "global";
    /** Put on the frame around the player, since the element itself is wrapped
     *  by Plyr and hidden behind its own chrome. */
    className?: string;
    /** For a player drawn inside something that is itself pressable - a clip in a
     *  list that opens on click - so pressing play does not also open it. */
    onClick?: (event: React.MouseEvent<HTMLDivElement>) => void;
    /**
     * Drawn over the picture, and told where the playhead is.
     *
     * Only attached when a caller passes one: following the playhead means
     * listening to an event that fires several times a second, and no screen
     * should pay for that to draw nothing.
     */
    overlay?: (surface: PlayerSurface) => ReactNode;
    /** A stream with no end: no bar, no speeds, no preview. */
    live?: boolean;
    /** Fills a box the caller gave a height, the picture contained in it. */
    fill?: boolean;
    muted?: boolean;
    /** Something meant to be watched and not kept: no saving, casting, speeds,
     *  picture-in-picture or preview. */
    restricted?: boolean;
    /**
     * What "play on a TV" sends. Left out, a video served from one of Polaris'
     * own routes offers it as that route (what any screen playing it already
     * reads); a screen whose file needs another source passes it, and `null`
     * takes the button away. Never on a restricted player.
     */
    cast?: { source: CastSource; title: string } | null;
    /** Where to start, in seconds. */
    startAt?: number;
    /** The speed to play at, for a screen that drives several players as one. */
    speed?: number;
    /** What the picture adjustments are remembered under for this tab - a camera
     *  id, so they hold across its recordings. */
    adjustKey?: string;
    /** Whether a plain wheel zooms. Off for a player in a page that scrolls,
     *  where ctrl+wheel, a pinch and the panel still do. */
    gestureZoom?: boolean;
    /** The still under the pointer on the progress bar. */
    preview?: boolean;
    /** The element itself, for a screen that drives the playhead. */
    elementRef?: (element: HTMLMediaElement | null) => void;
    onTimeUpdate?: (seconds: number) => void;
    onSeeked?: (seconds: number) => void;
    onPlayingChange?: (playing: boolean) => void;
    onSpeedChange?: (speed: number) => void;
    onEnded?: () => void;
    onError?: () => void;
}): ReactNode {
    const t = useTranslations("components");
    const filterId = useId().replace(/:/g, "");
    const [adjustments, setAdjustments] = adjust.useAdjustments(adjustKey);
    const wheel = useRef(gestureZoom);
    wheel.current = gestureZoom;
    const plainWheel = useCallback(() => wheel.current, []);
    const zoom = useZoomPan({ idleTouchAction: "pan-x pan-y", plainWheel });
    const { targetRef } = zoom;
    /** The box Plyr built, so the tools stay on the picture in full screen. */
    const [chrome, setChrome] = useState<HTMLElement | null>(null);
    const [hover, setHover] = useState<{ seconds: number; left: number; bottom: number } | null>(
        null
    );
    const dragged = useRef<{ x: number; y: number; moved: boolean } | null>(null);
    const listener = useRef(elementRef);
    listener.current = elementRef;
    const speedRef = useRef(speed);
    speedRef.current = speed;
    const mutedRef = useRef(muted);
    mutedRef.current = muted;
    const element = useRef<HTMLMediaElement | null>(null);
    const frame = useRef<HTMLDivElement | null>(null);
    const [atMs, setAtMs] = useState(0);
    const [picture, setPicture] = useState<number | null>(null);
    const [surface, setSurface] = useState<number | null>(null);
    /** Whether anything is being drawn over this player, as something the
     *  effects below can depend on - the function itself is usually written
     *  inline and is a different one on every render. */
    const drawnOn = Boolean(overlay);

    useEffect(() => {
        const media = element.current;
        if (!drawnOn || !media) return;
        const follow = () => setAtMs(Math.round(media.currentTime * 1000));
        const measure = () => {
            const video = media as HTMLVideoElement;
            if (video.videoWidth > 0 && video.videoHeight > 0) {
                setPicture(video.videoWidth / video.videoHeight);
            }
            follow();
        };
        // `seeked` as well as `timeupdate`: scrubbing is exactly when somebody
        // is looking for the moment something happened, and `timeupdate` does
        // not fire while a paused player is dragged.
        media.addEventListener("timeupdate", follow);
        media.addEventListener("seeked", follow);
        media.addEventListener("loadedmetadata", measure);
        if (media.readyState >= 1) measure();
        return () => {
            media.removeEventListener("timeupdate", follow);
            media.removeEventListener("seeked", follow);
            media.removeEventListener("loadedmetadata", measure);
        };
    }, [drawnOn, src]);

    useEffect(() => {
        const box = frame.current;
        if (!drawnOn || !box) return;
        const observer = new ResizeObserver(([entry]) => {
            if (!entry) return;
            const { width, height } = entry.contentRect;
            if (width > 0 && height > 0) setSurface(width / height);
        });
        observer.observe(box);
        return () => observer.disconnect();
    }, [drawnOn]);

    /** The element, handed to the zoom and to whoever drives it. Stable, so a
     *  render never detaches and re-attaches it. */
    const attach = useCallback(
        (node: HTMLMediaElement | null) => {
            element.current = node;
            if (!node) return;
            listener.current?.(node);
            const detach = node.tagName === "VIDEO" ? targetRef(node) : undefined;
            return () => {
                detach?.();
                listener.current?.(null);
            };
        },
        [targetRef]
    );

    useEffect(() => {
        const media = element.current;
        if (media && speed !== undefined && media.playbackRate !== speed)
            media.playbackRate = speed;
    }, [speed, src]);

    // Plyr writes its own idea of muted onto the element, so a change is made
    // here as well as on the element's attribute.
    useEffect(() => {
        if (element.current) element.current.muted = muted;
    }, [muted, src]);

    useEffect(() => {
        let player: { destroy(): void; elements?: { container?: HTMLElement | null } } | null = null;
        let active = true;
        const media = element.current;
        const stopRepair = media ? repairDuration(media) : () => undefined;

        void import("plyr")
            .then((module) => {
                if (!active || !element.current) return;
                const Plyr = module.default;
                player = new Plyr(element.current, {
                    controls: live
                        ? LIVE_CONTROLS
                        : download && !restricted
                          ? [...CONTROLS, "download"]
                          : CONTROLS,
                    muted: mutedRef.current,
                    speed: {
                        selected: speedRef.current ?? 1,
                        options: restricted || live ? [1] : PLAYER_SPEEDS
                    },
                    i18n: Object.fromEntries(
                        PLYR_WORDS.map((word) => [word, t(`player.${word}`)])
                    ),
                    // Nothing is stored about what somebody watched: this is a
                    // file on their own instance.
                    storage: { enabled: false },
                    // The keys, while the player has the focus. Never globally -
                    // space is how a page scrolls, and a player halfway down a
                    // list of clips must not take it.
                    keyboard: { focused: true, global: keyboard === "global" },
                    // Where the download button points. Cast because the option
                    // is older than the types shipped beside it: the library
                    // reads `urls.download` and always has, and passing it any
                    // other way means reaching into the rendered button.
                    ...(download ? ({ urls: { download } } as object) : {})
                });
                setChrome(player?.elements?.container ?? null);
            })
            .catch(() => {
                // The chunk did not load, or this browser gave the player
                // something it could not work with. The element underneath still
                // has `controls` on it, so what is left is the browser's own
                // player rather than a rectangle that does nothing.
            });
        return () => {
            active = false;
            stopRepair();
            // Destroyed rather than left to the garbage collector: Plyr binds to
            // the document for fullscreen and keyboard, and a player left behind
            // by a closed dialog keeps answering them.
            player?.destroy();
            setChrome(null);
            setHover(null);
        };
        // `t` is left out: a change of language words the next player, and never
        // rebuilds the one playing.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [src, kind, download, keyboard, live, restricted]);

    // Plyr's own accent, pointed at the token rather than a hex, so it follows
    // the theme like everything else.
    const style = { "--plyr-color-main": "hsl(var(--primary))" } as CSSProperties;
    const video = kind === "video";
    const filter = adjust.cssFilter(adjustments, filterId);

    /** Events of the element, never the seek the duration repair makes. */
    const report =
        (handler: ((media: HTMLMediaElement) => void) | undefined) =>
        (event: React.SyntheticEvent<HTMLMediaElement>) => {
            if (event.currentTarget.dataset.repairing === undefined) handler?.(event.currentTarget);
        };
    const events = {
        onLoadedMetadata: (event: React.SyntheticEvent<HTMLMediaElement>) => {
            const media = event.currentTarget;
            if (media.dataset.repairing !== undefined) return;
            if (startAt !== undefined && media.dataset.started === undefined) {
                media.dataset.started = "";
                media.currentTime = startAt;
            }
            if (speedRef.current !== undefined) media.playbackRate = speedRef.current;
            const { videoWidth, videoHeight } = media as HTMLVideoElement;
            if (videoWidth > 0 && videoHeight > 0) onShape?.(videoWidth / videoHeight);
        },
        onTimeUpdate: report(onTimeUpdate && ((media) => onTimeUpdate(media.currentTime))),
        onSeeked: report(onSeeked && ((media) => onSeeked(media.currentTime))),
        onPlay: report(onPlayingChange && (() => onPlayingChange(true))),
        // A recording that ran out is not somebody pressing pause.
        onPause: report(
            onPlayingChange && ((media) => (media.ended ? undefined : onPlayingChange(false)))
        ),
        onRateChange: report(onSpeedChange && ((media) => onSpeedChange(media.playbackRate))),
        onEnded: report(onEnded && (() => onEnded())),
        onError: report(onError && (() => onError()))
    };

    /** The moment under the pointer on the progress bar. */
    const follow = (event: React.PointerEvent) => {
        const bar = (event.target as HTMLElement).closest?.(".plyr__progress");
        const media = element.current;
        const box = frame.current?.getBoundingClientRect();
        const track = bar?.getBoundingClientRect();
        const wanted = preview && video && !live && !restricted;
        if (!wanted || !media || !box || !track?.width || !Number.isFinite(media.duration)) {
            setHover(null);
            return;
        }
        const part = Math.min(1, Math.max(0, (event.clientX - track.left) / track.width));
        const room = Math.max(0, box.width - PREVIEW_WIDTH);
        setHover({
            seconds: part * media.duration,
            left: Math.min(room, Math.max(0, event.clientX - box.left - PREVIEW_WIDTH / 2)),
            bottom: box.bottom - track.top + 32
        });
    };

    /** A press on the player's own controls is never the start of a pan. */
    const onControls = (target: EventTarget) =>
        Boolean(
            (target as HTMLElement).closest?.(".plyr__controls, [data-player-tool], button, input")
        );

    const casting = video && !restricted ? (cast === undefined ? castFrom(src, name, live) : cast) : null;
    const castTool = casting ? (
        <div
            data-player-tool=""
            className="absolute start-2 top-2 z-10"
            onClick={(event) => event.stopPropagation()}
            onDoubleClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => event.stopPropagation()}
        >
            <ClientMessages namespaces={["cast"]} fallback={null}>
                <CastButton {...casting} className="rounded-md bg-black/60 text-white hover:bg-black/80" />
            </ClientMessages>
        </div>
    ) : null;

    const panel = video ? (
        <adjust.AdjustmentPanel
            value={adjustments}
            onChange={setAdjustments}
            zoomed={zoom.zoomed}
            onZoomIn={zoom.zoomIn}
            onZoomOut={zoom.zoomOut}
            onReset={() => {
                setAdjustments(adjust.NO_ADJUSTMENTS);
                zoom.reset();
            }}
        />
    ) : null;

    return (
        <div
            ref={frame}
            data-player-frame=""
            className={cn(
                "relative w-full",
                fill && "[&_.plyr]:h-full [&_.plyr__video-wrapper]:h-full",
                className
            )}
            style={style}
            onClick={onClick}
            onClickCapture={(event) => {
                // The end of a drag across a zoomed picture is not a press on it.
                if (dragged.current?.moved && !onControls(event.target)) event.stopPropagation();
                dragged.current = null;
            }}
            onPointerMove={(event) => {
                const from = dragged.current;
                if (from && Math.hypot(event.clientX - from.x, event.clientY - from.y) > 8)
                    from.moved = zoom.engaged();
                follow(event);
            }}
            onPointerLeave={() => setHover(null)}
        >
            {/* The box the zoom gestures are measured over. Inside it, a wrapper
                keyed on the source so a new one really is a new element: Plyr is
                built against the element it was given, and handing that element a
                different file underneath it leaves the controls describing the
                previous one. The key sits on a wrapper React owns rather than on
                the element itself, because Plyr moves the element into a frame of
                its own: React, told to drop the old element, would look for it
                where it left it and throw ("removeChild ... not a child"), taking
                the page down on the next file. Dropping the wrapper takes Plyr's
                frame with it whatever Plyr did inside. */}
            <div
                ref={video ? zoom.frameRef : undefined}
                className={cn("w-full", fill && "h-full", zoom.zoomed && "cursor-grab")}
                onPointerDown={(event) => {
                    if (!video || onControls(event.target)) return;
                    dragged.current = { x: event.clientX, y: event.clientY, moved: false };
                    zoom.frameProps.onPointerDown(event);
                }}
                onPointerMove={zoom.frameProps.onPointerMove}
                onPointerUp={zoom.frameProps.onPointerUp}
                onPointerCancel={zoom.frameProps.onPointerCancel}
            >
                <div key={src} className={cn("w-full", fill && "h-full")}>
                    {video ? (
                        <video
                            ref={attach}
                            src={src}
                            data-name={name}
                            poster={poster}
                            preload={preload}
                            controls
                            playsInline
                            autoPlay={autoPlay}
                            muted={muted}
                            {...(restricted
                                ? {
                                      controlsList: "nodownload noremoteplayback noplaybackrate",
                                      disablePictureInPicture: true,
                                      disableRemotePlayback: true
                                  }
                                : {})}
                            {...events}
                            className={cn(
                                "w-full object-contain",
                                fill && "h-full",
                                maxVideoHeight &&
                                    "max-h-[var(--media-max-h)] [.plyr--fullscreen-fallback_&]:max-h-none [:fullscreen_&]:max-h-none"
                            )}
                            style={
                                {
                                    ...(maxVideoHeight ? { "--media-max-h": maxVideoHeight } : {}),
                                    ...(filter ? { filter } : {})
                                } as CSSProperties
                            }
                        />
                    ) : (
                        <audio
                            ref={attach}
                            src={src}
                            preload={preload}
                            controls
                            autoPlay={autoPlay}
                            muted={muted}
                            {...(restricted
                                ? { controlsList: "nodownload noremoteplayback" }
                                : {})}
                            {...events}
                            className="w-full"
                        />
                    )}
                </div>
            </div>
            {overlay ? (
                // Zoomed with the picture, so what is drawn on it stays on it.
                <div
                    ref={(node) => (node ? targetRef(node) : undefined)}
                    className="pointer-events-none absolute inset-0"
                >
                    {overlay({ atMs, picture, surface })}
                </div>
            ) : null}
            {video ? <adjust.AdjustmentFilter id={filterId} value={adjustments} /> : null}
            {panel && chrome ? createPortal(panel, chrome) : panel}
            {castTool && chrome ? createPortal(castTool, chrome) : castTool}
            {hover ? (
                <div className="absolute z-20" style={{ left: hover.left, bottom: hover.bottom }}>
                    <FramePreview src={src} atSeconds={hover.seconds} label={clock(hover.seconds)} />
                </div>
            ) : null}
        </div>
    );
}

/** An app route's path, the form a cast source takes: under `/api/`, without
 *  the `#t=` a screen adds to start partway in. */
const CASTABLE = /^\/api\/[A-Za-z0-9._~%/-]+(\?[A-Za-z0-9._~%=&+-]*)?$/;

/** What casting a player's own source sends, or null when it is not one of
 *  Polaris' routes (a blob, another site) and a TV could not fetch it. Pure. */
export function castFrom(
    src: string,
    name: string | undefined,
    live: boolean
): { source: CastSource; title: string } | null {
    const path = src.split("#")[0] ?? "";
    if (!CASTABLE.test(path) || path.length > 400) return null;
    // The cast route refuses a path that climbs out of `/api/`; nor is it offered.
    if (path.split("?")[0]!.split("/").some((part) => part === ".." || part === ".")) return null;
    return { source: { kind: "app", path, live }, title: name?.trim() || "Polaris" };
}

/** The width of the preview, `w-40`, for keeping it inside the player. */
const PREVIEW_WIDTH = 160;

/** Seconds into a recording, as a player counts them. */
function clock(seconds: number): string {
    const whole = Math.floor(seconds);
    const two = (value: number) => String(value).padStart(2, "0");
    const hours = Math.floor(whole / 3600);
    const minutes = Math.floor(whole / 60) % 60;
    return hours > 0 ? `${hours}:${two(minutes)}:${two(whole % 60)}` : `${minutes}:${two(whole % 60)}`;
}
