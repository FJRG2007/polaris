"use client";

/**
 * Asks once, calmly, for the recovery kit: shown to an account whose key this
 * browser holds and that has never saved a kit. Nothing is at risk meanwhile -
 * this device still holds the key - so it is a line, not an alarm, and it goes
 * away for good once answered either way.
 *
 * On a browser that does not hold the account's key it says that instead
 * (BUG-0232): every encrypted message there waits for a key that will never
 * arrive by itself, so the line names what is missing and where to fix it.
 * "Not now" hides it for this page only, since nothing changed.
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
    const [missing, setMissing] = useState(false);

    useEffect(() => {
        let live = true;
        void kit.kitStatus().then((status) => {
            if (!live) return;
            if (status.kind === "missing") setMissing(true);
            else if (status.kind === "held" && !status.saved && !kit.wasPrompted(status.userId)) setUserId(status.userId);
        });
        return () => {
            live = false;
        };
    }, []);

    if (missing) {
        return (
            <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-border px-4 py-2">
                <KeyRound className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <p className="min-w-0 flex-[1_1_16rem] break-words text-xs">{t("recoveryKitNotice.missingBody")}</p>
                <div className="ms-auto flex shrink-0 gap-2">
                    <Button size="sm" variant="ghost" onClick={() => setMissing(false)}>
                        {t("recoveryKitNotice.later")}
                    </Button>
                    <Button size="sm" variant="outline" asChild>
                        <Link href="/account/security#recovery-kit">{t("recoveryKitNotice.missingAction")}</Link>
                    </Button>
                </div>
            </div>
        );
    }
    if (!userId) return null;
    const answer = () => {
        kit.markPrompted(userId);
        setUserId(null);
    };
    return (
        <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-border px-4 py-2">
            <KeyRound className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            <p className="min-w-0 flex-[1_1_16rem] break-words text-xs">{t("recoveryKitNotice.body")}</p>
            <div className="ms-auto flex shrink-0 gap-2">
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
