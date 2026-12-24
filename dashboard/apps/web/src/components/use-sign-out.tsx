"use client";

/**
 * Sign out of this browser, asking first only when it would cost the account its
 * encrypted chat history (`signOutLosesHistory`): this browser is the last one
 * holding it and nothing backs it up. Every other sign-out goes straight through,
 * and the question is a dialog of the app's own, never the browser's.
 *
 * Resolves to what `signOut` does (a refusal to show, else null); backing out of
 * the question is false, with the session left as it was.
 */

import { useCallback, type ReactNode } from "react";
import { signOut } from "@/lib/auth-client";
import { currentAccount } from "@/lib/account-marker";
import { useConfirm } from "@/components/confirm-dialog";
import { useTranslations } from "@/components/i18n/i18n-provider";

export function useSignOut(): [() => Promise<string | null | false>, ReactNode] {
    const t = useTranslations("components");
    const [confirm, element] = useConfirm();
    const run = useCallback(async () => {
        const account = currentAccount();
        const risk = account
            ? await import("@/lib/chat/e2ee/sign-out-risk")
                  .then((module) => module.signOutRisk(account))
                  // A check that could not run is not a safe answer: the reader is asked.
                  .catch(() => "unknown" as const)
            : "none";
        if (risk !== "none") {
            const known = risk === "loses";
            const ok = await confirm({
                title: t(
                    known ? "signOutLosesHistory.title" : "signOutLosesHistory.uncertainTitle"
                ),
                description: t(
                    known
                        ? "signOutLosesHistory.description"
                        : "signOutLosesHistory.uncertainDescription"
                ),
                confirmLabel: t("signOutLosesHistory.confirm"),
                danger: true
            });
            if (!ok) return false;
        }
        return signOut();
    }, [confirm, t]);
    return [run, element];
}
