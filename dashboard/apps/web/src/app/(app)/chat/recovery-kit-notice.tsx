"use client";

/**
 * Asks once, calmly, for the recovery kit: shown to an account whose key this
 * browser holds and that has never saved a kit. Nothing is at risk meanwhile -
 * this device still holds the key - so it is a line, not an alarm, and it goes
 * away for good once answered either way.
 */

import Link from "next/link";
import { KeyRound } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@polaris/ui";
import * as kit from "@/lib/chat/e2ee/recovery-kit-client";
import { useTranslations } from "@/components/i18n/i18n-provider";

export function RecoveryKitNotice() {
    const t = useTranslations("chat");
    const [userId, setUserId] = useState<string | null>(null);

    useEffect(() => {
        let live = true;
        void kit.kitStatus().then((status) => {
            if (live && status.kind === "held" && !status.saved && !kit.wasPrompted(status.userId)) setUserId(status.userId);
        });
        return () => {
            live = false;
        };
    }, []);

    if (!userId) return null;
    const answer = () => {
        kit.markPrompted(userId);
        setUserId(null);
    };
    return (
        <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-border px-4 py-2">
            <KeyRound className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            <p className="min-w-0 flex-1 break-words text-xs">{t("recoveryKitNotice.body")}</p>
            <div className="flex shrink-0 gap-2">
                <Button size="sm" variant="ghost" onClick={answer}>
                    {t("recoveryKitNotice.later")}
                </Button>
                <Button size="sm" variant="outline" asChild>
                    <Link href="/account/security#recovery-kit" onClick={answer}>
                        {t("recoveryKitNotice.action")}
                    </Link>
                </Button>
            </div>
        </div>
    );
}
