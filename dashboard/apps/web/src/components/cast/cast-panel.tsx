"use client";

/**
 * The inside of "Play on ...": the list of TVs and speakers, and the remote of
 * whatever is playing. A Polaris TV of the person's own is one more kind of
 * target beside Cast and DLNA; what it can do (pages, a shared screen, why it
 * stopped) comes with its session.
 *
 * The browser never talks to a device. It asks the server for the list
 * (`/api/cast/devices`), starts a session (`/api/cast/sessions`) and sends
 * controls to it; the server reaches the device and hands it what to play
 * (`lib/cast/cast-service`, `lib/tv/show/service`).
 *
 * The Games app draws it too, to put a game on a TV (`castPanel` in the host's
 * pieces).
 */

import type { RoomLayout } from "@/lib/tv/show/room";
import type { ShowableSource } from "@/lib/tv/show/media";
import type { ShowKind, ShowMedia, ShowReason, ShowCommandName } from "@/lib/tv/show/shows";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { allowedCommands, type CastState } from "@/lib/cast/cast-session";
import { Button, Skeleton, Slider, cn } from "@polaris/ui";
import {
    Cast,
    ChevronLeft,
    ChevronRight,
    Loader2,
    Pause,
    Play,
    Presentation,
    RefreshCw,
    Square,
    Tv,
    Volume2,
    VolumeX
} from "lucide-react";

interface Device {
    id: string;
    name: string;
    model: string;
    transport: "cast" | "dlna" | "polaris" | null;
    network: string | null;
    asleep?: boolean;
}

export interface CastSession {
    id: string;
    deviceId: string;
    deviceName: string;
    title: string;
    live: boolean;
    state: CastState;
    allowed: ShowCommandName[];
    /** Set on a Polaris TV's session. */
    kind?: ShowKind;
    reason?: ShowReason | null;
    page?: number | null;
    pages?: number | null;
    /** Set while a call is on the TV. */
    meetingId?: string | null;
    layout?: RoomLayout | null;
    media?: ShowMedia | null;
    /** Set while a game is on the TV. */
    gameId?: string | null;
    step?: number | null;
    pending?: number;
    elapsedMs?: number;
}

/** What a pick can send: a file, a presentation, or a game of the Games app. */
export type PanelSource =
    | ShowableSource
    | {
          readonly kind: "game";
          readonly gameId: string;
          readonly match?: { readonly code: string; readonly token: string };
      };

/** A position as it reads on a player: m:ss, or h:mm:ss past the hour. */
function clock(seconds: number): string {
    const whole = Math.max(0, Math.floor(seconds));
    const h = Math.floor(whole / 3600);
    const m = Math.floor((whole % 3600) / 60);
    const s = String(whole % 60).padStart(2, "0");
    return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

async function send<T>(url: string, body?: unknown): Promise<{ ok: true; data: T } | { ok: false; error: string; code?: string }> {
    try {
        const response = await fetch(url, body === undefined ? undefined : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
        const data = (await response.json().catch(() => ({}))) as T & { error?: string; code?: string };
        return response.ok ? { ok: true, data } : { ok: false, error: data.error ?? "", code: data.code };
    } catch {
        return { ok: false, error: "" };
    }
}

/** Takes a show off the TV in a way that outlives the page it was asked from. */
function stopCast(id: string): void {
    void fetch(`/api/cast/sessions/${id}`, {
        method: "POST",
        keepalive: true,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ command: "stop" })
    }).catch(() => undefined);
}

/**
 * `source` is what a pick plays; without one the panel is only a remote.
 * `resume` opens on the remote of whatever is already playing.
 */
export function CastPanel({
    source,
    media,
    title,
    initial = null,
    resume = true,
    onPresent,
    prepare,
    onSession,
    endOnLeave = false
}: {
    /** What is on the TV ends when this panel goes, or its page does. */
    endOnLeave?: boolean;
    source: PanelSource | null;
    /** Run once a TV is picked, for what has to exist before it can be sent;
     *  null (the caller has said why) sends nothing. */
    prepare?: () => Promise<PanelSource | null>;
    /** Told what is on the TV, and again as it changes. */
    onSession?: (session: CastSession | null) => void;
    /** Opens the presenter view, where the caller has room for one. */
    onPresent?: (session: CastSession) => void;
    /** A PDF or a presentation: only a Polaris TV can show one, so nothing else is listed. */
    media?: ShowMedia;
    title: string;
    initial?: CastSession | null;
    resume?: boolean;
}) {
    const t = useTranslations("cast");
    const [devices, setDevices] = useState<Device[] | null>(null);
    const [scanning, setScanning] = useState(false);
    const [session, setSession] = useState<CastSession | null>(initial);
    const [starting, setStarting] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [choosing, setChoosing] = useState(false);
    const gameId = source?.kind === "game" ? source.gameId : null;
    const ownOnly = media === "pdf" || media === "slides" || gameId !== null;

    useEffect(() => {
        onSession?.(session);
    }, [session, onSession]);

    const shown = useRef<string | null>(null);
    const leaving = useRef(endOnLeave);
    const gone = useRef(false);
    useEffect(() => {
        shown.current = session?.id ?? null;
        leaving.current = endOnLeave;
    }, [session?.id, endOnLeave]);
    useEffect(() => {
        gone.current = false;
        const leave = () => {
            if (leaving.current && shown.current) stopCast(shown.current);
        };
        window.addEventListener("pagehide", leave);
        return () => {
            gone.current = true;
            window.removeEventListener("pagehide", leave);
            leave();
        };
    }, []);

    const scan = useCallback(async (fresh: boolean) => {
        setScanning(true);
        setError(null);
        const result = await send<{ devices: Device[] }>(
            `/api/cast/devices?${ownOnly ? "only=polaris&" : ""}${fresh ? "fresh=1" : ""}`
        );
        setScanning(false);
        if (result.ok) setDevices(result.data.devices);
        else setError(result.error || t("devices.failed"));
    }, [t, ownOnly]);

    // By whether there is something to play: a caller may hand a new object each render.
    const playable = source !== null;
    // On open: the running cast first (so reopening is the remote, not the list),
    // and the device list in the background.
    useEffect(() => {
        if (!playable) return;
        let live = true;
        if (resume) {
            void send<{ sessions: CastSession[] }>("/api/cast/sessions").then((result) => {
                if (!live || !result.ok) return;
                const running = result.data.sessions.find(
                    (one) =>
                        one.state.phase !== "ended" &&
                        one.state.phase !== "failed" &&
                        // A game's panel is a remote of that game only.
                        (gameId === null || one.gameId === gameId)
                );
                setSession(running ?? null);
            });
        }
        void scan(false);
        return () => {
            live = false;
        };
    }, [playable, resume, scan, gameId]);

    // While there is a cast, ask how it is doing.
    const sessionId = session?.id;
    useEffect(() => {
        if (!sessionId) return;
        const timer = setInterval(() => {
            void send<{ sessions: CastSession[] }>("/api/cast/sessions").then((result) => {
                if (!result.ok) return;
                setSession(result.data.sessions.find((one) => one.id === sessionId) ?? null);
            });
        }, 2000);
        return () => clearInterval(timer);
    }, [sessionId]);

    const start = async (device: Device): Promise<void> => {
        if (!source) return;
        setStarting(device.id);
        setError(null);
        const sent = prepare ? await prepare() : source;
        if (!sent) return setStarting(null);
        const result = await send<{ session: CastSession }>("/api/cast/sessions", {
            deviceId: device.id,
            source: sent,
            // As long as the server takes.
            title: title.slice(0, 200)
        });
        // Left while the TV was being reached: what arrives now is not wanted.
        if (result.ok && gone.current && leaving.current) return stopCast(result.data.session.id);
        setStarting(null);
        if (result.ok) {
            setSession(result.data.session);
            setChoosing(false);
            // Sending a presentation is starting to present it.
            if (result.data.session.media === "slides") onPresent?.(result.data.session);
        } else if (result.code === "cannotReceive" || result.code === "cannotTurnOn") setError(t(`errors.${result.code}`));
        else setError(result.error || t("devices.failed"));
    };

    const control = async (body: Record<string, unknown>): Promise<void> => {
        if (!session) return;
        const result = await send<{ session: CastSession }>(`/api/cast/sessions/${session.id}`, body);
        if (result.ok) {
            // A stopped cast goes back to the list.
            if (body.command === "stop") setSession(null);
            else setSession(result.data.session);
        } else setError(result.error);
    };

    const casting = session !== null && (!choosing || !source);
    return (
        <>
            {casting && session ? (
                <Remote
                    session={session}
                    onControl={control}
                    onAnother={source ? () => setChoosing(true) : undefined}
                    onPresent={
                        onPresent && session.media === "slides"
                            ? () => onPresent(session)
                            : undefined
                    }
                />
            ) : source ? (
                <DeviceList
                    devices={devices}
                    scanning={scanning}
                    ownOnly={ownOnly}
                    starting={starting}
                    onPick={start}
                    onScan={() => void scan(true)}
                />
            ) : (
                <p className="text-sm text-muted-foreground">{t("remote.ended")}</p>
            )}
            {error && (
                <p role="alert" className="text-xs text-danger-ink">
                    {error}
                </p>
            )}
        </>
    );
}

function DeviceList({
    devices,
    scanning,
    ownOnly,
    starting,
    onPick,
    onScan
}: {
    devices: Device[] | null;
    scanning: boolean;
    ownOnly: boolean;
    starting: string | null;
    onPick: (device: Device) => void;
    onScan: () => void;
}) {
    const t = useTranslations("cast");
    const subtitle = (device: Device, busy: boolean): string => {
        if (busy) return t(device.asleep ? "devices.turningOn" : "devices.starting", { device: device.name });
        if (device.asleep) return t("devices.asleep");
        if (device.transport === "polaris") return t("tv.devices.own");
        const via = device.transport === "cast" ? t("devices.castVia") : device.transport === "dlna" ? t("devices.dlnaVia") : null;
        // A no-break space keeps the row's height when there is nothing to say.
        return [via, device.network].filter(Boolean).join(" - ") || "\u00a0";
    };
    return (
        <>
            <div className="flex items-center justify-between gap-2">
                <p className="min-w-0 truncate text-sm font-medium">{t("devices.heading")}</p>
                <Button type="button" variant="ghost" size="sm" onClick={onScan} disabled={scanning} className="shrink-0 gap-1.5">
                    <RefreshCw className={cn("size-3.5", scanning && "animate-spin")} />
                    {t("devices.scanAgain")}
                </Button>
            </div>
            {devices === null ? (
                <div className="flex flex-col gap-1.5" aria-label={t("devices.scanning")}>
                    <Skeleton className="h-9 w-full" />
                    <Skeleton className="h-9 w-full" />
                </div>
            ) : devices.length === 0 ? (
                <p className="text-sm text-muted-foreground">{scanning
                        ? t("devices.scanning")
                        : t(ownOnly ? "tv.devices.noneOwn" : "devices.empty")}</p>
            ) : (
                <ul className="flex max-h-64 flex-col gap-0.5 overflow-y-auto overscroll-contain">
                    {devices.map((device) => (
                        <li key={device.id}>
                            <button
                                type="button"
                                disabled={starting !== null}
                                onClick={() => onPick(device)}
                                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-start text-sm transition-colors hover:bg-accent focus-visible:bg-accent disabled:opacity-60"
                            >
                                {starting === device.id ? (
                                    <Loader2 className="size-4 shrink-0 animate-spin" />
                                ) : device.transport === "polaris" ? (
                                    <Tv className="size-4 shrink-0 text-muted-foreground" />
                                ) : (
                                    <Cast className="size-4 shrink-0 text-muted-foreground" />
                                )}
                                <span className="min-w-0 flex-1">
                                    <span className="block break-words">{device.name}</span>
                                    <span className="block truncate text-xs text-muted-foreground">
                                        {subtitle(device, starting === device.id)}
                                    </span>
                                </span>
                            </button>
                        </li>
                    ))}
                </ul>
            )}
        </>
    );
}

function Remote({
    session,
    onControl,
    onAnother,
    onPresent
}: {
    session: CastSession;
    onControl: (body: Record<string, unknown>) => Promise<void>;
    onAnother?: () => void;
    onPresent?: () => void;
}) {
    const t = useTranslations("cast");
    const { state } = session;
    const allowed = new Set(session.allowed.length > 0 ? session.allowed : allowedCommands(state));
    const [seeking, setSeeking] = useState<number | null>(null);
    const [level, setLevel] = useState<number | null>(null);
    const playing = state.phase === "playing" || state.phase === "buffering" || state.phase === "loading";
    // A picture, a document or a shared screen is up rather than playing.
    const still =
        session.kind !== undefined &&
        !allowed.has("play") &&
        !allowed.has("pause") &&
        state.phase === "playing";
    const phaseText = session.reason
        ? t(`tv.reason.${session.reason}`, { device: session.deviceName })
        : still
          ? t("tv.remote.onScreen")
          : t(`remote.${state.phase}`);
    const paged = allowed.has("next");
    const playable = allowed.has("play") || allowed.has("pause") || session.kind === undefined;
    const duration = state.duration;
    const position = seeking ?? state.position ?? 0;
    return (
        <>
            <div className="min-w-0">
                <p className="truncate text-sm font-medium" title={session.title}>
                    {session.title}
                </p>
                <p className="truncate text-xs text-muted-foreground">
                    {t("remote.heading", { device: session.deviceName })} - {state.phase === "failed" && state.error ? state.error : phaseText}
                </p>
            </div>
            <div className="flex items-center gap-1">
                {paged ? (
                    <>
                        <Button
                            type="button"
                            size="icon"
                            variant="secondary"
                            aria-label={t("tv.remote.previous")}
                            title={t("tv.remote.previous")}
                            onClick={() => void onControl({ command: "previous" })}
                        >
                            <ChevronLeft className="size-4 rtl:rotate-180" />
                        </Button>
                        <Button
                            type="button"
                            size="icon"
                            variant="secondary"
                            aria-label={t("tv.remote.next")}
                            title={t("tv.remote.next")}
                            onClick={() => void onControl({ command: "next" })}
                        >
                            <ChevronRight className="size-4 rtl:rotate-180" />
                        </Button>
                        {session.page && session.pages ? (
                            <span className="px-1 text-xs tabular-nums text-muted-foreground">
                                {Math.min(session.page, session.pages)} / {session.pages}
                            </span>
                        ) : null}
                    </>
                ) : null}
                {playable ? (
                <Button
                    type="button"
                    size="icon"
                    variant="secondary"
                    aria-label={playing ? t("remote.pause") : t("remote.play")}
                    title={playing ? t("remote.pause") : t("remote.play")}
                    disabled={!allowed.has(playing ? "pause" : "play")}
                    onClick={() => void onControl({ command: playing ? "pause" : "play" })}
                >
                    {playing ? <Pause className="size-4" /> : <Play className="size-4" />}
                </Button>
                ) : null}
                {playable ? (
                    <Button type="button" size="icon" variant="ghost" aria-label={t("remote.stop")} title={t("remote.stop")} onClick={() => void onControl({ command: "stop" })}>
                        <Square className="size-4" />
                    </Button>
                ) : (
                    // A game, a screen or a page has nothing else to press: the way off the TV says so
                    <Button type="button" size="sm" variant="outline" className="gap-1.5" onClick={() => void onControl({ command: "stop" })}>
                        <Square className="size-3.5" />
                        {t("tv.presenter.stop")}
                    </Button>
                )}
                {playable ? (
                <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    aria-label={state.muted ? t("remote.unmute") : t("remote.mute")}
                    title={state.muted ? t("remote.unmute") : t("remote.mute")}
                    disabled={!allowed.has("mute")}
                    onClick={() => void onControl({ command: "mute", muted: !state.muted })}
                >
                    {state.muted ? <VolumeX className="size-4" /> : <Volume2 className="size-4" />}
                </Button>
                ) : null}
            </div>
            {session.live || duration === null ? (
                session.live && session.kind === undefined && <p className="text-xs text-muted-foreground">{t("remote.live")}</p>
            ) : (
                <Slider
                    aria-label={t("remote.seek")}
                    min={0}
                    max={Math.max(1, Math.floor(duration))}
                    value={Math.min(position, duration)}
                    format={clock}
                    disabled={!allowed.has("seek")}
                    onValueChange={setSeeking}
                    onPointerUp={() => {
                        if (seeking !== null) void onControl({ command: "seek", to: seeking }).then(() => setSeeking(null));
                    }}
                    onKeyUp={() => {
                        if (seeking !== null) void onControl({ command: "seek", to: seeking }).then(() => setSeeking(null));
                    }}
                />
            )}
            {state.volume !== null && (
                <Slider
                    aria-label={t("remote.volume")}
                    min={0}
                    max={100}
                    value={level ?? state.volume}
                    format={(value) => `${Math.round(value)}%`}
                    disabled={!allowed.has("volume")}
                    onValueChange={setLevel}
                    onPointerUp={() => {
                        if (level !== null) void onControl({ command: "volume", level }).then(() => setLevel(null));
                    }}
                    onKeyUp={() => {
                        if (level !== null) void onControl({ command: "volume", level }).then(() => setLevel(null));
                    }}
                />
            )}
            {onPresent && state.phase !== "ended" && state.phase !== "failed" ? (
                <Button type="button" size="sm" onClick={onPresent} className="gap-1.5 self-start">
                    <Presentation className="size-3.5" />
                    {t("tv.presenter.open")}
                </Button>
            ) : null}
            {onAnother ? (
            <Button type="button" variant="ghost" size="sm" onClick={onAnother} className="justify-start gap-1.5 self-start">
                <Cast className="size-3.5" />
                {t("remote.another")}
            </Button>
            ) : null}
        </>
    );
}
