"use client";

/** A page's metrics: what is charted, and where to send its points. */

import { Field, FormDialog } from "./forms";
import { unwrap, useStatusT } from "./i18n";
import { Pencil, Trash2 } from "lucide-react";
import type { MetricRow } from "../lib/metrics";
import { hostUi } from "@polaris/app-host/client";
import { useCallback, useEffect, useState } from "react";
import { CALCS, PERIODS, metricInput } from "../model/metrics";
import { Button, CopyButton, Input, Select, Switch, useToast } from "@polaris/ui";
import {
    deleteMetricAction,
    listMetricsAction,
    saveMetricAction
} from "../actions/manage";

type Draft = Omit<MetricRow, "id"> & { id: string | null };

const NEW: Draft = {
    id: null,
    name: "",
    unit: "",
    calc: "average",
    decimals: 0,
    visible: true,
    period: "day"
};

export function MetricsSection({ pageId }: { pageId: string }) {
    const t = useStatusT();
    const toast = useToast();
    const appUrl = hostUi.appUrl.useAppUrl();
    const [rows, setRows] = useState<readonly MetricRow[] | null>(null);
    const [editing, setEditing] = useState<Draft | null>(null);

    const load = useCallback(() => {
        unwrap(() => listMetricsAction({ id: pageId }), t("errors.generic"))
            .then((answer) => setRows(answer.items))
            .catch((caught: Error) =>
                toast.show({ title: t("errors.loadFailed"), body: caught.message })
            );
    }, [pageId, t, toast]);
    useEffect(load, [load]);

    const remove = (id: string) => {
        const before = rows;
        setRows((current) => current?.filter((row) => row.id !== id) ?? null);
        unwrap(() => deleteMetricAction({ pageId, id }), t("errors.generic")).catch(
            (caught: Error) => {
                setRows(before);
                toast.show({ title: t("errors.deleteFailed"), body: caught.message });
            }
        );
    };

    return (
        <section className="mt-10 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold">{t("metrics.title")}</h3>
                <Button variant="outline" size="sm" onClick={() => setEditing(NEW)}>
                    {t("metrics.add")}
                </Button>
            </div>
            {rows && rows.length > 0 ? (
                <ul className="divide-y divide-border rounded-lg border border-border bg-card">
                    {rows.map((row) => {
                        const address = `${appUrl}/api/status-pages/v1/items/metrics/${row.id}`;
                        return (
                            <li key={row.id} className="flex items-center gap-2 px-4 py-2">
                                <span className="min-w-0 flex-1">
                                    <span className="block truncate text-sm" title={row.name}>
                                        {row.name}
                                    </span>
                                    <code
                                        className="block truncate text-[0.6875rem] text-muted-foreground"
                                        title={address}
                                    >
                                        {address}
                                    </code>
                                </span>
                                <CopyButton value={address} />
                                <Button
                                    variant="ghost"
                                    size="icon-sm"
                                    aria-label={t("metrics.edit")}
                                    title={t("metrics.edit")}
                                    onClick={() => setEditing(row)}
                                >
                                    <Pencil aria-hidden />
                                </Button>
                                <Button
                                    variant="ghost"
                                    size="icon-sm"
                                    aria-label={t("metrics.remove")}
                                    title={t("metrics.remove")}
                                    onClick={() => remove(row.id)}
                                >
                                    <Trash2 aria-hidden />
                                </Button>
                            </li>
                        );
                    })}
                </ul>
            ) : null}
            {editing ? (
                <MetricDialog
                    pageId={pageId}
                    metric={editing}
                    onClose={() => setEditing(null)}
                    onSaved={load}
                />
            ) : null}
        </section>
    );
}

function MetricDialog({
    pageId,
    metric,
    onClose,
    onSaved
}: {
    pageId: string;
    metric: Draft;
    onClose: () => void;
    onSaved: () => void;
}) {
    const t = useStatusT();
    const [values, setValues] = useState(metric);
    const set = (patch: Partial<Draft>) => setValues((current) => ({ ...current, ...patch }));
    const payload = { ...values, pageId };
    return (
        <FormDialog
            open
            onOpenChange={(open) => !open && onClose()}
            title={metric.id ? t("metrics.edit") : t("metrics.add")}
            schema={metricInput}
            values={payload}
            saved={metric.id ? { ...metric, pageId } : undefined}
            submitLabel={metric.id ? t("actions.save") : t("actions.add")}
            onSubmit={async () => {
                await unwrap(() => saveMetricAction(payload), t("errors.generic"));
                onSaved();
            }}
        >
            {(errors) => (
                <>
                    <Field label={t("component.name")} required error={errors.name}>
                        {(id) => (
                            <Input
                                id={id}
                                value={values.name}
                                maxLength={80}
                                onChange={(event) => set({ name: event.target.value })}
                            />
                        )}
                    </Field>
                    <Field label={t("metrics.unit")} error={errors.unit}>
                        {(id) => (
                            <Input
                                id={id}
                                value={values.unit}
                                maxLength={16}
                                onChange={(event) => set({ unit: event.target.value })}
                            />
                        )}
                    </Field>
                    <Field label={t("metrics.calc")}>
                        {(id) => (
                            <Select
                                id={id}
                                value={values.calc}
                                onValueChange={(calc) => set({ calc })}
                                options={CALCS.map((value) => ({
                                    value,
                                    label: t(`metrics.calcs.${value}`)
                                }))}
                            />
                        )}
                    </Field>
                    <Field label={t("metrics.decimals")}>
                        {(id) => (
                            <Select
                                id={id}
                                value={values.decimals.toString()}
                                onValueChange={(decimals) => set({ decimals: Number(decimals) })}
                                options={[0, 1, 2, 3, 4].map((value) => ({
                                    value: value.toString(),
                                    label: value.toString()
                                }))}
                            />
                        )}
                    </Field>
                    <Field label={t("metrics.period")}>
                        {(id) => (
                            <Select
                                id={id}
                                value={values.period}
                                onValueChange={(period) => set({ period })}
                                options={PERIODS.map((value) => ({
                                    value,
                                    label: t(`metrics.periods.${value}`)
                                }))}
                            />
                        )}
                    </Field>
                    <div className="flex items-center justify-between gap-3">
                        <p className="min-w-0 text-xs font-medium">{t("metrics.visible")}</p>
                        <Switch
                            checked={values.visible}
                            aria-label={t("metrics.visible")}
                            onChange={(visible) => set({ visible })}
                        />
                    </div>
                </>
            )}
        </FormDialog>
    );
}
