"use client";

/** The accounts at other DNS hosts Polaris writes records with, and adding one. */

import { useState, useTransition } from "react";
import { CheckCircle2, TriangleAlert } from "lucide-react";
import {
    Button,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    cn,
    settingType
} from "@polaris/ui";
import { runAction } from "@/lib/run-action";
import { IntegrationLogo } from "@/components/logos";
import { dnsHost } from "@/lib/dns/providers/catalog";
import { disconnectDnsAccountAction } from "./actions";
import type { AccountView } from "@/lib/dns/providers/accounts";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { IntegrationDialogProps } from "./integrations-view";
import { DnsAccountForm, DnsHostLogo } from "@/components/dns/dns-account-form";

export function DnsAccountsDialog({ card, onClose }: IntegrationDialogProps) {
    const t = useTranslations("admin");
    const [accounts, setAccounts] = useState<AccountView[]>(card.dnsAccounts ?? []);
    const [note, setNote] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [pending, startTransition] = useTransition();

    function disconnect(id: string) {
        setNote(null);
        setError(null);
        startTransition(async () => {
            const result = await runAction(() => disconnectDnsAccountAction({ id }), setError);
            if (!result) return;
            if (result.error) setError(result.error);
            else setAccounts((held) => held.filter((account) => account.id !== id));
        });
    }

    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent className="max-w-md">
                <DialogHeader>
                    <DialogTitle className="flex items-center gap-2">
                        <IntegrationLogo slug={card.slug} className="size-5" />
                        {card.name}
                    </DialogTitle>
                    <DialogDescription>{card.description}</DialogDescription>
                </DialogHeader>
                <div className="flex flex-col gap-4">
                    {accounts.length > 0 ? (
                        <ul className="flex flex-col gap-2">
                            {accounts.map((account) => (
                                <li
                                    key={account.id}
                                    className="flex items-center justify-between gap-3 rounded-md border border-border bg-surface/40 p-2.5"
                                >
                                    <span className="flex min-w-0 items-center gap-2.5">
                                        <DnsHostLogo
                                            id={account.provider}
                                            className="size-5 shrink-0"
                                        />
                                        <span className="flex min-w-0 flex-col">
                                            <span
                                                className={cn(
                                                    settingType.body,
                                                    "flex items-center gap-1.5"
                                                )}
                                            >
                                                {dnsHost(account.provider)?.name}
                                                {account.error ? (
                                                    <TriangleAlert className="size-3.5 shrink-0 text-warning" />
                                                ) : (
                                                    <CheckCircle2 className="size-3.5 shrink-0 text-success" />
                                                )}
                                            </span>
                                            <span
                                                className={cn(settingType.hint, "truncate")}
                                                title={account.label}
                                            >
                                                {account.label}
                                            </span>
                                            {account.error ? (
                                                <span className={cn(settingType.hint, "break-words")}>
                                                    {account.error}
                                                </span>
                                            ) : null}
                                        </span>
                                    </span>
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        size="sm"
                                        className="shrink-0"
                                        disabled={pending}
                                        onClick={() => disconnect(account.id)}
                                    >
                                        {t("integrations.dialog.disconnect")}
                                    </Button>
                                </li>
                            ))}
                        </ul>
                    ) : null}
                    {error ? (
                        <p role="alert" className={settingType.error}>
                            {error}
                        </p>
                    ) : null}
                    {note ? (
                        <p role="status" className={settingType.hint}>
                            {note}
                        </p>
                    ) : null}
                    <DnsAccountForm
                        submitLabel={t("integrations.dialog.connect")}
                        onConnected={(account, domains) => {
                            setAccounts((held) => [
                                ...held.filter((one) => one.id !== account.id),
                                account
                            ]);
                            setError(null);
                            setNote(t("dnsAccounts.connected", { count: domains.length }));
                        }}
                    />
                </div>
            </DialogContent>
        </Dialog>
    );
}
