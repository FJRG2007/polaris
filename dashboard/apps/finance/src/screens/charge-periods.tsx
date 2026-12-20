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
import { Badge, cn, useToast, RadioGroup } from "@polaris/ui";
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
                <p role="alert" className="text-sm text-danger">{failed}</p>
            ) : candidates === null ? (
                <p className="text-sm text-muted-foreground">{t("subscriptions.looking")}</p>
            ) : candidates.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("subscriptions.noCandidates")}</p>
            ) : (
                <RadioGroup
                    aria-label={t("subscriptions.link")}
                    variant="row"
                    className="max-h-80 overflow-y-auto"
                    value={picked}
                    onValueChange={setPicked}
                    options={candidates.map((one) => ({
                        value: one.id,
                        title: one.concept,
                        label: (
                            <span className="flex min-w-0 items-center gap-3 font-normal">
                                <span className="w-20 shrink-0 text-xs tabular-nums text-muted-foreground">{format.date(`${one.date}T12:00:00Z`)}</span>
                                <span className="min-w-0 flex-1 truncate">{one.concept}</span>
                            </span>
                        ),
                        trailing: (
                            <span className="flex items-center gap-3">
                                {one.likely ? <Badge variant="success">{t("subscriptions.likely")}</Badge> : null}
                                <span className="tabular-nums">{money(one.amountCents, subscription.currency)}</span>
                            </span>
                        )
                    }))}
                />
            )}
        </FormDialog>
    );
}

export function usePeriodsOf(periods: readonly SubscriptionPeriodsView[] | undefined): (id: string) => SubscriptionPeriodsView | undefined {
    const byId = new Map((periods ?? []).map((one) => [one.subscriptionId, one]));
    return (id) => byId.get(id);
}
