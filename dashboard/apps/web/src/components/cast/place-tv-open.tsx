"use client";

/**
 * The remote's Polaris key: opens Polaris TV on a Places TV that runs it on
 * this account, and is not drawn on one that does not.
 *
 * Drawn by Places through the host (`hostUi.tvShow`), inside its TV remote.
 */

import { ClientMessages } from "@/components/i18n/client-namespaces";
import { PlaceTvOpenKey, type PlaceTvOpenProps } from "./place-tv-open-key";

export function PlaceTvOpen(props: PlaceTvOpenProps) {
    return (
        <ClientMessages namespaces={["cast"]} fallback={null}>
            <PlaceTvOpenKey {...props} />
        </ClientMessages>
    );
}
