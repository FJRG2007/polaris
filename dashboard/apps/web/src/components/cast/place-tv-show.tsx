"use client";

/**
 * "Share screen" and "Show a file" on a television of Places, when that
 * television runs the account's Polaris TV: the same two buttons as its row
 * under Account, TV. Otherwise the way to put Polaris TV on it.
 *
 * Drawn by Places through the host (`hostUi.tvShow`), which loads it when it is
 * first drawn.
 */

import { Skeleton } from "@polaris/ui";
import { ClientMessages } from "@/components/i18n/client-namespaces";
import { PlaceTvButtons } from "./place-tv-buttons";

export function PlaceTvShow({ deviceId }: { deviceId: string }) {
    return (
        <ClientMessages namespaces={["cast"]} fallback={<Skeleton className="h-8 w-56" />}>
            <PlaceTvButtons deviceId={deviceId} />
        </ClientMessages>
    );
}
