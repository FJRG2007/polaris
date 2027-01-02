"use client";

/**
 * The screen of a Polar voice call, for both kinds of call: the orb or what is
 * being shared, the state, captions, what Polar is doing, and a control bar
 * that stays where it is. It fills the chat (`host`), shrinks to a pill that
 * stays on screen while the person moves around Polar, and without a host (a
 * Code session) sits above the composer.
 */

import { createPortal } from "react-dom";
import { Button, cn } from "@polaris/ui";
import type { CallVision } from "@/lib/polar/call-vision";
import { spokenLength } from "@/app/(app)/chat/voice-recorder";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { VoiceOrb, type OrbState } from "@/components/polar/voice-orb";
import {
    Captions,
    CaptionsOff,
    ImagePlus,
    Maximize2,
    Mic,
    MicOff,
    Minimize2,
    MonitorUp,
    MonitorX,
    PhoneOff,
    SwitchCamera,
    Video,
    VideoOff
} from "lucide-react";

export interface VoiceStageProps {
    /** Where the full screen goes; null keeps the call inline. */
    host: HTMLElement | null;
    minimized: boolean;
    onMinimize: (minimized: boolean) => void;
    /** The model the call is on. */
    model?: string | null;
    orb: OrbState;
    level: () => number;
    status: string | null;
    detail?: string | null;
    /** What went wrong, and the button or link that fixes it. */
    error?: { text: string; action?: ReactNode } | null;
    captions?: {
        on: boolean;
        onToggle: () => void;
        heard: string | null;
        said: string | null;
    } | null;
    muted: boolean;
    onMute: () => void;
    /** Push to talk: the microphone is open only while the button is held. */
    hold?: { onHold: (held: boolean) => void } | null;
    /** The camera and screen, with why the model cannot see when it cannot. */
    vision?: { state: CallVision; refusal: string | null; onSnapshot: () => void } | null;
    /** The call's own settings button. */
    settings?: ReactNode;
    /** More controls beside the microphone, and extra content above the bar. */
    controls?: ReactNode;
    children?: ReactNode;
    onEnd: () => void;
}

/** Seconds since the call's screen opened. */
function useElapsed(): number {
    const [seconds, setSeconds] = useState(0);
    useEffect(() => {
        const began = Date.now();
        const timer = setInterval(() => setSeconds(Math.floor((Date.now() - began) / 1000)), 1000);
        return () => clearInterval(timer);
    }, []);
    return seconds;
}

function Preview({
    stream,
    mirrored,
    label
}: {
    stream: MediaStream;
    mirrored: boolean;
    label: string;
}) {
    const video = useRef<HTMLVideoElement>(null);
    useEffect(() => {
        if (video.current) video.current.srcObject = stream;
    }, [stream]);
    return (
        <video
            ref={video}
            autoPlay
            muted
            playsInline
            aria-label={label}
            className={cn(
                "h-full w-full rounded-xl bg-muted object-contain",
                mirrored && "-scale-x-100"
            )}
        />
    );
}

function IconButton({
    label,
    pressed,
    disabled,
    children,
    onClick,
    innerRef
}: {
    label: string;
    pressed?: boolean;
    /** Why it cannot be used: said on it, and it does nothing. */
    disabled?: string | null;
    children: ReactNode;
    onClick: () => void;
    innerRef?: React.Ref<HTMLButtonElement>;
}) {
    return (
        <Button
            ref={innerRef}
            type="button"
            variant={pressed ? "primary" : "secondary"}
            size="icon"
            className={cn("size-10 shrink-0 rounded-full", disabled && "opacity-50")}
            aria-pressed={pressed}
            aria-disabled={disabled ? true : undefined}
            aria-label={disabled ?? label}
            title={disabled ?? label}
            onClick={disabled ? undefined : onClick}
        >
            {children}
        </Button>
    );
}

export function VoiceStage(props: VoiceStageProps) {
    const t = useTranslations("polar");
    const elapsed = useElapsed();
    const first = useRef<HTMLButtonElement>(null);
    const { host, minimized, vision, captions } = props;
    const full = !!host && !minimized;
    // Keyboard users land in the call, on the microphone.
    useEffect(() => first.current?.focus(), [minimized]);

    // What the full screen covers is out of reach too, not only out of sight.
    useEffect(() => {
        if (!full || !host) return;
        const covered = [...host.children].filter(
            (child) => !child.querySelector(":scope [data-voice-call]") && !child.matches("[data-voice-call], [inert]")
        );
        for (const child of covered) child.setAttribute("inert", "");
        return () => covered.forEach((child) => child.removeAttribute("inert"));
    }, [full, host]);

    const muteLabel = props.muted ? t("voice.unmute") : t("voice.mute");
    const end = (
        <Button
            type="button"
            variant="hangUp"
            size="icon"
            className="size-10 shrink-0 rounded-full"
            aria-label={t("voice.end")}
            title={t("voice.end")}
            onClick={props.onEnd}
        >
            <PhoneOff />
        </Button>
    );

    if (host && minimized) {
        return createPortal(
            <section
                aria-label={t("voice.callTitle")}
                data-voice-call=""
                className="fixed left-1/2 top-3 z-40 flex max-w-[calc(100vw-1.5rem)] -translate-x-1/2 items-center gap-2 rounded-full border border-border bg-card py-1.5 pe-1.5 ps-2 shadow-lg"
            >
                <VoiceOrb state={props.orb} level={props.level} className="size-9 [&>div]:size-6" />
                <span className="min-w-0">
                    <span
                        className="block truncate text-xs font-medium text-foreground"
                        title={props.status ?? undefined}
                    >
                        {props.error?.text ?? props.status}
                    </span>
                    <span className="block text-xs tabular-nums text-muted-foreground">
                        {spokenLength(elapsed)}
                    </span>
                </span>
                {vision?.state.source ? (
                    <IconButton
                        label={t("voice.stage.stopSharing")}
                        pressed
                        onClick={vision.state.stop}
                    >
                        {vision.state.source.kind === "camera" ? <Video /> : <MonitorUp />}
                    </IconButton>
                ) : null}
                <IconButton
                    innerRef={first}
                    label={muteLabel}
                    pressed={props.muted}
                    onClick={props.onMute}
                >
                    {props.muted ? <MicOff /> : <Mic />}
                </IconButton>
                <IconButton label={t("voice.stage.expand")} onClick={() => props.onMinimize(false)}>
                    <Maximize2 />
                </IconButton>
                {end}
            </section>,
            document.body
        );
    }

    const source = vision?.state.source ?? null;
    const heard = captions?.on ? captions.heard : null;
    const said = captions?.on ? captions.said : null;
    const screen = (
        <section
            aria-label={t("voice.callTitle")}
            data-voice-call=""
            onKeyDown={(event) => {
                const typing =
                    event.target instanceof HTMLInputElement ||
                    event.target instanceof HTMLTextAreaElement;
                if (typing || event.ctrlKey || event.metaKey || event.altKey) return;
                if (event.key.toLowerCase() !== "m") return;
                event.preventDefault();
                props.onMute();
            }}
            className={cn(
                "flex min-w-0 flex-col",
                full
                    ? "absolute inset-0 z-30 bg-background"
                    : "mb-2 w-full rounded-xl border border-border bg-card shadow-sm"
            )}
        >
            <header className="flex h-12 shrink-0 items-center gap-2 px-3">
                <span className="text-xs tabular-nums text-muted-foreground">
                    {spokenLength(elapsed)}
                </span>
                <span
                    className="min-w-0 flex-1 truncate text-center text-xs text-muted-foreground"
                    title={props.model ?? undefined}
                >
                    {props.model}
                </span>
                {host ? (
                    <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={t("voice.stage.minimize")}
                        title={t("voice.stage.minimize")}
                        onClick={() => props.onMinimize(true)}
                    >
                        <Minimize2 />
                    </Button>
                ) : null}
            </header>
            <div
                className={cn(
                    "flex min-h-0 flex-1 flex-col items-center gap-3 px-3 pb-2",
                    full && "overflow-y-auto overscroll-contain"
                )}
            >
                {source && vision?.state.stream ? (
                    <div
                        className={cn(
                            "relative w-full max-w-3xl shrink-0",
                            full ? "h-[45%] min-h-48" : "h-40"
                        )}
                    >
                        <Preview
                            stream={vision.state.stream}
                            mirrored={false}
                            label={t(
                                source.kind === "camera"
                                    ? "voice.stage.sharingCamera"
                                    : "voice.stage.sharingScreen"
                            )}
                        />
                        <span className="absolute start-2 top-2 flex max-w-[calc(100%-1rem)] items-center gap-1.5 rounded-full bg-card px-2.5 py-1 text-xs font-medium text-foreground shadow-sm">
                            <span aria-hidden className="size-2 shrink-0 rounded-full bg-danger" />
                            <span className="truncate">
                                {t(
                                    source.kind === "camera"
                                        ? "voice.stage.sharingCamera"
                                        : "voice.stage.sharingScreen"
                                )}
                            </span>
                        </span>
                        <span className="absolute bottom-2 end-2 flex gap-1.5">
                            {source.kind === "camera" ? (
                                <IconButton
                                    label={t("voice.stage.flip")}
                                    onClick={() => void vision.state.flip()}
                                >
                                    <SwitchCamera />
                                </IconButton>
                            ) : null}
                            <IconButton
                                label={t("voice.stage.snapshot")}
                                onClick={vision.onSnapshot}
                            >
                                <ImagePlus />
                            </IconButton>
                        </span>
                    </div>
                ) : null}
                <div
                    className={cn(
                        "flex w-full flex-col items-center justify-center gap-3",
                        full && !source && "flex-1"
                    )}
                >
                    <VoiceOrb
                        state={props.orb}
                        level={props.level}
                        className={
                            source
                                ? "size-16 [&>div]:size-10"
                                : full
                                  ? "size-40 [&>div]:size-28"
                                  : "size-20"
                        }
                    />
                    <div className="flex w-full min-w-0 flex-col items-center gap-1 text-center">
                        {props.status ? (
                            <p aria-live="polite" className="text-sm font-medium text-foreground">
                                {props.status}
                            </p>
                        ) : null}
                        {props.error ? (
                            <>
                                <p
                                    role="alert"
                                    className="max-w-md break-words text-xs text-danger-ink"
                                >
                                    {props.error.text}
                                </p>
                                {props.error.action}
                            </>
                        ) : props.detail ? (
                            <p
                                className="max-w-full truncate text-xs text-muted-foreground"
                                title={props.detail}
                            >
                                {props.detail}
                            </p>
                        ) : null}
                        {vision?.state.error ? (
                            <p
                                role="alert"
                                className="max-w-md break-words text-xs text-danger-ink"
                            >
                                {t(
                                    vision.state.error === "denied"
                                        ? "voice.stage.shareDenied"
                                        : "voice.stage.shareFailed"
                                )}
                            </p>
                        ) : null}
                    </div>
                </div>
                {heard || said ? (
                    <div
                        aria-live="polite"
                        className="flex max-h-32 w-full max-w-2xl shrink-0 flex-col-reverse overflow-y-auto overscroll-contain text-sm"
                    >
                        <div className="flex flex-col gap-1">
                            {heard ? (
                                <p className="min-w-0 break-words text-muted-foreground">
                                    <span className="font-medium text-foreground">
                                        {t("voice.live.you")}:{" "}
                                    </span>
                                    {heard}
                                </p>
                            ) : null}
                            {said ? (
                                <p className="min-w-0 break-words text-foreground">
                                    <span className="font-medium">{t("voice.live.polar")}: </span>
                                    {said}
                                </p>
                            ) : null}
                        </div>
                    </div>
                ) : null}
                {props.children ? (
                    <div className="flex w-full max-w-2xl shrink-0 flex-col items-center gap-2">
                        {props.children}
                    </div>
                ) : null}
            </div>
            <footer className="flex shrink-0 flex-col items-center gap-2 px-2 pb-3 pt-1">
                {props.hold ? (
                    <Button
                        type="button"
                        variant={props.muted ? "secondary" : "primary"}
                        className="h-11 w-full max-w-xs touch-none select-none rounded-full"
                        onPointerDown={(event) => {
                            event.currentTarget.setPointerCapture?.(event.pointerId);
                            props.hold?.onHold(true);
                        }}
                        onPointerUp={() => props.hold?.onHold(false)}
                        onPointerCancel={() => props.hold?.onHold(false)}
                        onKeyDown={(event) => {
                            if ((event.key === " " || event.key === "Enter") && !event.repeat) {
                                event.preventDefault();
                                props.hold?.onHold(true);
                            }
                        }}
                        onKeyUp={(event) => {
                            if (event.key === " " || event.key === "Enter")
                                props.hold?.onHold(false);
                        }}
                        onBlur={() => props.hold?.onHold(false)}
                    >
                        <Mic />
                        <span className="truncate">
                            {t(props.muted ? "voice.stage.holdToTalk" : "voice.stage.release")}
                        </span>
                    </Button>
                ) : null}
                <div className="flex max-w-full flex-wrap items-center justify-center gap-1.5 sm:gap-2">
                    {props.hold ? null : (
                        <IconButton
                            innerRef={first}
                            label={muteLabel}
                            pressed={props.muted}
                            onClick={props.onMute}
                        >
                            {props.muted ? <MicOff /> : <Mic />}
                        </IconButton>
                    )}
                    {vision ? (
                        <>
                            <IconButton
                                label={t(
                                    source?.kind === "camera"
                                        ? "voice.stage.stopCamera"
                                        : "voice.stage.camera"
                                )}
                                pressed={source?.kind === "camera"}
                                disabled={source?.kind === "camera" ? null : vision.refusal}
                                onClick={() =>
                                    source?.kind === "camera"
                                        ? vision.state.stop()
                                        : void vision.state.camera()
                                }
                            >
                                {source?.kind === "camera" ? <VideoOff /> : <Video />}
                            </IconButton>
                            {vision.state.screenAvailable ? (
                                <IconButton
                                    label={t(
                                        source?.kind === "screen"
                                            ? "voice.stage.stopScreen"
                                            : "voice.stage.screen"
                                    )}
                                    pressed={source?.kind === "screen"}
                                    disabled={source?.kind === "screen" ? null : vision.refusal}
                                    onClick={() =>
                                        source?.kind === "screen"
                                            ? vision.state.stop()
                                            : void vision.state.screen()
                                    }
                                >
                                    {source?.kind === "screen" ? <MonitorX /> : <MonitorUp />}
                                </IconButton>
                            ) : null}
                        </>
                    ) : null}
                    {captions ? (
                        <IconButton
                            label={t(
                                captions.on ? "voice.stage.captionsOff" : "voice.stage.captionsOn"
                            )}
                            onClick={captions.onToggle}
                        >
                            {captions.on ? <Captions /> : <CaptionsOff />}
                        </IconButton>
                    ) : null}
                    {props.settings}
                    {props.controls}
                    {end}
                </div>
            </footer>
        </section>
    );
    return host ? createPortal(screen, host) : screen;
}
