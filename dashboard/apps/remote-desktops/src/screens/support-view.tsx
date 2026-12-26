"use client";

/**
 * The helped computer's screen, live, and the helper's mouse and keyboard when
 * that person gave control. The picture is decoded with the browser's own
 * video decoder onto a canvas that keeps its shape inside the space it has.
 */

import { useRemoteT } from "./i18n";
import { MonitorUp, X } from "lucide-react";
import { Button, Select } from "@polaris/ui";
import { pointOnPicture } from "./support-input";
import { createSupportPicture } from "./support-picture";
import { useEffect, useMemo, useRef, useState } from "react";
import {
    createSupportInputQueue,
    supportKey,
    supportPointerButton,
    supportWheelNotches,
    type SupportCode
} from "@polaris/core/support-protocol";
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
    const input = useMemo(
        () =>
            createSupportInputQueue(
                (events) => session.current?.sendInput(events),
                (run) => {
                    const frame = requestAnimationFrame(run);
                    return () => cancelAnimationFrame(frame);
                }
            ),
        []
    );

    useEffect(() => {
        let display = "";
        const picture = createSupportPicture({
            draw: (frame) => {
                const target = canvas.current;
                if (!target) return;
                if (target.width !== frame.displayWidth) target.width = frame.displayWidth;
                if (target.height !== frame.displayHeight) target.height = frame.displayHeight;
                target.getContext("2d")?.drawImage(frame, 0, 0);
            },
            needKeyframe: () => viewer.requestKeyframe(display),
            undecodable: setUndecodable
        });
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
                    display = format.display;
                    setShown(format.display);
                    picture.format(format.codec);
                },
                video: picture.chunk
            }
        });
        session.current = viewer;
        return () => {
            session.current = null;
            viewer.end();
            picture.close();
        };
    }, [ticket.path, ticket.token, code, binding]);

    const driving = phase === "live" && control && !paused;

    useEffect(() => {
        const node = canvas.current;
        if (!driving || !node) return;
        node.focus({ preventScroll: true });
        const wheel = (event: WheelEvent) => {
            event.preventDefault();
            input.wheel(
                supportWheelNotches(event.deltaX, event.deltaMode),
                supportWheelNotches(event.deltaY, event.deltaMode)
            );
        };
        const hidden = () => {
            if (document.visibilityState === "hidden") input.release();
        };
        node.addEventListener("wheel", wheel, { passive: false });
        document.addEventListener("visibilitychange", hidden);
        window.addEventListener("blur", input.release);
        return () => {
            node.removeEventListener("wheel", wheel);
            document.removeEventListener("visibilitychange", hidden);
            window.removeEventListener("blur", input.release);
            input.release();
        };
    }, [driving, input]);

    const at = (event: { clientX: number; clientY: number }) => {
        const node = canvas.current;
        return node
            ? pointOnPicture(event.clientX, event.clientY, node.getBoundingClientRect(), node)
            : null;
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
                    {phase === "ended"
                        ? t("help.view.back")
                        : phase === "live"
                          ? t("help.view.end")
                          : t("help.view.cancel")}
                </Button>
            </div>
            {undecodable ? (
                <p className="text-sm text-danger">{t("help.view.undecodable")}</p>
            ) : null}
            {phase === "waiting" ? waiting : null}
            <canvas
                ref={canvas}
                hidden={phase !== "live"}
                tabIndex={driving ? 0 : -1}
                role={driving ? "application" : "img"}
                aria-label={t("help.view.screen", { name })}
                className="h-[70dvh] w-full touch-none rounded-md border border-border bg-black object-contain outline-none focus-visible:ring-2 focus-visible:ring-primary"
                onContextMenu={(event) => event.preventDefault()}
                onBlur={input.release}
                onLostPointerCapture={input.releaseButtons}
                onPointerMove={(event) => {
                    const point = driving ? at(event) : null;
                    if (point) input.move(point[0], point[1]);
                }}
                onPointerDown={(event) => {
                    const point = driving ? at(event) : null;
                    const b = supportPointerButton(event.button);
                    if (!point || b === null) return;
                    event.preventDefault();
                    event.currentTarget.focus({ preventScroll: true });
                    // enigma:allow-pointer-capture
                    event.currentTarget.setPointerCapture(event.pointerId);
                    input.move(point[0], point[1]);
                    input.button(b, true);
                }}
                onPointerUp={(event) => {
                    const b = supportPointerButton(event.button);
                    if (b !== null) input.button(b, false);
                }}
                onKeyDown={(event) => {
                    const key = driving ? supportKey(event.code) : null;
                    if (!key) return;
                    event.preventDefault();
                    input.key(key, true, event.repeat);
                }}
                onKeyUp={(event) => {
                    const key = driving ? supportKey(event.code) : null;
                    if (!key) return;
                    event.preventDefault();
                    input.key(key, false);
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
