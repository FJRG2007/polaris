"use client";

import { useEffect, useState } from "react";

/**
 * The record a link to this page named in its query (`?alarm=<id>`), once it is
 * known to be on the page - so a notice that points at one alarm, one webhook,
 * one row, lands on that row marked and scrolled to instead of on the list.
 *
 * Read after the first paint, so the server's render and the browser's agree,
 * and only on arrival: the page does not keep jumping back to it.
 */
export function useLinkedRecord(
    param: string,
    known: (id: string) => boolean,
    elementId: (id: string) => string
): string | null {
    const [linked, setLinked] = useState<string | null>(null);
    useEffect(() => {
        const wanted = new URLSearchParams(window.location.search).get(param);
        if (!wanted || !known(wanted)) return;
        setLinked(wanted);
        // Once the row has drawn (it may sit on a tab this same arrival opens).
        requestAnimationFrame(() => document.getElementById(elementId(wanted))?.scrollIntoView?.({ block: "center" }));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return linked;
}

/** The mark a linked record wears, the same everywhere one is drawn. */
export const LINKED_RECORD_CLASS = "bg-primary/10 ring-1 ring-inset ring-primary/40";
