"use client";

/** The key of `PlaceTvOpen`, drawn inside its "cast" messages. */

import { Button, PolarisStar, cn } from "@polaris/ui";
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
        <Button
            type="button"
            variant="secondary"
            size="icon"
            disabled={disabled}
            title={label}
            aria-label={label}
            onClick={onOpen}
            className={cn("shrink-0 touch-manipulation select-none active:scale-95", large ? "size-14" : "size-10")}
        >
            <PolarisStar className={cn("shrink-0 text-primary", large ? "size-6" : "size-4")} />
        </Button>
    );
}
