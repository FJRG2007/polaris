"use client";

/** The presenter view of a presentation on a TV, with the words it needs. */

import type { CastSession } from "./cast-panel";
import { TvPresenterView } from "./tv-presenter-view";
import { ClientMessages } from "@/components/i18n/client-namespaces";

export interface TvPresenterProps {
    session: CastSession;
    onClose: () => void;
}

export function TvPresenter(props: TvPresenterProps) {
    return (
        <ClientMessages namespaces={["cast", "office"]} fallback={null}>
            <TvPresenterView {...props} />
        </ClientMessages>
    );
}

