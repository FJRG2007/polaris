"use client";

/**
 * A sealed conversation in a view as somebody else: it cannot be read or written
 * there, and the composer's place says so. A conversation that is not sealed
 * keeps its composer.
 */

import * as actions from "./actions";
import { LockKeyhole } from "lucide-react";
import { useEffect, useState } from "react";
import { useViewOnly } from "@/components/use-view-only";
import { useTranslations } from "@/components/i18n/i18n-provider";

/** Whether the composer of `channelId` is closed here: in a view, until the server says it is not sealed. */
export function useViewOnlySealed(channelId: string): boolean {
    const viewOnly = useViewOnly();
    const [plain, setPlain] = useState<string | null>(null);
    useEffect(() => {
        if (!viewOnly) return;
        let live = true;
        actions
            .sealedTargetsAction([channelId])
            .then((answer) => {
                if (live && answer.sealed && !answer.sealed.includes(channelId)) setPlain(channelId);
            })
            .catch(() => undefined);
        return () => {
            live = false;
        };
    }, [viewOnly, channelId]);
    return viewOnly && plain !== channelId;
}

export function ViewOnlySealedNotice() {
    const t = useTranslations("chat");
    return (
        <p className="flex items-start gap-2 border-t border-border px-4 py-3 text-xs text-muted-foreground">
            <LockKeyhole className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <span className="min-w-0 break-words">{t("sealedHere.viewOnly")}</span>
        </p>
    );
}
