"use client";

import { Pause } from "lucide-react";
import { useTranslations } from "@/components/i18n/i18n-provider";

/**
 * "Stream paused", over a shared screen whose window is minimized or hidden -
 * see `call-share-pause`.
 *
 * Drawn over the last frame, or over nothing when the share paused before its
 * first one, so the tile says why it is still instead of freezing or staying
 * empty. The sharer's own tile says how to resume; a viewer's says whose window
 * it is. `pointer-events-none` so it never eats the press that makes a tile the
 * big one.
 */
export function StreamPausedCover({ whose, name }: { whose: "own" | "theirs"; name: string }) {
    const t = useTranslations("chat");
    return (
        <span
            role="status"
            className="pointer-events-none absolute inset-0 flex min-w-0 flex-col items-center justify-center gap-1 overflow-hidden bg-background/80 px-4 text-center backdrop-blur-sm"
        >
            <Pause className="size-6 shrink-0 text-muted-foreground" aria-hidden />
            <span className="max-w-full truncate text-sm font-medium text-foreground">
                {t("callRoom.streamPaused")}
            </span>
            <span className="line-clamp-2 max-w-full text-xs text-muted-foreground">
                {whose === "own"
                    ? t("callRoom.streamPausedOwn")
                    : t("callRoom.streamPausedTheirs", { name })}
            </span>
        </span>
    );
}
