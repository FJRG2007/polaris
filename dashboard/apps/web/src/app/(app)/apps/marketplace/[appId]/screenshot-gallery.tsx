"use client";

/**
 * An app's screenshots as a store shows them: a strip that pages one capture at
 * a time with Previous and Next, or with the arrow keys while it has focus, and
 * a press on a capture opens it full size in the shared image viewer.
 *
 * Each capture is in the strip twice, once per theme, and CSS hides the one that
 * does not match the reader's (see `screenshots.module.css`), so the first paint
 * is already right. The viewer is handed the theme in use at the moment it
 * opens.
 *
 * A capture whose file does not load is dropped from the strip rather than
 * shown as a broken image, and with none left the gallery is the `fallback`
 * the page gives it: the same designed preview an app with no captures shows.
 */

import { Button } from "@polaris/ui";
import styles from "./screenshots.module.css";
import { isBrokenImage } from "@polaris/ui/store-card";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { AppScreenshot } from "@/lib/apps/app-screenshots";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { ImageViewer, thumbnailOf, type ViewedImage } from "@/components/image-viewer";

/** Whether the page is drawn light right now, the way `screenshots.module.css` decides it. */
function lightNow(): boolean {
    const root = document.documentElement;
    return (
        root.classList.contains("light") ||
        (root.classList.contains("system") &&
            window.matchMedia("(prefers-color-scheme: light)").matches)
    );
}

export function ScreenshotGallery({
    name,
    shots: listed,
    fallback = null
}: {
    name: string;
    shots: AppScreenshot[];
    /** What stands in when there is no capture to show, or none loads. */
    fallback?: ReactNode;
}) {
    const t = useTranslations("marketplace");
    const strip = useRef<HTMLDivElement>(null);
    // Captures by their dark desktop file, the key each one is drawn under.
    const [broken, setBroken] = useState<ReadonlySet<string>>(() => new Set());
    const drop = (key: string) =>
        setBroken((now) => (now.has(key) ? now : new Set(now).add(key)));
    const shots = listed.filter((shot) => !broken.has(shot.dark.desktop));
    // A file that failed before the page hydrated fired its error to nobody.
    useEffect(() => {
        const images = strip.current?.querySelectorAll<HTMLImageElement>("img[data-shot]") ?? [];
        const failed = Array.from(images).filter(isBrokenImage);
        if (failed.length > 0)
            setBroken((now) => new Set([...now, ...failed.map((image) => image.dataset.shot!)]));
    }, []);
    const [current, setCurrent] = useState(0);
    const [viewing, setViewing] = useState<ViewedImage | null>(null);
    const [gallery, setGallery] = useState<ViewedImage[]>([]);
    const alt = (index: number) => t("detail.screenshotAlt", { name, index: index + 1 });

    const go = (index: number) => {
        const next = Math.max(0, Math.min(shots.length - 1, index));
        setCurrent(next);
        const item = strip.current?.children[next] as HTMLElement | undefined;
        item?.scrollIntoView?.({ behavior: "smooth", block: "nearest", inline: "start" });
    };

    const onScroll = () => {
        const box = strip.current;
        if (!box || box.children.length === 0) return;
        if (box.scrollLeft + box.clientWidth >= box.scrollWidth - 1) {
            setCurrent(box.children.length - 1);
            return;
        }
        const left = box.getBoundingClientRect().left;
        let nearest = 0;
        let distance = Number.POSITIVE_INFINITY;
        Array.from(box.children).forEach((child, index) => {
            const gap = Math.abs(child.getBoundingClientRect().left - left);
            if (gap < distance) {
                distance = gap;
                nearest = index;
            }
        });
        setCurrent(nearest);
    };

    const open = (index: number) => {
        const theme = lightNow() ? "light" : "dark";
        const now: ViewedImage[] = shots.map((shot, at) => ({
            url: shot[theme].desktop,
            name: alt(at)
        }));
        setGallery(now);
        setViewing(now[index] ?? null);
    };

    if (shots.length === 0) return <>{fallback}</>;
    // A capture dropped while it was the one in view leaves the position past the end.
    const at = Math.min(current, shots.length - 1);

    const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
        if (event.key === "ArrowRight") go(at + 1);
        else if (event.key === "ArrowLeft") go(at - 1);
        else return;
        event.preventDefault();
    };

    return (
        <section className="flex min-w-0 flex-col gap-3" aria-label={t("detail.screenshots")}>
            <div className="flex min-w-0 items-center justify-between gap-2">
                <h2 className="text-sm font-medium">{t("detail.screenshots")}</h2>
                {shots.length > 1 && (
                    <div className="flex items-center gap-1">
                        <span className="text-xs text-muted-foreground" aria-live="polite">
                            {t("detail.position", { index: at + 1, count: shots.length })}
                        </span>
                        <Button
                            size="icon-sm"
                            variant="ghost"
                            aria-label={t("detail.previous")}
                            title={t("detail.previous")}
                            disabled={at === 0}
                            onClick={() => go(at - 1)}
                        >
                            <ChevronLeft className="size-4" />
                        </Button>
                        <Button
                            size="icon-sm"
                            variant="ghost"
                            aria-label={t("detail.next")}
                            title={t("detail.next")}
                            disabled={at === shots.length - 1}
                            onClick={() => go(at + 1)}
                        >
                            <ChevronRight className="size-4" />
                        </Button>
                    </div>
                )}
            </div>
            <div
                ref={strip}
                role="group"
                aria-roledescription="carousel"
                aria-label={t("detail.screenshots")}
                tabIndex={0}
                onKeyDown={onKeyDown}
                onScroll={onScroll}
                className="flex snap-x snap-mandatory gap-3 overflow-x-auto rounded-md pb-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
                {shots.map((shot, index) => (
                    <figure
                        key={shot.dark.desktop}
                        aria-current={index === at ? "true" : undefined}
                        className="w-[85%] max-w-2xl shrink-0 snap-start sm:w-[70%]"
                    >
                        <button
                            type="button"
                            aria-label={t("detail.openScreenshot", { name: alt(index) })}
                            onClick={() => open(index)}
                            onFocus={() => setCurrent(index)}
                            className="block w-full cursor-zoom-in rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                            {(["dark", "light"] as const).map((theme) => (
                                <picture key={theme} className={styles[theme]}>
                                    <source
                                        media="(max-width: 640px)"
                                        srcSet={shot[theme].mobile}
                                    />
                                    {/* eslint-disable-next-line @next/next/no-img-element -- static webp, no optimizer needed */}
                                    <img
                                        src={shot[theme].desktop}
                                        alt={alt(index)}
                                        loading={index === 0 ? "eager" : "lazy"}
                                        data-shot={shot.dark.desktop}
                                        onError={() => drop(shot.dark.desktop)}
                                        className="border-border w-full rounded-md border"
                                    />
                                </picture>
                            ))}
                        </button>
                    </figure>
                ))}
            </div>
            <ImageViewer
                image={viewing}
                gallery={gallery}
                onNavigate={setViewing}
                onClose={() => setViewing(null)}
                origin={thumbnailOf}
            />
        </section>
    );
}
