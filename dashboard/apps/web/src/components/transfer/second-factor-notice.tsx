"use client";

/**
 * What a transfer screen shows when the account has no second factor: every
 * transfer asks for one (`lib/transfer/second-factor.ts`), so the refusal
 * carries the way to set it up rather than only saying no.
 */

import Link from "next/link";
import {
    Button,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle
} from "@polaris/ui";
import { ShieldCheck } from "lucide-react";
import { useTranslations } from "@/components/i18n/i18n-provider";

/** The refusal code the transfer actions answer with. */
export const NO_SECOND_FACTOR = "no-second-factor";

/** Whether an action's answer is the "set up a second factor first" refusal. */
export function needsSecondFactor(answer: unknown): boolean {
    return (
        typeof answer === "object" &&
        answer !== null &&
        (answer as { code?: unknown }).code === NO_SECOND_FACTOR
    );
}

export function SecondFactorNotice({ message }: { message: string }) {
    const t = useTranslations("ownership");
    return (
        <div
            role="alert"
            className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-md border border-border p-3"
        >
            <p className="min-w-0 flex-[1_1_16rem] break-words text-sm">{message}</p>
            <Button asChild size="sm" variant="outline">
                <Link href="/account/security/two-factor">
                    <ShieldCheck className="size-4" />
                    {t("errors.setUpSecondFactor")}
                </Link>
            </Button>
        </div>
    );
}

/** The same refusal for a transfer started from a menu, which has nowhere to
 *  say it: a small dialog with the way to set one up. Null message: shut. */
export function SecondFactorDialog({
    message,
    onClose
}: {
    message: string | null;
    onClose: () => void;
}) {
    const t = useTranslations("ownership");
    return (
        <Dialog open={message !== null} onOpenChange={(next) => (next ? undefined : onClose())}>
            <DialogContent className="max-w-sm">
                <DialogHeader>
                    <DialogTitle>{t("errors.setUpSecondFactor")}</DialogTitle>
                    <DialogDescription>{message}</DialogDescription>
                </DialogHeader>
                <DialogFooter>
                    <Button variant="ghost" onClick={onClose}>
                        {t("cancel")}
                    </Button>
                    <Button asChild>
                        <Link href="/account/security/two-factor" onClick={onClose}>
                            <ShieldCheck className="size-4" />
                            {t("errors.setUpSecondFactor")}
                        </Link>
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
