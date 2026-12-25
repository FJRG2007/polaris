"use client";

/** "Sharing to <TV>" with Stop, on every screen while this one is on a TV. */

import { useSyncExternalStore } from "react";
import { TvShareNotice } from "./tv-share-notice";
import { tvShare, watchTvShare } from "./tv-screen-share";
import { ClientMessages } from "@/components/i18n/client-namespaces";

export function TvShareBar() {
    const share = useSyncExternalStore(watchTvShare, tvShare, () => null);
    if (!share) return null;
    return (
        <ClientMessages namespaces={["cast"]} fallback={null}>
            <TvShareNotice share={share} />
        </ClientMessages>
    );
}
