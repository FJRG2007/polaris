"use client";

/**
 * The full-screen, tap-through player: progress bars, next and previous by tap,
 * swipe, arrows or space, pause while held, Escape to leave. A slide advances by
 * itself when its bar fills, which never happens for somebody who asked for less
 * motion - they move on when they choose to.
 */

import { createPortal } from "react-dom";
import { ChevronLeft, ChevronRight, Pause, Play, X } from "lucide-react";
import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";

export interface Slide {
    readonly id: string;
    /** Two colors the stage fades between for this slide. */
    readonly colors: readonly [string, string];
    readonly node: ReactNode;
    /** Stays until moved on by hand: something on it has to be pressed or read at length. */
    readonly stays?: boolean;
}

export interface PlayerLabels {
    readonly story: string;
    readonly close: string;
    readonly next: string;
    readonly previous: string;
    readonly pause: string;
    readonly play: string;
    readonly progress: (current: number, total: number) => string;
}

const SLIDE_MS = 7_000;
/** A press longer than this was a pause, not a tap. */
const HOLD_MS = 300;
const SWIPE_PX = 48;
const INTERACTIVE = "button, a, input, select, textarea, audio, [role='dialog'], [data-interactive]";

const CSS = `
@keyframes recap-bar { from { transform: scaleX(0) } to { transform: scaleX(1) } }
@keyframes recap-in { from { opacity: 0; transform: translateY(18px) scale(.97) } to { opacity: 1; transform: none } }
@keyframes recap-drift { 0%, 100% { transform: translate(0, 0) scale(1) } 50% { transform: translate(8%, -6%) scale(1.15) } }
@keyframes recap-float { 0%, 100% { transform: translateY(0) } 50% { transform: translateY(-6px) } }
.recap-in > * { animation: recap-in .6s cubic-bezier(.2,.8,.2,1) both }
.recap-in > *:nth-child(2) { animation-delay: .12s }
.recap-in > *:nth-child(3) { animation-delay: .24s }
.recap-in > *:nth-child(4) { animation-delay: .36s }
.recap-in > *:nth-child(n+5) { animation-delay: .48s }
.recap-blob { animation: recap-drift 11s ease-in-out infinite }
.recap-float { animation: recap-float 4s ease-in-out infinite }
@media (prefers-reduced-motion: reduce) {
    .recap-in > *, .recap-blob, .recap-float { animation: none }
}
`;

function reducedMotion(): boolean {
    return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}

export function StoryPlayer({
    slides,
    labels,
    onClose,
    locked = false
}: {
    slides: readonly Slide[];
    labels: PlayerLabels;
    onClose: () => void;
    /** A dialog is open over the story: it stops, and the keys are the dialog's. */
    locked?: boolean;
}) {
    const [at, setAt] = useState(0);
    const [held, setHeld] = useState(false);
    const [stopped, setStopped] = useState(false);
    const [still, setStill] = useState(false);
    const press = useRef<{ x: number; time: number } | null>(null);
    const index = Math.min(at, slides.length - 1);
    const slide = slides[index];

    const next = () => setAt((value) => Math.min(value + 1, slides.length - 1));
    const previous = () => setAt((value) => Math.max(Math.min(value, slides.length - 1) - 1, 0));

    useEffect(() => setStill(reducedMotion()), []);

    useEffect(() => {
        if (locked) return;
        const onKey = (event: KeyboardEvent): void => {
            if (event.key === "Escape") return onClose();
            const onControl = event.target instanceof Element && event.target.closest(INTERACTIVE);
            if (event.key === "ArrowRight" || (event.key === " " && !onControl)) {
                event.preventDefault();
                next();
            } else if (event.key === "ArrowLeft") {
                previous();
            }
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    });

    if (!slide) return null;

    const down = (event: PointerEvent): void => {
        if ((event.target as Element).closest(INTERACTIVE)) return;
        press.current = { x: event.clientX, time: Date.now() };
        setHeld(true);
    };
    const up = (event: PointerEvent): void => {
        const started = press.current;
        press.current = null;
        setHeld(false);
        if (!started) return;
        const moved = event.clientX - started.x;
        if (Math.abs(moved) >= SWIPE_PX) return moved < 0 ? next() : previous();
        if (Date.now() - started.time >= HOLD_MS) return;
        const box = event.currentTarget.getBoundingClientRect();
        if (event.clientX - box.left < box.width / 3) previous();
        else next();
    };
    const paused = held || stopped || locked;
    const control =
        "flex size-9 shrink-0 items-center justify-center rounded-full bg-white/10 text-white outline-none hover:bg-white/20 focus-visible:ring-2 focus-visible:ring-white disabled:opacity-30";

    // On the body, so no transformed ancestor of the app frame can box the full screen in.
    return createPortal(
        <section
            aria-label={labels.story}
            className="fixed inset-0 z-50 flex touch-pan-y select-none justify-center overflow-hidden text-white transition-[background] duration-700"
            style={{ background: `linear-gradient(160deg, ${slide.colors[0]}, ${slide.colors[1]})` }}
        >
            <style>{CSS}</style>
            <div aria-hidden className="recap-blob absolute -start-24 -top-24 size-[28rem] rounded-full bg-white/10 blur-3xl" />
            <div
                aria-hidden
                className="recap-blob absolute -bottom-32 -end-24 size-[32rem] rounded-full bg-black/25 blur-3xl"
                style={{ animationDelay: "-5s" }}
            />
            <div className="relative flex h-full w-full max-w-md flex-col pb-[env(safe-area-inset-bottom)] pt-[env(safe-area-inset-top)]">
                <div className="flex gap-1 px-4 pt-3" role="img" aria-label={labels.progress(index + 1, slides.length)}>
                    {slides.map((one, position) => (
                        <span key={one.id} className="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-white/25">
                            <span
                                key={position === index ? `on-${index}` : "off"}
                                className="block h-full origin-left bg-white"
                                style={
                                    position === index && !still && !one.stays
                                        ? {
                                              animation: `recap-bar ${SLIDE_MS}ms linear forwards`,
                                              animationPlayState: paused ? "paused" : "running"
                                          }
                                        : { transform: `scaleX(${position <= index ? 1 : 0})` }
                                }
                                onAnimationEnd={position === index ? next : undefined}
                            />
                        </span>
                    ))}
                </div>
                <div className="flex flex-wrap justify-end gap-2 px-4 pt-3">
                    {still || slide.stays ? null : (
                        <button
                            type="button"
                            className={control}
                            aria-label={stopped ? labels.play : labels.pause}
                            onClick={() => setStopped((value) => !value)}
                        >
                            {stopped ? <Play className="size-4" aria-hidden /> : <Pause className="size-4" aria-hidden />}
                        </button>
                    )}
                    <button type="button" className={control} aria-label={labels.close} onClick={onClose}>
                        <X className="size-5" aria-hidden />
                    </button>
                </div>
                <div
                    className="flex min-h-0 flex-1 cursor-pointer flex-col overflow-y-auto overscroll-contain px-6 py-4"
                    onPointerDown={down}
                    onPointerUp={up}
                    onPointerCancel={() => {
                        press.current = null;
                        setHeld(false);
                    }}
                >
                    <div key={slide.id} aria-live="polite" className="recap-in my-auto flex min-w-0 flex-col items-center gap-4 text-center">
                        {slide.node}
                    </div>
                </div>
                <div className="flex justify-between px-4 pb-3">
                    <button type="button" className={control} aria-label={labels.previous} disabled={index === 0} onClick={previous}>
                        <ChevronLeft className="size-5" aria-hidden />
                    </button>
                    <button
                        type="button"
                        className={control}
                        aria-label={labels.next}
                        disabled={index === slides.length - 1}
                        onClick={next}
                    >
                        <ChevronRight className="size-5" aria-hidden />
                    </button>
                </div>
            </div>
        </section>,
        document.body
    );
}
