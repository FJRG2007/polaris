"use client";

/**
 * The accounts on this browser other than the one an app just refused, and a way to
 * add one more. Choosing one makes it the browser's account and goes back through
 * the app's sign-in hop, a whole page load like every other change of account.
 */

import { useState } from "react";
import { UserRoundX } from "lucide-react";
import { leaveAccount } from "@/lib/account-switch";
import { AccountInitials } from "../login/account-chooser";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { switchAccountAction } from "@/app/device-account-actions";
import { Card, CardBody, CardHeader, CardTitle, PolarisMark, buttonVariants } from "@polaris/ui";

export interface SwitchAccountOption {
    /** The session's id, which is all the switch is handed. */
    readonly id: string;
    readonly userId: string;
    readonly name: string;
    readonly email: string;
}

export function SwitchView({
    name,
    host,
    accounts,
    authorize,
    add,
    max
}: {
    /** The account the app refused. */
    name: string;
    host: string;
    accounts: SwitchAccountOption[];
    /** The app's sign-in hop: where a switch goes, and where Back returns to. */
    authorize: string;
    /** Signing in to one more account, or null when the browser holds all it may. */
    add: string | null;
    /** How many accounts a browser may hold. */
    max: number;
}) {
    const t = useTranslations("auth");
    const [busy, setBusy] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);

    async function choose(account: SwitchAccountOption) {
        setBusy(account.id);
        setError(null);
        const result = await switchAccountAction(account.id).catch(() => ({
            error: t("switchAccount.error")
        }));
        if (result.error) {
            setError(result.error);
            setBusy(null);
            return;
        }
        await leaveAccount(authorize);
    }

    return (
        <main className="grid min-h-dvh grid-cols-[minmax(0,1fr)] place-items-center safe-p-4">
            <Card className="w-full max-w-sm">
                <CardHeader className="items-center">
                    <PolarisMark className="mb-1" />
                    <CardTitle>{t("switchAccount.title")}</CardTitle>
                </CardHeader>
                <CardBody className="flex flex-col gap-4">
                    <div className="flex flex-col items-center gap-2 text-center">
                        <UserRoundX className="size-8 shrink-0 text-muted-foreground" />
                        <p className="min-w-0 max-w-full break-words text-sm text-muted-foreground">
                            {t("switchAccount.body", { name, host })}
                        </p>
                    </div>
                    <section className="flex flex-col gap-2">
                        <h2 className="text-xs font-medium text-muted-foreground">
                            {t("login.chooserTitle")}
                        </h2>
                        <ul className="flex flex-col gap-1">
                            {accounts.map((account) => (
                                <li key={account.id}>
                                    <button
                                        type="button"
                                        disabled={busy !== null}
                                        aria-busy={busy === account.id}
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
                            ))}
                        </ul>
                        {error ? (
                            <p role="alert" className="text-sm text-danger">
                                {error}
                            </p>
                        ) : null}
                    </section>
                    {add ? (
                        <a href={add} className={buttonVariants({ variant: "secondary" })}>
                            {t("switchAccount.add")}
                        </a>
                    ) : (
                        <p className="text-center text-xs text-muted-foreground">
                            {t("switchAccount.full", { max })}
                        </p>
                    )}
                    <p className="text-center text-sm">
                        {/* A full load: the page behind it is drawn by the server. */}
                        <a
                            href={authorize}
                            className="underline underline-offset-2 hover:text-foreground"
                        >
                            {t("switchAccount.back")}
                        </a>
                    </p>
                </CardBody>
            </Card>
        </main>
    );
}
