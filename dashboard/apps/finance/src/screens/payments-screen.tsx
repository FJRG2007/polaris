"use client";

/**
 * Payments: money still to pay or collect (paid in one part or several, each
 * part a movement or typed), groups of them projected month by month,
 * installment providers with the credit left and the plans on them, and
 * contacts' payment methods. Painted from the last answer at once; a removal,
 * a cancel and a paid installment show at once and are put back if the
 * server refuses. Every dialog opens empty and checks its fields as they are
 * typed, against the schema the server uses.
 */

import { hostUi } from "@polaris/app-host/client";
import { listContactsAction } from "../actions/books";
import { CURRENCIES, parseCents } from "../model/money";
import { useCallback, useState, type ReactNode } from "react";
import { Field, FormDialog, ReadFailed, RowsSkeleton } from "./parts";
import { unwrap, useFinanceRead, useFinanceT, useMoney } from "./i18n";
import { CreditCard, HandCoins, Layers, Plus, Wallet } from "lucide-react";
import { INSTALLMENT_CYCLES, installmentEligibility } from "../model/payments";
import { Badge, Button, Checkbox, EmptyState, Input, SegmentedControl, Select, Textarea, useToast } from "@polaris/ui";
import type { ContactView, PaymentGroupView, PaymentsView, PendingView, ProviderView, SettleCandidateView } from "../model/views";
import { CONTACT_METHOD_KINDS, contactMethodInput, installmentPlanInput, paymentGroupInput, pendingInput, pendingStepInput, providerInput } from "../model/schemas";
import * as act from "../actions/payments";

type Tab = "pending" | "groups" | "installments" | "methods";
type Dialog =
    | { kind: "pending"; pending?: PendingView }
    | { kind: "step"; pending: PendingView }
    | { kind: "group"; group?: PaymentGroupView }
    | { kind: "provider"; provider?: ProviderView }
    | { kind: "plan"; provider: ProviderView }
    | { kind: "check"; provider: ProviderView }
    | { kind: "method" };

const NONE = "none";
const todayIso = () => new Date().toISOString().slice(0, 10);

export function PaymentsScreen({ manager }: { manager: boolean }) {
    const t = useFinanceT();
    const money = useMoney();
    const toast = useToast();
    const format = hostUi.displayFormat.useDisplayFormat();
    const [confirm, confirmNode] = hostUi.confirmDialog.useConfirm();
    const [tab, setTab] = useState<Tab>("pending");
    const [dialog, setDialog] = useState<Dialog | null>(null);
    const read = useCallback(async () => (await unwrap(() => act.readPaymentsAction(), t("errors.readFailed"))).payments, [t]);
    const view = useFinanceRead<PaymentsView>("payments", read);
    const data = view.data;
    const day = (iso: string) => format.date(`${iso}T12:00:00Z`);
    const locale = hostUi.i18nProvider.useLocale();
    const monthLabel = (month: string) => new Intl.DateTimeFormat(locale, { month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${month}-15T12:00:00Z`));

    /** Shows a change at once, and puts the list back if the server refuses it. */
    const optimistic = async (next: PaymentsView, call: () => Promise<{ ok: boolean }>) => {
        const before = view.data;
        view.replace(next);
        try {
            await unwrap(call, t("errors.saveFailed"));
        } catch (caught) {
            if (before) view.replace(before);
            toast.show({ title: t("errors.saveFailed"), body: (caught as Error).message });
            return;
        }
        view.refresh();
    };

    const remove = async (kind: "pending" | "group" | "provider" | "plan" | "method", id: string, name: string) => {
        if (!data) return;
        const ok = await confirm({ title: t("payments.removeTitle"), description: name, confirmLabel: t("actions.remove"), danger: true });
        if (!ok) return;
        const next: PaymentsView = {
            ...data,
            pending: kind === "pending" ? data.pending.filter((one) => one.id !== id) : data.pending,
            groups: kind === "group" ? data.groups.filter((one) => one.id !== id) : data.groups,
            providers: kind === "provider" ? data.providers.filter((one) => one.id !== id) : kind === "plan" ? data.providers.map((one) => ({ ...one, plans: one.plans.filter((plan) => plan.id !== id) })) : data.providers,
            methods: kind === "method" ? data.methods.filter((one) => one.id !== id) : data.methods
        };
        await optimistic(next, () => act.removePaymentItemAction({ kind, id }));
    };

    const setStatus = (pending: PendingView, status: "open" | "canceled") =>
        data && optimistic({ ...data, pending: data.pending.map((one) => (one.id === pending.id ? { ...one, status, leftCents: status === "canceled" ? 0 : one.amountCents - one.paidCents } : one)) }, () => act.setPendingStatusAction({ id: pending.id, status }));

    const payOne = (planId: string) =>
        data &&
        optimistic(
            { ...data, providers: data.providers.map((provider) => ({ ...provider, plans: provider.plans.map((plan) => (plan.id === planId ? { ...plan, paidCount: Math.min(plan.installments, plan.paidCount + 1) } : plan)) })) },
            () => act.payInstallmentAction({ id: planId })
        );

    const row = (key: string, main: ReactNode, side: ReactNode, actions?: ReactNode) => (
        <li key={key} className="flex min-w-0 flex-wrap items-center gap-3 px-3 py-2.5">
            <div className="flex min-w-0 flex-1 flex-col gap-1">{main}</div>
            <div className="flex shrink-0 flex-col items-end text-sm">{side}</div>
            {manager && actions ? <div className="flex shrink-0 flex-wrap gap-1">{actions}</div> : null}
        </li>
    );
    const button = (label: string, onClick: () => void, aria?: string) => (
        <Button size="sm" variant="ghost" onClick={onClick} aria-label={aria}>
            {label}
        </Button>
    );

    const addLabel = { pending: t("payments.add.pending"), groups: t("payments.add.groups"), installments: t("payments.add.installments"), methods: t("payments.add.methods") }[tab];
    const openAdd = () => setDialog(tab === "pending" ? { kind: "pending" } : tab === "groups" ? { kind: "group" } : tab === "installments" ? { kind: "provider" } : { kind: "method" });

    let list: ReactNode = null;
    if (data) {
        if (tab === "pending") {
            list =
                data.pending.length === 0 ? (
                    <EmptyState icon={<HandCoins className="size-6" />} title={t("payments.empty.pending")} description={t("payments.emptyBody.pending")} />
                ) : (
                    <ul className="flex flex-col divide-y rounded-lg border">
                        {data.pending.map((one) =>
                            row(
                                one.id,
                                <>
                                    <span className="flex min-w-0 flex-wrap items-center gap-2">
                                        <span className={`min-w-0 truncate text-sm font-medium ${one.status === "canceled" ? "text-muted-foreground line-through" : ""}`} title={one.concept}>
                                            {one.concept}
                                        </span>
                                        <Badge variant={one.direction === "in" ? "success" : "neutral"}>{t(`payments.direction.${one.direction}`)}</Badge>
                                        {one.status === "settled" ? <Badge variant="success">{t("payments.settled")}</Badge> : null}
                                        {one.status === "canceled" ? <Badge>{t("payments.canceled")}</Badge> : null}
                                        {one.daysLate > 0 ? <Badge variant="danger">{t("payments.late", { count: one.daysLate })}</Badge> : null}
                                    </span>
                                    <span className="truncate text-xs text-muted-foreground">
                                        {[one.contactName, one.groupName, one.dueOn ? t("payments.dueOn", { date: day(one.dueOn) }) : t("payments.noDue"), one.paidCents > 0 ? t("payments.paidOf", { paid: money(one.paidCents, one.currency), total: money(one.amountCents, one.currency) }) : ""]
                                            .filter(Boolean)
                                            .join(" - ")}
                                    </span>
                                </>,
                                <span className="tabular-nums">{money(one.status === "open" ? one.leftCents : one.amountCents, one.currency)}</span>,
                                <>
                                    {one.status === "open" ? (
                                        <Button size="sm" variant="outline" onClick={() => setDialog({ kind: "step", pending: one })}>
                                            {t("payments.recordPart")}
                                        </Button>
                                    ) : null}
                                    {button(t("actions.edit"), () => setDialog({ kind: "pending", pending: one }), t("actions.editNamed", { name: one.concept }))}
                                    {one.status === "settled" ? null : one.status === "open" ? button(t("payments.cancel"), () => void setStatus(one, "canceled")) : button(t("payments.reopen"), () => void setStatus(one, "open"))}
                                    {button(t("actions.remove"), () => void remove("pending", one.id, one.concept), t("actions.removeNamed", { name: one.concept }))}
                                </>
                            )
                        )}
                    </ul>
                );
        } else if (tab === "groups") {
            list =
                data.groups.length === 0 ? (
                    <EmptyState icon={<Layers className="size-6" />} title={t("payments.empty.groups")} description={t("payments.emptyBody.groups")} />
                ) : (
                    <ul className="flex flex-col divide-y rounded-lg border">
                        {data.groups.map((group) =>
                            row(
                                group.id,
                                <>
                                    <span className="flex min-w-0 items-center gap-2">
                                        <span className="min-w-0 truncate text-sm font-medium" title={group.name}>{group.name}</span>
                                        {group.closed ? <Badge>{t("payments.closed")}</Badge> : null}
                                    </span>
                                    <span className="truncate text-xs text-muted-foreground">
                                        {[t("payments.count", { count: group.count }), group.nextDue ? t("payments.nextDue", { date: day(group.nextDue) }) : ""].filter(Boolean).join(" - ")}
                                    </span>
                                    {group.projection.length ? (
                                        <ul className="flex min-w-0 flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground" aria-label={t("payments.projection")}>
                                            {group.projection.map((month) => (
                                                <li key={month.month} className="tabular-nums">
                                                    <span className="font-medium text-foreground">{month.month === "overdue" ? t("payments.overdue") : monthLabel(month.month)}</span>{" "}
                                                    {money(month.inCents - month.outCents, group.currency)}
                                                </li>
                                            ))}
                                        </ul>
                                    ) : null}
                                </>,
                                <>
                                    <span className="tabular-nums">{money(group.leftCents, group.currency)}</span>
                                    <span className="text-xs text-muted-foreground">{t("payments.ofTotal", { total: money(group.totalCents, group.currency) })}</span>
                                </>,
                                <>
                                    {button(t("actions.edit"), () => setDialog({ kind: "group", group }), t("actions.editNamed", { name: group.name }))}
                                    {button(t("actions.remove"), () => void remove("group", group.id, group.name), t("actions.removeNamed", { name: group.name }))}
                                </>
                            )
                        )}
                    </ul>
                );
        } else if (tab === "installments") {
            list =
                data.providers.length === 0 ? (
                    <EmptyState icon={<CreditCard className="size-6" />} title={t("payments.empty.installments")} description={t("payments.emptyBody.installments")} />
                ) : (
                    <ul className="flex flex-col gap-3">
                        {data.providers.map((provider) => (
                            <li key={provider.id} className="flex min-w-0 flex-col rounded-lg border">
                                <div className="flex min-w-0 flex-wrap items-center gap-3 border-b px-3 py-2.5">
                                    <div className="flex min-w-0 flex-[1_1_16rem] flex-col">
                                        <span className="truncate text-sm font-medium" title={provider.name}>{provider.name}</span>
                                        <span className="truncate text-xs text-muted-foreground">
                                            {[
                                                provider.limitCents !== null ? t("payments.limit", { amount: money(provider.limitCents, provider.currency) }) : t("payments.noLimit"),
                                                t("payments.owed", { amount: money(provider.outstandingCents, provider.currency) }),
                                                provider.maxInstallments ? t("payments.upTo", { count: provider.maxInstallments }) : ""
                                            ]
                                                .filter(Boolean)
                                                .join(" - ")}
                                        </span>
                                    </div>
                                    {provider.availableCents !== null ? (
                                        <span className="flex shrink-0 flex-col items-end text-sm">
                                            <span className="tabular-nums">{money(provider.availableCents, provider.currency)}</span>
                                            <span className="text-xs text-muted-foreground">{t("payments.available")}</span>
                                        </span>
                                    ) : null}
                                    <div className="ms-auto flex shrink-0 flex-wrap gap-1">
                                        <Button size="sm" variant="outline" onClick={() => setDialog({ kind: "check", provider })}>
                                            {t("payments.check")}
                                        </Button>
                                        {manager ? (
                                            <>
                                                <Button size="sm" variant="outline" onClick={() => setDialog({ kind: "plan", provider })}>
                                                    {t("payments.addPlan")}
                                                </Button>
                                                {button(t("actions.edit"), () => setDialog({ kind: "provider", provider }), t("actions.editNamed", { name: provider.name }))}
                                                {button(t("actions.remove"), () => void remove("provider", provider.id, provider.name), t("actions.removeNamed", { name: provider.name }))}
                                            </>
                                        ) : null}
                                    </div>
                                </div>
                                {provider.plans.length === 0 ? (
                                    <p className="px-3 py-2.5 text-sm text-muted-foreground">{t("payments.noPlans")}</p>
                                ) : (
                                    <ul className="flex flex-col divide-y">
                                        {provider.plans.map((plan) =>
                                            row(
                                                plan.id,
                                                <>
                                                    <span className="flex min-w-0 items-center gap-2">
                                                        <span className="min-w-0 truncate text-sm" title={plan.concept}>{plan.concept}</span>
                                                        {plan.paidCount >= plan.installments ? <Badge variant="success">{t("payments.paidOff")}</Badge> : null}
                                                    </span>
                                                    <span className="truncate text-xs text-muted-foreground">
                                                        {[
                                                            t("payments.installmentsPaid", { paid: plan.paidCount, count: plan.installments }),
                                                            t("payments.each", { amount: money(plan.perInstallmentCents, provider.currency) }),
                                                            plan.nextDue ? t("payments.nextDue", { date: day(plan.nextDue) }) : ""
                                                        ]
                                                            .filter(Boolean)
                                                            .join(" - ")}
                                                    </span>
                                                </>,
                                                <span className="tabular-nums">{money(plan.outstandingCents, provider.currency)}</span>,
                                                <>
                                                    {plan.paidCount < plan.installments ? (
                                                        <Button size="sm" variant="outline" onClick={() => void payOne(plan.id)}>
                                                            {t("payments.paidOne")}
                                                        </Button>
                                                    ) : null}
                                                    {button(t("actions.remove"), () => void remove("plan", plan.id, plan.concept), t("actions.removeNamed", { name: plan.concept }))}
                                                </>
                                            )
                                        )}
                                    </ul>
                                )}
                            </li>
                        ))}
                    </ul>
                );
        } else {
            list =
                data.methods.length === 0 ? (
                    <EmptyState icon={<Wallet className="size-6" />} title={t("payments.empty.methods")} description={t("payments.emptyBody.methods")} />
                ) : (
                    <ul className="flex flex-col divide-y rounded-lg border">
                        {data.methods.map((method) =>
                            row(
                                method.id,
                                <>
                                    <span className="min-w-0 truncate text-sm font-medium" title={method.contactName}>{method.contactName}</span>
                                    <span className="truncate text-xs text-muted-foreground">{[t(`payments.kind.${method.kind as (typeof CONTACT_METHOD_KINDS)[number]}`), method.label].filter(Boolean).join(" - ")}</span>
                                </>,
                                <span className="max-w-[16rem] truncate font-mono text-xs" title={method.value}>{method.value}</span>,
                                button(t("actions.remove"), () => void remove("method", method.id, method.value), t("actions.removeNamed", { name: method.value }))
                            )
                        )}
                    </ul>
                );
        }
    }

    return (
        <section className="flex flex-col gap-4">
            {confirmNode}
            {data?.totals.length ? (
                <div className="flex min-w-0 flex-wrap gap-3">
                    {data.totals.map((total) => (
                        <div key={total.currency} className="flex min-w-0 flex-col rounded-lg border px-3 py-2 text-sm">
                            <span className="truncate text-xs text-muted-foreground">{t("payments.toCollect")}</span>
                            <span className="tabular-nums text-emerald-600 dark:text-emerald-400">{money(total.inCents, total.currency)}</span>
                            <span className="truncate text-xs text-muted-foreground">{t("payments.toPay")}</span>
                            <span className="tabular-nums text-destructive">{money(total.outCents, total.currency)}</span>
                        </div>
                    ))}
                </div>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
                <div className="min-w-0 max-w-full overflow-x-auto">
                    <SegmentedControl
                        value={tab}
                        onValueChange={(value: string) => setTab(value as Tab)}
                        options={[
                            { value: "pending", label: t("payments.tabs.pending") },
                            { value: "groups", label: t("payments.tabs.groups") },
                            { value: "installments", label: t("payments.tabs.installments") },
                            { value: "methods", label: t("payments.tabs.methods") }
                        ]}
                        aria-label={t("tabs.payments")}
                    />
                </div>
                {manager ? (
                    <Button className="ms-auto" onClick={openAdd}>
                        <Plus className="size-4 shrink-0" aria-hidden />
                        {addLabel}
                    </Button>
                ) : null}
            </div>
            {data === null ? view.error ? <ReadFailed message={view.error} retry={view.refresh} /> : <RowsSkeleton rows={4} /> : list}
            {dialog && data ? <PaymentDialog dialog={dialog} groups={data.groups} onClose={() => setDialog(null)} onSaved={view.refresh} /> : null}
        </section>
    );
}

function PaymentDialog({ dialog, groups, onClose, onSaved }: { dialog: Dialog; groups: readonly PaymentGroupView[]; onClose: () => void; onSaved: () => void }) {
    const t = useFinanceT();
    const money = useMoney();
    const toast = useToast();
    const editingPending = dialog.kind === "pending" ? dialog.pending : undefined;
    const editingGroup = dialog.kind === "group" ? dialog.group : undefined;
    const editingProvider = dialog.kind === "provider" ? dialog.provider : undefined;
    const start = editingPending ?? null;
    const [concept, setConcept] = useState(start?.concept ?? editingGroup?.name ?? editingProvider?.name ?? "");
    const [amount, setAmount] = useState(start ? (start.amountCents / 100).toFixed(2) : editingProvider?.limitCents ? (editingProvider.limitCents / 100).toFixed(2) : "");
    const [currency, setCurrency] = useState(start?.currency ?? editingGroup?.currency ?? editingProvider?.currency ?? (dialog.kind === "plan" || dialog.kind === "check" ? dialog.provider.currency : "EUR"));
    const [direction, setDirection] = useState<"in" | "out">(start?.direction ?? "out");
    const [dueOn, setDueOn] = useState(start?.dueOn ?? "");
    const [contactId, setContactId] = useState(start?.contactId ?? NONE);
    const [groupId, setGroupId] = useState(start?.groupId ?? NONE);
    const [note, setNote] = useState(start?.note ?? editingGroup?.note ?? "");
    const [closed, setClosed] = useState(editingGroup?.closed ?? false);
    const [date, setDate] = useState(todayIso());
    const [count, setCount] = useState(dialog.kind === "provider" ? String(editingProvider?.maxInstallments ?? "") : "3");
    const [extra, setExtra] = useState(dialog.kind === "provider" && editingProvider?.minPurchaseCents ? (editingProvider.minPurchaseCents / 100).toFixed(2) : "");
    const [paidCount, setPaidCount] = useState("0");
    const [cycle, setCycle] = useState<(typeof INSTALLMENT_CYCLES)[number]>("monthly");
    const [kind, setKind] = useState<(typeof CONTACT_METHOD_KINDS)[number]>("iban");
    const [label, setLabel] = useState("");
    const [movementId, setMovementId] = useState<string | null>(null);

    const needsContacts = dialog.kind === "pending" || dialog.kind === "method";
    const readContacts = useCallback(async () => (needsContacts ? (await unwrap(() => listContactsAction({}), t("errors.readFailed"))).contacts : []), [needsContacts, t]);
    const contacts = useFinanceRead<ContactView[]>(needsContacts ? "contacts:" : "contacts:none", readContacts);
    const readCandidates = useCallback(async () => (dialog.kind === "step" ? (await unwrap(() => act.settleCandidatesAction({ pendingId: dialog.pending.id }), t("errors.readFailed"))).candidates : []), [dialog, t]);
    const candidates = useFinanceRead<SettleCandidateView[]>(dialog.kind === "step" ? `settle:${dialog.pending.id}` : "settle:none", readCandidates);

    const cents = amount ? parseCents(amount) : null;
    const positive = cents === null ? Number.NaN : Math.abs(cents);
    const extraCents = extra ? parseCents(extra) : null;
    const amountError = amount && cents === null ? t("errors.amount") : null;
    const whole = (text: string) => (/^\d+$/.test(text.trim()) ? Number(text) : Number.NaN);

    const parsed = (() => {
        switch (dialog.kind) {
            case "pending":
                return pendingInput.safeParse({ id: start?.id, direction, concept, amountCents: positive, currency, dueOn: dueOn || null, contactId: contactId === NONE ? null : contactId, groupId: groupId === NONE ? null : groupId, note });
            case "step":
                return pendingStepInput.safeParse({ pendingId: dialog.pending.id, amountCents: positive, paidOn: date, movementId });
            case "group":
                return paymentGroupInput.safeParse({ id: editingGroup?.id, name: concept, currency, note, closed });
            case "provider":
                return providerInput.safeParse({ id: editingProvider?.id, name: concept, limitCents: amount ? positive : null, currency, maxInstallments: count ? whole(count) : null, minPurchaseCents: extra ? (extraCents === null ? Number.NaN : Math.abs(extraCents)) : null });
            case "plan":
                return installmentPlanInput.safeParse({ providerId: dialog.provider.id, concept, totalCents: positive, feeCents: extra ? (extraCents === null ? Number.NaN : Math.abs(extraCents)) : 0, installments: whole(count), paidCount: whole(paidCount), cycle, firstDue: date });
            case "method":
                return contactMethodInput.safeParse({ contactId: contactId === NONE ? "" : contactId, kind, value: concept, label });
            case "check":
                return { success: false as const };
        }
    })();

    const title = {
        pending: start ? t("payments.editPending") : t("payments.add.pending"),
        step: dialog.kind === "step" ? t("payments.recordFor", { name: dialog.pending.concept }) : "",
        group: editingGroup ? t("payments.editGroup") : t("payments.add.groups"),
        provider: editingProvider ? t("payments.editProvider") : t("payments.add.installments"),
        plan: dialog.kind === "plan" ? t("payments.planFor", { name: dialog.provider.name }) : "",
        method: t("payments.add.methods"),
        check: dialog.kind === "check" ? t("payments.checkFor", { name: dialog.provider.name }) : ""
    }[dialog.kind];

    const currencyField = (
        <Field label={t("accounts.currency")}>
            <Select value={currency} onValueChange={setCurrency} options={CURRENCIES.map((code) => ({ value: code, label: code }))} />
        </Field>
    );
    const contactField = (required: boolean) => (
        <Field label={t("payments.contact")} required={required}>
            <Select
                value={contactId}
                onValueChange={setContactId}
                options={[...(required ? [] : [{ value: NONE, label: t("payments.noContact") }]), ...(contacts.data ?? []).map((one) => ({ value: one.id, label: one.name }))]}
                placeholder={contacts.data ? t("payments.pickContact") : t("payments.loading")}
            />
        </Field>
    );

    if (dialog.kind === "check") {
        const provider = dialog.provider;
        const verdict = cents === null || !amount ? null : installmentEligibility(provider, provider.outstandingCents, positive, whole(count) || 1);
        return (
            <FormDialog title={title} ready onClose={onClose} submit={async () => undefined} submitLabel={t("payments.close")}>
                <div className="grid grid-cols-2 gap-3">
                    <Field label={t("payments.purchase")} error={amountError}>
                        <Input value={amount} onChange={(event) => setAmount(event.target.value)} inputMode="decimal" autoFocus />
                    </Field>
                    <Field label={t("payments.installments")}>
                        <Input value={count} onChange={(event) => setCount(event.target.value)} inputMode="numeric" />
                    </Field>
                </div>
                {verdict ? (
                    <p className={`text-sm ${verdict.problems.length ? "text-destructive" : "text-emerald-600 dark:text-emerald-400"}`} role="status">
                        {verdict.problems.length ? verdict.problems.map((problem) => t(`payments.problem.${problem}`)).join(" ") : t("payments.fits")}
                        {verdict.availableCents !== null ? ` ${t("payments.availableNow", { amount: money(verdict.availableCents, provider.currency) })}` : ""}
                    </p>
                ) : null}
            </FormDialog>
        );
    }

    return (
        <FormDialog
            title={title}
            ready={parsed.success}
            onClose={onClose}
            submit={async () => {
                if (!parsed.success) return;
                const data = parsed.data as never;
                if (dialog.kind === "method") {
                    const { linked } = await unwrap(() => act.saveContactMethodAction(data), t("errors.saveFailed"));
                    if (linked > 0) toast.show({ title: t("payments.linked", { count: linked }) });
                } else {
                    await unwrap(
                        () =>
                            dialog.kind === "pending"
                                ? act.savePendingAction(data)
                                : dialog.kind === "step"
                                  ? act.addPendingStepAction(data)
                                  : dialog.kind === "group"
                                    ? act.saveGroupAction(data)
                                    : dialog.kind === "provider"
                                      ? act.saveProviderAction(data)
                                      : act.savePlanAction(data),
                        t("errors.saveFailed")
                    );
                }
                onSaved();
            }}
        >
            {dialog.kind === "pending" ? (
                <>
                    <Field label={t("payments.direction.label")} required>
                        <Select value={direction} onValueChange={(value) => setDirection(value as "in" | "out")} options={(["out", "in"] as const).map((value) => ({ value, label: t(`payments.direction.${value}`) }))} />
                    </Field>
                    <Field label={t("movements.concept")} required>
                        <Input value={concept} onChange={(event) => setConcept(event.target.value)} maxLength={300} autoFocus />
                    </Field>
                    <div className="grid grid-cols-2 gap-3">
                        <Field label={t("movements.amount")} required error={amountError}>
                            <Input value={amount} onChange={(event) => setAmount(event.target.value)} inputMode="decimal" />
                        </Field>
                        {currencyField}
                    </div>
                    <Field label={t("payments.due")}>
                        <Input type="date" value={dueOn} onChange={(event) => setDueOn(event.target.value)} />
                    </Field>
                    {contactField(false)}
                    <Field label={t("payments.group")}>
                        <Select value={groupId} onValueChange={setGroupId} options={[{ value: NONE, label: t("payments.noGroup") }, ...groups.map((one) => ({ value: one.id, label: one.name }))]} />
                    </Field>
                    <Field label={t("movements.notes")}>
                        <Textarea value={note} onChange={(event) => setNote(event.target.value)} maxLength={1000} rows={2} />
                    </Field>
                </>
            ) : dialog.kind === "step" ? (
                <>
                    <p className="text-sm text-muted-foreground">{t("payments.left", { amount: money(dialog.pending.leftCents, dialog.pending.currency) })}</p>
                    <div className="grid grid-cols-2 gap-3">
                        <Field label={t("movements.amount")} required error={amountError}>
                            <Input value={amount} onChange={(event) => setAmount(event.target.value)} inputMode="decimal" autoFocus placeholder={(dialog.pending.leftCents / 100).toFixed(2)} />
                        </Field>
                        <Field label={t("movements.date")} required>
                            <Input type="date" value={date} onChange={(event) => setDate(event.target.value)} />
                        </Field>
                    </div>
                    <Field label={t("payments.fromMovement")}>
                        {candidates.data === null ? (
                            <RowsSkeleton rows={2} />
                        ) : candidates.data.length === 0 ? (
                            <p className="text-sm text-muted-foreground">{t("payments.noCandidates")}</p>
                        ) : (
                            <ul className="flex max-h-56 flex-col divide-y overflow-y-auto rounded-lg border">
                                {candidates.data.map((one) => (
                                    <li key={one.id}>
                                        <button
                                            type="button"
                                            aria-pressed={movementId === one.id}
                                            className={`flex w-full min-w-0 items-center gap-2 px-3 py-2 text-start text-sm hover:bg-muted ${movementId === one.id ? "bg-muted" : ""}`}
                                            onClick={() => {
                                                const picked = movementId === one.id ? null : one.id;
                                                setMovementId(picked);
                                                if (picked) {
                                                    setAmount((Math.min(one.amountCents, dialog.pending.leftCents) / 100).toFixed(2));
                                                    setDate(one.date);
                                                }
                                            }}
                                        >
                                            <span className="min-w-0 flex-1 truncate" title={one.concept}>{one.concept}</span>
                                            {one.likely ? <Badge variant="success">{t("payments.likely")}</Badge> : null}
                                            <span className="shrink-0 tabular-nums">{money(one.amountCents, dialog.pending.currency)}</span>
                                        </button>
                                    </li>
                                ))}
                            </ul>
                        )}
                    </Field>
                    {dialog.pending.steps.length ? (
                        <Field label={t("payments.parts")}>
                            <ul className="flex flex-col divide-y rounded-lg border text-sm">
                                {dialog.pending.steps.map((step) => (
                                    <li key={step.id} className="flex min-w-0 items-center gap-2 px-3 py-1.5">
                                        <span className="min-w-0 flex-1 truncate tabular-nums" title={step.paidOn}>{step.paidOn}</span>
                                        <span className="shrink-0 tabular-nums">{money(step.amountCents, dialog.pending.currency)}</span>
                                        <Button
                                            type="button"
                                            size="sm"
                                            variant="ghost"
                                            onClick={() =>
                                                void unwrap(() => act.removePendingStepAction({ id: step.id }), t("errors.saveFailed")).then(
                                                    () => {
                                                        onSaved();
                                                        onClose();
                                                    },
                                                    (caught: Error) => toast.show({ title: t("errors.saveFailed"), body: caught.message })
                                                )
                                            }
                                        >
                                            {t("actions.remove")}
                                        </Button>
                                    </li>
                                ))}
                            </ul>
                        </Field>
                    ) : null}
                </>
            ) : dialog.kind === "group" ? (
                <>
                    <Field label={t("subscriptions.name")} required>
                        <Input value={concept} onChange={(event) => setConcept(event.target.value)} maxLength={120} autoFocus placeholder={t("payments.groupPlaceholder")} />
                    </Field>
                    {currencyField}
                    <Field label={t("movements.notes")}>
                        <Textarea value={note} onChange={(event) => setNote(event.target.value)} maxLength={1000} rows={2} />
                    </Field>
                    {editingGroup ? (
                        <label className="flex items-center gap-2 text-sm">
                            <Checkbox checked={closed} onChange={(event) => setClosed(event.target.checked)} />
                            {t("payments.closeGroup")}
                        </label>
                    ) : null}
                </>
            ) : dialog.kind === "provider" ? (
                <>
                    <Field label={t("subscriptions.name")} required>
                        <Input value={concept} onChange={(event) => setConcept(event.target.value)} maxLength={120} autoFocus placeholder={t("payments.providerPlaceholder")} />
                    </Field>
                    <div className="grid grid-cols-2 gap-3">
                        <Field label={t("payments.creditLimit")} error={amountError}>
                            <Input value={amount} onChange={(event) => setAmount(event.target.value)} inputMode="decimal" />
                        </Field>
                        {currencyField}
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                        <Field label={t("payments.maxInstallments")}>
                            <Input value={count} onChange={(event) => setCount(event.target.value)} inputMode="numeric" />
                        </Field>
                        <Field label={t("payments.minPurchase")} error={extra && extraCents === null ? t("errors.amount") : null}>
                            <Input value={extra} onChange={(event) => setExtra(event.target.value)} inputMode="decimal" />
                        </Field>
                    </div>
                </>
            ) : dialog.kind === "plan" ? (
                <>
                    <Field label={t("movements.concept")} required>
                        <Input value={concept} onChange={(event) => setConcept(event.target.value)} maxLength={300} autoFocus />
                    </Field>
                    <div className="grid grid-cols-2 gap-3">
                        <Field label={t("payments.price")} required error={amountError}>
                            <Input value={amount} onChange={(event) => setAmount(event.target.value)} inputMode="decimal" />
                        </Field>
                        <Field label={t("payments.fees")} error={extra && extraCents === null ? t("errors.amount") : null}>
                            <Input value={extra} onChange={(event) => setExtra(event.target.value)} inputMode="decimal" />
                        </Field>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                        <Field label={t("payments.installments")} required>
                            <Input value={count} onChange={(event) => setCount(event.target.value)} inputMode="numeric" />
                        </Field>
                        <Field label={t("payments.alreadyPaid")}>
                            <Input value={paidCount} onChange={(event) => setPaidCount(event.target.value)} inputMode="numeric" />
                        </Field>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                        <Field label={t("payments.every")}>
                            <Select value={cycle} onValueChange={(value) => setCycle(value as typeof cycle)} options={INSTALLMENT_CYCLES.map((value) => ({ value, label: t(`cycles.${value}`) }))} />
                        </Field>
                        <Field label={t("payments.firstDue")} required>
                            <Input type="date" value={date} onChange={(event) => setDate(event.target.value)} />
                        </Field>
                    </div>
                </>
            ) : (
                <>
                    {contactField(true)}
                    <Field label={t("payments.kindLabel")} required>
                        <Select value={kind} onValueChange={(value) => setKind(value as typeof kind)} options={CONTACT_METHOD_KINDS.map((value) => ({ value, label: t(`payments.kind.${value}`) }))} />
                    </Field>
                    <Field label={t("payments.value")} required>
                        <Input value={concept} onChange={(event) => setConcept(event.target.value)} maxLength={120} placeholder={t(`payments.valueHint.${kind === "iban" ? "iban" : "other"}`)} />
                    </Field>
                    <Field label={t("payments.label")}>
                        <Input value={label} onChange={(event) => setLabel(event.target.value)} maxLength={80} />
                    </Field>
                </>
            )}
        </FormDialog>
    );
}
