"use client";

/**
 * A presentation that is on a TV, on either side of it: the TV's page draws the
 * slide full screen, the presenter view draws the same one small beside the
 * next. Both move through it with the same steps.
 */

import { cn } from "@polaris/ui";
import dynamic from "next/dynamic";
import * as deck from "@/lib/office/deck";
import { useDeckImages } from "./use-deck-images";
import * as motion from "@/lib/office/slide-motion";
import type { ShowDeck } from "@/lib/tv/show/deck-types";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
    restingStates,
    ShowStage,
    STILL,
    useShowPlan,
    type SlideMotion
} from "@/app/(app)/office/p/[id]/show-stage";
import { SlideDrawing, SlideLookProvider } from "@/app/(app)/office/p/[id]/slide-canvas";

/** Canvas drawing: only in the browser, and only once a .pptx is shown. */
const SlideThumb = dynamic(async () => (await import("@polaris/genoffice-slides/slide")).SlideThumb, {
    ssr: false
});

export type DeckMove =
    | { readonly command: "next" | "previous" }
    | { readonly command: "goto"; readonly page: number };

export interface DeckShow {
    readonly total: number;
    /** Where one command takes the show; `total` is the end screen. */
    move: (at: motion.ShowAt, to: DeckMove) => motion.ShowAt;
    /** A slide as it stands, `played` steps of its animations done. */
    arriving: (slide: number) => motion.ShowAt;
    /** Whether the next press plays a step of this slide rather than turning it. */
    stepsLeft: (at: motion.ShowAt) => boolean;
    deck: ShowDeck | null;
    images: Map<string, HTMLImageElement>;
    office: {
        bySlide: ReadonlyMap<string, readonly deck.Box[]>;
        motionOf: (slideId: string) => SlideMotion;
        lookOf: (slideId: string) => deck.SlideLook;
    };
}

export function useDeckShow(shown: ShowDeck | null): DeckShow {
    const office = useMemo(() => {
        const own = shown?.type === "office" ? shown : null;
        const bySlide = new Map(own?.boxes ?? []);
        const transitions = new Map(own?.transitions ?? []);
        const animations = new Map(own?.animations ?? []);
        const motions = new Map<string, SlideMotion>();
        for (const slide of own?.slides ?? []) {
            motions.set(slide.id, {
                transition: motion.readTransition(transitions.get(slide.id) ?? undefined),
                animations: motion.liveAnimations(
                    motion.readAnimations(animations.get(slide.id) ?? undefined),
                    bySlide.get(slide.id) ?? []
                )
            });
        }
        const theme = deck.readTheme(new Map(own?.theme ?? []));
        const backgrounds = new Map(own?.backgrounds ?? []);
        return {
            slides: own?.slides ?? [],
            bySlide,
            motionOf: (slideId: string) => motions.get(slideId) ?? STILL,
            lookOf: (slideId: string) => deck.lookOf(theme, backgrounds, slideId)
        };
    }, [shown]);
    const plan = useShowPlan(office.slides, office.motionOf);
    const total = shown?.slides.length ?? 0;
    const images = useDeckImages(shown?.type === "pptx" ? shown.slides : null);

    const arriving = useCallback(
        (slide: number) => motion.showAt(Math.max(0, Math.min(slide, total)), plan),
        [plan, total]
    );
    const move = useCallback(
        (at: motion.ShowAt, to: DeckMove) =>
            to.command === "goto"
                ? arriving(to.page - 1)
                : motion.stepShow(at, to.command, total, plan),
        [arriving, total, plan]
    );
    const stepsLeft = useCallback((at: motion.ShowAt) => at.played < plan(at.slide).count, [plan]);

    return { total, move, arriving, stepsLeft, deck: shown, images, office };
}

/** The slide at `at`, as large as the box it is put in allows. `moving` plays
 *  its transition and animations; without it the slide is drawn at rest. */
export function DeckSlide({
    show,
    at,
    moving = false,
    end
}: {
    show: DeckShow;
    at: motion.ShowAt;
    moving?: boolean;
    /** What the black screen after the last slide says. */
    end: string;
}) {
    const box = useRef<HTMLDivElement | null>(null);
    const [size, setSize] = useState({ width: 0, height: 0 });
    useEffect(() => {
        const one = box.current;
        if (!one) return;
        const measure = (): void => setSize({ width: one.clientWidth, height: one.clientHeight });
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(one);
        return () => observer.disconnect();
    }, []);

    const shown = show.deck;
    const page = shown?.type === "pptx" ? shown.slides[0] : undefined;
    const ratio = page && page.heightPx > 0 ? page.widthPx / page.heightPx : 16 / 9;
    const width = Math.floor(Math.min(size.width, size.height * ratio));

    const draw = () => {
        if (!shown || at.slide >= show.total) return null;
        if (shown.type === "pptx") {
            return width > 0 ? (
                <SlideThumb slide={shown.slides[at.slide]!} images={show.images} width={width} />
            ) : null;
        }
        const slide = shown.slides[at.slide]!;
        const { bySlide, motionOf } = show.office;
        return (
            <SlideLookProvider lookOf={show.office.lookOf}>
                {moving ? (
                    <ShowStage slides={shown.slides} bySlide={bySlide} motionOf={motionOf} at={at} />
                ) : (
                    <SlideDrawing
                        boxes={bySlide.get(slide.id) ?? []}
                        slideId={slide.id}
                        states={restingStates(motionOf(slide.id), at.played)}
                    />
                )}
            </SlideLookProvider>
        );
    };

    return (
        <div ref={box} className="flex size-full min-h-0 min-w-0 items-center justify-center">
            {shown && at.slide >= show.total ? (
                <div
                    className="flex items-center justify-center bg-black px-2 text-center text-white"
                    style={{ width: width || "100%", aspectRatio: String(ratio) }}
                >
                    {end}
                </div>
            ) : (
                <div
                    // Small in the presenter view, where a white slide on a light theme
                    // needs an edge; full screen on the TV, where it has none.
                    className={cn(
                        "relative overflow-hidden bg-white",
                        !moving && "rounded-md border border-border"
                    )}
                    style={{ width: width || "100%", aspectRatio: String(ratio) }}
                >
                    {draw()}
                </div>
            )}
        </div>
    );
}
