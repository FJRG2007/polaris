"use client";

/**
 * "Already on your list as X. Show it" - what an add dialog says when the value
 * typed is an entry the list already has, as it is typed. "Show it" closes the
 * dialog on that entry's row: the row carries `id={listedRowId(scope, key)}` and
 * `tabIndex={-1}`, and the dialog hands `useRevealListed().onCloseAutoFocus` to its
 * content, so focus lands on the row instead of going back to the Add button.
 */

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";

/** The DOM id of a listed row, so a dialog can point at it. */
export function listedRowId(scope: string, key: string): string {
    return `listed-${scope}-${key}`.replace(/[^a-zA-Z0-9_-]/g, "_");
}

/** How a listed row looks once "Show it" focused it (a programmatic focus, so not `focus-visible`). */
export const LISTED_ROW_FOCUS = "outline-none focus:ring-2 focus:ring-inset focus:ring-ring";

/**
 * Moves focus to a listed row when the dialog that pointed at it closes. Radix
 * gives focus back to the trigger on close, after any effect has run, so the row
 * is focused from the close handler itself rather than from a later effect.
 */
export function useRevealListed() {
    const target = useRef<string | null>(null);
    const reveal = useCallback((rowId: string) => {
        target.current = rowId;
    }, []);
    const onCloseAutoFocus = useCallback((event: Event) => {
        const rowId = target.current;
        target.current = null;
        const row = rowId ? document.getElementById(rowId) : null;
        if (!row) return;
        event.preventDefault();
        row.scrollIntoView?.({ block: "nearest" });
        row.focus();
    }, []);
    return { reveal, onCloseAutoFocus };
}

/** An entry the server says is already listed. */
export interface ServerListed {
    readonly id: string;
    readonly name: string;
}

/** How long typing pauses before the server is asked. */
const ASK_DELAY_MS = 350;

/**
 * The entry the server says `key` repeats, for a list whose values the page never
 * holds (a webhook URL is a credential). Asked once typing pauses, keyed by `key`
 * (null asks nothing); an answer for an older key is dropped, and a failed ask
 * reads as "not listed" since the save checks again.
 */
export function useServerListed(
    key: string | null,
    ask: () => Promise<ServerListed | null>
): ServerListed | null {
    const [answer, setAnswer] = useState<{ key: string; listed: ServerListed | null } | null>(null);
    const asking = useRef(ask);
    asking.current = ask;
    useEffect(() => {
        if (!key) return;
        let live = true;
        const timer = window.setTimeout(() => {
            void Promise.resolve()
                .then(() => asking.current())
                .catch(() => null)
                .then((listed) => {
                    if (live) setAnswer({ key, listed });
                });
        }, ASK_DELAY_MS);
        return () => {
            live = false;
            window.clearTimeout(timer);
        };
    }, [key]);
    return key && answer?.key === key ? answer.listed : null;
}

const LISTED_ACTION =
    "font-medium underline underline-offset-2 [@media(pointer:coarse)]:inline-flex [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:items-center";

/**
 * The line under the field. `onShow` closes the dialog on the existing entry, or
 * `href` opens it; `message` and `action` replace the shared words when a screen
 * says it its own way.
 */
export function AlreadyListed({
    name,
    onShow,
    href,
    message,
    action
}: {
    name: string;
    onShow?: () => void;
    href?: string;
    message?: string;
    action?: string;
}) {
    const t = useTranslations("common");
    const label = action ?? t("alreadyListed.show");
    return (
        <span
            className="flex min-w-0 flex-wrap items-center gap-x-2 text-xs text-danger"
            role="alert"
        >
            <span className="min-w-0 break-words">
                {message ?? t("alreadyListed.named", { name })}
            </span>
            {href ? (
                <Link href={href} className={LISTED_ACTION}>
                    {label}
                </Link>
            ) : onShow ? (
                <button type="button" className={LISTED_ACTION} onClick={onShow}>
                    {label}
                </button>
            ) : null}
        </span>
    );
}
