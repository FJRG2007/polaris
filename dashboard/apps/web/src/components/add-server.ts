"use client";

import { useEffect, useState } from "react";
import { openBeside } from "@/lib/keep-call";
import { dropAsyncOptions, type NewOption } from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { mayAddServerAction } from "@/app/(app)/server-options-actions";

/** The value of a picker's "Add a server" entry, never a server's id. */
const NEW_SERVER = "new-server";

/** Where the entry leads: the Servers page, its add dialog already open. */
export const ADD_SERVER_HREF = "/apps/servers?add=server";

/** Asked once per page load: every picker on it shares the answer. */
let mayAdd: Promise<boolean> | null = null;

/** Whether to offer "Add a server" - only to whoever the Servers page lets in. */
export function useMayAddServer(enabled = true): boolean {
    const [may, setMay] = useState(false);
    useEffect(() => {
        if (!enabled) return;
        let cancelled = false;
        mayAdd ??= mayAddServerAction().catch(() => {
            mayAdd = null;
            return false;
        });
        void mayAdd.then((answer) => {
            if (!cancelled) setMay(answer);
        });
        return () => {
            cancelled = true;
        };
    }, [enabled]);
    return enabled && may;
}

/** Open the add form beside this page, so a half-filled dialog keeps what was typed. */
export function openAddServer(): void {
    dropAsyncOptions();
    openBeside(ADD_SERVER_HREF);
}

/** The "Add a server" entry of a picker, or undefined where it is not offered. */
export function useAddServerEntry(enabled = true): NewOption | undefined {
    const t = useTranslations("components");
    return useMayAddServer(enabled)
        ? { value: NEW_SERVER, label: t("serverPicker.add") }
        : undefined;
}

/** A picker's `onValueChange` with the entry taken out of it. */
export function pickedServer<T>(
    onValueChange: (id: string, item: T | null) => void
): (id: string, item: T | null) => void {
    return (id, item) => (id === NEW_SERVER ? openAddServer() : onValueChange(id, item));
}
