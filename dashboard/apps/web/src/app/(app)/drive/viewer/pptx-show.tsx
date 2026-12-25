"use client";

/**
 * A .pptx presented: the whole screen, black around the slide, the pointer and
 * the controls gone until the mouse moves, driven by the keyboard, a presenter
 * remote, a click or a swipe, with an on-screen laser pointer.
 *
 * A dialog of its own over the file viewer's, so focus stays inside it and
 * Escape leaves the show without closing the file.
 */

import dynamic from "next/dynamic";
import { useEffect, useRef, useState } from "react";
import type { RenderSlide } from "@polaris/pptx-render";
import { ShowButton } from "@/components/slides-show/show-button";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    cn,
    Dialog,
    DialogContent,
    DialogTitle,
    matchShortcut,
    windowControlsBand
} from "@polaris/ui";
import { leavesEnd, showCommand, startShow, stepShow, type ShowCommand } from "./pptx-show-state";
import { ChevronLeft, ChevronRight, Maximize, Minimize, Pointer, X } from "lucide-react";
import { useShowSurface, useSwipeTurn } from "@/components/slides-show/use-show-surface";

const SlideThumb = dynamic(
    async () => (await import("@polaris/genoffice-slides/slide")).SlideThumb,
    {
        ssr: false
    }
);

/** The slide shortcuts an account can move to other keys. */
const SHORTCUTS: Readonly<Record<string, ShowCommand>> = {
    "viewer.nextSlide": { kind: "next" },
    "viewer.previousSlide": { kind: "previous" },
    "viewer.firstSlide": { kind: "first" },
    "viewer.lastSlide": { kind: "last" }
};
const SHORTCUT_IDS = Object.keys(SHORTCUTS);

export function PptxShow({
    slides,
    images,
    from,
    onClose
}: {
    slides: readonly RenderSlide[];
    images: Map<string, HTMLImageElement>;
    from: number;
    /** Told the slide the show was left on. */
    onClose: (at: number) => void;
}) {
    const t = useTranslations("driveViewer");
    const total = slides.length;
    const [state, setState] = useState(() => startShow(from, total));
    // Read by presses that arrive faster than a render - a held remote button.
    const latest = useRef(state);
    const [surface, setSurface] = useState<HTMLDivElement | null>(null);
    const [stage, setStage] = useState<HTMLDivElement | null>(null);
    const [size, setSize] = useState({ width: 0, height: 0 });
    const dot = useRef<HTMLSpanElement | null>(null);
    const pointer = useRef<{ x: number; y: number } | null>(null);

    const leave = (): void => onClose(Math.min(latest.current.index, total - 1));
    const run = (command: ShowCommand): void => {
        const next = stepShow(latest.current, command, total);
        if (next === "exit") return leave();
        latest.current = next;
        setState(next);
    };

    const { controls, wake, full, canFull, toggleFull } = useShowSurface(surface, leave);
    // A finger dragging the laser around is pointing, not turning.
    const swipe = useSwipeTurn(
        () => {
            if (!latest.current.laser) run({ kind: "next" });
        },
        () => {
            if (!latest.current.laser) run({ kind: "previous" });
        }
    );

    useEffect(() => {
        if (!stage) return;
        const measure = (): void =>
            setSize({ width: stage.clientWidth, height: stage.clientHeight });
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(stage);
        return () => observer.disconnect();
    }, [stage]);

    /** Moved by hand rather than through state: a pointer reports every frame. */
    const place = (): void => {
        const one = dot.current;
        if (!one || !pointer.current) return;
        one.style.transform = `translate(${pointer.current.x - 6}px, ${pointer.current.y - 6}px)`;
        one.style.opacity = "1";
    };

    const first = slides[0]!;
    const ratio = first.heightPx > 0 ? first.widthPx / first.heightPx : 16 / 9;
    const width = Math.floor(Math.min(size.width, size.height * ratio));
    const ended = state.index >= total;
    const slide = slides[state.index];

    return (
        <Dialog open onOpenChange={(open) => !open && leave()}>
            <DialogContent
                ref={setSurface}
                showClose={false}
                phone="keep"
                swipeToClose={false}
                aria-describedby={undefined}
                tabIndex={-1}
                onOpenAutoFocus={(event) => event.preventDefault()}
                className={cn(
                    "inset-0 flex h-dvh max-h-none w-screen max-w-none translate-x-0 translate-y-0 transform-none touch-none select-none flex-col overflow-hidden rounded-none border-0 bg-black p-0 safe-p-0 text-white outline-none",
                    (!controls || state.laser) && "cursor-none"
                )}
                onKeyDown={(event) => {
                    // Its own keys: not the viewer's underneath, and not the file
                    // list stepping to the next file.
                    event.stopPropagation();
                    // A focused control keeps its own Enter and Space.
                    if (
                        event.target instanceof HTMLButtonElement &&
                        (event.key === "Enter" || event.key === " ")
                    )
                        return;
                    // The account's own keys first, then the ones a remote sends.
                    const moved = matchShortcut(event, SHORTCUT_IDS);
                    const command = moved ? SHORTCUTS[moved]! : showCommand(event);
                    if (latest.current.index >= total && leavesEnd(event, command)) {
                        event.preventDefault();
                        leave();
                        return;
                    }
                    if (!command) return;
                    event.preventDefault();
                    run(command);
                }}
                onPointerMove={(event) => {
                    wake();
                    pointer.current = { x: event.clientX, y: event.clientY };
                    place();
                }}
                onPointerDown={swipe.onPointerDown}
                onPointerUp={swipe.onPointerUp}
                onTouchStart={(event) => event.stopPropagation()}
                onTouchEnd={(event) => event.stopPropagation()}
                onClick={(event) => {
                    event.stopPropagation();
                    if (event.button === 0 && !swipe.swiped.current) run({ kind: "next" });
                }}
            >
                <div aria-hidden className={windowControlsBand("bg-black")} />
                <DialogTitle className="sr-only">{t("pptx.showTitle")}</DialogTitle>
                <div ref={setStage} className="flex min-h-0 flex-1 items-center justify-center">
                    {ended ? (
                        <div className="flex flex-col items-center gap-2 px-4 text-center">
                            <p className="text-[15px] font-medium">{t("pptx.endOfShow")}</p>
                            <p className="text-[13px] text-white/60">{t("pptx.endHint")}</p>
                        </div>
                    ) : width > 0 && slide ? (
                        <div
                            className="overflow-hidden bg-white"
                            style={{ width, aspectRatio: String(ratio) }}
                        >
                            <SlideThumb slide={slide} images={images} width={width} />
                        </div>
                    ) : null}
                </div>

                {state.blank ? (
                    <div
                        role="img"
                        aria-label={t(
                            state.blank === "black" ? "pptx.blackScreen" : "pptx.whiteScreen"
                        )}
                        className={cn(
                            "absolute inset-0",
                            state.blank === "black" ? "bg-black" : "bg-white"
                        )}
                    />
                ) : null}

                <div
                    // The controls fade with the pointer; a press on them is never
                    // a press on the slide.
                    onClick={(event) => {
                        event.stopPropagation();
                        // A pointer press hands the keys back to the show, so the
                        // remote's Enter turns the slide rather than this button.
                        if (event.detail > 0) surface?.focus();
                    }}
                    onPointerDown={(event) => event.stopPropagation()}
                    className={cn(
                        "absolute bottom-[calc(0.75rem+var(--safe-bottom))] start-[calc(0.75rem+var(--safe-start))] flex max-w-[calc(100%-1.5rem-var(--safe-left)-var(--safe-right))] items-center gap-1 rounded-lg bg-black/70 p-1 transition-opacity focus-within:opacity-100",
                        controls ? "opacity-100" : "pointer-events-none opacity-0"
                    )}
                >
                    <ShowButton
                        label={t("pptx.previousSlide")}
                        disabled={state.index === 0}
                        onClick={() => run({ kind: "previous" })}
                    >
                        <ChevronLeft className="size-4 shrink-0" aria-hidden />
                    </ShowButton>
                    <span
                        className="min-w-14 px-1 text-center text-[12px] tabular-nums text-white/80"
                        aria-live="polite"
                    >
                        {Math.min(state.index + 1, total)} / {total}
                    </span>
                    <ShowButton label={t("pptx.nextSlide")} onClick={() => run({ kind: "next" })}>
                        <ChevronRight className="size-4 shrink-0" aria-hidden />
                    </ShowButton>
                    <ShowButton
                        label={t("pptx.laser")}
                        pressed={state.laser}
                        onClick={() => run({ kind: "laser" })}
                    >
                        <Pointer className="size-4 shrink-0" aria-hidden />
                    </ShowButton>
                    {canFull ? (
                        <ShowButton
                            label={t(full ? "pptx.exitFullScreen" : "pptx.fullScreen")}
                            onClick={toggleFull}
                        >
                            {full ? (
                                <Minimize className="size-4 shrink-0" aria-hidden />
                            ) : (
                                <Maximize className="size-4 shrink-0" aria-hidden />
                            )}
                        </ShowButton>
                    ) : null}
                    <ShowButton label={t("pptx.endShow")} onClick={leave}>
                        <X className="size-4 shrink-0" aria-hidden />
                    </ShowButton>
                </div>

                {state.laser ? (
                    <span
                        ref={(node) => {
                            dot.current = node;
                            place();
                        }}
                        data-laser=""
                        aria-hidden
                        style={{ left: 0, top: 0 }}
                        className="pointer-events-none fixed size-3 rounded-full bg-red-500 opacity-0 shadow-[0_0_10px_4px_rgba(239,68,68,0.6)]"
                    />
                ) : null}
            </DialogContent>
        </Dialog>
    );
}
