"use client";

/**
 * Audio and video playback, through the player every screen in Polaris uses.
 *
 * A video is also a picture somebody wants a closer look at - a frame of a
 * recording, something in the corner of a clip - so the wheel pushes into it and
 * it can be dragged, the same gesture the camera viewer and a shared screen in a
 * call answer to. Only the picture moves: the player's own controls sit outside
 * the transform, so a zoomed video is still a video somebody can pause.
 *
 * Audio has no picture, and the gestures are simply not attached to it.
 */

import { cn } from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useZoomPan } from "@polaris/ui/use-zoom-pan";
import { MediaPlayer } from "@/components/media-player";
import { ClientMessages } from "@/components/i18n/client-namespaces";
import { CastButton } from "@/components/cast/cast-button";
import type { CastSource } from "@/lib/cast/grant";

export function MediaView({
    src,
    kind,
    download,
    cast
}: {
    src: string;
    kind: "video" | "audio";
    /** What "play on a TV" would send, when this file can be: a Drive file the
     *  reader owns or was shared, never a public link's. */
    cast?: { source: CastSource; title: string };
    /** Where to save it from. The viewer's own chrome offers this too; the
     *  player carries it because somebody watching something is where the want
     *  arrives, not the toolbar above it. */
    download?: string;
}) {
    const t = useTranslations("driveViewer");
    const look = useZoomPan();
    if (kind === "audio") {
        return (
            <div className="relative size-full">
                <MediaPlayer src={src} kind={kind} download={download} className="p-4" />
                {cast && (
                    <ClientMessages namespaces={["cast"]} fallback={null}>
                        <CastButton {...cast} className="absolute start-3 top-3 z-10" />
                    </ClientMessages>
                )}
            </div>
        );
    }
    return (
        <div
            ref={look.frameRef}
            {...look.frameProps}
            className={cn(
                "relative size-full overflow-hidden",
                look.zoomed && "cursor-grab active:cursor-grabbing"
            )}
        >
            <div ref={look.targetRef} className="size-full">
                <MediaPlayer
                    src={src}
                    kind={kind}
                    download={download}
                    // Opening a video in the viewer is the intent to watch it:
                    // the browser starts filling its buffer now rather than on
                    // the first press of play.
                    preload="auto"
                    // The viewer's toolbar sits above it.
                    maxVideoHeight="calc(100dvh - 9rem)"
                    className="p-4"
                />
            </div>
            {cast && (
                <ClientMessages namespaces={["cast"]} fallback={null}>
                    <CastButton {...cast} className="absolute start-3 top-3 z-10" />
                </ClientMessages>
            )}
            {/* Only once the wheel has been used: a button that says 1.0x says
                nothing, and a control over a video that nobody has touched is
                one more thing between somebody and the picture. */}
            {look.zoomed && (
                <button
                    type="button"
                    onClick={() => look.reset()}
                    aria-label={t("media.fitTheVideoAgain")}
                    title={t("media.fitTheVideoAgain")}
                    className="absolute end-3 top-3 rounded bg-background/80 px-1.5 py-1 text-[0.6875rem] tabular-nums text-muted-foreground transition-colors hover:text-foreground"
                >
                    {look.zoom.scale.toFixed(1)}x
                </button>
            )}
        </div>
    );
}
