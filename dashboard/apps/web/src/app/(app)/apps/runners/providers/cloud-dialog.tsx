"use client";

/** How one cloud account rents runner machines: where, what size, and the limits. */

import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { cloudOptionsAction, saveBackendAction } from "./actions";
import type { CiAccountView } from "@/lib/runners/backends/store";
import type { RunnerComputeSize } from "@/lib/app-extensions/types";
import { useLocale, useTranslations } from "@/components/i18n/i18n-provider";
import { Button, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, Input, Select } from "@polaris/ui";
import {
    CLOUD_LIFETIME_LEAST,
    CLOUD_LIFETIME_MOST,
    CLOUD_VM_DEFAULTS,
    CLOUD_VMS_MOST,
    cloudRunnerConfigSchema
} from "@polaris/core";

/** The select's value for "pick the size for me", which is stored empty. */
const AUTO = "auto";

export function CloudDialog({ account, onClose }: { account: CiAccountView; onClose: () => void }) {
    const t = useTranslations("runnerBackends");
    const locale = useLocale();
    const router = useRouter();
    const held = account.cloud!.config;
    const [pending, startTransition] = useTransition();
    const [error, setError] = useState<string | null>(null);
    const [regions, setRegions] = useState<readonly { id: string; label: string }[] | null>(null);
    const [sizes, setSizes] = useState<readonly RunnerComputeSize[]>([]);
    const [region, setRegion] = useState(held?.region ?? "");
    const [size, setSize] = useState(held?.size || AUTO);
    const [fields, setFields] = useState({
        maxVms: String(held?.maxVms ?? CLOUD_VM_DEFAULTS.maxVms),
        lifetimeMinutes: String(held?.lifetimeMinutes ?? CLOUD_VM_DEFAULTS.lifetimeMinutes),
        spendCap: String(held?.spendCap ?? CLOUD_VM_DEFAULTS.spendCap),
        monthlyMinutes: String(account.backend?.monthlyMinutes ?? CLOUD_VM_DEFAULTS.monthlyMinutes)
    });

    useEffect(() => {
        let gone = false;
        void cloudOptionsAction(account.connectionId, null).then((result) => {
            if (gone) return;
            if (result.error) setError(result.error);
            setRegions(result.regions ?? []);
        });
        return () => {
            gone = true;
        };
    }, [account.connectionId]);

    useEffect(() => {
        let gone = false;
        setSizes([]);
        if (!region) return;
        void cloudOptionsAction(account.connectionId, region).then((result) => {
            if (gone) return;
            if (result.error) setError(result.error);
            setSizes(result.sizes ?? []);
        });
        return () => {
            gone = true;
        };
    }, [account.connectionId, region]);

    const config = {
        region,
        size: size === AUTO ? "" : size,
        maxVms: fields.maxVms,
        lifetimeMinutes: fields.lifetimeMinutes,
        spendCap: fields.spendCap
    };
    const minutes = fields.monthlyMinutes.trim() === "" ? null : Number(fields.monthlyMinutes);
    const valid =
        cloudRunnerConfigSchema.safeParse(config).success &&
        (minutes === null || (Number.isInteger(minutes) && minutes > 0));

    function sizeLabel(entry: RunnerComputeSize): string {
        if (entry.priceHourly === null || !entry.currency) return entry.label;
        const price = new Intl.NumberFormat(locale, {
            style: "currency",
            currency: entry.currency,
            maximumFractionDigits: 4
        }).format(entry.priceHourly);
        return t("cloud.sizePrice", { size: entry.label, price });
    }

    function save() {
        setError(null);
        startTransition(async () => {
            const result = await saveBackendAction({
                connectionId: account.connectionId,
                config,
                monthlyMinutes: minutes
            });
            router.refresh();
            if (result.error) setError(result.error);
            else onClose();
        });
    }

    const number = (name: keyof typeof fields, min: number, max?: number) => (
        <label className="flex flex-col gap-1 text-sm">
            <span>{t(`cloud.fields.${name}`)}</span>
            <Input
                type="number"
                min={min}
                max={max}
                inputMode="decimal"
                value={fields[name]}
                onChange={(event) => setFields((current) => ({ ...current, [name]: event.target.value }))}
            />
            <span className="text-xs text-muted-foreground">{t(`cloud.hints.${name}`)}</span>
        </label>
    );

    return (
        <Dialog open onOpenChange={(next) => (next || pending ? undefined : onClose())}>
            <DialogContent className="max-h-[85vh] max-w-lg overflow-y-auto overscroll-contain">
                <DialogHeader>
                    <DialogTitle>
                        {account.cloud!.service} - {account.label}
                    </DialogTitle>
                    <DialogDescription>{t("cloud.steps")}</DialogDescription>
                </DialogHeader>
                <div className="flex flex-col gap-3">
                    <label className="flex flex-col gap-1 text-sm">
                        <span>{t("cloud.fields.region")}</span>
                        <Select
                            value={region}
                            onValueChange={(value) => {
                                setRegion(value);
                                setSize(AUTO);
                            }}
                            disabled={regions === null}
                            placeholder={regions === null ? t("cloud.loading") : t("cloud.chooseRegion")}
                            options={(regions ?? []).map((entry) => ({ value: entry.id, label: entry.label }))}
                        />
                    </label>
                    <label className="flex flex-col gap-1 text-sm">
                        <span>{t("cloud.fields.size")}</span>
                        <Select
                            value={size}
                            onValueChange={setSize}
                            options={[
                                { value: AUTO, label: t("cloud.autoSize") },
                                ...sizes.map((entry) => ({ value: entry.id, label: sizeLabel(entry) }))
                            ]}
                        />
                        <span className="text-xs text-muted-foreground">{t("cloud.hints.size")}</span>
                    </label>
                    {number("maxVms", 1, CLOUD_VMS_MOST)}
                    {number("lifetimeMinutes", CLOUD_LIFETIME_LEAST, CLOUD_LIFETIME_MOST)}
                    {number("spendCap", 1)}
                    {number("monthlyMinutes", 1)}
                    {error ? (
                        <p role="alert" className="text-sm text-danger">
                            {error}
                        </p>
                    ) : null}
                    <Button disabled={!valid || pending} onClick={save}>
                        {pending ? t("accounts.checking") : t("accounts.save")}
                    </Button>
                </div>
            </DialogContent>
        </Dialog>
    );
}
