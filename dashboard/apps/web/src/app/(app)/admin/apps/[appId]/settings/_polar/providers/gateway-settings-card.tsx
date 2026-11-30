"use client";

/**
 * Two deployment-wide gateway settings, beside the deployment's keys: which
 * keyless providers every account may use with no key at all, and the
 * address budget alerts are also posted to.
 *
 * Keyless providers are off until switched on here: anonymous access is a
 * shared allowance and some of them keep what is sent, which is the
 * administrator's call to make. The webhook is optional; the alerts reach
 * each key's owner in Polaris either way.
 */

import { useState } from "react";
import { runAction } from "@/lib/run-action";
import { IntegrationLogo } from "@/components/logos";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Button, Card, CardBody, cn, Input, settingType, Switch } from "@polaris/ui";
import { setBudgetWebhookAction, setKeylessProvidersAction } from "./gateway-key-actions";

export interface KeylessRow {
    slug: string;
    name: string;
}

export function GatewaySettingsCard({
    keyless,
    enabled,
    webhook
}: {
    keyless: readonly KeylessRow[];
    enabled: readonly string[];
    webhook: string;
}) {
    const t = useTranslations("polar");
    const [on, setOn] = useState<Set<string>>(new Set(enabled));
    const [error, setError] = useState<string | null>(null);
    const [address, setAddress] = useState(webhook);
    const [saved, setSaved] = useState(webhook);
    const [webhookError, setWebhookError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);

    const flip = async (slug: string, next: boolean) => {
        const before = on;
        const wanted = new Set(on);
        if (next) wanted.add(slug);
        else wanted.delete(slug);
        setOn(wanted);
        setError(null);
        const result = await runAction(() => setKeylessProvidersAction({ slugs: [...wanted] }), setError);
        if (!result || result.error) {
            setOn(before);
            if (result?.error) setError(result.error);
            return;
        }
        if (result.enabled) setOn(new Set(result.enabled));
    };

    const save = async () => {
        if (busy) return;
        setBusy(true);
        setWebhookError(null);
        const result = await runAction(() => setBudgetWebhookAction({ url: address.trim() }), setWebhookError);
        setBusy(false);
        if (!result) return;
        if (result.error) {
            setWebhookError(result.error);
            return;
        }
        setSaved(address.trim());
    };

    return (
        <Card>
            <CardBody className="space-y-4">
                <div className="space-y-1">
                    <p className={cn(settingType.body, "font-medium")}>{t("gatewayKeys.keyless.title")}</p>
                    <p className={settingType.hint}>{t("gatewayKeys.keyless.hint")}</p>
                </div>
                <ul className="flex flex-col divide-y divide-border rounded-md border border-border">
                    {keyless.map((row) => (
                        <li key={row.slug} className="flex items-center gap-3 px-3 py-2">
                            <IntegrationLogo slug={row.slug} name={row.name} className="size-4 shrink-0" />
                            <span className={cn(settingType.title, "min-w-0 flex-1 truncate")} title={row.name}>
                                {row.name}
                            </span>
                            <Switch
                                checked={on.has(row.slug)}
                                onChange={(next) => void flip(row.slug, next)}
                                aria-label={t("gatewayKeys.keyless.switch", { provider: row.name })}
                            />
                        </li>
                    ))}
                </ul>
                {error ? (
                    <p className={settingType.error} role="alert">
                        {error}
                    </p>
                ) : null}

                <form
                    className="space-y-2 border-t border-border pt-4"
                    onSubmit={(event) => {
                        event.preventDefault();
                        void save();
                    }}
                >
                    <label className="block space-y-1">
                        <span className={cn(settingType.body, "block font-medium")}>{t("gatewayKeys.webhook.title")}</span>
                        <span className={cn(settingType.hint, "block")}>{t("gatewayKeys.webhook.hint")}</span>
                        <Input
                            type="url"
                            inputMode="url"
                            value={address}
                            placeholder={t("gatewayKeys.webhook.placeholder")}
                            aria-invalid={webhookError ? true : undefined}
                            onChange={(event) => setAddress(event.target.value)}
                        />
                    </label>
                    {webhookError ? (
                        <p className={settingType.error} role="alert">
                            {webhookError}
                        </p>
                    ) : null}
                    <div className="flex justify-end">
                        <Button type="submit" size="sm" disabled={busy || address.trim() === saved}>
                            {address.trim() === "" && saved !== "" ? t("gatewayKeys.webhook.clear") : t("gatewayKeys.webhook.save")}
                        </Button>
                    </div>
                </form>
            </CardBody>
        </Card>
    );
}
