"use client";

/**
 * The deck, presented.
 *
 * Shaped after what reveal.js, Google Slides and PowerPoint's slide show agree
 * on: the whole screen (the Fullscreen API, and leaving it ends the show), a
 * click or the arrows to go on, Home and End, a swipe on a phone, the pointer
 * and the controls out of the way until the mouse moves, and a black "end of
 * the presentation" after the last slide rather than the show stopping dead.
 */

import * as core from "@polaris/core";
import * as deck from "@/lib/office/deck";
import * as motion from "@/lib/office/slide-motion";
import { ShowStage, STILL, useShowPlan, type SlideMotion } from "./show-stage";
import { ShowButton } from "@/components/slides-show/show-button";
import { clearWindowControls, cn, matchShortcut, windowControlsBand } from "@polaris/ui";
import { useShowSurface, useSwipeTurn } from "@/components/slides-show/use-show-surface";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { ChevronLeft, ChevronRight, Maximize, Minimize, X } from "lucide-react";
import { useCallback, useRef, useState } from "react";

const KEYS = [
    "viewer.nextSlide",
    "viewer.previousSlide",
    "viewer.firstSlide",
    "viewer.lastSlide"
] as const;

/** Where a show goes next, as the presenter view and the audience window
 *  tell each other. */
export type ShowStep = "next" | "previous" | "first" | "last";

export function Present({
    slides,
    bySlide,
    motionOf = stillMotion,
    from,
    onClose,
    driven
}: {
    slides: readonly deck.Slide[];
    bySlide: ReadonlyMap<string, readonly deck.Box[]>;
    /** Each slide's transition and animations. */
    motionOf?: (slideId: string) => SlideMotion;
    from: number;
    onClose: () => void;
    /** A show whose place is decided elsewhere - the audience window, which
     *  the presenter view turns. `at` is where it is, and every press here is
     *  asked of `go` instead of moving the show itself. */
    driven?: { at: motion.ShowAt; go: (step: ShowStep) => void };
}) {
    const t = useTranslations("office");
    const [surface, setSurface] = useState<HTMLDivElement | null>(null);
    const plan = useShowPlan(slides, motionOf);
    // One past the last slide is the end screen.
    const [own, setOwn] = useState<motion.ShowAt>(() =>
        motion.showAt(Math.max(0, Math.min(from, slides.length - 1)), plan)
    );
    const place = driven
        ? { slide: Math.min(driven.at.slide, slides.length), played: driven.at.played }
        : own;
    const at = place.slide;
    const drive = useRef(driven);
    drive.current = driven;
    const step = useCallback(
        (to: ShowStep): void => {
            if (drive.current) return drive.current.go(to);
            setOwn((one) => motion.stepShow(one, to, slides.length, plan));
        },
        [slides.length, plan]
    );
    const ended = at >= slides.length;
    const slide = slides[at];

    const close = useRef(onClose);
    close.current = onClose;
    const next = useCallback(() => {
        if (at >= slides.length && !drive.current) close.current();
        else step("next");
    }, [at, slides.length, step]);
    const previous = useCallback(() => step("previous"), [step]);

    const { controls, wake, full, canFull, toggleFull } = useShowSurface(surface, onClose);
    const swipe = useSwipeTurn(next, previous);

    return (
        <div
            ref={setSurface}
            role="dialog"
            aria-modal="true"
            aria-label={t("slides.presenting")}
            tabIndex={-1}
            onKeyDown={(event) => {
                // Its own keys, never the editor's underneath.
                event.stopPropagation();
                if (event.key === "Escape") {
                    event.preventDefault();
                    onClose();
                    return;
                }
                // A modifier going down is not a key pressed yet.
                if (!core.bindingOfEvent(event)) return;
                const action = matchShortcut(event, KEYS);
                // On the end screen any key but a way back leaves, as in
                // PowerPoint.
                if (ended && (action === null || action === "viewer.nextSlide")) {
                    event.preventDefault();
                    if (driven) next();
                    else onClose();
                    return;
                }
                switch (action) {
                    case "viewer.nextSlide":
                        next();
                        break;
                    case "viewer.previousSlide":
                        previous();
                        break;
                    case "viewer.firstSlide":
                        step("first");
                        break;
                    case "viewer.lastSlide":
                        step("last");
                        break;
                    default:
                        return;
                }
                event.preventDefault();
            }}
            onPointerMove={wake}
            onPointerDown={swipe.onPointerDown}
            onPointerUp={swipe.onPointerUp}
            onClick={(event) => {
                if (event.button === 0 && !swipe.swiped.current) next();
            }}
            className={cn(
                clearWindowControls("fixed inset-0 z-50"),
                "flex safe-p-0 touch-none select-none flex-col bg-black text-white outline-none",
                !controls && "cursor-none"
            )}
        >
            <div aria-hidden className={windowControlsBand("bg-black")} />
            <div className="flex min-h-0 flex-1 items-center justify-center [container-type:size]">
                {ended ? (
                    <div className="flex flex-col items-center gap-2 text-center">
                        <p className="text-[15px] font-medium">{t("slides.endOfShow")}</p>
                        <p className="text-[13px] text-white/60">{t("slides.endHint")}</p>
                    </div>
                ) : (
                    <div
                        className="relative aspect-video overflow-hidden bg-white"
                        style={{ width: "min(100cqw, calc(100cqh * 16 / 9))" }}
                    >
                        {slide ? (
                            <ShowStage
                                slides={slides}
                                bySlide={bySlide}
                                motionOf={motionOf}
                                at={place}
                            />
                        ) : null}
                    </div>
                )}
            </div>

            <div
                // The controls fade with the pointer; a press on them is never
                // a press on the slide.
                onClick={(event) => event.stopPropagation()}
                className={cn(
                    "absolute bottom-[calc(0.75rem+var(--safe-bottom))] start-[calc(0.75rem+var(--safe-start))] flex items-center gap-1 rounded-lg bg-black/70 p-1 transition-opacity",
                    controls ? "opacity-100" : "pointer-events-none opacity-0"
                )}
            >
                <ShowButton
                    label={t("slides.previous")}
                    disabled={at === 0 && place.played <= motion.arrived(plan(0))}
                    onClick={previous}
                >
                    <ChevronLeft className="size-4 shrink-0" aria-hidden />
                </ShowButton>
                <span
                    className="min-w-14 px-1 text-center text-[12px] tabular-nums text-white/80"
                    aria-live="polite"
                >
                    {t("slides.counter", {
                        at: Math.min(at + 1, slides.length),
                        total: slides.length
                    })}
                </span>
                <ShowButton label={t("slides.next")} onClick={next}>
                    <ChevronRight className="size-4 shrink-0" aria-hidden />
                </ShowButton>
                {canFull ? (
                    <ShowButton
                        label={full ? t("slides.exitFullScreen") : t("slides.fullScreen")}
                        onClick={toggleFull}
                    >
                        {full ? (
                            <Minimize className="size-4 shrink-0" aria-hidden />
                        ) : (
                            <Maximize className="size-4 shrink-0" aria-hidden />
                        )}
                    </ShowButton>
                ) : null}
                <ShowButton label={t("slides.stopPresenting")} onClick={onClose}>
                    <X className="size-4 shrink-0" aria-hidden />
                </ShowButton>
            </div>
        </div>
    );
}

function stillMotion(): SlideMotion {
    return STILL;
}
