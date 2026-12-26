"use client";

/**
 * The presenter view: what the person giving the talk sees while the room sees
 * the slide.
 *
 * What PowerPoint's presenter view, Google Slides' speaker notes window and
 * reveal.js' speaker view agree on: the slide being shown, the next one, the
 * notes in type the presenter can read from a step back (larger or smaller with
 * a press), the time since the talk began - paused and started again with a
 * press - and the slide counter. The slide itself goes to an audience window
 * opened from here and dragged onto the projector (`show-channel.ts`); both
 * turn together whichever is pressed.
 */

import * as deck from "@/lib/office/deck";
import * as motion from "@/lib/office/slide-motion";
import type { ShowStep } from "./present";
import { SlideDrawing } from "./slide-canvas";
import { restingStates, STILL, useShowPlan, type SlideMotion } from "./show-stage";
import { PresenterLayout } from "@/components/slides-show/presenter-layout";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    audiencePath,
    canOpenAudienceWindow,
    openShowChannel,
    type ShowChannel
} from "./show-channel";
import { MonitorUp } from "lucide-react";
import { Button } from "@polaris/ui";
import { useCallback, useEffect, useRef, useState } from "react";

export function PresenterView({
    documentId,
    slides,
    bySlide,
    notesOf,
    motionOf = stillMotion,
    from,
    audienceWindow,
    onClose
}: {
    documentId: string;
    slides: readonly deck.Slide[];
    bySlide: ReadonlyMap<string, readonly deck.Box[]>;
    notesOf: (slide: deck.Slide) => string;
    /** Each slide's transition and animations. */
    motionOf?: (slideId: string) => SlideMotion;
    from: number;
    audienceWindow: boolean;
    onClose: () => void;
}) {
    const t = useTranslations("office");
    const plan = useShowPlan(slides, motionOf);
    // One past the last slide is the end of the show.
    const [place, setPlace] = useState<motion.ShowAt>(() =>
        motion.showAt(Math.max(0, Math.min(from, slides.length - 1)), plan)
    );
    const at = place.slide;
    const [canAudience, setCanAudience] = useState(false);
    const [audienceOpen, setAudienceOpen] = useState(false);
    const channel = useRef<ShowChannel | null>(null);
    const audience = useRef<Window | null>(null);
    const close = useRef(onClose);
    close.current = onClose;
    const atNow = useRef(place);
    atNow.current = place;

    const total = slides.length;
    const ended = at >= total;
    const slide = slides[at];
    const following = slides[at + 1];

    const go = useCallback(
        (step: ShowStep): void => {
            if (step === "next" && atNow.current.slide >= total) {
                close.current();
                return;
            }
            setPlace((one) => motion.stepShow(one, step, total, plan));
        },
        [total, plan]
    );

    const goNow = useRef(go);
    goNow.current = go;

    // One channel for the whole show: a slide somebody adds meanwhile must not
    // close the audience window and open it again.
    useEffect(() => {
        setCanAudience(audienceWindow && canOpenAudienceWindow());
        const opened = openShowChannel(documentId, (one) => {
            if (one.kind === "hello") {
                setAudienceOpen(true);
                channel.current?.send({
                    kind: "at",
                    at: atNow.current.slide,
                    played: atNow.current.played
                });
            } else if (one.kind === "go") goNow.current(one.to);
        });
        channel.current = opened;
        return () => {
            opened?.send({ kind: "end" });
            opened?.close();
            channel.current = null;
        };
    }, [documentId, audienceWindow]);

    // Wherever the show moves from, the audience window follows.
    useEffect(() => {
        channel.current?.send({ kind: "at", at: place.slide, played: place.played });
    }, [place]);

    const openAudience = (): void => {
        const opened = window.open(
            audiencePath(documentId),
            `polaris-show-${documentId}`,
            "popup,width=1280,height=720"
        );
        audience.current = opened;
        if (opened) opened.focus();
    };

    return (
        <PresenterLayout
            at={at}
            total={total}
            atStart={at === 0 && place.played <= motion.arrived(plan(0))}
            notes={slide ? notesOf(slide) : ""}
            closeLabel={t("slides.stopPresenting")}
            onStep={go}
            onClose={onClose}
            actions={
                canAudience ? (
                    <Button variant="secondary" size="sm" onClick={openAudience}>
                        <MonitorUp className="size-4 shrink-0" aria-hidden />
                        <span className="max-sm:sr-only">
                            {audienceOpen
                                ? t("slides.presenter.showAudience")
                                : t("slides.presenter.openAudience")}
                        </span>
                    </Button>
                ) : null
            }
            current={
                        <div className="flex h-full w-full items-center justify-center">
                            <button
                                type="button"
                                onClick={() => go("next")}
                                aria-label={t("slides.next")}
                                className="relative aspect-video overflow-hidden rounded-lg border border-border bg-white shadow-sm"
                                style={{ width: "min(100cqw, calc(100cqh * 16 / 9))" }}
                            >
                                {ended || !slide ? (
                                    <span className="absolute inset-0 flex items-center justify-center bg-black text-[13px] text-white">
                                        {t("slides.endOfShow")}
                                    </span>
                                ) : (
                                    <SlideDrawing
                                        boxes={bySlide.get(slide.id) ?? []}
                                        slideId={slide.id}
                                        states={restingStates(motionOf(slide.id), place.played)}
                                    />
                                )}
                            </button>
                        </div>
            }
            upcoming={
                <>
                            {slide && place.played < plan(at).count ? (
                                // What the next press does: this slide's next
                                // step, as PowerPoint's presenter view shows it.
                                <SlideDrawing
                                    boxes={bySlide.get(slide.id) ?? []}
                                    slideId={slide.id}
                                    states={restingStates(motionOf(slide.id), place.played + 1)}
                                />
                            ) : following ? (
                                <SlideDrawing
                                    boxes={bySlide.get(following.id) ?? []}
                                    slideId={following.id}
                                    states={restingStates(
                                        motionOf(following.id),
                                        motion.arrived(plan(at + 1))
                                    )}
                                />
                            ) : (
                                <span className="absolute inset-0 flex items-center justify-center bg-black px-2 text-center text-[12px] text-white">
                                    {t("slides.endOfShow")}
                                </span>
                            )}
                </>
            }
        />
    );
}

function stillMotion(): SlideMotion {
    return STILL;
}
