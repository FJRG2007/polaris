"use client";

/**
 * One camera, big.
 *
 * The wall is for taking in the whole house at a glance; this is for looking at
 * something. So it swaps to the good stream rather than the small one the tiles
 * watch, gives the picture the whole dialog, and puts the controls where they
 * belong on a video: over it, and out of the way until the pointer is there.
 *
 * Same rule as the wall, for the same reason: a frame is drawn immediately and
 * replaced as fast as it comes back, and the stream takes over the moment it
 * plays. Opening a camera and watching a black rectangle for six seconds while a
 * keyframe is waited on is indistinguishable from a camera that is broken, and
 * the stream that connects and then sends nothing raises no error at all - so
 * silence is timed rather than waited on.
 *
 * Over the picture, whatever the detector is following. This surface shows the
 * whole frame rather than filling itself with it, so the boxes are placed inside
 * the picture rather than against the dialog - a doorbell camera in a wide
 * dialog is drawn with a bar down each side, and a box measured against the
 * dialog lands on the bar.
 *
 * Fullscreen is the browser's own, on the frame rather than the video element,
 * so the controls stay on screen with it - a fullscreen `<video>` hides
 * everything drawn over it.
 */

import * as actions from "./actions";
import { PtzPad } from "./ptz-pad";
import { usePhone } from "./use-phone";
import { ViewerControl as Control } from "./viewer-control";
import { TalkControl } from "./talk-control";
import { TapoControlsPanel } from "./tapo-controls-panel";
import type { TapoControls } from "../lib/camera-control-kinds";
import { DetectionBox } from "./detection-box";
import { boxLabel } from "./detection-label";
import { usePlacesT } from "./use-places-t";
import { hostUi } from "@polaris/app-host/client";
import { useDetections } from "./use-detections";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useZoomPan } from "@polaris/ui/use-zoom-pan";
import type { CameraView } from "../lib/cameras";
import {
    Camera,
    Loader2,
    Lock,
    Maximize2,
    Minimize2,
    Pause,
    Play,
    Volume2,
    SlidersHorizontal,
    VolumeX,
    ZoomIn,
    ZoomOut
} from "lucide-react";
import { Dialog, DialogContent, DialogTitle, cn } from "@polaris/ui";
import {
    captureFrame,
    codedShape,
    lastFrame,
    nextTransport,
    preferredTransport,
    rememberFrame,
    stillSrc,
    streamSrc,
    type Transport
} from "../lib/player";
import { playLive } from "../lib/live-player";
import { drawsFromBattery } from "../lib/camera-models";
import { WAKE_WINDOW_MS, wakeState } from "../lib/camera-wake";
import { useReconnect } from "./use-reconnect";
import { reportStall, routeLabel, useCameraRoutes } from "./use-camera-routes";
import { streamBox, streamShape, viewerFrame } from "../lib/viewer-shape";

/**
 * Paced by arrival rather than by a clock, so a slow link stretches the gap
 * instead of queueing requests that overtake each other.
 *
 * Short, because this is one camera on its own and the pictures are what carries
 * it until the stream starts - and, when the stream will not start at all, what
 * carries it for good. At seven hundred milliseconds against a relay holding
 * each frame for a second, better than half of these asks returned the picture
 * already on screen: the reader was watching one frame a second and calling it,
 * correctly, a slideshow.
 */
const FRAME_GAP_MS = 260;

/** The same, once the stream has been given up on. The relay drops its
 *  connection to a camera when nothing is watching, so with no stream open every
 *  frame is a fresh conversation with the camera - which is the moment to ask
 *  less often rather than more. */
const COLD_GAP_MS = 2_000;
const FRAME_RETRY_MS = 5_000;

/**
 * How long the stream may say nothing at all before it is written off.
 *
 * Silence is the failure this catches: a request that connects and never sends
 * a playable frame raises no error, and the element waits forever.
 *
 * It is silence that is timed, not the wait for a picture. A camera here takes
 * about fourteen seconds between the request and the first frame the browser
 * will show, because the browser fills a buffer before it starts - which is not
 * a fault. Timed as "how long until it plays", such a camera is written off a
 * few seconds before it would have played, every time, and the viewer keeps the
 * still pictures for good.
 */
const VIDEO_SILENCE_MS = 9_000;

/** Opened deliberately, so the good size. */
const FRAME_WIDTH = 1280;

/**
 * The size to ask for while the pictures are standing in for the video.
 *
 * Smaller on purpose, and it is a trade made the right way round: several
 * smaller frames a second read as a moving picture, and one sharp frame a second
 * reads as a fault. Sharpness comes back the moment the stream plays, and the
 * stream is what this is waiting for.
 */
const MOVING_WIDTH = 640;

/** How long the controls stay up after the pointer stops, in fullscreen. Long
 *  enough to reach one, short enough not to sit over the picture. */
const CHROME_LINGER_MS = 2500;

const { CastButton } = hostUi.castButton;

export function CameraViewer({
    camera,
    canControl,
    onClose,
    onPrivacyPreset
}: {
    camera: CameraView;
    canControl: boolean;
    onClose: () => void;
    /** Told the camera's stored privacy position once it changed. */
    onPrivacyPreset?: (preset: string) => void;
}) {
    const t = usePlacesT();
    const frame = useRef<HTMLDivElement | null>(null);
    /**
     * Whether the chrome is showing because the pointer just moved.
     *
     * In the dialog the controls appear on hover, which is right: a live view
     * with a bar across it is a smaller live view, and the pointer is always
     * somewhere near. Fullscreen is the opposite - the picture fills the screen,
     * the pointer is parked wherever it was when the button was pressed, and
     * hover over an element that was already under it fires nothing. So the
     * buttons were simply gone, with no way to find them but to guess that
     * moving the mouse would bring them back.
     *
     * So in fullscreen they follow the pointer moving rather than hovering, and
     * fade again when it stops - which is what every video player does.
     */
    const [chromeUp, setChromeUp] = useState(false);
    const settling = useRef<ReturnType<typeof setTimeout> | null>(null);
    const video = useRef<HTMLVideoElement | null>(null);
    /**
     * The element itself, held as state as well as in the ref: a stream fed by
     * hand has to start when the element exists, and inside a dialog that is a
     * render after the first one - an effect that only read the ref saw nothing
     * and never started the stream.
     */
    const [videoElement, setVideoElement] = useState<HTMLVideoElement | null>(null);
    const attachVideo = useCallback((found: HTMLVideoElement | null) => {
        video.current = found;
        setVideoElement(found);
    }, []);
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

    const [full, setFull] = useState(false);
    const [stamp, setStamp] = useState(0);
    const [drawn, setDrawn] = useState<boolean | null>(null);
    const [playing, setPlaying] = useState(false);
    const [trying, setTrying] = useState(true);
    const reconnect = useReconnect();
    /**
     * A battery camera is asleep until this opens it, and its first connections
     * fail for a few seconds while it wakes. The window is how long that is
     * waited out - saying "waking" and carrying on trying - before the view says
     * the camera is asleep or out of reach. `wakeRound` restarts it.
     */
    const battery = drawsFromBattery(camera.power);
    const [wakeOver, setWakeOver] = useState(false);
    const [wakeRound, setWakeRound] = useState(0);
    const [transport, setTransport] = useState<Transport>("mse");
    /**
     * The picture the tile this was opened from was showing, if there was one.
     *
     * Drawn first, out of the browser's cache, so the dialog opens on this
     * camera rather than on a black rectangle while the first fresh frame is
     * fetched. Read once per camera: after that the fresh frames take over.
     */
    const seed = useMemo(() => lastFrame(camera.id), [camera.id]);
    /** The camera's own shape, width over height, learned from whichever of the
     *  two is on screen. */
    const [shape, setShape] = useState<number | null>(null);
    const sizeLogged = useRef(false);
    /** The shape of the surface they are drawn in, measured rather than assumed:
     *  in the dialog it follows the picture's own shape (see `viewerFrame`), and
     *  in fullscreen it is the whole screen - a box placed against the wrong one
     *  of those is a box in the wrong place. */
    const [surfaceShape, setSurfaceShape] = useState<number | null>(null);

    // Only this one: the wall behind the dialog has stopped asking for its own.
    const watching = useMemo(() => [camera.id], [camera.id]);
    const boxes = useDetections(watching, true)[camera.id] ?? [];

    useEffect(() => setTransport(preferredTransport()), []);

    // The window closing ends the attempts as well as the wording: a camera
    // that has not woken in twenty seconds is not helped by being asked every
    // few seconds after that, and each ask is charge.
    useEffect(() => {
        if (!battery || playing) return;
        setWakeOver(false);
        const closing = setTimeout(() => {
            setWakeOver(true);
            setTrying(false);
        }, WAKE_WINDOW_MS);
        return () => clearTimeout(closing);
        // eslint-disable-next-line react-hooks/exhaustive-deps -- `playing`
        // only cancels it; a stream dropping later starts no new window.
    }, [battery, wakeRound]);
    useEffect(() => {
        if (playing) setWakeOver(false);
    }, [playing]);
    const waking = wakeState({
        battery,
        playing,
        drawn,
        windowOver: wakeOver
    });

    // The frame's own shape, and every time it changes: entering fullscreen, a
    // dialog that resized, a phone turned on its side.
    useEffect(() => {
        const element = frame.current;
        if (!element) return;
        const observer = new ResizeObserver(([entry]) => {
            if (!entry) return;
            const { width, height } = entry.contentRect;
            if (width > 0 && height > 0) setSurfaceShape(width / height);
        });
        observer.observe(element);
        return () => observer.disconnect();
    }, []);

    // The browser is the authority on whether it is fullscreen: it leaves on
    // Escape without telling anybody who asked for it.
    useEffect(() => {
        const sync = () => setFull(document.fullscreenElement === frame.current);
        document.addEventListener("fullscreenchange", sync);
        return () => document.removeEventListener("fullscreenchange", sync);
    }, []);

    const after = (delay: number) => {
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => setStamp((value) => value + 1), delay);
    };

    useEffect(() => {
        if (playing) {
            if (timer.current) clearTimeout(timer.current);
            return;
        }
        // With a picture already on screen the next one can wait its turn; the
        // seed's own load schedules it.
        if (!(seed && stamp === 0)) after(0);
        return () => {
            if (timer.current) clearTimeout(timer.current);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps -- only the
        // stream starting or stopping restarts the pictures.
    }, [playing]);

    /** The next format, then nothing. Giving up on the stream is not giving up
     *  on the camera: the frames are on screen and keep coming. A stream that
     *  had started and then dropped is reconnected as it was instead. */
    const failed = (started = false, stalled = started) => {
        setPlaying(false);
        setHeld(null);
        if (stalled) reportStall(camera.id);
        if (reconnect.dropped(started)) return;
        const next = nextTransport(transport);
        if (!next) {
            setTrying(false);
            return;
        }
        setTransport(next);
    };
    const failedRef = useRef(failed);
    failedRef.current = failed;
    /** When the stream on screen last started playing. */
    const startedAt = useRef(0);

    /** The route carrying the camera, measured while this is open. When it
     *  changes under a playing stream, the stream is reconnected onto it at
     *  once rather than left on a route the camera has been moved off. */
    const routes = useCameraRoutes(camera.id, {
        enabled: true,
        video: videoElement,
        onSwitch: (_route, since) => {
            // A stream that started since then was already opened on the new
            // route (the failover happened in its own request), so it is left.
            // Otherwise it is reconnected - not reported as a stall, since the
            // route it is moving to did nothing wrong.
            if (playing && startedAt.current < since) failedRef.current(true, false);
        }
    });
    const activeRoute = routes.status?.routes.find((route) => route.id === routes.status?.active);
    const routeLine = activeRoute
        ? [
              routeLabel(t, activeRoute),
              activeRoute.quality.height
                  ? t("cameraRoutes.resolution", { height: activeRoute.quality.height })
                  : null
          ]
              .filter(Boolean)
              .join(" - ")
        : null;

    /** Anything the element does that proves the stream is alive, so the clock
     *  below runs against silence rather than against the picture. */
    const [alive, setAlive] = useState(0);
    const stirred = () => setAlive((value) => value + 1);

    useEffect(() => {
        if (!trying || playing || reconnect.waiting) return;
        const watchdog = setTimeout(() => failed(), VIDEO_SILENCE_MS);
        return () => clearTimeout(watchdog);
        // eslint-disable-next-line react-hooks/exhaustive-deps -- restarting the
        // clock is the point whenever what is being tried changes, and whenever
        // the stream shows a sign of life.
    }, [transport, trying, playing, alive, reconnect.waiting, reconnect.round]);

    // Closing has to end the request rather than hide it: a stream left running
    // holds a slot on the relay for a camera nobody is watching. Read at teardown
    // rather than at mount, since swapping format replaces the element.
    useEffect(() => {
        return () => {
            const element = video.current;
            if (!element) return;
            element.pause();
            element.removeAttribute("src");
            element.load();
        };
    }, []);

    /**
     * How far into the picture the reader has pushed.
     *
     * Nothing is asked of the camera for this: the frame that arrived is the
     * frame that arrived, and this decides which part of it fills the screen.
     * Reset whenever the camera changes, so opening a second camera does not
     * open it halfway into a corner of the first one's framing.
     */
    // No double-tap zoom: two quick taps on an arrow are two steps. Zoom is
    // its buttons, the wheel and a two-finger pinch.
    const look = useZoomPan({ doubleToZoom: false });
    const phone = usePhone();
    const { reset, measure, frameRef } = look;
    useEffect(() => reset({ animate: false }), [camera.id, reset]);

    /**
     * How much of the frame the picture covers before any zoom.
     *
     * The picture is drawn to fit inside rather than to fill, so a camera whose
     * shape is not the dialog's leaves a bar down two of its sides - and every
     * limit below is measured against the picture rather than against the frame,
     * or it can be dragged until one of those bars is in the middle.
     */
    useEffect(() => measure(shape, surfaceShape), [shape, surfaceShape, measure]);

    /**
     * Whether the sound is on.
     *
     * Off to begin with, and not only out of politeness: a browser refuses to
     * start a video with sound that nobody asked for, so a stream that opened
     * unmuted would not start at all. Turning it on is a press, which is the
     * gesture the refusal is waiting for.
     */
    const [muted, setMuted] = useState(true);
    /** A Tapo camera's own controls: whether the panel is open, and what the
     *  camera answered for once it was. */
    const [tapoOpen, setTapoOpen] = useState(false);
    const [tapo, setTapo] = useState<TapoControls | null>(null);
    const readsTapo = !camera.ptz && camera.privacyNative && canControl;
    useEffect(() => {
        setTapo(null);
        if (!readsTapo) return;
        let gone = false;
        void actions
            .tapoControlsAction(camera.id)
            .then((result) => {
                if (!gone && result.controls) setTapo(result.controls);
            })
            .catch(() => undefined);
        return () => {
            gone = true;
        };
    }, [camera.id, readsTapo]);

    /** Whether the reader has stopped it. Held rather than closed: the picture
     *  stays on screen, and starting again reconnects rather than resuming - what
     *  was buffered is a minute old by then, and a live view showing a minute ago
     *  is worse than one that skipped it. */
    const [paused, setPaused] = useState(false);

    /**
     * The frame on screen when it was stopped, kept over the picture until the
     * stream is playing again.
     *
     * A stream fed by hand has nothing to show once it is let go of - the
     * element is emptied so the relay can drop the connection - so without this
     * stopping it turned the picture black, and so did the moment of starting
     * it again.
     */
    const [held, setHeld] = useState<string | null>(null);
    const still = useRef<HTMLImageElement | null>(null);
    const togglePause = () => {
        if (!paused) {
            const element = video.current;
            setHeld(
                (element ? captureFrame(element) : null) ??
                    lastFrame(camera.id) ??
                    still.current?.getAttribute("src") ??
                    null
            );
        }
        setPaused((current) => !current);
    };

    // The stream fed by hand: the first keyframe is the first frame on screen.
    // Keyed like the element, which is re-created for each attempt.
    useEffect(() => {
        if (!trying || paused || reconnect.waiting || transport !== "mse" || !videoElement) return;
        return playLive(videoElement, streamSrc(camera.id, "main", "mse"), (_, started) =>
            failedRef.current(started)
        );
    }, [videoElement, camera.id, transport, trying, paused, reconnect.waiting]);

    useEffect(() => {
        const element = video.current;
        if (!element) return;
        element.muted = muted;
        if (paused) element.pause();
    }, [muted, paused]);

    /**
     * The frame, for full screen, and for the zoom - whose wheel listener is put
     * on by a callback ref, because an effect that ran once with no element never
     * ran again and the wheel did nothing for the rest of the dialog's life.
     */
    const holdFrame = useCallback(
        (element: HTMLDivElement | null) => {
            frame.current = element;
            frameRef(element);
        },
        [frameRef]
    );

    /** The pointer moved: show the chrome, and start the clock on hiding it. */
    const wakeChrome = useCallback(() => {
        setChromeUp(true);
        if (settling.current) clearTimeout(settling.current);
        settling.current = setTimeout(() => setChromeUp(false), CHROME_LINGER_MS);
    }, []);

    // Entering fullscreen counts as moving: the press that got here is the
    // gesture, and the buttons have to be findable immediately afterwards.
    useEffect(() => {
        if (full) wakeChrome();
        else setChromeUp(false);
        return () => {
            if (settling.current) clearTimeout(settling.current);
        };
    }, [full, wakeChrome]);

    const toggleFullscreen = () => {
        if (document.fullscreenElement) void document.exitFullscreen();
        else void frame.current?.requestFullscreen().catch(() => setFull(false));
    };

    // The box is the picture's own shape, measured, so neither the still nor
    // the stream is ever drawn with bands down its sides; 16:9 until measured.
    const framed = viewerFrame(shape);
    const surface = full ? "h-dvh object-contain" : "object-contain";
    const surfaceStyle = full ? undefined : { aspectRatio: framed.aspectRatio };

    /** The stream's own shape, read off its decoded frames as they arrive and
     *  whenever it changes in-band - never off `videoWidth`/`videoHeight` alone,
     *  which a camera declaring the wrong pixel shape turns into a stretched box
     *  (see `streamShape`). Logged once beside the still's so a live check can
     *  tell what the camera really sends. */
    const measureVideo = (element: HTMLVideoElement) => {
        const { videoWidth, videoHeight } = element;
        if (videoWidth <= 0 || videoHeight <= 0) return;
        const coded = codedShape(element);
        // Before its first frame the element has only its own report to give;
        // the frame follows at once (`onLoadedData`) and is the better one.
        if (coded === null && element.readyState < 2) return;
        const picture = still.current;
        const stillShape =
            picture && picture.naturalWidth > 0 && picture.naturalHeight > 0
                ? picture.naturalWidth / picture.naturalHeight
                : null;
        setShape(streamShape(stillShape, coded, { width: videoWidth, height: videoHeight }));
        if (sizeLogged.current || coded === null) return;
        sizeLogged.current = true;
        console.debug(
            `[camera-viewer] video ${videoWidth}x${videoHeight} (decoded shape ${coded.toFixed(3)}), still ${picture?.naturalWidth ?? 0}x${picture?.naturalHeight ?? 0}`
        );
    };

    // Only a camera that moves, for somebody allowed to move it. A Tapo has no
    // lens zoom, so it gets no zoom buttons.
    const lensZoom = camera.ptz && !camera.privacyNative;
    const pad =
        canControl && (camera.ptz || tapo?.ptz === true)
            ? (place: "overlay" | "below") => (
                  <PtzPad
                      key={camera.id}
                      cameraId={camera.id}
                      place={place}
                      zoom={lensZoom}
                      privacyPreset={lensZoom ? camera.privacyPreset : null}
                      onPrivacyPreset={onPrivacyPreset}
                  />
              )
            : null;
    // On a phone the video is too short to cover: the pad goes under it, within
    // thumb reach, and back on top of it in full screen.
    const padBelow = phone && !full;

    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent
                className="max-w-5xl p-0"
                style={full ? undefined : { maxWidth: framed.maxWidth }}
                showClose={!full}
            >
                <DialogTitle className="sr-only">{camera.name}</DialogTitle>
                <div
                    ref={holdFrame}
                    className={cn(
                        "group/frame relative overflow-hidden bg-black",
                        look.zoomed ? "cursor-grab active:cursor-grabbing" : "cursor-default"
                    )}
                    {...look.frameProps}
                    onPointerMoveCapture={full ? wakeChrome : undefined}
                >
                    {/* Moved by the zoom itself, never through a render: a live
                    camera re-renders on every frame it is sent. */}
                    <div ref={look.targetRef} className="relative">
                        {/* eslint-disable-next-line @next/next/no-img-element -- a live
                        frame is never the same twice, so there is nothing for the
                        image optimizer to cache and it would only add a hop. */}
                        <img
                            ref={still}
                            src={
                                held ??
                                (seed && stamp === 0
                                    ? seed
                                    : stillSrc(
                                          camera.id,
                                          stamp,
                                          trying ? MOVING_WIDTH : FRAME_WIDTH,
                                          // Only while the pictures are the view.
                                          // Once the stream is playing nothing
                                          // asks for one at all.
                                          trying
                                      ))
                            }
                            alt={camera.name}
                            className={cn(
                                "w-full bg-black",
                                surface,
                                playing && !held && "invisible"
                            )}
                            style={surfaceStyle}
                            onLoad={(loaded) => {
                                setDrawn(true);
                                const shownSrc = loaded.currentTarget.getAttribute("src");
                                if (shownSrc) rememberFrame(camera.id, shownSrc);
                                const { naturalWidth, naturalHeight } = loaded.currentTarget;
                                if (naturalWidth > 0 && naturalHeight > 0) {
                                    setShape(naturalWidth / naturalHeight);
                                }
                                if (!playing) after(trying ? FRAME_GAP_MS : COLD_GAP_MS);
                            }}
                            onError={() => {
                                // A seed the cache no longer had is not a camera
                                // that is down: ask for a fresh frame straight away.
                                if (seed && stamp === 0) {
                                    after(0);
                                    return;
                                }
                                setDrawn(false);
                                if (!playing && !wakeOver) after(FRAME_RETRY_MS);
                            }}
                        />
                        {trying ? (
                            <video
                                ref={attachVideo}
                                // Keyed on the format so swapping really re-creates the
                                // element: a <video> handed a new src after an error
                                // keeps the error and never tries again.
                                // Keyed on the pause as well, so starting again
                                // re-creates the element and reconnects to live
                                // rather than resuming a buffer from a minute ago.
                                key={`${transport}-${paused ? "held" : "live"}-${reconnect.round}`}
                                // Fed by hand for "mse" (see the effect above),
                                // so no address of its own.
                                src={
                                    transport === "mse"
                                        ? undefined
                                        : streamSrc(camera.id, "main", transport)
                                }
                                // Its own measured shape, centered, and filled
                                // exactly: the browser's idea of the stream's
                                // shape is the one that can be wrong.
                                className={cn(
                                    "absolute inset-0 m-auto bg-black object-fill",
                                    (!playing || held) && "invisible"
                                )}
                                style={streamBox(shape)}
                                autoPlay={!paused}
                                muted={muted}
                                playsInline
                                controls={false}
                                // Each of these is the stream saying it is still
                                // coming, which is what the clock above is against.
                                onLoadStart={stirred}
                                onLoadedMetadata={(loaded) => {
                                    stirred();
                                    measureVideo(loaded.currentTarget);
                                }}
                                // The first decoded frame, which is what the
                                // shape is measured from.
                                onLoadedData={(loaded) => measureVideo(loaded.currentTarget)}
                                // A stream can change size in-band; the box follows.
                                onResize={(resized) => measureVideo(resized.currentTarget)}
                                onProgress={stirred}
                                onCanPlay={stirred}
                                onPlaying={() => {
                                    setPlaying(true);
                                    setHeld(null);
                                    startedAt.current = Date.now();
                                    reconnect.played();
                                }}
                                onError={() => failed(playing)}
                            />
                        ) : null}

                        {boxes.map((found) => (
                            <DetectionBox
                                key={found.id}
                                box={found.box}
                                label={boxLabel(found.label, found.score, t)}
                                picture={shape}
                                tile={surfaceShape}
                            />
                        ))}
                    </div>

                    {camera.liveRefused ? (
                        <span
                            role="status"
                            className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black text-white/70"
                        >
                            <Lock className="size-6 shrink-0" />
                            <span className="text-[0.75rem]">{t("camera.liveRefused")}</span>
                        </span>
                    ) : waking === "waking" ? (
                        <span
                            role="status"
                            className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 text-white/70"
                        >
                            <Loader2 className="size-6 shrink-0 animate-spin" />
                            <span className="text-[0.75rem]">{t("viewer.waking")}</span>
                        </span>
                    ) : waking === "asleep" ? (
                        <span className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-6 text-center text-white/70">
                            <Camera className="size-6 shrink-0" />
                            <span className="text-[0.75rem]">{t("viewer.asleep")}</span>
                            <button
                                type="button"
                                className="rounded-md bg-white/10 px-2.5 py-1 text-[0.75rem] text-white hover:bg-white/20"
                                onClick={() => {
                                    setDrawn(null);
                                    setTransport(preferredTransport());
                                    setTrying(true);
                                    setWakeRound((value) => value + 1);
                                    after(0);
                                }}
                            >
                                {t("viewer.tryAgain")}
                            </button>
                        </span>
                    ) : drawn === false && !playing ? (
                        <span className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 text-white/70">
                            <Camera className="size-6 shrink-0" />
                            <span className="text-[0.75rem]">{t("viewer.notAnswering")}</span>
                        </span>
                    ) : null}

                    {/* Said out loud, because otherwise it is not sayable. The
                        stream failing looks exactly like a camera that is slow:
                        pictures keep arriving, nothing goes red, and the reader
                        is left deciding between "this is what live means here"
                        and "something is broken". It took three reports to
                        establish which. */}
                    {/* Above the controls, which share the bottom-left corner:
                        it stays readable when they fade in, and wraps rather
                        than running under them on a narrow tile. */}
                    {!trying && drawn ? (
                        <span className="pointer-events-none absolute bottom-14 left-3 flex max-w-[calc(100%-1.5rem)] items-center gap-2 rounded-2xl bg-black/70 px-2.5 py-1 text-[0.6875rem] text-white/80">
                            <Camera className="size-3.5 shrink-0" />
                            {t.rich("viewer.picturesOnly", {
                                retry: (chunks) => (
                                    <button
                                        key="retry"
                                        type="button"
                                        className="pointer-events-auto underline underline-offset-2"
                                        onClick={() => {
                                            setTransport(preferredTransport());
                                            setTrying(true);
                                        }}
                                    >
                                        {chunks}
                                    </button>
                                )
                            })}
                        </span>
                    ) : null}

                    {/* Over the picture, and faded until somebody is actually
                        looking for them - a live view with a bar of chrome across
                        it is a smaller live view. */}
                    <div
                        className={cn(
                            "pointer-events-none absolute inset-x-0 top-0 flex items-start justify-between gap-2 bg-gradient-to-b from-black/60 to-transparent p-3 pr-12 transition-opacity",
                            full
                                ? chromeUp
                                    ? "opacity-100"
                                    : "opacity-0"
                                : "opacity-0 group-hover/frame:opacity-100"
                        )}
                    >
                        <div className="min-w-0">
                            <p
                                className="truncate text-[0.8125rem] font-medium text-white"
                                title={camera.name}
                            >
                                {camera.name}
                            </p>
                            {camera.zone ? (
                                <p
                                    className="truncate text-[0.6875rem] text-white/70"
                                    title={camera.zone}
                                >
                                    {camera.zone}
                                </p>
                            ) : null}
                            {routeLine ? (
                                <p
                                    className="truncate text-[0.6875rem] text-white/70"
                                    title={routeLine}
                                >
                                    {routeLine}
                                </p>
                            ) : null}
                        </div>
                    </div>

                    {/* Quiet, and only for a moment: the picture carried on,
                        and this is the one sentence that says why it blinked. */}
                    <span
                        aria-live="polite"
                        className={cn(
                            "pointer-events-none absolute left-1/2 top-3 max-w-[calc(100%-7rem)] -translate-x-1/2 truncate rounded-full bg-black/70 px-2.5 py-1 text-[0.6875rem] text-white/80 transition-opacity",
                            routes.switchedTo ? "opacity-100" : "opacity-0"
                        )}
                    >
                        {routes.switchedTo
                            ? t("cameraRoutes.switched", {
                                  route: routeLabel(t, routes.switchedTo)
                              })
                            : null}
                    </span>

                    {/* The controls a live picture has, in the corner a live
                        picture has them in. Icon-only and faded until somebody
                        is looking for them, like the fullscreen button beside
                        them: a bar of chrome across a live view is a smaller
                        live view. */}
                    <div
                        className={cn(
                            "absolute bottom-3 left-3 flex items-center gap-1 transition-opacity",
                            full
                                ? chromeUp
                                    ? "opacity-100"
                                    : "opacity-0"
                                : "opacity-0 group-hover/frame:opacity-100"
                        )}
                    >
                        <Control
                            label={full ? t("viewer.leaveFullscreen") : t("viewer.fullscreen")}
                            onClick={toggleFullscreen}
                        >
                            {full ? (
                                <Minimize2 className="size-4 shrink-0" />
                            ) : (
                                <Maximize2 className="size-4 shrink-0" />
                            )}
                        </Control>
                        {/* Only while there is a stream to hold or to listen to.
                            On the pictures these would be two buttons that do
                            nothing, which is worse than two that are absent. */}
                        {playing ? (
                            <>
                                <Control
                                    label={paused ? t("viewer.play") : t("viewer.pause")}
                                    onClick={togglePause}
                                >
                                    {paused ? (
                                        <Play className="size-4 shrink-0" />
                                    ) : (
                                        <Pause className="size-4 shrink-0" />
                                    )}
                                </Control>
                                <Control
                                    label={muted ? t("viewer.unmute") : t("viewer.mute")}
                                    onClick={() => setMuted((current) => !current)}
                                >
                                    {muted ? (
                                        <VolumeX className="size-4 shrink-0" />
                                    ) : (
                                        <Volume2 className="size-4 shrink-0" />
                                    )}
                                </Control>
                            </>
                        ) : null}
                        {camera.privacyNative && canControl ? (
                            <Control
                                label={t("tapo.open")}
                                onClick={() => setTapoOpen((current) => !current)}
                            >
                                <SlidersHorizontal className="size-4 shrink-0" />
                            </Control>
                        ) : null}
                        {camera.talk !== "no" && canControl ? (
                            <TalkControl cameraId={camera.id} support={camera.talk} />
                        ) : null}
                        <CastButton
                            source={{
                                kind: "app",
                                path: streamSrc(camera.id, "main", "mp4"),
                                live: true
                            }}
                            title={camera.name}
                        />
                        <Control
                            label={t("viewer.zoomOut")}
                            disabled={!look.zoomed}
                            onClick={look.zoomOut}
                        >
                            <ZoomOut className="size-4 shrink-0" />
                        </Control>
                        <Control label={t("viewer.zoomIn")} onClick={look.zoomIn}>
                            <ZoomIn className="size-4 shrink-0" />
                        </Control>
                        {/* Said rather than left to be worked out: a picture that
                            is zoomed looks like a camera that has been pointed
                            somewhere, and the way back is not obvious. */}
                        {look.zoomed ? (
                            <button
                                type="button"
                                onClick={() => reset()}
                                className="rounded-full bg-black/60 px-2 py-1 text-[0.6875rem] text-white/80 transition-colors hover:bg-black/80 hover:text-white"
                            >
                                {t("viewer.zoomReset", { scale: look.zoom.scale.toFixed(1) })}
                            </button>
                        ) : null}
                    </div>

                    {pad && !padBelow && !tapoOpen ? pad("overlay") : null}

                    {tapoOpen && camera.privacyNative && canControl ? (
                        <div
                            className="absolute right-2 top-2 max-h-[calc(100%-1rem)] w-[min(18rem,calc(100%-1rem))] overflow-y-auto rounded-lg bg-black/75 p-3 backdrop-blur-sm"
                            onClick={(event) => event.stopPropagation()}
                        >
                            <TapoControlsPanel
                                cameraId={camera.id}
                                cameraName={camera.name}
                                onControls={setTapo}
                            />
                        </div>
                    ) : null}
                </div>
                {pad && padBelow ? pad("below") : null}
            </DialogContent>
        </Dialog>
    );
}
