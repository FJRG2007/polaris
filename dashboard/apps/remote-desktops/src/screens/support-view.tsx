"use client";

/**
 * The helped computer's screen, live, and the helper's mouse and keyboard when
 * that person gave control. The picture is decoded with the browser's own
 * video decoder onto a canvas that keeps its shape inside the space it has.
 */

import { useRemoteT } from "./i18n";
import { MonitorUp, X } from "lucide-react";
import { Button, Select } from "@polaris/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { buttonOf, keyByPlace, notchesOf, pointOnPicture } from "./support-input";
import type { SupportCode, SupportInputEvent } from "@polaris/core/support-protocol";
import {
    startViewerSession,
    type SupportDisplayInfo,
    type ViewerEnd,
    type ViewerPhase,
    type ViewerSession
} from "./viewer-session";

export interface SupportViewProps {
    readonly ticket: { readonly token: string; readonly path: string };
    readonly code: SupportCode;
    readonly binding: string;
    /** Shown while nobody is there yet (the code to read out). */
    readonly waiting: React.ReactNode;
    /** Stop on the server too, then leave the screen. */
    readonly onClose: () => void;
}

/** A decoder that falls further behind than this drops until the next keyframe. */
const DECODE_QUEUE = 8;

function socketUrl(path: string): string {
    const url = new URL(path, window.location.origin);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.searchParams.set("role", "viewer");
    return url.toString();
}

export function SupportView({ ticket, code, binding, waiting, onClose }: SupportViewProps) {
    const t = useRemoteT();
    const [phase, setPhase] = useState<ViewerPhase>("waiting");
    const [end, setEnd] = useState<ViewerEnd | null>(null);
    const [peer, setPeer] = useState("");
    const [control, setControl] = useState(false);
    const [paused, setPaused] = useState(false);
    const [displays, setDisplays] = useState<readonly SupportDisplayInfo[]>([]);
    const [shown, setShown] = useState("");
    const [undecodable, setUndecodable] = useState(false);
    const canvas = useRef<HTMLCanvasElement | null>(null);
    const session = useRef<ViewerSession | null>(null);
    const keys = useRef(new Set<string>());
    const buttons = useRef(new Set<0 | 1 | 2>());

    useEffect(() => {
        let decoder: VideoDecoder | null = null;
        let display = "";
        const close = () => {
            if (decoder && decoder.state !== "closed") decoder.close();
            decoder = null;
        };
        const viewer = startViewerSession({
            url: socketUrl(ticket.path),
            token: ticket.token,
            code,
            binding,
            events: {
                phase: (next, why) => {
                    setPhase(next);
                    setEnd(why);
                },
                peer: setPeer,
                control: setControl,
                paused: setPaused,
                displays: setDisplays,
                format: (format) => {
                    close();
                    display = format.display;
                    setShown(format.display);
                    if (typeof VideoDecoder === "undefined") return setUndecodable(true);
                    decoder = new VideoDecoder({
                        output: (frame) => {
                            const target = canvas.current;
                            if (target) {
                                if (target.width !== frame.displayWidth) target.width = frame.displayWidth;
                                if (target.height !== frame.displayHeight) target.height = frame.displayHeight;
                                target.getContext("2d")?.drawImage(frame, 0, 0);
                            }
                            frame.close();
                        },
                        error: () => viewer.requestKeyframe(display)
                    });
                    try {
                        decoder.configure({ codec: format.codec, optimizeForLatency: true });
                    } catch {
                        setUndecodable(true);
                    }
                },
                video: (chunk) => {
                    if (!decoder || decoder.state !== "configured") return;
                    if (decoder.decodeQueueSize > DECODE_QUEUE && !chunk.keyframe)
                        return viewer.requestKeyframe(display);
                    decoder.decode(
                        new EncodedVideoChunk({
                            type: chunk.keyframe ? "key" : "delta",
                            timestamp: chunk.timestamp,
                            data: chunk.data
                        })
                    );
                }
            }
        });
        session.current = viewer;
        return () => {
            session.current = null;
            viewer.end();
            close();
        };
    }, [ticket.path, ticket.token, code, binding]);

    const send = useCallback((event: SupportInputEvent) => session.current?.sendInput([event]), []);

    const release = useCallback(() => {
        for (const b of buttons.current) send({ t: "button", b, down: false });
        for (const key of keys.current) send({ t: "key", code: key, down: false });
        buttons.current.clear();
        keys.current.clear();
    }, [send]);

    const driving = phase === "live" && control && !paused;

    useEffect(() => {
        const node = canvas.current;
        if (!driving || !node) return;
        node.focus({ preventScroll: true });
        const wheel = (event: WheelEvent) => {
            event.preventDefault();
            const dx = notchesOf(event.deltaX, event.deltaMode);
            const dy = notchesOf(event.deltaY, event.deltaMode);
            if (dx || dy) send({ t: "wheel", dx, dy });
        };
        node.addEventListener("wheel", wheel, { passive: false });
        window.addEventListener("blur", release);
        return () => {
            node.removeEventListener("wheel", wheel);
            window.removeEventListener("blur", release);
            release();
        };
    }, [driving, release, send]);

    const at = (event: { clientX: number; clientY: number }) => {
        const node = canvas.current;
        return node ? pointOnPicture(event.clientX, event.clientY, node.getBoundingClientRect(), node) : null;
    };

    const name = peer || t("help.view.other");
    const status =
        phase === "ended"
            ? t(`help.ended.${end ?? "lost"}`)
            : phase === "waiting"
              ? t("help.view.waiting")
              : phase === "connecting"
                ? t("help.view.connecting")
                : phase === "asking"
                  ? t("help.view.asking", { name })
                  : paused
                    ? t("help.view.paused", { name })
                    : control
                      ? t("help.view.controlling", { name })
                      : t("help.view.viewing", { name });

    return (
        <div className="flex w-full min-w-0 flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2">
                <p role="status" className="min-w-0 flex-[1_1_16rem] text-sm">
                    {status}
                </p>
                {phase === "live" && displays.length > 1 ? (
                    <Select
                        aria-label={t("help.view.display")}
                        value={shown}
                        onValueChange={(id) => session.current?.showDisplay(id)}
                        options={displays.map((each) => ({ value: each.id, label: each.name }))}
                    />
                ) : null}
                <Button
                    variant={phase === "ended" ? "outline" : "danger"}
                    size="sm"
                    onClick={() => {
                        session.current?.end();
                        onClose();
                    }}
                >
                    <X className="size-4 shrink-0" aria-hidden />
                    {phase === "ended" ? t("help.view.back") : phase === "live" ? t("help.view.end") : t("help.view.cancel")}
                </Button>
            </div>
            {undecodable ? <p className="text-sm text-danger">{t("help.view.undecodable")}</p> : null}
            {phase === "waiting" ? waiting : null}
            <canvas
                ref={canvas}
                hidden={phase !== "live"}
                tabIndex={driving ? 0 : -1}
                role={driving ? "application" : "img"}
                aria-label={t("help.view.screen", { name })}
                className="h-[70dvh] w-full touch-none rounded-md border border-border bg-black object-contain outline-none focus-visible:ring-2 focus-visible:ring-primary"
                onContextMenu={(event) => event.preventDefault()}
                onBlur={release}
                onPointerMove={(event) => {
                    const point = driving ? at(event) : null;
                    if (point) send({ t: "move", x: point[0], y: point[1] });
                }}
                onPointerDown={(event) => {
                    const point = driving ? at(event) : null;
                    const b = buttonOf(event.button);
                    if (!point || b === null) return;
                    event.preventDefault();
                    event.currentTarget.focus({ preventScroll: true });
                    buttons.current.add(b);
                    send({ t: "move", x: point[0], y: point[1] });
                    send({ t: "button", b, down: true });
                }}
                onPointerUp={(event) => {
                    const b = buttonOf(event.button);
                    if (b !== null && buttons.current.delete(b)) send({ t: "button", b, down: false });
                }}
                onPointerLeave={release}
                onKeyDown={(event) => {
                    const key = driving ? keyByPlace(event.code) : null;
                    if (!key) return;
                    event.preventDefault();
                    keys.current.add(key);
                    send({ t: "key", code: key, down: true });
                }}
                onKeyUp={(event) => {
                    const key = keyByPlace(event.code);
                    if (!key || !keys.current.delete(key)) return;
                    event.preventDefault();
                    send({ t: "key", code: key, down: false });
                }}
            />
            {phase === "live" && !control ? (
                <p className="flex items-center gap-2 text-xs text-muted-foreground">
                    <MonitorUp className="size-4 shrink-0" aria-hidden />
                    {t("help.view.viewOnly")}
                </p>
            ) : null}
        </div>
    );
}
