"use client";

/**
 * The accounts this browser is still signed in to, offered on the sign-in page
 * when none of them is active - after signing one out, or after leaving a second
 * sign-in half done. Google's chooser: one press continues as that account, and
 * the form below is for any other.
 *
 * An account Polaris signed out of this browser stays on the list, with why and a
 * way back in, until it is dismissed or signed in to again: the session that held
 * it is gone, but the person at the screen still expects to find it here, and an
 * account that silently vanished read as a fault nobody could name.
 *
 * Initials rather than the photo: a picture is served to a signed-in reader, and
 * on this page nobody is.
 */

import { X } from "lucide-react";
import { useState } from "react";
import type { EndedAccount } from "@/lib/ended-sessions";
import { leaveAccount } from "@/lib/account-switch";
import { postLoginTarget } from "./post-login-target";
import { initials, initialsInk, tintFor } from "@polaris/core";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    dismissEndedAccountAction,
    switchAccountAction,
    type DeviceAccountView
} from "@/app/device-account-actions";

/** An account's initials on its own color, the face every row on this page
 *  gives an account. */
export function AccountInitials({ account }: { account: Pick<DeviceAccountView, "userId" | "name"> }) {
    const tint = tintFor(account.userId);
    return (
        <span
            aria-hidden
            className="grid size-8 shrink-0 place-items-center rounded-full text-xs font-semibold"
            style={{ backgroundColor: tint, color: initialsInk(tint) }}
        >
            {initials(account.name)}
        </span>
    );
}

export function AccountChooser({
    accounts,
    ended = [],
    onSignInAgain
}: {
    accounts: DeviceAccountView[];
    /** Accounts Polaris signed out of this browser, each with its reason. */
    ended?: EndedAccount[];
    /** Start the form below on this account, its address already typed. */
    onSignInAgain?: (account: EndedAccount) => void;
}) {
    const t = useTranslations("auth");
    const [busy, setBusy] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());
    const shownEnded = ended.filter((account) => !dismissed.has(account.id));

    // Gone from the list at once, and back with a sentence if the server refused.
    async function dismiss(account: EndedAccount) {
        setError(null);
        setDismissed((previous) => new Set(previous).add(account.id));
        const result = await dismissEndedAccountAction(account.id).catch(() => ({
            error: t("login.chooserError")
        }));
        if (result.error) {
            setDismissed((previous) => {
                const next = new Set(previous);
                next.delete(account.id);
                return next;
            });
            setError(result.error);
        }
    }

    if (accounts.length === 0 && shownEnded.length === 0) return null;

    async function choose(account: DeviceAccountView) {
        setBusy(account.id);
        setError(null);
        const result = await switchAccountAction(account.id).catch(() => ({
            error: t("login.chooserError")
        }));
        if (result.error) {
            setError(result.error);
            setBusy(null);
            return;
        }
        await leaveAccount(postLoginTarget());
    }

    return (
        <section className="mb-4 flex flex-col gap-2">
            <h2 className="text-xs font-medium text-muted-foreground">{t("login.chooserTitle")}</h2>
            <ul className="flex flex-col gap-1">
                {accounts.map((account) => {
                    return (
                        <li key={account.id}>
                            <button
                                type="button"
                                disabled={busy !== null}
                                onClick={() => void choose(account)}
                                aria-label={t("login.chooserContinue", { name: account.name })}
                                className="flex w-full min-w-0 items-center gap-3 rounded-md border border-border px-3 py-2 text-start transition-colors hover:bg-muted/60 disabled:opacity-60"
                            >
                                <AccountInitials account={account} />
                                <span className="flex min-w-0 flex-1 flex-col">
                                    <span
                                        className="truncate text-sm font-medium"
                                        title={account.name}
                                    >
                                        {account.name}
                                    </span>
                                    <span
                                        className="truncate text-xs text-muted-foreground"
                                        title={account.email}
                                    >
                                        {account.email}
                                    </span>
                                </span>
                            </button>
                        </li>
                    );
                })}
                {shownEnded.map((account) => (
                    <li
                        key={account.id}
                        className="flex w-full min-w-0 items-center gap-3 rounded-md border border-dashed border-border px-3 py-2"
                    >
                        <AccountInitials account={account} />
                        <span className="flex min-w-0 flex-1 flex-col">
                            <span className="truncate text-sm font-medium" title={account.name}>
                                {account.name}
                            </span>
                            <span className="truncate text-xs text-muted-foreground" title={account.email}>
                                {account.email}
                            </span>
                            <span className="text-xs text-muted-foreground">
                                {t(`login.endedReasons.${account.reason}`)}
                            </span>
                        </span>
                        <button
                            type="button"
                            onClick={() => onSignInAgain?.(account)}
                            aria-label={t("login.endedSignInAgainAs", { name: account.name })}
                            className="shrink-0 rounded-md px-2 py-1 text-xs font-medium text-primary hover:bg-muted/60"
                        >
                            {t("login.endedSignInAgain")}
                        </button>
                        <button
                            type="button"
                            onClick={() => void dismiss(account)}
                            aria-label={t("login.endedDismiss", { name: account.name })}
                            title={t("login.endedDismiss", { name: account.name })}
                            className="grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                        >
                            <X className="size-4 shrink-0" aria-hidden />
                        </button>
                    </li>
                ))}
            </ul>
            {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
            <p className="text-center text-xs text-muted-foreground">{t("login.chooserOr")}</p>
        </section>
    );
}
