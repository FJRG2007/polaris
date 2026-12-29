"use client";

/** One quota on a person, a group or a policy: a number, empty for no limit. */

import { useState } from "react";
import type { ScopePrincipalType } from "@polaris/core";
import { Button, Input, cn, settingType } from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { saveQuotaAction, type AppQuota } from "@/app/(app)/admin/access-limits/actions";

export function QuotaRow({
    principal,
    quota,
    onSaved
}: {
    principal: { type: ScopePrincipalType; id: string };
    quota: AppQuota;
    onSaved: () => Promise<void>;
}) {
    const t = useTranslations("admin");
    const stored = quota.amount === null ? "" : String(quota.amount);
    const [value, setValue] = useState(stored);
    const [shown, setShown] = useState(stored);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    if (shown !== stored) {
        setShown(stored);
        setValue(stored);
    }
    const valid = value === "" || /^\d{1,6}$/.test(value);

    async function save() {
        if (!valid || value === stored) return;
        setBusy(true);
        setError(null);
        try {
            const result = await saveQuotaAction({
                principal,
                limitId: quota.id,
                amount: value === "" ? null : Number(value)
            });
            if (result.error) setError(result.error);
            else await onSaved();
        } catch {
            setError(t("accessLimits.failed"));
        } finally {
            setBusy(false);
        }
    }

    return (
        <form
            className="flex min-w-0 flex-wrap items-center gap-2"
            onSubmit={(event) => {
                event.preventDefault();
                void save();
            }}
        >
            <span className="min-w-0 flex-[1_1_12rem]">
                <span className="block break-words text-sm">{quota.label}</span>
                {quota.hint && <span className={cn(settingType.hint, "block")}>{quota.hint}</span>}
                {quota.used !== null && (
                    <span className={cn(settingType.hint, "block")}>
                        {t("appLimits.used", { count: quota.used })}
                    </span>
                )}
            </span>
            <Input
                className="w-28"
                inputMode="numeric"
                value={value}
                disabled={busy}
                aria-invalid={!valid}
                aria-label={quota.label}
                placeholder={t("accessLimits.all")}
                onChange={(event) => setValue(event.target.value.trim())}
            />
            <Button type="submit" size="sm" disabled={busy || !valid || value === stored}>
                {t("appLimits.save")}
            </Button>
            {error && (
                <p role="alert" className={cn(settingType.error, "basis-full")}>
                    {error}
                </p>
            )}
        </form>
    );
}
