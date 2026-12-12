"use client";

/**
 * "Already on your list as X. Show it" - what an add dialog says when the value
 * typed is an entry the list already has, as it is typed. "Show it" closes the
 * dialog on that entry's row: the row carries `id={listedRowId(scope, key)}` and
 * `tabIndex={-1}`, and the dialog hands `useRevealListed().onCloseAutoFocus` to its
 * content, so focus lands on the row instead of going back to the Add button.
 */

import { useCallback, useRef } from "react";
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

/** The line under the field. `onShow` closes the dialog on the existing entry. */
export function AlreadyListed({ name, onShow }: { name: string; onShow?: () => void }) {
    const t = useTranslations("common");
    return (
        <span
            className="flex min-w-0 flex-wrap items-center gap-x-2 text-xs text-danger"
            role="alert"
        >
            <span className="min-w-0 break-words">{t("alreadyListed.named", { name })}</span>
            {onShow ? (
                <button
                    type="button"
                    className="font-medium underline underline-offset-2"
                    onClick={onShow}
                >
                    {t("alreadyListed.show")}
                </button>
            ) : null}
        </span>
    );
}
