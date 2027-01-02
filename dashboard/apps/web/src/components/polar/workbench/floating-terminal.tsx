"use client";

/**
 * A shell of one task's checkout in a panel that floats over the tabs: moved by
 * its heading, sized by its corner, and still running while it is hidden.
 */

import * as ui from "@polaris/ui";
import type { PolarPane } from "./pane";
import { SIDE_ACTION } from "./side";
import { useSessionTerminalLinks } from "@/components/polar/session-terminal-links";
import { useSessionFeed } from "./session-feed";
import * as float from "@/lib/polar/workbench/float-box";
import { readStored, writeStored } from "@/lib/polar/stored";
import { useCodeTheme } from "@/components/polar/polar-display";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { TerminalPanel } from "@/app/(app)/apps/deploy/terminal-panel";
import { Maximize2, Minimize2, Minus, MoveDiagonal2, X } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

const BOX_KEY = "polar-float-terminal";
/** How far an arrow key moves or sizes it. */
const STEP = 24;

const viewNow = (): float.FloatView => ({ width: window.innerWidth, height: window.innerHeight });

export function FloatingTerminal({
    sessionId,
    shown,
    run,
    onHide,
    onClose,
    onOpen
}: {
    sessionId: string;
    /** Hidden keeps the shell; closing ends it. */
    shown: boolean;
    /** A saved command to type into the shell. */
    run?: { readonly command: string; readonly id: number };
    onHide: () => void;
    onClose: () => void;
    /** Where a link in its output opens. */
    onOpen: PolarPane["open"];
}) {
    const t = useTranslations("polar");
    const theme = useCodeTheme();
    const links = useSessionTerminalLinks(sessionId, onOpen);
    const { thread, failed } = useSessionFeed(sessionId, shown);
    const [box, setBox] = useState(() => float.keptBox(readStored(BOX_KEY), viewNow()));
    const [full, setFull] = useState(false);
    // Another task's panel may have been moved since this one was on screen.
    useEffect(() => {
        if (shown) setBox(float.keptBox(readStored(BOX_KEY), viewNow()));
    }, [shown]);
    useEffect(() => {
        const fit = () => setBox((now) => float.clampBox(now, viewNow()));
        window.addEventListener("resize", fit);
        return () => window.removeEventListener("resize", fit);
    }, []);

    const keep = (next: float.FloatBox) => {
        const fitted = float.clampBox(next, viewNow());
        setBox(fitted);
        writeStored(BOX_KEY, [fitted.x, fitted.y, fitted.width, fitted.height].join(","));
    };
    const changed = (how: "move" | "size", from: float.FloatBox, dx: number, dy: number) =>
        how === "move"
            ? { ...from, x: from.x + dx, y: from.y + dy }
            : { ...from, width: from.width + dx, height: from.height + dy };
    const stop = useRef<(() => void) | null>(null);
    useEffect(() => () => stop.current?.(), []);
    const drag = (how: "move" | "size") => (down: PointerEvent) => {
        if (full || down.button !== 0 || (down.target as Element).closest("button[data-plain]"))
            return;
        down.preventDefault();
        stop.current?.();
        const move = (event: globalThis.PointerEvent) => {
            if (event.pointerId !== down.pointerId) return;
            keep(changed(how, box, event.clientX - down.clientX, event.clientY - down.clientY));
        };
        stop.current = () => {
            stop.current = null;
            window.removeEventListener("pointermove", move);
            window.removeEventListener("pointerup", end);
            window.removeEventListener("pointercancel", end);
        };
        const end = () => stop.current?.();
        window.addEventListener("pointermove", move);
        window.addEventListener("pointerup", end);
        window.addEventListener("pointercancel", end);
    };
    const arrows = (how: "move" | "size") => (event: KeyboardEvent) => {
        const by = {
            ArrowLeft: [-STEP, 0],
            ArrowRight: [STEP, 0],
            ArrowUp: [0, -STEP],
            ArrowDown: [0, STEP]
        }[event.key];
        if (!by || full) return;
        event.preventDefault();
        keep(changed(how, box, by[0]!, by[1]!));
    };

    const title = thread?.session.title || t("board.untitled");
    const blocked = !thread
        ? null
        : !thread.canManage
          ? t("bench.dock.readOnly")
          : !thread.session.live
            ? t("code.pane.terminalEnded")
            : thread.view.place !== "local"
              ? t("bench.float.noShell")
              : null;
    return (
        <section
            aria-label={t("bench.float.title")}
            data-code-theme={theme}
            style={
                full
                    ? undefined
                    : { left: box.x, top: box.y, width: box.width, height: box.height }
            }
            className={ui.cn(
                "fixed z-40 flex flex-col overflow-hidden rounded-lg border border-border bg-background shadow-lg",
                full && "inset-2 top-[calc(var(--window-controls-height)+0.5rem)]",
                !shown && "hidden"
            )}
        >
            <header
                onPointerDown={drag("move")}
                onDoubleClick={() => setFull((now) => !now)}
                className={ui.cn(
                    "flex h-8 shrink-0 touch-none select-none items-center gap-1 bg-muted ps-2 pe-1 text-[0.8125rem] [@media(pointer:coarse)]:h-11",
                    !full && "cursor-move"
                )}
            >
                <button
                    type="button"
                    aria-label={t("bench.float.move")}
                    onKeyDown={arrows("move")}
                    className="min-w-0 flex-1 truncate rounded text-start focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                >
                    {title}
                </button>
                <button
                    type="button"
                    data-plain
                    className={SIDE_ACTION}
                    aria-label={t("bench.float.hide")}
                    onClick={onHide}
                >
                    <Minus />
                </button>
                <button
                    type="button"
                    data-plain
                    className={SIDE_ACTION}
                    aria-label={t(full ? "bench.float.restore" : "bench.float.full")}
                    onClick={() => setFull((now) => !now)}
                >
                    {full ? <Minimize2 /> : <Maximize2 />}
                </button>
                <button
                    type="button"
                    data-plain
                    className={SIDE_ACTION}
                    aria-label={t("bench.float.close")}
                    onClick={onClose}
                >
                    <X />
                </button>
            </header>
            <div className="flex min-h-0 flex-1 flex-col p-2">
                {blocked !== null ? (
                    <p className="p-2 text-sm text-muted-foreground">{blocked}</p>
                ) : thread ? (
                    <TerminalPanel
                        // Its own kept shell: the tabs' numbers start at 1.
                        target={{ kind: "agent", sessionId, shell: 0 }}
                        label={title}
                        height="h-full min-h-0"
                        run={run}
                        links={links}
                    />
                ) : failed || thread === null ? (
                    <p role="alert" className="p-2 text-sm text-muted-foreground">
                        {t(thread === null ? "code.gone" : "code.unreachable")}
                    </p>
                ) : (
                    <ui.Skeleton className="h-full" />
                )}
            </div>
            {full ? null : (
                <button
                    type="button"
                    aria-label={t("bench.float.resize")}
                    onPointerDown={drag("size")}
                    onKeyDown={arrows("size")}
                    className="absolute bottom-0 end-0 flex size-6 touch-none cursor-nwse-resize items-center justify-center text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring [@media(pointer:coarse)]:size-11"
                >
                    <MoveDiagonal2 className="size-3" aria-hidden />
                </button>
            )}
        </section>
    );
}
