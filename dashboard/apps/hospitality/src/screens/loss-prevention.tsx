"use client";

/**
 * Loss prevention on screen: the exceptions report and the no-sale button on
 * the till, the rules and the record check in the venue's settings. The
 * server decides everything; these only ask and show.
 */

import { TOUCH } from "./touch";
import { unwrap, useHospitalityT } from "./i18n";
import { ApprovalDialog } from "./approval-dialog";
import { LockOpen, ShieldCheck } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ChainCheck, ExceptionsView } from "../lib/loss-prevention";
import { Button, Input, SegmentedControl, Skeleton, Switch, useToast } from "@polaris/ui";
import { EXCEPTION_KINDS, type ExceptionFlag, type PersonRow } from "../model/exceptions";
import { LOSS_PREVENTION_DEFAULTS, lossPreventionSchema, REPORT_PERIODS, type LossPrevention, type ReportPeriod } from "../model/loss-prevention";
import { noSaleAction, readExceptionsAction, readLossPreventionAction, saveLossPreventionAction, verifyAuditChainAction } from "../actions/loss-prevention";

/** Opens the drawer with nothing sold: a reason, and a manager's PIN unless signed in as one. */
export function NoSaleButton({ venueId, manager }: { venueId: string; manager: boolean }) {
    const t = useHospitalityT();
    const toast = useToast();
    const [open, setOpen] = useState(false);
    const id = useRef<string>("");
    const start = () => {
        id.current = crypto.randomUUID();
        setOpen(true);
    };
    return (
        <>
            <Button type="button" className={TOUCH} variant="outline" onClick={start}>
                <LockOpen aria-hidden /> {t("lossPrevention.noSale.button")}
            </Button>
            {open ? (
                <ApprovalDialog
                    title={t("lossPrevention.noSale.title")}
                    body={<p className="text-sm text-muted-foreground">{t("lossPrevention.noSale.hint")}</p>}
                    confirmLabel={t("lossPrevention.noSale.confirm")}
                    manager={manager}
                    onClose={() => setOpen(false)}
                    run={(reason, pin) =>
                        unwrap(() => noSaleAction({ id: id.current, venueId, reason, pin }), t("errors.saveFailed")).then((done) =>
                            toast.show({ title: t("lossPrevention.noSale.done"), body: done.printed === "noPrinter" ? t("lossPrevention.noSale.noPrinter") : undefined })
                        )
                    }
                />
            ) : null}
        </>
    );
}

const flagLabel = (t: ReturnType<typeof useHospitalityT>, flag: ExceptionFlag) => t(`lossPrevention.kinds.${flag}`);

/** The exceptions report, per person, for the last shift or the last days. */
export function ExceptionsPanel({ venueId, money }: { venueId: string; money: (cents: number) => string }) {
    const t = useHospitalityT();
    const [period, setPeriod] = useState<ReportPeriod>("shift");
    const [view, setView] = useState<ExceptionsView | null>(null);
    const [error, setError] = useState<string | null>(null);
    useEffect(() => {
        let live = true;
        setView(null);
        setError(null);
        unwrap(() => readExceptionsAction({ venueId, period }), t("errors.loadFailed"))
            .then((answer) => live && setView(answer.view))
            .catch((caught: Error) => live && setError(caught.message));
        return () => {
            live = false;
        };
    }, [venueId, period, t]);
    return (
        <section className="flex min-w-0 flex-col gap-2" aria-labelledby="exceptions-title">
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                <h2 id="exceptions-title" className="truncate text-lg font-semibold">{t("lossPrevention.report.title")}</h2>
                <SegmentedControl value={period} onValueChange={setPeriod} options={REPORT_PERIODS.map((p) => ({ value: p, label: t(`lossPrevention.periods.${p}`) }))} />
            </div>
            <p className="text-xs text-muted-foreground">{t("lossPrevention.report.hint")}</p>
            {error ? <p className="text-sm text-destructive">{error}</p> : null}
            {!view && !error ? <Skeleton className="h-24" /> : null}
            {view && view.report.people.length === 0 ? <p className="text-sm text-muted-foreground">{t("lossPrevention.report.empty")}</p> : null}
            {view && view.report.people.length > 0 ? (
                <>
                    {view.report.flagged > 0 ? <p className="text-sm font-medium text-warning">{t("lossPrevention.report.flagged", { count: view.report.flagged })}</p> : null}
                    <div className="min-w-0 overflow-x-auto">
                        <table className="w-full min-w-[36rem] text-sm">
                            <thead className="text-start text-xs text-muted-foreground">
                                <tr>
                                    <th className="py-1 pe-2 font-medium">{t("lossPrevention.report.person")}</th>
                                    <th className="py-1 pe-2 text-end font-medium">{t("lossPrevention.report.checks")}</th>
                                    <th className="py-1 pe-2 text-end font-medium">{t("lossPrevention.report.served")}</th>
                                    <th className="py-1 pe-2 text-end font-medium">{t("lossPrevention.report.charged")}</th>
                                    <th className="py-1 pe-2 text-end font-medium">{t("lossPrevention.report.gap")}</th>
                                    <th className="py-1 pe-2 text-end font-medium">{t("lossPrevention.report.variance")}</th>
                                    <th className="py-1 font-medium" />
                                </tr>
                            </thead>
                            <tbody>
                                {view.report.people.map((person) => (
                                    <PersonLine key={person.name} person={person} money={money} />
                                ))}
                            </tbody>
                        </table>
                    </div>
                </>
            ) : null}
        </section>
    );
}

function PersonLine({ person, money }: { person: PersonRow; money: (cents: number) => string }) {
    const t = useHospitalityT();
    const flagged = new Set(person.flags);
    const mark = (flag: ExceptionFlag) => (flagged.has(flag) ? "font-semibold text-warning" : "");
    const kinds = EXCEPTION_KINDS.filter((k) => person.counts[k] > 0);
    return (
        <tr className={`border-t border-border align-top ${person.flags.length > 0 ? "bg-warning/10" : ""}`}>
            <td className="max-w-[12rem] truncate py-1 pe-2" title={person.name}>{person.name}</td>
            <td className="py-1 pe-2 text-end tabular-nums">{person.checks}</td>
            <td className="py-1 pe-2 text-end tabular-nums">{money(person.served)}</td>
            <td className="py-1 pe-2 text-end tabular-nums">{money(person.charged)}</td>
            <td className={`py-1 pe-2 text-end tabular-nums ${mark("gap")}`}>{money(person.gap)}</td>
            <td className={`py-1 pe-2 text-end tabular-nums ${mark("variance")}`}>{person.variance === null ? "-" : money(person.variance)}</td>
            <td className="py-1">
                <ul className="flex min-w-0 flex-wrap gap-1">
                    {kinds.map((k) => (
                        <li key={k} className={`rounded border border-border px-1.5 text-xs ${mark(k)}`}>
                            {flagLabel(t, k)} {person.counts[k]}
                            {person.amounts[k] > 0 ? ` (${money(person.amounts[k])})` : ""}
                        </li>
                    ))}
                </ul>
            </td>
        </tr>
    );
}

/** The venue's loss prevention rules and the record check, in its settings. */
export function LossPreventionPanel({ venueId }: { venueId: string }) {
    const t = useHospitalityT();
    const toast = useToast();
    const [saved, setSaved] = useState<LossPrevention | null>(null);
    const [draft, setDraft] = useState<LossPrevention>(LOSS_PREVENTION_DEFAULTS);
    const [pending, setPending] = useState(false);
    const [chain, setChain] = useState<ChainCheck | null>(null);
    const [checking, setChecking] = useState(false);
    const load = useCallback(() => {
        unwrap(() => readLossPreventionAction({ venueId }), t("errors.loadFailed"))
            .then((answer) => { setSaved(answer.settings); setDraft(answer.settings); })
            .catch((caught: Error) => toast.show({ title: t("errors.loadFailed"), body: caught.message }));
    }, [venueId, t, toast]);
    useEffect(load, [load]);
    const valid = lossPreventionSchema.safeParse(draft).success;
    const dirty = saved !== null && JSON.stringify(saved) !== JSON.stringify(draft);
    const ready = valid && dirty && !pending;
    const save = () => {
        if (!ready) return;
        setPending(true);
        unwrap(() => saveLossPreventionAction({ venueId, settings: draft }), t("errors.saveFailed"))
            .then((answer) => { setSaved(answer.settings); setDraft(answer.settings); toast.show({ title: t("lossPrevention.settings.saved") }); })
            .catch((caught: Error) => toast.show({ title: t("errors.saveFailed"), body: caught.message }))
            .finally(() => setPending(false));
    };
    const check = () => {
        setChecking(true);
        unwrap(() => verifyAuditChainAction({ venueId }), t("errors.loadFailed"))
            .then((answer) => setChain(answer.chain))
            .catch((caught: Error) => toast.show({ title: t("errors.loadFailed"), body: caught.message }))
            .finally(() => setChecking(false));
    };
    const toggle = (key: "secondPerson" | "noSaleApproval" | "alertManagers") => (
        <div className="flex min-w-0 items-start justify-between gap-3">
            <div className="flex min-w-0 flex-col">
                <span className="text-sm">{t(`lossPrevention.settings.${key}`)}</span>
                <span className="text-xs text-muted-foreground">{t(`lossPrevention.settings.${key}Hint`)}</span>
            </div>
            <Switch checked={draft[key]} onChange={(on: boolean) => setDraft((d) => ({ ...d, [key]: on }))} aria-label={t(`lossPrevention.settings.${key}`)} />
        </div>
    );
    const number = (key: "varianceTolerance" | "outlierFactor" | "outlierMinimum", step: number) => {
        const ok = lossPreventionSchema.shape[key].safeParse(draft[key]).success;
        return (
            <label className="flex min-w-0 flex-col gap-1 text-sm">
                <span>{t(`lossPrevention.settings.${key}`)} *</span>
                <Input type="number" inputMode="decimal" step={step} value={Number.isFinite(draft[key]) ? String(draft[key]) : ""} aria-invalid={!ok} aria-required onChange={(e) => setDraft((d) => ({ ...d, [key]: e.target.value === "" ? Number.NaN : Number(e.target.value) }))} />
                <span className="text-xs text-muted-foreground">{t(`lossPrevention.settings.${key}Hint`)}</span>
            </label>
        );
    };
    return (
        <fieldset className="flex min-w-0 flex-col gap-3">
            <legend className="text-sm font-medium">{t("lossPrevention.settings.title")}</legend>
            {saved === null ? <Skeleton className="h-24" /> : (
                <>
                    {toggle("secondPerson")}
                    {toggle("noSaleApproval")}
                    {toggle("alertManagers")}
                    <div className="grid min-w-0 gap-2 sm:grid-cols-3">
                        {number("varianceTolerance", 1)}
                        {number("outlierFactor", 0.1)}
                        {number("outlierMinimum", 1)}
                    </div>
                    <Button type="button" className={`${TOUCH} self-start`} variant="outline" disabled={!ready} aria-disabled={!ready} onClick={save}>
                        {t("lossPrevention.settings.save")}
                    </Button>
                </>
            )}
            <div className="flex min-w-0 flex-col gap-1">
                <span className="text-sm font-medium">{t("lossPrevention.chain.title")}</span>
                <span className="text-xs text-muted-foreground">{t("lossPrevention.chain.hint")}</span>
                <Button type="button" className={`${TOUCH} self-start`} variant="outline" disabled={checking} aria-disabled={checking} onClick={check}>
                    <ShieldCheck aria-hidden /> {t("lossPrevention.chain.check")}
                </Button>
                {chain ? (
                    <p role="status" className={`text-sm ${chain.broken ? "text-destructive" : ""}`}>
                        {chain.broken ? t(`lossPrevention.chain.broken.${chain.broken.reason}`, { seq: chain.broken.seq }) : t("lossPrevention.chain.ok", { count: chain.checked })}
                        {chain.before > 0 ? ` ${t("lossPrevention.chain.before", { count: chain.before })}` : ""}
                    </p>
                ) : null}
            </div>
        </fieldset>
    );
}
