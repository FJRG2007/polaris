"use client";

/** A new spending limit for a group or one person. */

import { useState } from "react";
import type { AccessPage } from "@/lib/polar/company/shared";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { METRICS, PERIODS, type LimitScopeType } from "@/lib/polar/company/rules";
import {
    Button,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Input,
    Select
} from "@polaris/ui";

export interface LimitInput {
    scopeType: LimitScopeType;
    scopeId: string;
    provider: string;
    model: string;
    metric: (typeof METRICS)[number];
    period: (typeof PERIODS)[number];
    amount: number;
}

const ANY = "*";

export function LimitDialog({
    page,
    onSave,
    onClose
}: {
    page: AccessPage;
    onSave: (input: LimitInput) => Promise<boolean>;
    onClose: () => void;
}) {
    const t = useTranslations("polar");
    const who = [
        ...page.groups.map((group) => ({
            value: `${group.scopeType}:${group.scopeId}`,
            label: group.scopeType === "everyone" ? t("access.everyone") : group.name
        })),
        ...page.people.map((person) => ({ value: `user:${person.id}`, label: person.name }))
    ];
    const [target, setTarget] = useState(who[0]?.value ?? "");
    const [provider, setProvider] = useState(ANY);
    const [model, setModel] = useState(ANY);
    const [metric, setMetric] = useState<LimitInput["metric"]>("usd");
    const [period, setPeriod] = useState<LimitInput["period"]>("month");
    const [amount, setAmount] = useState("");
    const [busy, setBusy] = useState(false);
    const value = Number(amount);
    const models = page.providers.find((entry) => entry.slug === provider)?.models ?? [];

    const save = async () => {
        const [scopeType, scopeId] = target.split(":") as [LimitScopeType, string];
        setBusy(true);
        await onSave({
            scopeType,
            scopeId,
            provider: provider === ANY ? "" : provider,
            model: model === ANY ? "" : model,
            metric,
            period,
            amount: value
        });
        setBusy(false);
    };

    return (
        <Dialog open onOpenChange={(next) => !next && !busy && onClose()}>
            <DialogContent className="flex max-h-[90vh] flex-col sm:max-w-md">
                <DialogHeader>
                    <DialogTitle>{t("access.addLimit")}</DialogTitle>
                    <DialogDescription>{t("access.limitHint")}</DialogDescription>
                </DialogHeader>
                <div className="flex min-h-0 flex-col gap-3 overflow-y-auto overscroll-contain">
                    <Select value={target} onValueChange={setTarget} options={who} aria-label={t("access.who")} />
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <Input
                            value={amount}
                            inputMode="decimal"
                            placeholder={t("access.amount")}
                            aria-label={t("access.amount")}
                            onChange={(event) => setAmount(event.target.value.replace(/[^0-9.]/g, ""))}
                        />
                        <Select
                            value={metric}
                            onValueChange={(next) => setMetric(METRICS.find((entry) => entry === next) ?? "usd")}
                            aria-label={t("access.metric")}
                            options={METRICS.map((entry) => ({ value: entry, label: t(`access.metrics.${entry}`) }))}
                        />
                    </div>
                    <Select
                        value={period}
                        onValueChange={(next) => setPeriod(PERIODS.find((entry) => entry === next) ?? "month")}
                        aria-label={t("access.period")}
                        options={PERIODS.map((entry) => ({ value: entry, label: t(`access.periods.${entry}`) }))}
                    />
                    <Select
                        value={provider}
                        onValueChange={(next) => {
                            setProvider(next);
                            setModel(ANY);
                        }}
                        aria-label={t("access.provider")}
                        options={[
                            { value: ANY, label: t("access.allProviders") },
                            ...page.providers.map((entry) => ({ value: entry.slug, label: entry.name }))
                        ]}
                    />
                    {provider !== ANY && models.length > 0 ? (
                        <Select
                            value={model}
                            onValueChange={setModel}
                            aria-label={t("access.model")}
                            options={[
                                { value: ANY, label: t("company.allModels") },
                                ...models.map((entry) => ({ value: entry.id, label: entry.name }))
                            ]}
                        />
                    ) : null}
                </div>
                <DialogFooter className="flex-wrap gap-2">
                    <Button variant="outline" disabled={busy} onClick={onClose}>
                        {t("access.cancel")}
                    </Button>
                    <Button disabled={busy || !target || !(value > 0)} onClick={() => void save()}>
                        {t("access.save")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
