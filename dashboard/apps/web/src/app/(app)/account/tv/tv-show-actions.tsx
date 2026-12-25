"use client";

/** Share this screen with one TV, or show it a file from this device. */

import { TvShowButtons, type TvShowProps } from "./tv-show-buttons";
import { ClientMessages } from "@/components/i18n/client-namespaces";

export function TvShowActions(props: TvShowProps) {
    return (
        <ClientMessages namespaces={["cast"]} fallback={null}>
            <TvShowButtons {...props} />
        </ClientMessages>
    );
}
