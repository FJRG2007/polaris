"use client";

/**
 * A PowerPoint file, drawn by the engine that understands one.
 *
 * What was here before was a parser written for this viewer: it read a slide's
 * shapes and paragraphs and laid them out with absolutely positioned elements.
 * Seven hundred lines, and an approximation - no theme, no layout or master
 * inheritance, no gradient or picture fills, no charts, no tables, no text
 * measurement. A deck built from a template, which is every deck anybody is
 * handed, drew in the wrong colors at the wrong sizes, and nothing on screen
 * said so.
 *
 * The real engine was already in the repository, unused: `@polaris/pptx` parses
 * the package the way PowerPoint does and `@polaris/pptx-render` resolves a page
 * into `RenderSlide` - plain data saying exactly what to draw. Those need Node,
 * so they run on the server; this sends the bytes it already fetched and is
 * handed the pages back.
 *
 * The drawing is GenOffice's own (github.com/genspark-ai/genoffice,
 * Apache-2.0) - the same component its slides editor uses for thumbnails,
 * which is why a page here and a page there are identical. It draws to a canvas
 * and needs no bridge of any kind, so it is eighty kilobytes rather than the
 * three megabytes of the whole editor.
 *
 * Read-only. Writing a .pptx back is a separate piece of work and this claims
 * none of it.
 */

import { PptxShow } from "./pptx-show";
import dynamic from "next/dynamic";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Loading, ViewerError } from "./status";
import { useDeckImages } from "@/components/slides-show/use-deck-images";
import { Button, cn, ScrollRow, shortcutPressed } from "@polaris/ui";
import type { RenderSlide } from "@polaris/pptx-render";
import {
    ChevronLeft,
    ChevronRight,
    Maximize,
    Minimize,
    Play,
    Presentation,
    ZoomIn,
    ZoomOut
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

/** Canvas drawing, so it cannot render on the server and must not be in the
 *  bundle of a screen that never opens a presentation. */
const SlideThumb = dynamic(
    async () => (await import("@polaris/genoffice-slides/slide")).SlideThumb,
    { ssr: false, loading: () => <Loading /> }
);

/** The width the server builds pages for. The component scales whatever it is
 *  given to the width it is drawn at, so this is a resolution rather than a
 *  layout: one build serves every size the dialog takes. */
const BUILD_WIDTH = 1280;

/** How far a slide can be enlarged past the size that fits. */
const ZOOMS = [1, 1.25, 1.5, 2, 3] as const;

/** The most pixels one page's canvas holds, a 4K screen's worth. Past it the
 *  drawing is stretched: Safari leaves a canvas over its own limit blank. */
const MAX_CANVAS_PIXELS = 3840 * 2160;

/** The least height a page is given, as a share of the window, when what is
 *  around it leaves next to nothing. */
const MIN_PAGE_SHARE = 0.4;

/** The height left for the row of pages in the box that scrolls, beside
 *  everything else the viewer draws. 0 before there is a layout to read. */
function roomForPages(root: HTMLElement, track: HTMLElement): number {
    let frame: HTMLElement | null = root;
    while (frame && !/auto|scroll/.test(getComputedStyle(frame).overflowY))
        frame = frame.parentElement;
    const first = root.firstElementChild;
    const last = root.lastElementChild;
    if (!frame || frame.clientHeight === 0 || !first || !last) return 0;
    const padding = getComputedStyle(root);
    const around =
        last.getBoundingClientRect().bottom -
        first.getBoundingClientRect().top -
        track.getBoundingClientRect().height +
        (parseFloat(padding.paddingTop) || 0) +
        (parseFloat(padding.paddingBottom) || 0);
    const above =
        frame === root
            ? 0
            : root.getBoundingClientRect().top -
              frame.getBoundingClientRect().top +
              frame.scrollTop;
    return Math.max(
        Math.floor(frame.clientHeight - above - around),
        Math.floor(window.innerHeight * MIN_PAGE_SHARE)
    );
}

/** What a reader is told when nothing better is known - the bytes never arrived,
 *  or whatever answered was not this route. */
const UNREADABLE = "This presentation could not be rendered.";

/**
 * Why a build was refused, in the words the route chose.
 *
 * The route separates a presentation that is too large from one that could not
 * be read from a share that is no longer open, and it is the only thing here
 * that knows which - collapsing all three into one sentence makes an oversized
 * deck read as a broken viewer. Only a sentence it actually wrote is shown:
 * anything else answering on that path is not addressed to a reader.
 */
async function refusal(answer: Response): Promise<string> {
    try {
        const body = (await answer.json()) as { error?: unknown };
        if (typeof body.error === "string" && body.error.trim() && body.error.length <= 200)
            return body.error;
    } catch {
        // Not JSON, so not this route's answer.
    }
    return UNREADABLE;
}

export function PptxView({
    src,
    token,
    local = false
}: {
    src: string;
    token?: string;
    /** A file on this computer: drawn in the tab, never sent to the server. */
    local?: boolean;
}) {
    const t = useTranslations("driveViewer");
    const [slides, setSlides] = useState<readonly RenderSlide[] | null>(null);
    const [failed, setFailed] = useState<string | null>(null);
    const [index, setIndex] = useState(0);
    const [width, setWidth] = useState(0);
    const [room, setRoom] = useState(0);
    const trackRef = useRef<HTMLDivElement | null>(null);
    const stripRef = useRef<HTMLDivElement | null>(null);
    const indexRef = useRef(0);
    indexRef.current = index;
    const images = useDeckImages(slides);
    const [zoom, setZoom] = useState(0);
    /** The slide a presentation was started on, or null while none is running. */
    const [showing, setShowing] = useState<number | null>(null);
    const rootRef = useRef<HTMLDivElement | null>(null);
    const [full, setFull] = useState(false);
    const [canFull, setCanFull] = useState(false);

    useEffect(() => {
        setCanFull(document.fullscreenEnabled === true);
        const changed = (): void =>
            setFull(rootRef.current !== null && document.fullscreenElement === rootRef.current);
        document.addEventListener("fullscreenchange", changed);
        return () => document.removeEventListener("fullscreenchange", changed);
    }, []);

    /** Starts the show. The viewer gives back the full screen first: the show is
     *  drawn outside it, so leaving the show's own would land behind it. */
    const present = useCallback((at: number): void => {
        if (!rootRef.current || document.fullscreenElement !== rootRef.current)
            return setShowing(at);
        void document
            .exitFullscreen()
            .catch(() => undefined)
            .then(() => setShowing(at));
    }, []);

    const zoomBy = useCallback((by: number): void => {
        setZoom((now) => Math.min(Math.max(now + by, 0), ZOOMS.length - 1));
    }, []);

    useEffect(() => {
        let alive = true;
        setSlides(null);
        setFailed(null);
        setIndex(0);
        setZoom(0);
        setShowing(null);
        void (async () => {
            // Held aside rather than thrown, so what a reader sees is only ever a
            // sentence written for them: a dropped connection throws too, and its
            // message is about sockets.
            let refused = UNREADABLE;
            try {
                const file = await fetch(src);
                if (!file.ok) throw new Error("read failed");
                if (local) {
                    const { renderPptxDeck } = await import("@/lib/office/pptx-deck");
                    const drawn = await renderPptxDeck(
                        new Uint8Array(await file.arrayBuffer()),
                        BUILD_WIDTH
                    );
                    if (alive) setSlides(drawn.slides);
                    return;
                }
                const query = new URLSearchParams({ w: String(BUILD_WIDTH) });
                if (token) query.set("t", token);
                const built = await fetch(`/api/drive/slides?${query.toString()}`, {
                    method: "POST",
                    body: await file.arrayBuffer()
                });
                if (!built.ok) {
                    refused = await refusal(built);
                    throw new Error("render failed");
                }
                const answer = (await built.json()) as { slides?: RenderSlide[] };
                if (alive) setSlides(answer.slides ?? []);
            } catch {
                if (alive) setFailed(refused);
            }
        })();
        return () => {
            alive = false;
        };
    }, [src, token, local]);

    // One measurement drives the deck: the pages are built once and drawn at
    // whatever width the dialog settles on. The height left beside the toolbar
    // and the strip is read too, so a page never pushes them off the screen.
    useEffect(() => {
        const track = trackRef.current;
        const root = rootRef.current;
        if (!track || !root) return;
        const measure = (): void => {
            if (track.clientWidth > 0) setWidth(track.clientWidth);
            setRoom(roomForPages(root, track) || window.innerHeight * 0.75);
        };
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(track);
        observer.observe(root);
        window.addEventListener("resize", measure);
        return () => {
            observer.disconnect();
            window.removeEventListener("resize", measure);
        };
    }, [slides, full]);

    /** Moves the track to a page; a swipe lands in `onScroll` instead. */
    const goTo = useCallback((at: number, smooth = true): void => {
        setIndex(at);
        const track = trackRef.current;
        if (!track) return;
        const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
        track.scrollTo?.({
            left: at * track.clientWidth,
            behavior: smooth && !reduced ? "smooth" : "auto"
        });
    }, []);

    useEffect(() => {
        if (!slides || slides.length === 0 || showing !== null) return;
        const last = slides.length - 1;
        const onKeyDown = (event: KeyboardEvent): void => {
            // F5 and Shift+F5 are a remote's start button: from the first slide,
            // or from this one. With another modifier it stays the reload.
            if (event.key === "F5" && !event.ctrlKey && !event.metaKey && !event.altKey) {
                event.preventDefault();
                present(event.shiftKey ? indexRef.current : 0);
                return;
            }
            if (shortcutPressed(event, "viewer.zoomIn")) return zoomBy(1);
            if (shortcutPressed(event, "viewer.zoomOut")) return zoomBy(-1);
            // PageDown and PageUp are what most remotes send.
            const paged = event.key === "PageDown" || event.key === "PageUp";
            const step =
                shortcutPressed(event, "viewer.nextSlide") || event.key === "PageDown"
                    ? 1
                    : shortcutPressed(event, "viewer.previousSlide") || event.key === "PageUp"
                      ? -1
                      : 0;
            if (step === 0) return;
            if (paged) event.preventDefault();
            goTo(Math.min(Math.max(indexRef.current + step, 0), last));
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [slides, goTo, showing, zoomBy, present]);

    // A new size moves every page, so the row is put back on the current one.
    useEffect(() => {
        goTo(indexRef.current, false);
    }, [width, goTo]);

    // The page a swipe settles on becomes the current one. Read on every scroll
    // frame rather than at scroll end: Safari before 18 has no scrollend, and
    // the counter should follow the finger.
    const onScroll = useCallback((): void => {
        const track = trackRef.current;
        if (!track || track.clientWidth === 0 || !slides) return;
        const at = Math.min(
            Math.max(Math.round(track.scrollLeft / track.clientWidth), 0),
            slides.length - 1
        );
        if (at !== indexRef.current) setIndex(at);
    }, [slides]);

    // The current page's number stays in view in the strip below.
    useEffect(() => {
        stripRef.current
            ?.querySelector<HTMLElement>('[aria-current="true"]')
            ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    }, [index]);

    if (failed) return <ViewerError>{failed}</ViewerError>;
    if (!slides) return <Loading />;
    if (slides.length === 0)
        return <ViewerError>{t("pptx.thisPresentationHasNoSlides")}</ViewerError>;

    const current = Math.min(index, slides.length - 1);
    const first = slides[0]!;
    const ratio = first.heightPx > 0 ? first.widthPx / first.heightPx : 16 / 9;
    const drawWidth = width > 0 ? Math.floor(Math.min(width, room > 0 ? room * ratio : width)) : 0;
    const scale = ZOOMS[zoom]!;
    const shownWidth = Math.floor(drawWidth * scale);
    const sharpest = Math.floor(
        Math.sqrt(MAX_CANVAS_PIXELS * ratio) / (window.devicePixelRatio || 1)
    );
    const position = t("pptx.slideOf", { n: current + 1, total: slides.length });

    const toggleFull = (): void => {
        if (full) void document.exitFullscreen().catch(() => undefined);
        else void rootRef.current?.requestFullscreen?.().catch(() => undefined);
    };

    return (
        <div
            ref={rootRef}
            className={cn(
                "flex min-h-full flex-col justify-center gap-3 p-3 sm:p-4",
                full && "overflow-auto overscroll-contain bg-background text-foreground"
            )}
        >
            <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" onClick={() => present(current)}>
                    <Presentation className="size-4 shrink-0" aria-hidden />
                    {t("pptx.present")}
                </Button>
                {slides.length > 1 ? (
                    <Button size="sm" variant="ghost" onClick={() => present(0)}>
                        <Play className="size-4 shrink-0" aria-hidden />
                        {t("pptx.fromStart")}
                    </Button>
                ) : null}
                <div className="ms-auto flex items-center gap-1">
                    <Button
                        variant="ghost"
                        size="icon"
                        aria-label={t("pptx.zoomOut")}
                        title={t("pptx.zoomOut")}
                        disabled={zoom === 0}
                        onClick={() => zoomBy(-1)}
                    >
                        <ZoomOut className="size-4 shrink-0" aria-hidden />
                    </Button>
                    <Button
                        variant="ghost"
                        size="sm"
                        className="min-w-14 tabular-nums"
                        title={t("pptx.fitSlide")}
                        onClick={() => setZoom(0)}
                    >
                        {Math.round(scale * 100)}%
                    </Button>
                    <Button
                        variant="ghost"
                        size="icon"
                        aria-label={t("pptx.zoomIn")}
                        title={t("pptx.zoomIn")}
                        disabled={zoom === ZOOMS.length - 1}
                        onClick={() => zoomBy(1)}
                    >
                        <ZoomIn className="size-4 shrink-0" aria-hidden />
                    </Button>
                    {canFull ? (
                        <Button
                            variant="ghost"
                            size="icon"
                            aria-label={t(full ? "pptx.exitFullScreen" : "pptx.fullScreen")}
                            title={t(full ? "pptx.exitFullScreen" : "pptx.fullScreen")}
                            onClick={toggleFull}
                        >
                            {full ? (
                                <Minimize className="size-4 shrink-0" aria-hidden />
                            ) : (
                                <Maximize className="size-4 shrink-0" aria-hidden />
                            )}
                        </Button>
                    ) : null}
                </div>
            </div>
            {local ? (
                <p className="text-sm text-muted-foreground">{t("pptx.viewOnlyLocal")}</p>
            ) : null}
            {/* A row of pages that snaps one to the screen: a finger swipes
                between them the way it does in any photo or slide viewer. */}
            <div
                ref={trackRef}
                onScroll={onScroll}
                role="region"
                aria-roledescription="carousel"
                aria-label={position}
                data-slide-track=""
                className="flex w-full snap-x snap-mandatory overflow-x-auto overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            >
                {slides.map((slide, at) => (
                    <div
                        key={at}
                        // Auto margins rather than centering, so an enlarged page
                        // can be scrolled to both of its edges.
                        className="flex w-full shrink-0 snap-center snap-always overflow-x-auto"
                        aria-hidden={at !== current}
                    >
                        <div
                            className="m-auto shrink-0 overflow-hidden rounded-lg border border-border bg-muted"
                            style={{ width: shownWidth || "100%", aspectRatio: String(ratio) }}
                        >
                            {/* The page in view and its neighbors only: a deck of
                                two hundred must not paint two hundred canvases. */}
                            {drawWidth > 0 && Math.abs(at - current) <= 1 ? (
                                <ScaledSlide
                                    slide={slide}
                                    images={images}
                                    width={shownWidth}
                                    // Only the page in view is worth the zoomed resolution.
                                    drawn={Math.min(
                                        at === current ? shownWidth : drawWidth,
                                        sharpest
                                    )}
                                />
                            ) : null}
                        </div>
                    </div>
                ))}
            </div>

            {slides.length > 1 ? (
                <div className="flex items-center gap-2">
                    <Button
                        variant="ghost"
                        size="icon"
                        aria-label={t("pptx.previousSlide")}
                        disabled={current === 0}
                        onClick={() => goTo(Math.max(current - 1, 0))}
                    >
                        <ChevronLeft className="size-4 shrink-0" aria-hidden />
                    </Button>
                    <span
                        className="shrink-0 text-sm tabular-nums text-muted-foreground"
                        aria-live="polite"
                        aria-label={position}
                    >
                        {current + 1} / {slides.length}
                    </span>
                    <div ref={stripRef} className="min-w-0 flex-1">
                        <ScrollRow>
                            {slides.map((_slide, at) => (
                                <button
                                    key={at}
                                    type="button"
                                    onClick={() => goTo(at, Math.abs(at - current) <= 3)}
                                    aria-label={t("pptx.slideN", { n: at + 1 })}
                                    aria-current={at === current}
                                    className={cn(
                                        "min-h-9 min-w-9 shrink-0 rounded border px-2 py-1 text-xs",
                                        at === current
                                            ? "border-primary text-foreground"
                                            : "border-border text-foreground-subtle"
                                    )}
                                >
                                    {at + 1}
                                </button>
                            ))}
                        </ScrollRow>
                    </div>
                    <Button
                        variant="ghost"
                        size="icon"
                        aria-label={t("pptx.nextSlide")}
                        disabled={current >= slides.length - 1}
                        onClick={() => goTo(Math.min(current + 1, slides.length - 1))}
                    >
                        <ChevronRight className="size-4 shrink-0" aria-hidden />
                    </Button>
                </div>
            ) : null}

            {showing !== null ? (
                <PptxShow
                    slides={slides}
                    images={images}
                    from={showing}
                    onClose={(at) => {
                        setShowing(null);
                        goTo(at, false);
                    }}
                />
            ) : null}
        </div>
    );
}

/** A page `width` wide, painted `drawn` wide and stretched to fit. */
function ScaledSlide({
    slide,
    images,
    width,
    drawn
}: {
    slide: RenderSlide;
    images: Map<string, HTMLImageElement>;
    width: number;
    drawn: number;
}) {
    return (
        <div
            className="origin-top-left"
            style={{
                width: drawn,
                transform: drawn < width ? `scale(${width / drawn})` : undefined
            }}
        >
            <SlideThumb slide={slide} images={images} width={drawn} />
        </div>
    );
}
