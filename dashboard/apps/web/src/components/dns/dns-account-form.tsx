"use client";

/**
 * Connecting an account at a DNS host other than Cloudflare. The same form in the
 * integrations dialog, where the host is picked, and in the domain setup, where the
 * domain's own nameservers already say which one it is.
 *
 * The key is only ever sent to the server, which checks it by reading the account's
 * domains and stores it encrypted.
 */

import { runAction } from "@/lib/run-action";
import { useState, useTransition } from "react";
import { ExternalLink, Loader2 } from "lucide-react";
import { IntegrationLogo } from "@/components/logos";
import * as catalog from "@/lib/dns/providers/catalog";
import type { AccountView } from "@/lib/dns/providers/accounts";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Button, Input, Select, cn, settingType } from "@polaris/ui";
import { connectDnsAccountAction } from "@/app/(app)/admin/integrations/actions";

/** Each host's mark, where it is known by another name in the logo list. */
const LOGO: Partial<Record<catalog.DnsHostId, string>> = { route53: "aws" };

export function DnsHostLogo({ id, className }: { id: catalog.DnsHostId; className?: string }) {
    return <IntegrationLogo slug={LOGO[id] ?? id} className={className} />;
}

export function DnsAccountForm({
    fixed,
    submitLabel,
    onConnected
}: {
    /** The host, when it is already known. */
    fixed?: catalog.DnsHostId;
    submitLabel: string;
    onConnected: (account: AccountView, domains: string[]) => void | Promise<void>;
}) {
    const t = useTranslations("admin");
    const [picked, setPicked] = useState<catalog.DnsHostId | "">(fixed ?? "");
    const [key, setKey] = useState("");
    const [secret, setSecret] = useState("");
    const [error, setError] = useState<string | null>(null);
    const [pending, startTransition] = useTransition();
    const host = catalog.dnsHost(picked);
    const ready = host !== null && key.trim() !== "" && (!host.pair || secret.trim() !== "");

    function connect() {
        if (!host || !ready || pending) return;
        setError(null);
        startTransition(async () => {
            const result = await runAction(
                () => connectDnsAccountAction({ provider: host.id, key, secret }),
                setError
            );
            if (!result) return;
            if ("error" in result) {
                setError(result.error);
                return;
            }
            setKey("");
            setSecret("");
            if (!fixed) setPicked("");
            await onConnected(result.account, result.domains);
        });
    }

    return (
        <form
            className="flex flex-col gap-3"
            onSubmit={(event) => {
                event.preventDefault();
                // Inside a larger form in the setup, whose own submit is not this one.
                event.stopPropagation();
                connect();
            }}
        >
            {fixed ? null : (
                <label className={cn(settingType.body, "flex flex-col gap-1")}>
                    {t("dnsAccounts.provider")}
                    <Select
                        value={picked}
                        onValueChange={(value) => {
                            setPicked(value as catalog.DnsHostId);
                            setKey("");
                            setSecret("");
                            setError(null);
                        }}
                        placeholder={t("dnsAccounts.pick")}
                        options={catalog.DNS_HOSTS.map((one) => ({
                            value: one.id,
                            label: one.name
                        }))}
                    />
                </label>
            )}
            {host ? (
                <>
                    <div className="flex flex-col gap-1">
                        <span className={settingType.hint}>{t(`dnsAccounts.hint.${host.id}`)}</span>
                        <a
                            href={host.keysUrl}
                            target="_blank"
                            rel="noreferrer noopener"
                            className={cn(
                                settingType.small,
                                "inline-flex w-fit items-center gap-1 text-primary hover:underline"
                            )}
                        >
                            {t("dnsAccounts.create", { provider: host.name })}
                            <ExternalLink className="size-3" />
                        </a>
                    </div>
                    <label className={cn(settingType.body, "flex flex-col gap-1")}>
                        <span>
                            {host.pair ? t("dnsAccounts.key") : t("dnsAccounts.token")}{" "}
                            <span aria-hidden className="text-danger">
                                *
                            </span>
                        </span>
                        <Input
                            // An access key's id is not the secret half, and seeing it is
                            // how somebody checks which one they pasted.
                            type={host.pair ? "text" : "password"}
                            value={key}
                            onChange={(event) => setKey(event.target.value)}
                            autoComplete="off"
                            spellCheck={false}
                            required
                        />
                    </label>
                    {host.pair ? (
                        <label className={cn(settingType.body, "flex flex-col gap-1")}>
                            <span>
                                {t("dnsAccounts.secret")}{" "}
                                <span aria-hidden className="text-danger">
                                    *
                                </span>
                            </span>
                            <Input
                                type="password"
                                value={secret}
                                onChange={(event) => setSecret(event.target.value)}
                                autoComplete="off"
                                required
                            />
                        </label>
                    ) : null}
                </>
            ) : null}
            {error ? (
                <p role="alert" className={settingType.error}>
                    {error}
                </p>
            ) : null}
            {host ? (
                <div className="flex justify-end">
                    <Button type="submit" size="sm" disabled={pending || !ready}>
                        {pending ? <Loader2 className="size-4 animate-spin" /> : null}
                        {submitLabel}
                    </Button>
                </div>
            ) : null}
        </form>
    );
}
