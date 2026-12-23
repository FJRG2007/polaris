"use client";

/**
 * "Play on ..." for whatever Polaris is playing: a button that lists the TVs and
 * speakers the server found on the network, starts the picture on one, and then
 * becomes its remote (play, pause, seek, volume, stop).
 *
 * The browser never talks to a device. It asks the server for the list
 * (`/api/cast/devices`), starts a session (`/api/cast/sessions`) and sends
 * controls to it; the server reaches the device and hands it a short-lived
 * address on the local network (`lib/cast/cast-service`).
 */

import type { CastSource } from "@/lib/cast/grant";
import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { allowedCommands, type CastCommand, type CastState } from "@/lib/cast/cast-session";
import { Button, Popover, PopoverContent, PopoverTrigger, Skeleton, Slider, cn } from "@polaris/ui";
import { Cast, Loader2, Pause, Play, RefreshCw, Square, Volume2, VolumeX } from "lucide-react";

interface Device {
    id: string;
    name: string;
    model: string;
    transport: "cast" | "dlna" | null;
    network: string | null;
    asleep?: boolean;
}

interface Session {
    id: string;
    deviceId: string;
    deviceName: string;
    title: string;
    live: boolean;
    state: CastState;
    allowed: CastCommand[];
}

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

export function CastButton({ source, title, className }: { source: CastSource; title: string; className?: string }) {
    const t = useTranslations("cast");
    const [open, setOpen] = useState(false);
    const [devices, setDevices] = useState<Device[] | null>(null);
    const [scanning, setScanning] = useState(false);
    const [session, setSession] = useState<Session | null>(null);
    const [starting, setStarting] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [choosing, setChoosing] = useState(false);

    const scan = useCallback(async (fresh: boolean) => {
        setScanning(true);
        setError(null);
        const result = await send<{ devices: Device[] }>(`/api/cast/devices${fresh ? "?fresh=1" : ""}`);
        setScanning(false);
        if (result.ok) setDevices(result.data.devices);
        else setError(result.error || t("devices.failed"));
    }, [t]);

    // On open: the running cast first (so reopening is the remote, not the list),
    // and the device list in the background.
    useEffect(() => {
        if (!open) return;
        let live = true;
        void send<{ sessions: Session[] }>("/api/cast/sessions").then((result) => {
            if (!live || !result.ok) return;
            const running = result.data.sessions.find((one) => one.state.phase !== "ended" && one.state.phase !== "failed");
            setSession(running ?? null);
        });
        void scan(false);
        return () => {
            live = false;
        };
    }, [open, scan]);

    // While there is a cast, ask how it is doing.
    useEffect(() => {
        if (!open || !session) return;
        const timer = setInterval(() => {
            void send<{ sessions: Session[] }>("/api/cast/sessions").then((result) => {
                if (!result.ok) return;
                const same = result.data.sessions.find((one) => one.id === session.id);
                setSession(same ?? null);
            });
        }, 2000);
        return () => clearInterval(timer);
    }, [open, session]);

    const start = async (device: Device): Promise<void> => {
        setStarting(device.id);
        setError(null);
        const result = await send<{ session: Session }>("/api/cast/sessions", { deviceId: device.id, source, title });
        setStarting(null);
        if (result.ok) {
            setSession(result.data.session);
            setChoosing(false);
        } else if (result.code === "cannotReceive" || result.code === "cannotTurnOn") setError(t(`errors.${result.code}`));
        else setError(result.error || t("devices.failed"));
    };

    const control = async (body: Record<string, unknown>): Promise<void> => {
        if (!session) return;
        const result = await send<{ session: Session }>(`/api/cast/sessions/${session.id}`, body);
        if (result.ok) {
            // A stopped cast goes back to the list.
            if (body.command === "stop") setSession(null);
            else setSession(result.data.session);
        } else setError(result.error);
    };

    const casting = session !== null && !choosing;
    return (
        <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
                <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={t("button.label")}
                    title={t("button.title")}
                    className={cn("size-8 rounded-full bg-background/80 text-foreground hover:bg-background", className)}
                >
                    <Cast className="size-4" />
                </Button>
            </PopoverTrigger>
            <PopoverContent align="start" className="flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-3 p-3">
                {casting && session ? (
                    <Remote session={session} onControl={control} onAnother={() => setChoosing(true)} />
                ) : (
                    <DeviceList
                        devices={devices}
                        scanning={scanning}
                        starting={starting}
                        onPick={start}
                        onScan={() => void scan(true)}
                    />
                )}
                {error && (
                    <p role="alert" className="text-xs text-danger-ink">
                        {error}
                    </p>
                )}
            </PopoverContent>
        </Popover>
    );
}

function DeviceList({
    devices,
    scanning,
    starting,
    onPick,
    onScan
}: {
    devices: Device[] | null;
    scanning: boolean;
    starting: string | null;
    onPick: (device: Device) => void;
    onScan: () => void;
}) {
    const t = useTranslations("cast");
    const subtitle = (device: Device, busy: boolean): string => {
        if (busy) return t(device.asleep ? "devices.turningOn" : "devices.starting", { device: device.name });
        if (device.asleep) return t("devices.asleep");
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
                <p className="text-sm text-muted-foreground">{scanning ? t("devices.scanning") : t("devices.empty")}</p>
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
                                {starting === device.id ? <Loader2 className="size-4 shrink-0 animate-spin" /> : <Cast className="size-4 shrink-0 text-muted-foreground" />}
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

function Remote({ session, onControl, onAnother }: { session: Session; onControl: (body: Record<string, unknown>) => Promise<void>; onAnother: () => void }) {
    const t = useTranslations("cast");
    const { state } = session;
    const allowed = new Set(session.allowed.length > 0 ? session.allowed : allowedCommands(state));
    const [seeking, setSeeking] = useState<number | null>(null);
    const [level, setLevel] = useState<number | null>(null);
    const playing = state.phase === "playing" || state.phase === "buffering" || state.phase === "loading";
    const phaseText = t(`remote.${state.phase}`);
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
                <Button type="button" size="icon" variant="ghost" aria-label={t("remote.stop")} title={t("remote.stop")} onClick={() => void onControl({ command: "stop" })}>
                    <Square className="size-4" />
                </Button>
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
            </div>
            {session.live || duration === null ? (
                session.live && <p className="text-xs text-muted-foreground">{t("remote.live")}</p>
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
            <Button type="button" variant="ghost" size="sm" onClick={onAnother} className="justify-start gap-1.5 self-start">
                <Cast className="size-3.5" />
                {t("remote.another")}
            </Button>
        </>
    );
}
