"use client";

/**
 * The full-screen, tap-through player: progress bars, next and previous by tap,
 * swipe, arrows or space, pause while held, Escape to leave. A slide advances by
 * itself when its bar fills, which never happens for somebody who asked for less
 * motion - they move on when they choose to.
 *
 * A dialog, so the page under it is out of reach while it plays: the keyboard
 * and a screen reader stay on the story.
 */

import * as ui from "@polaris/ui";
import { ChevronLeft, ChevronRight, Pause, Play, X } from "lucide-react";
import {
    createContext,
    useContext,
    useEffect,
    useRef,
    useState,
    type PointerEvent,
    type ReactNode
} from "react";

export interface Slide {
    readonly id: string;
    /** Two colors the stage fades between for this slide. */
    readonly colors: readonly [string, string];
    readonly node: ReactNode;
    /** Stays until moved on by hand: something on it has to be pressed or read at length. */
    readonly stays?: boolean;
    /** Its parts arrive one after another, for a slide that reveals something. */
    readonly reveals?: boolean;
}

const HoldContext = createContext<(held: boolean) => void>(() => undefined);

/** Stops the slide this is drawn on from moving on by itself while `reading`. */
export function useHoldSlide(reading: boolean): void {
    const hold = useContext(HoldContext);
    useEffect(() => {
        if (!reading) return;
        hold(true);
        return () => hold(false);
    }, [reading, hold]);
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
const INTERACTIVE = "button, a, input, select, textarea, audio, [data-interactive]";

const CSS = `
@keyframes recap-bar { from { transform: scaleX(0) } to { transform: scaleX(1) } }
@keyframes recap-in { from { opacity: 0; transform: translateY(18px) scale(.97) } to { opacity: 1; transform: none } }
@keyframes recap-float { 0%, 100% { transform: translateY(0) } 50% { transform: translateY(-6px) } }
.recap-in > * { animation: recap-in .6s cubic-bezier(.2,.8,.2,1) both }
.recap-in > *:nth-child(2) { animation-delay: .12s }
.recap-in > *:nth-child(3) { animation-delay: .24s }
.recap-in > *:nth-child(4) { animation-delay: .36s }
.recap-in > *:nth-child(n+5) { animation-delay: .48s }
.recap-float { animation: recap-float 4s ease-in-out infinite }
@media (prefers-reduced-motion: reduce) {
    .recap-in > *, .recap-float { animation: none }
}
`;

function reducedMotion(): boolean {
    return (
        typeof window !== "undefined" &&
        window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true
    );
}

export function StoryPlayer({
    slides,
    labels,
    onClose,
    notice,
    locked = false
}: {
    slides: readonly Slide[];
    labels: PlayerLabels;
    onClose: () => void;
    /** Said over the story, such as an action that failed. */
    notice?: string;
    /** A dialog is open over the story: it stops, and the keys are the dialog's. */
    locked?: boolean;
}) {
    const [at, setAt] = useState(0);
    const [held, setHeld] = useState(false);
    const [stopped, setStopped] = useState(false);
    const [still, setStill] = useState(false);
    const [reading, setReading] = useState(false);
    const stage = useRef<HTMLDivElement>(null);
    const press = useRef<{ x: number; time: number } | null>(null);
    const index = Math.min(at, slides.length - 1);
    const slide = slides[index];

    const next = () => setAt((value) => Math.min(value + 1, slides.length - 1));
    const previous = () => setAt((value) => Math.max(Math.min(value, slides.length - 1) - 1, 0));

    useEffect(() => setStill(reducedMotion()), []);

    useEffect(() => {
        if (locked) return;
        const onKey = (event: KeyboardEvent): void => {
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
        if (event.button !== 0 || (event.target as Element).closest(INTERACTIVE)) return;
        event.currentTarget.setPointerCapture(event.pointerId);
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
    const paused = held || stopped || locked || reading;
    const control =
        "flex size-11 shrink-0 items-center justify-center rounded-full bg-white/10 text-white outline-none hover:bg-white/20 focus-visible:ring-2 focus-visible:ring-white disabled:opacity-30";

    return (
        <ui.Dialog open onOpenChange={(open) => !open && !locked && onClose()}>
            <ui.DialogContent
                ref={stage}
                phone="keep"
                showClose={false}
                aria-describedby={undefined}
                className="inset-0 flex h-dvh max-h-none w-full max-w-none translate-x-0 translate-y-0 touch-pan-y select-none justify-center overflow-hidden rounded-none border-0 p-0 text-white shadow-none outline-none transition-[background] duration-700"
                style={{
                    background: `linear-gradient(160deg, ${slide.colors[0]}, ${slide.colors[1]})`
                }}
                // On the story itself rather than its first button, so space moves on.
                onOpenAutoFocus={(event) => {
                    event.preventDefault();
                    stage.current?.focus();
                }}
            >
                <ui.DialogTitle className="sr-only">{labels.story}</ui.DialogTitle>
                <style>{CSS}</style>
                <div className="relative flex h-full w-full max-w-md flex-col pb-[var(--safe-bottom)] pt-[var(--safe-top)]">
                    <div
                        className="flex gap-1 px-4 pt-3"
                        role="img"
                        aria-label={labels.progress(index + 1, slides.length)}
                    >
                        {slides.map((one, position) => (
                            <span
                                key={one.id}
                                className="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-white/25"
                            >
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
                        {still || slide.stays || reading ? null : (
                            <button
                                type="button"
                                className={control}
                                aria-label={stopped ? labels.play : labels.pause}
                                onClick={() => setStopped((value) => !value)}
                            >
                                {stopped ? (
                                    <Play className="size-4" aria-hidden />
                                ) : (
                                    <Pause className="size-4" aria-hidden />
                                )}
                            </button>
                        )}
                        <button
                            type="button"
                            className={control}
                            aria-label={labels.close}
                            onClick={onClose}
                        >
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
                        <div
                            key={slide.id}
                            aria-live="polite"
                            className={ui.cn(
                                "my-auto flex min-w-0 flex-col items-center gap-4 text-center",
                                slide.reveals && "recap-in"
                            )}
                        >
                            <HoldContext.Provider value={setReading}>
                                {slide.node}
                            </HoldContext.Provider>
                        </div>
                    </div>
                    {notice ? (
                        <p
                            role="alert"
                            className="mx-4 mb-2 rounded-lg bg-background p-3 text-center text-sm text-danger"
                        >
                            {notice}
                        </p>
                    ) : null}
                    <div className="flex justify-between px-4 pb-3">
                        <button
                            type="button"
                            className={control}
                            aria-label={labels.previous}
                            disabled={index === 0}
                            onClick={previous}
                        >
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
            </ui.DialogContent>
        </ui.Dialog>
    );
}
