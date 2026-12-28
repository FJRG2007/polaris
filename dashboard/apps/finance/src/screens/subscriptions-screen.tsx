"use client";

/**
 * Subscriptions and recurring movements. The top line is what the running
 * subscriptions really cost a month (shared, trial and reduced prices
 * counted as they are paid). Each subscription shows its price, what it costs
 * you, the next charge and what its arrangements have saved; its name opens
 * it for editing, and "Arrangement" records a trial, a share, a reduced
 * price, a pause or a cancellation from a day on. Below, the recurring
 * movements found in the books wait to be confirmed, turned into a
 * subscription or dismissed - each decision shows at once and is put back if
 * the server refuses.
 */

import { CYCLES } from "../model/cycle";
import { CURRENCIES, parseCents } from "../model/money";
import { useCallback, useState } from "react";
import { hostUi } from "@polaris/app-host/client";
import { CalendarClock, Plus, Repeat } from "lucide-react";
import { SUBSCRIPTION_STATES } from "../model/subscriptions";
import { BUSINESS_DAY_RULES } from "../model/payments";
import { setRecurringOptionsAction } from "../actions/payments";
import { arrangementInput, recurringOptionsInput, subscriptionInput } from "../model/schemas";
import { unwrap, useFinanceRead, useFinanceT, useMoney } from "./i18n";
import { ChargePeriods, usePeriodsOf } from "./charge-periods";
import { Amount, Field, FormDialog, ReadFailed, RowsSkeleton } from "./parts";
import { Badge, Button, Checkbox, EmptyState, Input, Select, Skeleton, Textarea, useToast, cn, removingRow } from "@polaris/ui";
import type { AccountView, RecurringView, SubscriptionView, SubscriptionsPageView } from "../model/views";
import {
    changeArrangementAction,
    decideRecurringAction,
    findRecurringAction,
    listAccountsAction,
    readSubscriptionsAction,
    removeSubscriptionAction,
    saveSubscriptionAction
} from "../actions/books";

export function SubscriptionsScreen({ manager }: { manager: boolean }) {
    const t = useFinanceT();
    const toast = useToast();
    const money = useMoney();
    const format = hostUi.displayFormat.useDisplayFormat();
    const [confirm, confirmNode] = hostUi.confirmDialog.useConfirm();
    const [leaving, setLeaving] = useState<string | null>(null);
    const [editing, setEditing] = useState<SubscriptionView | "new" | null>(null);
    const [arranging, setArranging] = useState<SubscriptionView | null>(null);
    const [finding, setFinding] = useState(false);
    const [optioning, setOptioning] = useState<RecurringView | null>(null);
    const read = useCallback(async () => (await unwrap(() => readSubscriptionsAction(), t("errors.readFailed"))).page, [t]);
    const page = useFinanceRead<SubscriptionsPageView>("subscriptions", read);
    const periodsOf = usePeriodsOf(page.data?.periods);
    const readAccounts = useCallback(async () => (await unwrap(() => listAccountsAction(), t("errors.readFailed"))).accounts, [t]);
    const accounts = useFinanceRead<AccountView[]>("accounts", readAccounts);

    const remove = async (subscription: SubscriptionView) => {
        await confirm({ title: t("subscriptions.removeTitle"), description: subscription.name, confirmLabel: t("actions.remove"), danger: true, run: () => removeNow(subscription) });
    };

    // Money: the subscription stays, dimmed, until the server has dropped it.
    const removeNow = async (subscription: SubscriptionView) => {
        if (!page.data) return;
        const before = page.data;
        setLeaving(subscription.id);
        try {
            await unwrap(() => removeSubscriptionAction({ id: subscription.id }), t("errors.saveFailed"));
            page.replace({ ...before, subscriptions: before.subscriptions.filter((one) => one.id !== subscription.id) });
            page.refresh();
        } catch (caught) {
            toast.show({ title: t("errors.saveFailed"), body: (caught as Error).message });
        } finally {
            setLeaving(null);
        }
    };

    const decide = async (pattern: RecurringView, decision: "confirm" | "dismiss" | "subscribe") => {
        if (!page.data) return;
        const before = page.data;
        page.replace({
            ...before,
            recurring: decision === "confirm" ? before.recurring.map((one) => (one.id === pattern.id ? { ...one, status: "confirmed" } : one)) : before.recurring.filter((one) => one.id !== pattern.id)
        });
        try {
            await unwrap(() => decideRecurringAction({ id: pattern.id, decision }), t("errors.saveFailed"));
            if (decision === "subscribe") page.refresh();
        } catch (caught) {
            page.replace(before);
            toast.show({ title: t("errors.saveFailed"), body: (caught as Error).message });
        }
    };

    const findAgain = async () => {
        if (finding) return;
        setFinding(true);
        try {
            page.replace((await unwrap(() => findRecurringAction(), t("errors.readFailed"))).page);
        } catch (caught) {
            toast.show({ title: t("errors.readFailed"), body: (caught as Error).message });
        } finally {
            setFinding(false);
        }
    };

    const data = page.data;
    return (
        <section className="flex flex-col gap-4">
            {confirmNode}
            <div className="flex min-w-0 flex-wrap items-center gap-3">
                <div className="flex min-w-0 flex-col">
                    <span className="text-xs text-muted-foreground">{t("subscriptions.monthly")}</span>
                    {data === null ? (
                        <Skeleton className="h-6 w-28" />
                    ) : (
                        <span className="text-lg font-semibold tabular-nums">{data.monthly.length ? data.monthly.map((one) => money(one.cents, one.currency)).join(" + ") : money(0, "EUR")}</span>
                    )}
                </div>
                {manager ? (
                    <Button className="ms-auto" onClick={() => setEditing("new")}>
                        <Plus className="size-4 shrink-0" aria-hidden />
                        {t("subscriptions.new")}
                    </Button>
                ) : null}
            </div>
            {data === null ? (
                page.error ? <ReadFailed message={page.error} retry={page.refresh} /> : <RowsSkeleton rows={4} />
            ) : data.subscriptions.length === 0 ? (
                <EmptyState icon={<CalendarClock className="size-6" />} title={t("subscriptions.emptyTitle")} description={t("subscriptions.emptyBody")} />
            ) : (
                <ul className="flex flex-col divide-y rounded-lg border">
                    {data.subscriptions.map((subscription) => (
                        <li key={subscription.id} inert={leaving === subscription.id || undefined} className={cn("flex min-w-0 flex-wrap items-center gap-3 px-3 py-2.5", leaving === subscription.id && removingRow)}>
                            <div className="flex min-w-0 flex-[1_1_16rem] flex-col">
                                <span className="flex min-w-0 items-center gap-2">
                                    {manager ? (
                                        <button type="button" className="min-w-0 truncate text-start text-sm font-medium hover:underline" title={subscription.name} onClick={() => setEditing(subscription)}>
                                            {subscription.name}
                                        </button>
                                    ) : (
                                        <span className="min-w-0 truncate text-sm font-medium" title={subscription.name}>{subscription.name}</span>
                                    )}
                                    {subscription.state !== "normal" ? <Badge variant={subscription.running ? "primary" : "neutral"}>{t(`subscriptions.state.${subscription.state}`)}</Badge> : null}
                                </span>
                                <span className="truncate text-xs text-muted-foreground">
                                    {[
                                        `${money(subscription.priceCents, subscription.currency)} ${t(`cycles.${subscription.cycle}`)}`,
                                        subscription.running ? t("subscriptions.next", { date: format.date(`${subscription.nextBilling}T12:00:00Z`) }) : "",
                                        subscription.savedCents > 0 ? t("subscriptions.saved", { amount: money(subscription.savedCents, subscription.currency) }) : ""
                                    ]
                                        .filter(Boolean)
                                        .join(" - ")}
                                </span>
                                <ChargePeriods subscription={subscription} periods={periodsOf(subscription.id)} manager={manager} onChanged={page.refresh} />
                            </div>
                            <div className="flex shrink-0 flex-col items-end">
                                <Amount cents={subscription.effectiveMonthlyCents} currency={subscription.currency} direction={subscription.effectiveMonthlyCents ? "out" : "neutral"} />
                                <span className="text-xs text-muted-foreground">{t("subscriptions.perMonth")}</span>
                            </div>
                            {manager ? (
                                <div className="ms-auto flex shrink-0 gap-1">
                                    <Button size="sm" variant="outline" onClick={() => setArranging(subscription)}>
                                        {t("subscriptions.arrangement")}
                                    </Button>
                                    <Button size="sm" variant="ghost" onClick={() => void remove(subscription)} aria-label={t("actions.removeNamed", { name: subscription.name })}>
                                        {t("actions.remove")}
                                    </Button>
                                </div>
                            ) : null}
                        </li>
                    ))}
                </ul>
            )}
            <div className="flex flex-col gap-2">
                <div className="flex items-center gap-2">
                    <h2 className="text-sm font-semibold">{t("recurring.title")}</h2>
                    {manager ? (
                        <Button size="sm" variant="ghost" className="ms-auto" onClick={() => void findAgain()} aria-disabled={finding}>
                            {t("recurring.findAgain")}
                        </Button>
                    ) : null}
                </div>
                {data === null ? (
                    <RowsSkeleton rows={2} />
                ) : data.recurring.length === 0 ? (
                    <EmptyState icon={<Repeat className="size-6" />} title={t("recurring.emptyTitle")} description={t("recurring.emptyBody")} />
                ) : (
                    <ul className="flex flex-col divide-y rounded-lg border">
                        {data.recurring.map((pattern) => (
                            <li key={pattern.id} className="flex min-w-0 flex-wrap items-center gap-3 px-3 py-2.5">
                                <div className="flex min-w-0 flex-[1_1_16rem] flex-col">
                                    <span className="flex min-w-0 items-center gap-2">
                                        <span className="min-w-0 truncate text-sm font-medium" title={pattern.concept}>{pattern.concept}</span>
                                        {pattern.status === "confirmed" ? <Badge variant="success">{t("recurring.confirmed")}</Badge> : <Badge>{t("recurring.confidence", { percent: Math.round(pattern.confidence * 100) })}</Badge>}
                                        {pattern.passThrough ? <Badge variant="neutral">{t("recurring.passThrough")}</Badge> : null}
                                        {pattern.duplicateOf ? (
                                            <span title={t("recurring.duplicateOf", { name: data.recurring.find((one) => one.id === pattern.duplicateOf)?.concept ?? "" })}>
                                                <Badge variant="warning">{t("recurring.duplicate")}</Badge>
                                            </span>
                                        ) : null}
                                    </span>
                                    <span className="truncate text-xs text-muted-foreground">
                                        {[
                                            t(`cycles.${pattern.cycle}`),
                                            t("recurring.seen", { count: pattern.occurrences }),
                                            t("subscriptions.next", { date: format.date(`${pattern.nextExpected}T12:00:00Z`) }),
                                            pattern.dayStart !== null && pattern.dayEnd !== null && pattern.dayStart !== pattern.dayEnd ? t("recurring.days", { from: pattern.dayStart, to: pattern.dayEnd }) : "",
                                            pattern.businessDay !== "none" ? t(`recurring.businessDay.${pattern.businessDay}`) : ""
                                        ]
                                            .filter(Boolean)
                                            .join(" - ")}
                                    </span>
                                </div>
                                <Amount cents={pattern.averageCents} currency={pattern.currency} direction={pattern.type === "income" ? "in" : "out"} />
                                {manager ? (
                                    <div className="ms-auto flex shrink-0 gap-1">
                                        {pattern.type === "expense" ? (
                                            <Button size="sm" variant="outline" onClick={() => void decide(pattern, "subscribe")}>
                                                {t("recurring.subscribe")}
                                            </Button>
                                        ) : null}
                                        {pattern.status !== "confirmed" ? (
                                            <Button size="sm" variant="ghost" onClick={() => void decide(pattern, "confirm")}>
                                                {t("recurring.confirm")}
                                            </Button>
                                        ) : null}
                                        <Button size="sm" variant="ghost" onClick={() => setOptioning(pattern)} aria-label={t("recurring.optionsFor", { name: pattern.concept })}>
                                            {t("recurring.options")}
                                        </Button>
                                        <Button size="sm" variant="ghost" onClick={() => void decide(pattern, "dismiss")}>
                                            {t("recurring.dismiss")}
                                        </Button>
                                    </div>
                                ) : null}
                            </li>
                        ))}
                    </ul>
                )}
            </div>
            {editing ? <SubscriptionDialog subscription={editing === "new" ? undefined : editing} accounts={accounts.data ?? []} onClose={() => setEditing(null)} onSaved={() => page.refresh()} /> : null}
            {optioning ? <RecurringOptionsDialog pattern={optioning} onClose={() => setOptioning(null)} onSaved={() => page.refresh()} /> : null}
            {arranging ? <ArrangementDialog subscription={arranging} onClose={() => setArranging(null)} onSaved={() => page.refresh()} /> : null}
        </section>
    );
}

function SubscriptionDialog(props: { subscription?: SubscriptionView; accounts: readonly AccountView[]; onClose: () => void; onSaved: () => void }) {
    const t = useFinanceT();
    const start = props.subscription;
    const today = new Date().toISOString().slice(0, 10);
    const [name, setName] = useState(start?.name ?? "");
    const [price, setPrice] = useState(start ? (start.priceCents / 100).toFixed(2) : "");
    const [currency, setCurrency] = useState(start?.currency ?? props.accounts[0]?.currency ?? "EUR");
    const [cycle, setCycle] = useState<string>(start?.cycle ?? "monthly");
    const [nextBilling, setNextBilling] = useState(start?.nextBilling ?? today);
    const [endDate, setEndDate] = useState(start?.endDate ?? "");
    const [accountId, setAccountId] = useState(start?.accountId ?? "");
    const [note, setNote] = useState(start?.note ?? "");
    const priceCents = parseCents(price);
    const parsed = subscriptionInput.safeParse({
        id: start?.id,
        name,
        priceCents: priceCents === null ? Number.NaN : Math.abs(priceCents),
        currency,
        cycle,
        nextBilling,
        startDate: start?.startDate ?? null,
        endDate: endDate || null,
        accountId: accountId || null,
        categoryId: start?.categoryId ?? null,
        contactId: start?.contactId ?? null,
        note
    });
    const unchanged =
        start !== undefined &&
        parsed.success &&
        parsed.data.name === start.name &&
        parsed.data.priceCents === start.priceCents &&
        parsed.data.currency === start.currency &&
        parsed.data.cycle === start.cycle &&
        parsed.data.nextBilling === start.nextBilling &&
        parsed.data.endDate === start.endDate &&
        parsed.data.accountId === start.accountId &&
        parsed.data.note === start.note;
    const currencies = [...new Set([currency, ...props.accounts.map((one) => one.currency), ...CURRENCIES])];
    return (
        <FormDialog
            title={start ? t("subscriptions.edit") : t("subscriptions.new")}
            ready={parsed.success && !unchanged}
            onClose={props.onClose}
            submit={async () => {
                if (!parsed.success) return;
                await unwrap(() => saveSubscriptionAction(parsed.data), t("errors.saveFailed"));
                props.onSaved();
            }}
        >
            <Field label={t("subscriptions.name")} required>
                <Input value={name} onChange={(event) => setName(event.target.value)} maxLength={120} autoFocus />
            </Field>
            <div className="grid grid-cols-2 gap-3">
                <Field label={t("subscriptions.price")} required error={price && priceCents === null ? t("errors.amount") : null}>
                    <Input value={price} onChange={(event) => setPrice(event.target.value)} inputMode="decimal" />
                </Field>
                <Field label={t("accounts.currency")}>
                    <Select value={currency} onValueChange={setCurrency} options={currencies.map((code) => ({ value: code, label: code }))} />
                </Field>
            </div>
            <div className="grid grid-cols-2 gap-3">
                <Field label={t("subscriptions.cycle")}>
                    <Select value={cycle} onValueChange={setCycle} options={CYCLES.map((value) => ({ value, label: t(`cycles.${value}`) }))} />
                </Field>
                <Field label={t("subscriptions.nextBilling")} required>
                    <Input type="date" value={nextBilling} onChange={(event) => setNextBilling(event.target.value)} />
                </Field>
            </div>
            <div className="grid grid-cols-2 gap-3">
                <Field label={t("subscriptions.endDate")}>
                    <Input type="date" value={endDate} onChange={(event) => setEndDate(event.target.value)} />
                </Field>
                <Field label={t("subscriptions.paidFrom")}>
                    <Select value={accountId} onValueChange={setAccountId} options={[{ value: "", label: t("movements.noAccount") }, ...props.accounts.map((one) => ({ value: one.id, label: one.name }))]} />
                </Field>
            </div>
            <Field label={t("movements.notes")}>
                <Textarea value={note} onChange={(event) => setNote(event.target.value)} rows={2} maxLength={2000} />
            </Field>
        </FormDialog>
    );
}

function ArrangementDialog(props: { subscription: SubscriptionView; onClose: () => void; onSaved: () => void }) {
    const t = useFinanceT();
    const [state, setState] = useState<string>(props.subscription.state);
    const [fromDate, setFromDate] = useState(new Date().toISOString().slice(0, 10));
    const [actual, setActual] = useState("");
    const [percent, setPercent] = useState("50");
    const actualCents = parseCents(actual);
    const parsed = arrangementInput.safeParse({
        subscriptionId: props.subscription.id,
        fromDate,
        state,
        actualPriceCents: state === "reduced_price" && actualCents !== null ? Math.abs(actualCents) : null,
        sharedPercent: state === "shared" && /^\d+$/.test(percent) ? Number(percent) : null
    });
    return (
        <FormDialog
            title={t("subscriptions.arrangementTitle", { name: props.subscription.name })}
            ready={parsed.success}
            onClose={props.onClose}
            submit={async () => {
                if (!parsed.success) return;
                await unwrap(() => changeArrangementAction(parsed.data), t("errors.saveFailed"));
                props.onSaved();
            }}
        >
            <p className="text-sm text-muted-foreground">{t("subscriptions.arrangementHint")}</p>
            <div className="grid grid-cols-2 gap-3">
                <Field label={t("subscriptions.stateLabel")}>
                    <Select value={state} onValueChange={setState} options={SUBSCRIPTION_STATES.map((value) => ({ value, label: t(`subscriptions.state.${value}`) }))} />
                </Field>
                <Field label={t("subscriptions.from")} required>
                    <Input type="date" value={fromDate} onChange={(event) => setFromDate(event.target.value)} />
                </Field>
            </div>
            {state === "reduced_price" ? (
                <Field label={t("subscriptions.actualPrice")} required error={actual && actualCents === null ? t("errors.amount") : null}>
                    <Input value={actual} onChange={(event) => setActual(event.target.value)} inputMode="decimal" />
                </Field>
            ) : null}
            {state === "shared" ? (
                <Field label={t("subscriptions.sharedPercent")} required error={percent && !/^(100|[1-9]\d?)$/.test(percent) ? t("subscriptions.percentRange") : null}>
                    <Input value={percent} onChange={(event) => setPercent(event.target.value.replace(/\D/g, "").slice(0, 3))} inputMode="numeric" />
                </Field>
            ) : null}
            {props.subscription.arrangements.length ? (
                <ul className="flex flex-col gap-1 text-xs text-muted-foreground">
                    {props.subscription.arrangements.map((one) => (
                        <li key={one.id}>
                            {one.fromDate} - {one.toDate ?? t("subscriptions.now")}: {t(`subscriptions.state.${one.state}`)}
                            {one.sharedPercent !== null ? ` (${one.sharedPercent}%)` : ""}
                        </li>
                    ))}
                </ul>
            ) : null}
        </FormDialog>
    );
}

/** How a recurring movement's schedule treats a weekend, and whether it only passes through the account. */
function RecurringOptionsDialog({ pattern, onClose, onSaved }: { pattern: RecurringView; onClose: () => void; onSaved: () => void }) {
    const t = useFinanceT();
    const [businessDay, setBusinessDay] = useState<RecurringView["businessDay"]>(pattern.businessDay);
    const [passThrough, setPassThrough] = useState(pattern.passThrough);
    const parsed = recurringOptionsInput.safeParse({ id: pattern.id, businessDay, passThrough });
    const changed = businessDay !== pattern.businessDay || passThrough !== pattern.passThrough;
    return (
        <FormDialog
            title={t("recurring.optionsFor", { name: pattern.concept })}
            ready={parsed.success && changed}
            onClose={onClose}
            submit={async () => {
                if (!parsed.success) return;
                await unwrap(() => setRecurringOptionsAction(parsed.data), t("errors.saveFailed"));
                onSaved();
            }}
        >
            <Field label={t("recurring.weekend")}>
                <Select value={businessDay} onValueChange={(value) => setBusinessDay(value as RecurringView["businessDay"])} options={BUSINESS_DAY_RULES.map((value) => ({ value, label: t(`recurring.weekendRule.${value}`) }))} />
            </Field>
            <p className="text-xs text-muted-foreground">{t("recurring.weekendHint")}</p>
            <label className="flex min-w-0 items-start gap-2 text-sm">
                <Checkbox checked={passThrough} onChange={(event) => setPassThrough(event.target.checked)} />
                <span className="flex min-w-0 flex-col">
                    <span className="font-medium">{t("recurring.passThrough")}</span>
                    <span className="text-xs text-muted-foreground">{t("recurring.passThroughHint")}</span>
                </span>
            </label>
        </FormDialog>
    );
}
