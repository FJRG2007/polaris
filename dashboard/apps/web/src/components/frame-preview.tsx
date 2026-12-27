"use client";

/**
 * The still of one moment of a recording, with when it is: what hovering a
 * progress bar or a timeline track shows. One muted element that is moved to the
 * moment asked for, so no thumbnails have to be generated or stored.
 */

import { cn } from "@polaris/ui";
import { useEffect, useRef, useState, type ReactNode } from "react";

/** How long the pointer rests before the moment is fetched, so a sweep across a
 *  track does not ask for every position it crossed. */
const SETTLE_MS = 80;

export function FramePreview({
    src,
    atSeconds,
    label,
    className
}: {
    /** The recording, or null when nothing was recorded at that moment. */
    src: string | null;
    atSeconds: number;
    label: string;
    className?: string;
}): ReactNode {
    const element = useRef<HTMLVideoElement | null>(null);
    // Nothing is fetched, not even the file, until the pointer rests.
    const [settled, setSettled] = useState<{ src: string | null; at: number }>({
        src: null,
        at: 0
    });

    useEffect(() => {
        const timer = setTimeout(() => setSettled({ src, at: atSeconds }), SETTLE_MS);
        return () => clearTimeout(timer);
    }, [src, atSeconds]);

    useEffect(() => {
        const media = element.current;
        if (!media) return;
        const move = () => {
            media.currentTime = settled.at;
        };
        if (media.readyState >= 1) move();
        else media.addEventListener("loadedmetadata", move, { once: true });
        return () => media.removeEventListener("loadedmetadata", move);
    }, [settled]);

    return (
        <div
            data-frame-preview=""
            className={cn(
                "pointer-events-none w-40 overflow-hidden rounded-md border border-border bg-background shadow-lg",
                className
            )}
        >
            {/* Its room is held while the frame loads, so the card never jumps. */}
            <div className="aspect-video w-full bg-black">
                {src && settled.src === src ? (
                    <video
                        key={src}
                        ref={element}
                        src={src}
                        muted
                        playsInline
                        preload="metadata"
                        aria-hidden
                        className="h-full w-full object-contain"
                    />
                ) : null}
            </div>
            <p className="px-2 py-1 text-center text-xs text-foreground">{label}</p>
        </div>
    );
}
