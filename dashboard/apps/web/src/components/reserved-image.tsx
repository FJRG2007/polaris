"use client";

/**
 * A picture whose room is held before a byte of it arrives.
 *
 * The frame is drawn at the picture's own shape when its size is known, and at
 * the caller's box when it is not, so the lines around it never move when it
 * lands. Until then the frame pulses; a picture that cannot be fetched leaves
 * the frame where it was with a broken-picture mark in it, rather than the
 * browser's own broken icon at whatever size that happens to be.
 */

import { cn } from "@polaris/ui";
import { useState } from "react";
import { ImageOff } from "lucide-react";
import { useTranslations } from "@/components/i18n/i18n-provider";

export type ImageState = "loading" | "ready" | "failed";

export function ReservedImage({
    src,
    alt,
    width,
    height,
    box,
    className,
    fit = "cover"
}: {
    src: string;
    alt: string;
    /** Its pixel size, when whatever described it said. */
    width?: number | null;
    height?: number | null;
    /** The classes that size the frame when the size is not known. With a size,
     *  only the width is the caller's (in `className`) and the height follows. */
    box: string;
    className?: string;
    fit?: "cover" | "contain";
}) {
    // Keyed by the address, so a different picture starts loading again rather
    // than inheriting the last one's state.
    const [seen, setSeen] = useState<{ src: string; state: ImageState }>({ src, state: "loading" });
    const state = seen.src === src ? seen.state : "loading";
    const settle = (next: ImageState) => setSeen({ src, state: next });
    const shaped = Boolean(width && height && width > 0 && height > 0);

    return (
        <span
            data-image-state={state}
            className={cn(
                "relative block overflow-hidden",
                state !== "ready" && "bg-muted",
                !shaped && box,
                className
            )}
            style={shaped ? { aspectRatio: `${width} / ${height}` } : undefined}
        >
            {state === "loading" && (
                <span aria-hidden className="absolute inset-0 animate-pulse bg-muted" />
            )}
            {state === "failed" ? (
                <ImageFailedMark />
            ) : (
                // eslint-disable-next-line @next/next/no-img-element -- fetched through Polaris, no loader wanted
                <img
                    src={src}
                    alt={alt}
                    loading="lazy"
                    decoding="async"
                    // A picture the browser already had is complete before
                    // `onLoad` could be listened for.
                    ref={(node) => {
                        if (node?.complete && node.naturalWidth > 0 && state === "loading")
                            settle("ready");
                    }}
                    onLoad={() => settle("ready")}
                    onError={() => settle("failed")}
                    className={cn(
                        "absolute inset-0 size-full transition-opacity duration-300 motion-reduce:transition-none",
                        fit === "cover" ? "object-cover" : "object-contain",
                        state === "ready" ? "opacity-100" : "opacity-0"
                    )}
                />
            )}
        </span>
    );
}

/** The mark left in a picture's frame when the picture could not be fetched. */
export function ImageFailedMark() {
    const t = useTranslations("components");
    return (
        <span
            role="img"
            aria-label={t("reservedImage.failed")}
            title={t("reservedImage.failed")}
            className="absolute inset-0 grid place-items-center text-muted-foreground"
        >
            <ImageOff className="size-5" aria-hidden />
        </span>
    );
}
