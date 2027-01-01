"use client";

/**
 * The little of Polar a screen needs to hand it a request - whether this
 * account may use it, and `ask` - without importing the panel.
 *
 * A control that only passes words to Polar ("Build with Polar") is drawn on
 * screens that also render outside the signed-in shell, such as an app's own
 * routes, where there is no Polar and its catalogs are not handed down.
 * `PolarProvider` fills this in; outside it the answer is null, and the
 * control draws nothing.
 *
 * Client-safe.
 */

import { createContext, useContext } from "react";
import type { PageContext } from "@/lib/polar/shared";

/** What a request is about: the record on screen, and what is chosen in it. */
export type PolarAbout = Pick<PageContext, "record" | "selection">;

export interface PolarReach {
    readonly allowed: boolean;
    /** Quotes `text`, types `draft` under it, opens the panel; with `send`, sends it. */
    readonly ask: (text: string, draft?: string, send?: boolean) => void;
    /** Types `draft` about `about`, which goes with that message whatever the
     *  page says of itself by then and whether or not pages are shared. */
    readonly askAbout: (about: PolarAbout, draft: string, send?: boolean) => void;
}

export const PolarReachContext = createContext<PolarReach | null>(null);

/** Polar for this screen, or null where there is none. */
export function usePolarReach(): PolarReach | null {
    return useContext(PolarReachContext);
}
