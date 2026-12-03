"use client";

/**
 * A subscription's last billing periods, newest first: paid (with the charge
 * that paid it) or missing. A manager links a missing period to the charge
 * that paid it, picked from the expenses around that day with the likely
 * ones first, and unlinks a wrong one. Matching after every import does most
 * of this on its own.
 */

import { useEffect, useState } from "react";
import { FormDialog } from "./parts";
import { hostUi } from "@polaris/app-host/client";
import { Check, CircleDashed } from "lucide-react";
import { unwrap, useFinanceT, useMoney } from "./i18n";
import { Badge, cn, useToast } from "@polaris/ui";
import { chargeCandidatesAction, linkChargeAction, unlinkChargeAction } from "../actions/extras";
import type { ChargeCandidateView, SubscriptionPeriodsView, SubscriptionView } from "../model/views";

type Period = SubscriptionPeriodsView["periods"][number];

export function ChargePeriods({ subscription, periods, manager, onChanged }: { subscription: SubscriptionView; periods: SubscriptionPeriodsView | undefined; manager: boolean; onChanged: () => void }) {
    const t = useFinanceT();
    const money = useMoney();
    const toast = useToast();
    const format = hostUi.displayFormat.useDisplayFormat();
    const [linking, setLinking] = useState<Period | null>(null);
    if (!periods || periods.periods.length === 0) return null;
    const day = (iso: string) => format.date(`${iso}T12:00:00Z`);
    const unlink = async (period: Period) => {
        try {
            await unwrap(() => unlinkChargeAction({ subscriptionId: subscription.id, periodStart: period.periodStart }), t("errors.saveFailed"));
            onChanged();
        } catch (caught) {
            toast.show({ title: t("errors.saveFailed"), body: (caught as Error).message });
        }
    };
    return (
        <div className="flex min-w-0 flex-wrap items-center gap-1.5" aria-label={t("subscriptions.periods")}>
            {periods.periods.map((period) => {
                const label = period.paid
                    ? t("subscriptions.periodPaid", { date: day(period.periodStart), amount: period.amountCents === null ? "" : money(period.amountCents, subscription.currency), on: period.movementDate ? day(period.movementDate) : "" })
                    : t("subscriptions.periodMissing", { date: day(period.periodStart) });
                const chip = (
                    <span className={cn("inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs", period.paid ? "border-emerald-500/40 text-emerald-700 dark:text-emerald-400" : "border-amber-500/50 text-amber-700 dark:text-amber-400")}>
                        {period.paid ? <Check className="size-3 shrink-0" aria-hidden /> : <CircleDashed className="size-3 shrink-0" aria-hidden />}
                        {format.date(`${period.periodStart}T12:00:00Z`)}
                    </span>
                );
                if (!manager) return <span key={period.periodStart} title={label}>{chip}</span>;
                return (
                    <button
                        key={period.periodStart}
                        type="button"
                        title={period.paid ? `${label} - ${t("subscriptions.unlinkHint")}` : `${label} - ${t("subscriptions.linkHint")}`}
                        aria-label={label}
                        onClick={() => (period.paid ? void unlink(period) : setLinking(period))}
                    >
                        {chip}
                    </button>
                );
            })}
            {linking ? <LinkChargeDialog subscription={subscription} period={linking} onClose={() => setLinking(null)} onSaved={onChanged} /> : null}
        </div>
    );
}

function LinkChargeDialog({ subscription, period, onClose, onSaved }: { subscription: SubscriptionView; period: Period; onClose: () => void; onSaved: () => void }) {
    const t = useFinanceT();
    const money = useMoney();
    const format = hostUi.displayFormat.useDisplayFormat();
    const [candidates, setCandidates] = useState<ChargeCandidateView[] | null>(null);
    const [failed, setFailed] = useState<string | null>(null);
    const [picked, setPicked] = useState<string | null>(null);
    useEffect(() => {
        let live = true;
        unwrap(() => chargeCandidatesAction({ subscriptionId: subscription.id, periodStart: period.periodStart }), t("errors.readFailed"))
            .then((answer) => {
                if (!live) return;
                const sorted = [...answer.candidates].sort((a, b) => Number(b.likely) - Number(a.likely));
                setCandidates(sorted);
                setPicked(sorted.find((one) => one.likely)?.id ?? null);
            })
            .catch((caught: Error) => live && setFailed(caught.message));
        return () => {
            live = false;
        };
    }, [subscription.id, period.periodStart, t]);
    return (
        <FormDialog
            title={t("subscriptions.linkTitle", { name: subscription.name, date: format.date(`${period.periodStart}T12:00:00Z`) })}
            submitLabel={t("subscriptions.link")}
            ready={picked !== null}
            onClose={onClose}
            submit={async () => {
                if (!picked) return;
                await unwrap(() => linkChargeAction({ subscriptionId: subscription.id, movementId: picked }), t("errors.saveFailed"));
                onSaved();
            }}
        >
            {failed ? (
                <p role="alert" className="text-sm text-destructive">{failed}</p>
            ) : candidates === null ? (
                <p className="text-sm text-muted-foreground">{t("subscriptions.looking")}</p>
            ) : candidates.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("subscriptions.noCandidates")}</p>
            ) : (
                <ul className="flex max-h-80 flex-col divide-y overflow-y-auto rounded-lg border" role="radiogroup" aria-label={t("subscriptions.link")}>
                    {candidates.map((one) => (
                        <li key={one.id}>
                            <label className={cn("flex min-w-0 cursor-pointer items-center gap-3 px-3 py-2 text-sm", picked === one.id && "bg-muted")}>
                                <input type="radio" name="charge" className="shrink-0" checked={picked === one.id} onChange={() => setPicked(one.id)} />
                                <span className="w-20 shrink-0 text-xs tabular-nums text-muted-foreground">{format.date(`${one.date}T12:00:00Z`)}</span>
                                <span className="min-w-0 flex-1 truncate" title={one.concept}>{one.concept}</span>
                                {one.likely ? <Badge variant="success">{t("subscriptions.likely")}</Badge> : null}
                                <span className="shrink-0 tabular-nums">{money(one.amountCents, subscription.currency)}</span>
                            </label>
                        </li>
                    ))}
                </ul>
            )}
        </FormDialog>
    );
}

export function usePeriodsOf(periods: readonly SubscriptionPeriodsView[] | undefined): (id: string) => SubscriptionPeriodsView | undefined {
    const byId = new Map((periods ?? []).map((one) => [one.subscriptionId, one]));
    return (id) => byId.get(id);
}
