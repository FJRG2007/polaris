"use client";

/**
 * The presenter view's screen: the slide being shown, what comes next, the
 * notes in type the presenter can read from a step back, the time since the
 * talk began and the slide counter. What moves the slide is the caller's - the
 * editor's own show (`office/p/[id]/presenter`) or a presentation on a TV
 * (`components/cast/tv-presenter`).
 */

import * as core from "@polaris/core";
import type { ShowStep } from "@/app/(app)/office/p/[id]/present";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button, clearWindowControls, cn, matchShortcut, windowControlsBand } from "@polaris/ui";
import { AArrowDown, AArrowUp, ChevronLeft, ChevronRight, Pause, Play, RotateCcw, X } from "lucide-react";

const KEYS = [
    "viewer.nextSlide",
    "viewer.previousSlide",
    "viewer.firstSlide",
    "viewer.lastSlide"
] as const;

/** The notes' type sizes on offer, in pixels. */
const NOTE_SIZES = [14, 16, 18, 20, 24, 28, 32, 40] as const;

const NOTE_SIZE_KEY = "polaris.office.slides.presenterNoteSize";

function readNoteSize(): number {
    try {
        const kept = Number(localStorage.getItem(NOTE_SIZE_KEY));
        return NOTE_SIZES.includes(kept as (typeof NOTE_SIZES)[number]) ? kept : 18;
    } catch {
        return 18;
    }
}

/** A running time as the clock on a presenter view shows it. */
export function clockOf(ms: number): string {
    const seconds = Math.max(0, Math.floor(ms / 1000));
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const rest = seconds % 60;
    const two = (value: number): string => String(value).padStart(2, "0");
    return hours > 0 ? `${hours}:${two(minutes)}:${two(rest)}` : `${two(minutes)}:${two(rest)}`;
}

/** A stopwatch that pauses: how long it has run, and whether it is running. */
function useElapsed(alreadyMs: number): {
    elapsed: number;
    running: boolean;
    toggle: () => void;
    reset: () => void;
} {
    const [running, setRunning] = useState(true);
    // Time run before the last start, and when that start was.
    const banked = useRef(0);
    const since = useRef(Date.now() - alreadyMs);
    const [now, setNow] = useState(Date.now());
    useEffect(() => {
        if (!running) return;
        const tick = setInterval(() => setNow(Date.now()), 500);
        return () => clearInterval(tick);
    }, [running]);
    const elapsed = banked.current + (running ? now - since.current : 0);
    return {
        elapsed,
        running,
        toggle: () => {
            const at = Date.now();
            if (running) banked.current += at - since.current;
            else since.current = at;
            setNow(at);
            setRunning(!running);
        },
        reset: () => {
            banked.current = 0;
            since.current = Date.now();
            setNow(since.current);
        }
    };
}

export function PresenterLayout({
    at,
    total,
    atStart,
    current,
    upcoming,
    notes,
    actions,
    closeLabel,
    elapsedMs = 0,
    onStep,
    onClose
}: {
    /** The slide shown, counted from 0; `total` is the end screen. */
    at: number;
    total: number;
    /** Nothing to go back to. */
    atStart: boolean;
    current: ReactNode;
    upcoming: ReactNode;
    notes: string;
    /** The caller's own buttons, before the one that leaves. */
    actions?: ReactNode;
    closeLabel: string;
    /** How long the talk had run when this view opened. */
    elapsedMs?: number;
    onStep: (to: ShowStep) => void;
    onClose: () => void;
}) {
    const t = useTranslations("office");
    const surface = useRef<HTMLDivElement | null>(null);
    const clock = useElapsed(elapsedMs);
    const [noteSize, setNoteSize] = useState(18);

    useEffect(() => {
        surface.current?.focus();
        setNoteSize(readNoteSize());
    }, []);

    const sizeBy = (by: number): void => {
        const index = NOTE_SIZES.indexOf(noteSize as (typeof NOTE_SIZES)[number]);
        const next = NOTE_SIZES[Math.min(NOTE_SIZES.length - 1, Math.max(0, index + by))] ?? 18;
        setNoteSize(next);
        try {
            localStorage.setItem(NOTE_SIZE_KEY, String(next));
        } catch {
            // Kept for this show only.
        }
    };

    return (
        <div
            ref={surface}
            role="dialog"
            aria-modal="true"
            aria-label={t("slides.presenter.title")}
            tabIndex={-1}
            onKeyDown={(event) => {
                event.stopPropagation();
                if (event.key === "Escape") {
                    event.preventDefault();
                    onClose();
                    return;
                }
                if (!core.bindingOfEvent(event)) return;
                // A press inside a button is that button's.
                if (event.target instanceof HTMLButtonElement && event.key === " ") return;
                const action = matchShortcut(event, KEYS);
                switch (action) {
                    case "viewer.nextSlide":
                        onStep("next");
                        break;
                    case "viewer.previousSlide":
                        onStep("previous");
                        break;
                    case "viewer.firstSlide":
                        onStep("first");
                        break;
                    case "viewer.lastSlide":
                        onStep("last");
                        break;
                    default:
                        return;
                }
                event.preventDefault();
            }}
            className={clearWindowControls("fixed inset-0 z-50 flex flex-col bg-background safe-p-0 text-foreground outline-none")}
        >
            <div aria-hidden className={windowControlsBand("bg-background")} />
            <header className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-border px-3 py-2">
                <div className="flex items-center gap-1">
                    <span
                        className="min-w-16 text-[15px] font-medium tabular-nums"
                        role="timer"
                        aria-label={t("slides.presenter.elapsed")}
                    >
                        {clockOf(clock.elapsed)}
                    </span>
                    <IconButton
                        label={
                            clock.running
                                ? t("slides.presenter.pause")
                                : t("slides.presenter.resume")
                        }
                        onClick={clock.toggle}
                    >
                        {clock.running ? (
                            <Pause className="size-4 shrink-0" aria-hidden />
                        ) : (
                            <Play className="size-4 shrink-0" aria-hidden />
                        )}
                    </IconButton>
                    <IconButton label={t("slides.presenter.reset")} onClick={clock.reset}>
                        <RotateCcw className="size-4 shrink-0" aria-hidden />
                    </IconButton>
                </div>
                <span className="text-[13px] tabular-nums text-muted-foreground" aria-live="polite">
                    {t("slides.counter", { at: Math.min(at + 1, total), total })}
                </span>
                <div className="ms-auto flex items-center gap-1">
                    {actions}
                    <Button variant="ghost" size="sm" onClick={onClose}>
                        <X className="size-4 shrink-0" aria-hidden />
                        <span className="max-sm:sr-only">{closeLabel}</span>
                    </Button>
                </div>
            </header>

            <div className="grid grid-cols-1 min-h-0 flex-1 content-start gap-3 overflow-y-auto overscroll-contain p-3 sm:content-stretch sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] sm:overflow-hidden">
                <section className="flex min-h-0 min-w-0 flex-col gap-2">
                    <h2 className="text-[12px] font-medium text-muted-foreground">
                        {t("slides.presenter.current")}
                    </h2>
                    <div className="min-h-0 flex-1 [container-type:size] max-sm:aspect-video max-sm:flex-none">
                        {current}
                    </div>
                    <div className="flex shrink-0 items-center justify-center gap-2">
                        <Button
                            variant="secondary"
                            size="sm"
                            disabled={atStart}
                            onClick={() => onStep("previous")}
                        >
                            <ChevronLeft className="size-4 shrink-0" aria-hidden />
                            {t("slides.previous")}
                        </Button>
                        <Button variant="secondary" size="sm" onClick={() => onStep("next")}>
                            {t("slides.next")}
                            <ChevronRight className="size-4 shrink-0" aria-hidden />
                        </Button>
                    </div>
                </section>

                <section className="flex min-h-0 min-w-0 flex-col gap-3">
                    <div className="flex shrink-0 flex-col gap-2">
                        <h2 className="text-[12px] font-medium text-muted-foreground">
                            {t("slides.presenter.nextUp")}
                        </h2>
                        <div className="relative aspect-video w-full overflow-hidden rounded-md border border-border bg-white max-sm:w-1/2">
                            {upcoming}
                        </div>
                    </div>
                    <div className="flex min-h-0 flex-1 flex-col gap-1">
                        <div className="flex shrink-0 items-center gap-1">
                            <h2 className="min-w-0 flex-1 truncate text-[12px] font-medium text-muted-foreground">
                                {t("slides.notes.title")}
                            </h2>
                            <IconButton
                                label={t("slides.presenter.smallerNotes")}
                                disabled={noteSize <= NOTE_SIZES[0]}
                                onClick={() => sizeBy(-1)}
                            >
                                <AArrowDown className="size-4 shrink-0" aria-hidden />
                            </IconButton>
                            <IconButton
                                label={t("slides.presenter.largerNotes")}
                                disabled={noteSize >= NOTE_SIZES[NOTE_SIZES.length - 1]!}
                                onClick={() => sizeBy(1)}
                            >
                                <AArrowUp className="size-4 shrink-0" aria-hidden />
                            </IconButton>
                        </div>
                        <div
                            className={cn(
                                "min-h-24 flex-1 overflow-y-auto overscroll-contain whitespace-pre-wrap break-words rounded-md bg-muted/40 p-3 leading-relaxed",
                                !notes.trim() && "text-muted-foreground"
                            )}
                            style={{ fontSize: noteSize }}
                        >
                            {notes.trim() ? notes : t("slides.presenter.noNotes")}
                        </div>
                    </div>
                </section>
            </div>
        </div>
    );
}

function IconButton({
    label,
    disabled,
    onClick,
    children
}: {
    label: string;
    disabled?: boolean;
    onClick: () => void;
    children: ReactNode;
}) {
    return (
        <Button
            variant="ghost"
            size="icon"
            aria-label={label}
            title={label}
            disabled={disabled}
            onClick={onClick}
        >
            {children}
        </Button>
    );
}
