"use client";

/**
 * Spending a Codex reset asks first. The request's key is made when the dialog
 * opens and kept while it stays open, so trying again after a failure can
 * never spend a second reset.
 */

import { useState } from "react";
import {
    Button,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle
} from "@polaris/ui";
import { useDisplayFormat } from "@/components/display-format";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { PlanResetCredits } from "@/lib/polar/plan-usage/shape";
import { sendAction } from "@/lib/poll-fetch";
import type { redeemCodexResetAction } from "@/app/(app)/polar/settings/usage/plan-actions";

type Redeemed = Awaited<ReturnType<typeof redeemCodexResetAction>>;

export function ResetDialog({
    accountId,
    credits,
    onClose,
    onDone
}: {
    accountId: string;
    credits: PlanResetCredits;
    onClose: () => void;
    onDone: () => void;
}) {
    const t = useTranslations("polar");
    const format = useDisplayFormat();
    const [key] = useState(() => crypto.randomUUID());
    const [working, setWorking] = useState(false);
    const [message, setMessage] = useState<string | null>(null);
    const [done, setDone] = useState(false);

    const use = () => {
        setWorking(true);
        setMessage(null);
        // A route: the chat it opens from stays open across updates.
        void sendAction<Redeemed>("/api/polar/plan-usage/reset", { accountId, key })
            .then((result) => {
                if (
                    !result.outcome ||
                    result.outcome === "failed" ||
                    result.outcome === "not-yours"
                ) {
                    setMessage(result.error ?? t("planUsage.reset.failed"));
                    return;
                }
                setDone(true);
                setMessage(
                    t(
                        result.outcome === "nothing-to-reset"
                            ? "planUsage.reset.nothing"
                            : result.outcome === "no-credit"
                              ? "planUsage.reset.none"
                              : "planUsage.reset.done"
                    )
                );
                onDone();
            })
            .catch(() => setMessage(t("planUsage.reset.failed")))
            .finally(() => setWorking(false));
    };

    return (
        <Dialog open onOpenChange={(open) => (open || working ? undefined : onClose())}>
            <DialogContent className="max-w-[420px]">
                <DialogHeader>
                    <DialogTitle>{t("planUsage.reset.title")}</DialogTitle>
                    <DialogDescription>
                        {t("planUsage.reset.intro", { count: credits.available })}
                    </DialogDescription>
                </DialogHeader>
                {credits.expiries.length > 0 ? (
                    <ul className="max-h-40 overflow-y-auto overscroll-contain rounded-md border border-border text-xs">
                        {credits.expiries.map((at, index) => (
                            <li
                                key={`${at}:${index}`}
                                className="border-b border-border px-3 py-2 last:border-b-0"
                            >
                                {t("planUsage.reset.expiresAt", {
                                    at: format.dateTime(new Date(at).toISOString())
                                })}
                            </li>
                        ))}
                    </ul>
                ) : null}
                {message ? (
                    <p role="status" className="text-xs text-foreground">
                        {message}
                    </p>
                ) : null}
                <DialogFooter>
                    <Button type="button" variant="ghost" disabled={working} onClick={onClose}>
                        {done ? t("planUsage.reset.close") : t("planUsage.reset.cancel")}
                    </Button>
                    {done ? null : (
                        <Button type="button" disabled={working} onClick={use}>
                            {t("planUsage.reset.use")}
                        </Button>
                    )}
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
