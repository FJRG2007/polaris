"use client";

/**
 * More of Insights: money in and out per month, quarter or year as bars, with
 * the categories that took most; the calculators; the PDF report between two
 * months; and, on an upcoming recurring movement, skipping it, moving it or
 * changing its amount just this once.
 */

import { parseCents } from "../model/money";
import { FileDown, Undo2 } from "lucide-react";
import { hostUi } from "@polaris/app-host/client";
import { useCallback, useMemo, useState } from "react";
import { Field, FormDialog, RowsSkeleton } from "./parts";
import { exceptionInput, reportInput } from "../model/schemas";
import type { InsightsView, PeriodsView } from "../model/views";
import { GRANULARITIES, type Granularity } from "../model/periods";
import { unwrap, useFinanceRead, useFinanceT, useMoney } from "./i18n";
import { loanCost, monthsToTarget, savingsGrowth } from "../model/calculators";
import { Button, Input, SegmentedControl, Select, cn, useToast, removingRow } from "@polaris/ui";
import { exportReportAction, readPeriodsAction, removeExceptionAction, saveExceptionAction } from "../actions/extras";
import { saveBase64 } from "./document-files";

type Upcoming = InsightsView["upcoming"][number];

/** Bars of money in and out per period, scaled to the largest. */
export function PeriodChart() {
    const t = useFinanceT();
    const money = useMoney();
    const [granularity, setGranularity] = useState<Granularity>("month");
    const read = useCallback(async () => (await unwrap(() => readPeriodsAction({ granularity }), t("errors.readFailed"))).periods, [granularity, t]);
    const periods = useFinanceRead<PeriodsView>(`periods:${granularity}`, read);
    const data = periods.data;
    const top = data ? Math.max(1, ...data.periods.flatMap((one) => [one.incomeCents, one.expenseCents])) : 1;
    const label = (key: string) => (granularity === "month" ? `${key.slice(5)}/${key.slice(2, 4)}` : granularity === "quarter" ? `${key.slice(5)} ${key.slice(2, 4)}` : key);
    return (
        <div className="flex flex-col gap-3 rounded-lg border p-3">
            <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-semibold">{t("insights.byPeriod")}</h2>
                <div className="ms-auto min-w-0 max-w-full overflow-x-auto">
                    <SegmentedControl value={granularity} onValueChange={(value: string) => setGranularity(value as Granularity)} options={GRANULARITIES.map((value) => ({ value, label: t(`insights.granularity.${value}`) }))} aria-label={t("insights.byPeriod")} />
                </div>
            </div>
            {data === null ? (
                <RowsSkeleton rows={3} />
            ) : (
                <>
                    <div className="flex h-40 items-end gap-1" role="img" aria-label={t("insights.byPeriodLabel", { currency: data.currency })}>
                        {data.periods.map((one) => (
                            <div key={one.key} className="flex min-w-0 flex-1 flex-col items-center gap-1" title={`${one.key}: ${t("insights.inOut", { income: money(one.incomeCents, data.currency), expense: money(one.expenseCents, data.currency) })}`}>
                                <div className="flex h-32 w-full items-end justify-center gap-0.5">
                                    <div className="w-1/2 max-w-4 rounded-t bg-emerald-500/80" style={{ height: `${(one.incomeCents / top) * 100}%` }} />
                                    <div className="w-1/2 max-w-4 rounded-t bg-danger/70" style={{ height: `${(one.expenseCents / top) * 100}%` }} />
                                </div>
                                <span className="w-full truncate text-center text-[10px] tabular-nums text-muted-foreground">{label(one.key)}</span>
                            </div>
                        ))}
                    </div>
                    <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
                        <span className="flex items-center gap-1"><span className="size-2 rounded-sm bg-emerald-500/80" aria-hidden />{t("insights.legendIn")}</span>
                        <span className="flex items-center gap-1"><span className="size-2 rounded-sm bg-danger/70" aria-hidden />{t("insights.legendOut")}</span>
                    </div>
                    {data.categories.length ? (
                        <ul className="flex flex-col gap-1.5 text-sm">
                            {data.categories.map((one) => (
                                <li key={one.name} className="flex min-w-0 items-center gap-2">
                                    <span className="w-32 min-w-0 shrink-0 truncate" title={one.name || t("movements.uncategorized")}>{one.name || t("movements.uncategorized")}</span>
                                    <div className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-muted" role="presentation">
                                        <div className="h-full rounded-full bg-primary" style={{ width: `${(one.cents / Math.max(1, data.categories[0]!.cents)) * 100}%` }} />
                                    </div>
                                    <span className="shrink-0 tabular-nums">{money(one.cents, data.currency)}</span>
                                </li>
                            ))}
                        </ul>
                    ) : null}
                </>
            )}
        </div>
    );
}

const thisMonth = () => new Date().toISOString().slice(0, 7);
const monthsBack = (count: number) => {
    const now = new Date();
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - count, 1)).toISOString().slice(0, 7);
};

/** Saves the PDF report between two months. */
export function ReportButton() {
    const t = useFinanceT();
    const [open, setOpen] = useState(false);
    const [from, setFrom] = useState(monthsBack(11));
    const [to, setTo] = useState(thisMonth());
    const parsed = reportInput.safeParse({ from, to });
    return (
        <>
            <Button variant="outline" onClick={() => setOpen(true)}>
                <FileDown className="size-4 shrink-0" aria-hidden />
                {t("report.export")}
            </Button>
            {open ? (
                <FormDialog
                    title={t("report.export")}
                    submitLabel={t("report.save")}
                    ready={parsed.success}
                    onClose={() => setOpen(false)}
                    submit={async () => {
                        if (!parsed.success) return;
                        const made = await unwrap(() => exportReportAction(parsed.data), t("errors.readFailed"));
                        saveBase64(made.base64, made.fileName, "application/pdf");
                    }}
                >
                    <div className="grid grid-cols-2 gap-3">
                        <Field label={t("report.from")} required>
                            <Input type="month" value={from} onChange={(event) => setFrom(event.target.value)} max={to || undefined} />
                        </Field>
                        <Field label={t("report.to")} required error={!parsed.success && from && to ? t("report.rangeInvalid") : null}>
                            <Input type="month" value={to} onChange={(event) => setTo(event.target.value)} min={from || undefined} />
                        </Field>
                    </div>
                    <p className="text-sm text-muted-foreground">{t("report.hint")}</p>
                </FormDialog>
            ) : null}
        </>
    );
}

type Calculator = "growth" | "target" | "loan";

/** Three calculators, answered as they are typed; nothing is saved. */
export function Calculators({ currency }: { currency: string }) {
    const t = useFinanceT();
    const money = useMoney();
    const format = hostUi.displayFormat.useDisplayFormat();
    const [kind, setKind] = useState<Calculator>("growth");
    const [first, setFirst] = useState("");
    const [monthly, setMonthly] = useState("");
    const [rate, setRate] = useState("");
    const [months, setMonths] = useState("");
    const firstCents = first ? parseCents(first) : 0;
    const monthlyCents = monthly ? parseCents(monthly) : 0;
    const rateBps = rate ? Math.round(Number(rate.replace(",", ".")) * 100) : 0;
    const monthCount = months ? Number(months) : 0;
    const valid = firstCents !== null && monthlyCents !== null && Number.isFinite(rateBps) && rateBps >= 0 && rateBps <= 100_000 && Number.isInteger(monthCount) && monthCount >= 0 && monthCount <= 1200;
    const answer = useMemo(() => {
        if (!valid) return null;
        const start = Math.abs(firstCents ?? 0);
        const each = Math.abs(monthlyCents ?? 0);
        if (kind === "growth") {
            if (!monthCount) return null;
            const result = savingsGrowth(start, each, rateBps, monthCount);
            return t("calc.growthAnswer", { total: money(result.finalCents, currency), put: money(result.contributedCents, currency), interest: money(result.interestCents, currency) });
        }
        if (kind === "target") {
            const target = Math.abs(monthlyCents ?? 0);
            if (!target) return null;
            const needed = monthsToTarget(0, start, rateBps, target);
            return needed === null ? t("calc.never") : t("calc.targetAnswer", { months: needed, years: format.number(needed / 12, { maximumFractionDigits: 1 }) });
        }
        const loan = loanCost(start, rateBps, monthCount);
        return loan ? t("calc.loanAnswer", { payment: money(loan.paymentCents, currency), total: money(loan.totalCents, currency), interest: money(loan.interestCents, currency) }) : null;
    }, [valid, kind, firstCents, monthlyCents, rateBps, monthCount, money, currency, t, format]);
    const labels: Record<Calculator, [string, string | null, boolean]> = {
        growth: [t("calc.start"), t("calc.monthly"), true],
        target: [t("calc.monthly"), t("calc.target"), false],
        loan: [t("calc.borrow"), null, true]
    };
    const [firstLabel, secondLabel, needsMonths] = labels[kind];
    return (
        <div className="flex flex-col gap-3 rounded-lg border p-3">
            <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-semibold">{t("calc.title")}</h2>
                <div className="ms-auto min-w-0 max-w-full overflow-x-auto">
                    <SegmentedControl value={kind} onValueChange={(value: string) => setKind(value as Calculator)} options={(["growth", "target", "loan"] as const).map((value) => ({ value, label: t(`calc.kind.${value}`) }))} aria-label={t("calc.title")} />
                </div>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Field label={firstLabel} error={first && firstCents === null ? t("errors.amount") : null}>
                    <Input value={first} onChange={(event) => setFirst(event.target.value)} inputMode="decimal" />
                </Field>
                {secondLabel ? (
                    <Field label={secondLabel} error={monthly && monthlyCents === null ? t("errors.amount") : null}>
                        <Input value={monthly} onChange={(event) => setMonthly(event.target.value)} inputMode="decimal" />
                    </Field>
                ) : null}
                <Field label={t("plan.yearlyRate")} error={rate && !(Number.isFinite(rateBps) && rateBps >= 0 && rateBps <= 100_000) ? t("plan.rateFormat") : null}>
                    <Input value={rate} onChange={(event) => setRate(event.target.value)} inputMode="decimal" placeholder="0" />
                </Field>
                {needsMonths ? (
                    <Field label={t("calc.months")} error={months && !(Number.isInteger(monthCount) && monthCount >= 0 && monthCount <= 1200) ? t("calc.monthsInvalid") : null}>
                        <Input value={months} onChange={(event) => setMonths(event.target.value)} inputMode="numeric" />
                    </Field>
                ) : null}
            </div>
            <p className={cn("text-sm", answer ? "" : "text-muted-foreground")} aria-live="polite">{answer ?? t("calc.empty")}</p>
        </div>
    );
}

/** The buttons on an upcoming recurring movement: change just this one, or put it back. */
export function OccurrenceActions({ flow, onChanged }: { flow: Upcoming; onChanged: () => void }) {
    const t = useFinanceT();
    const toast = useToast();
    const [open, setOpen] = useState(false);
    const [undoing, setUndoing] = useState(false);
    if (!flow.patternId || !flow.scheduled) return null;
    const undo = async () => {
        setUndoing(true);
        try {
            await unwrap(() => removeExceptionAction({ patternId: flow.patternId, occurrence: flow.scheduled }), t("errors.saveFailed"));
            onChanged();
        } catch (caught) {
            toast.show({ title: t("errors.saveFailed"), body: (caught as Error).message });
        } finally {
            setUndoing(false);
        }
    };
    return (
        <>
            {flow.exception ? (
                <Button size="sm" variant="ghost" disabled={undoing} onClick={() => void undo()} aria-label={t("insights.occurrence.undoNamed", { name: flow.label })} title={t("insights.occurrence.undo")}>
                    <Undo2 className="size-3.5" aria-hidden />
                </Button>
            ) : (
                <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
                    {t("insights.occurrence.change")}
                </Button>
            )}
            {open ? <OccurrenceDialog flow={flow} onClose={() => setOpen(false)} onSaved={onChanged} /> : null}
        </>
    );
}

function OccurrenceDialog({ flow, onClose, onSaved }: { flow: Upcoming; onClose: () => void; onSaved: () => void }) {
    const t = useFinanceT();
    const format = hostUi.displayFormat.useDisplayFormat();
    const [action, setAction] = useState<"skip" | "move" | "amount">("skip");
    const [movedTo, setMovedTo] = useState(flow.scheduled ?? flow.date);
    const [amount, setAmount] = useState("");
    const cents = amount ? parseCents(amount) : null;
    const parsed = exceptionInput.safeParse({ patternId: flow.patternId, occurrence: flow.scheduled, action, movedTo: action === "move" ? movedTo : null, amountCents: action === "amount" ? (cents === null ? Number.NaN : Math.abs(cents)) : null });
    return (
        <FormDialog
            title={t("insights.occurrence.title", { name: flow.label, date: format.date(`${flow.scheduled}T12:00:00Z`) })}
            ready={parsed.success}
            onClose={onClose}
            submit={async () => {
                if (!parsed.success) return;
                await unwrap(() => saveExceptionAction(parsed.data), t("errors.saveFailed"));
                onSaved();
            }}
        >
            <Field label={t("insights.occurrence.what")}>
                <Select value={action} onValueChange={(value) => setAction(value as typeof action)} options={(["skip", "move", "amount"] as const).map((value) => ({ value, label: t(`insights.occurrence.action.${value}`) }))} />
            </Field>
            {action === "move" ? (
                <Field label={t("insights.occurrence.newDate")} required error={movedTo === flow.scheduled ? t("insights.occurrence.sameDate") : null}>
                    <Input type="date" value={movedTo} onChange={(event) => setMovedTo(event.target.value)} />
                </Field>
            ) : action === "amount" ? (
                <Field label={t("movements.amount")} required error={amount && cents === null ? t("errors.amount") : null}>
                    <Input value={amount} onChange={(event) => setAmount(event.target.value)} inputMode="decimal" autoFocus />
                </Field>
            ) : (
                <p className="text-sm text-muted-foreground">{t("insights.occurrence.skipHint")}</p>
            )}
        </FormDialog>
    );
}

/** Occurrences skipped by hand in the next 30 days, each with a way back. */
export function SkippedList({ skipped, onChanged }: { skipped: InsightsView["skipped"] | undefined; onChanged: () => void }) {
    const t = useFinanceT();
    const toast = useToast();
    const format = hostUi.displayFormat.useDisplayFormat();
    const [leaving, setLeaving] = useState<string | null>(null);
    if (!skipped || skipped.length === 0) return null;
    const undo = async (one: InsightsView["skipped"][number]) => {
        setLeaving(`${one.patternId}-${one.scheduled}`);
        try {
            await unwrap(() => removeExceptionAction({ patternId: one.patternId, occurrence: one.scheduled }), t("errors.saveFailed"));
            onChanged();
        } catch (caught) {
            toast.show({ title: t("errors.saveFailed"), body: (caught as Error).message });
        } finally {
            setLeaving(null);
        }
    };
    return (
        <div className="flex flex-col gap-1">
            <h3 className="text-xs font-medium text-muted-foreground">{t("insights.occurrence.skipped")}</h3>
            <ul className="flex flex-col divide-y rounded-lg border text-sm">
                {skipped.map((one) => (
                    <li key={`${one.patternId}-${one.scheduled}`} inert={leaving === `${one.patternId}-${one.scheduled}` || undefined} className={cn("flex min-w-0 items-center gap-3 px-3 py-1.5", leaving === `${one.patternId}-${one.scheduled}` && removingRow)}>
                        <span className="w-20 shrink-0 text-xs tabular-nums text-muted-foreground line-through">{format.date(`${one.scheduled}T12:00:00Z`)}</span>
                        <span className="min-w-0 flex-1 truncate text-muted-foreground" title={one.label}>{one.label}</span>
                        <Button size="sm" variant="ghost" onClick={() => void undo(one)}>
                            {t("insights.occurrence.undo")}
                        </Button>
                    </li>
                ))}
            </ul>
        </div>
    );
}
