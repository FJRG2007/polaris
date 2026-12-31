"use client";

/**
 * A link to give somebody instead of the password: which address it opens and how long
 * it works. It is shown once made and kept nowhere; a new password ends them all.
 */

import { useState } from "react";
import { Loader2, Link2 } from "lucide-react";
import { PASSWORD_LINK_HOURS } from "@polaris/core";
import { Button, CopyButton, Select } from "@polaris/ui";
import { servicePasswordLinkAction } from "./password-actions";
import { SendLinkButton } from "@/components/send-link-button";
import { useDisplayFormat } from "@/components/display-format";
import { useTranslations } from "@/components/i18n/i18n-provider";

export function PasswordLink({
    applicationId,
    addresses
}: {
    applicationId: string;
    addresses: readonly { readonly id: string; readonly address: string }[];
}) {
    const t = useTranslations("deployConfig");
    const format = useDisplayFormat();
    const [address, setAddress] = useState(addresses[0]?.id ?? "");
    const [hours, setHours] = useState("24");
    const [made, setMade] = useState<{ url: string; until: number } | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [pending, setPending] = useState(false);

    async function make() {
        if (pending) return;
        setPending(true);
        setError(null);
        const result = await servicePasswordLinkAction(applicationId, {
            addressId: address,
            hours: Number(hours)
        }).catch(() => ({ error: t("password.link.failed") }));
        setPending(false);
        if (result.error !== undefined) return setError(result.error);
        setMade(result);
    }

    return (
        <section className="flex min-w-0 flex-col gap-2 border-t border-border pt-3">
            <div className="flex min-w-0 flex-col gap-0.5">
                <span className="text-xs font-medium">{t("password.link.title")}</span>
                <span className="text-xs text-foreground-subtle">{t("password.link.hint")}</span>
            </div>
            <div className="flex min-w-0 flex-wrap items-center gap-2">
                {addresses.length > 1 ? (
                    <div className="min-w-0 flex-[2_1_14rem]">
                        <Select
                            value={address}
                            onValueChange={(next) => {
                                setAddress(next);
                                setMade(null);
                            }}
                            aria-label={t("password.link.address")}
                            options={addresses.map((one) => ({ value: one.id, label: one.address }))}
                        />
                    </div>
                ) : null}
                <div className="min-w-0 flex-[1_1_8rem]">
                    <Select
                        value={hours}
                        onValueChange={(next) => {
                            setHours(next);
                            setMade(null);
                        }}
                        aria-label={t("password.link.lasts")}
                        options={PASSWORD_LINK_HOURS.map((one) => ({
                            value: String(one),
                            label:
                                one < 24
                                    ? t("password.link.hours", { count: one })
                                    : t("password.link.days", { count: one / 24 })
                        }))}
                    />
                </div>
                <Button variant="secondary" aria-disabled={pending} onClick={() => void make()}>
                    {pending ? (
                        <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden />
                    ) : (
                        <Link2 className="size-4 shrink-0" aria-hidden />
                    )}
                    {t("password.link.make")}
                </Button>
            </div>
            {error ? (
                <p role="alert" className="text-xs text-danger">
                    {error}
                </p>
            ) : null}
            {made ? (
                <div className="flex min-w-0 flex-col gap-2 rounded-md border border-border p-2">
                    <code className="break-all font-mono text-xs">{made.url}</code>
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <CopyButton value={made.url} />
                        <SendLinkButton text={made.url} />
                        <span className="min-w-0 text-xs text-muted-foreground">
                            {t("password.link.until", { when: format.dateTime(made.until) })}
                        </span>
                    </div>
                </div>
            ) : null}
        </section>
    );
}
