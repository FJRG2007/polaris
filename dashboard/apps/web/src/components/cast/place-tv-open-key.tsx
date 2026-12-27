"use client";

/** The key of `PlaceTvOpen`, drawn inside its "cast" messages. */

import { cn } from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { usePlaceTv } from "./place-tv-buttons";

export interface PlaceTvOpenProps {
    readonly deviceId: string;
    readonly onOpen: () => void;
    readonly disabled?: boolean;
    /** The remote's bigger touch targets. */
    readonly large?: boolean;
}

export function PlaceTvOpenKey({ deviceId, onOpen, disabled = false, large = false }: PlaceTvOpenProps) {
    const t = useTranslations("cast");
    const tv = usePlaceTv(deviceId);
    if (!tv) return null;
    const label = t("tv.place.open");
    return (
        <button
            type="button"
            disabled={disabled}
            title={label}
            aria-label={label}
            onClick={onOpen}
            // Sized like the other app keys, on the mark's own color in every theme.
            className={cn(
                "flex shrink-0 touch-manipulation select-none items-center justify-center rounded-lg border border-border bg-[#7632EC] px-2 transition active:scale-95 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                large ? "h-12 w-28" : "h-10 w-24"
            )}
        >
            {/* The Polaris mark itself: the tab's icon. */}
            <img src="/icon.svg" alt="" draggable={false} className={large ? "size-8" : "size-7"} />
        </button>
    );
}
