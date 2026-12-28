"use client";

/**
 * The shelf's settings: personal or business (an organization's books are
 * always a business), the currency new accounts start in, and a business's
 * cost centers. Saved as they change, put back if the server refuses.
 */

import { CURRENCIES } from "../model/money";
import { useCallback, useState } from "react";
import type { SettingsView } from "../model/views";
import { Field, ReadFailed, RowsSkeleton } from "./parts";
import { CalendarFeedSection, HistorySection } from "./settings-extras";
import { unwrap, useFinanceRead, useFinanceT } from "./i18n";
import { Button, Input, SegmentedControl, Select, useToast, cn, removingRow } from "@polaris/ui";
import { archiveCostCenterAction, readSettingsAction, saveCostCenterAction, saveSettingsAction } from "../actions/books";

export function SettingsScreen() {
    const t = useFinanceT();
    const toast = useToast();
    const read = useCallback(async () => (await unwrap(() => readSettingsAction(), t("errors.readFailed"))).settings, [t]);
    const settings = useFinanceRead<SettingsView>("settings", read);
    const [center, setCenter] = useState("");
    const [leaving, setLeaving] = useState<string | null>(null);

    if (!settings.data) return settings.error ? <ReadFailed message={settings.error} retry={settings.refresh} /> : <RowsSkeleton rows={3} />;
    const data = settings.data;

    const save = async (next: { mode: SettingsView["mode"]; currency: string }) => {
        if (next.mode === data.mode && next.currency === data.currency) return;
        settings.replace({ ...data, ...next });
        try {
            const answer = await unwrap(() => saveSettingsAction(next), t("errors.saveFailed"));
            settings.replace(answer.settings);
        } catch (caught) {
            settings.replace(data);
            toast.show({ title: t("errors.saveFailed"), body: (caught as Error).message });
        }
    };

    const addCenter = async () => {
        const name = center.trim();
        if (!name) return;
        setCenter("");
        try {
            await unwrap(() => saveCostCenterAction({ name }), t("errors.saveFailed"));
            settings.refresh();
        } catch (caught) {
            setCenter(name);
            toast.show({ title: t("errors.saveFailed"), body: (caught as Error).message });
        }
    };

    const archive = async (id: string) => {
        setLeaving(id);
        try {
            await unwrap(() => archiveCostCenterAction({ id }), t("errors.saveFailed"));
            settings.replace({ ...data, costCenters: data.costCenters.filter((one) => one.id !== id) });
        } catch (caught) {
            toast.show({ title: t("errors.saveFailed"), body: (caught as Error).message });
        } finally {
            setLeaving(null);
        }
    };

    return (
        <div className="flex max-w-2xl flex-col gap-6">
            <section className="flex flex-col gap-3">
                <h2 className="text-sm font-semibold">{t("settings.mode")}</h2>
                {data.modeLocked ? (
                    <p className="text-sm text-muted-foreground">{t("settings.orgBusiness", { name: data.orgName ?? "" })}</p>
                ) : (
                    <SegmentedControl
                        value={data.mode}
                        onValueChange={(mode: string) => void save({ mode: mode as SettingsView["mode"], currency: data.currency })}
                        options={[
                            { value: "personal", label: t("settings.personal") },
                            { value: "business", label: t("settings.business") }
                        ]}
                        aria-label={t("settings.mode")}
                    />
                )}
                <p className="text-sm text-muted-foreground">{data.mode === "business" ? t("settings.businessHint") : t("settings.personalHint")}</p>
            </section>
            <Field label={t("settings.currency")}>
                <Select className="w-40" value={data.currency} onValueChange={(currency) => void save({ mode: data.mode, currency })} options={CURRENCIES.map((code) => ({ value: code, label: code }))} />
            </Field>
            {data.mode === "business" ? (
                <section className="flex flex-col gap-3">
                    <h2 className="text-sm font-semibold">{t("settings.costCenters")}</h2>
                    <p className="text-sm text-muted-foreground">{t("settings.costCentersHint")}</p>
                    {data.costCenters.length ? (
                        <ul className="flex flex-col divide-y rounded-lg border">
                            {data.costCenters.map((one) => (
                                <li key={one.id} inert={leaving === one.id || undefined} className={cn("flex min-w-0 items-center gap-3 px-3 py-2", leaving === one.id && removingRow)}>
                                    <span className="min-w-0 flex-1 truncate" title={one.name}>{one.name}</span>
                                    <Button variant="ghost" size="sm" onClick={() => void archive(one.id)}>{t("settings.archive")}</Button>
                                </li>
                            ))}
                        </ul>
                    ) : null}
                    <form
                        className="flex gap-2"
                        onSubmit={(event) => {
                            event.preventDefault();
                            void addCenter();
                        }}
                    >
                        <Input value={center} onChange={(event) => setCenter(event.target.value)} maxLength={80} placeholder={t("settings.costCenterPlaceholder")} aria-label={t("settings.costCenterPlaceholder")} />
                        <Button type="submit" variant="outline" aria-disabled={!center.trim()}>{t("settings.addCostCenter")}</Button>
                    </form>
                </section>
            ) : null}
            <CalendarFeedSection />
            <HistorySection />
        </div>
    );
}
