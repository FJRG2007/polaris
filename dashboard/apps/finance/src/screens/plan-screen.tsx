"use client";

/**
 * Plan: budgets per category with this month's use, savings goals with what
 * they still need a month, and debts and loans with what is left and when
 * they end. One list at a time; each item adds and records from its own row,
 * and removing takes it off at once, put back if the server refuses.
 */

import { hostUi } from "@polaris/app-host/client";
import { CURRENCIES, parseCents } from "../model/money";
import { useCallback, useState, type ReactNode } from "react";
import { CreditCard, Plus, Target, Wallet } from "lucide-react";
import { Field, FormDialog, ReadFailed, RowsSkeleton } from "./parts";
import { ExtraDialogView, ExtraList, type ExtraDialog, type ExtraTab } from "./plan-extras";
import { unwrap, useFinanceRead, useFinanceT, useMoney } from "./i18n";
import type { CategoryView, DebtView, GoalView, PlanView } from "../model/views";
import { Badge, Button, Checkbox, EmptyState, Input, SegmentedControl, Select, useToast, cn, removingRow } from "@polaris/ui";
import { DEBT_KINDS, budgetInput, contributionInput, debtInput, debtPaymentInput, goalInput } from "../model/schemas";
import {
    addContributionAction,
    addDebtPaymentAction,
    listCategoriesAction,
    readPlanAction,
    removePlanItemAction,
    saveBudgetAction,
    saveDebtAction,
    saveGoalAction
} from "../actions/books";

type Tab = "budgets" | "goals" | "debts" | ExtraTab;
const EXTRA_TABS: readonly string[] = ["groups", "wishlist", "risk"];
type Dialog = { kind: "budget" } | { kind: "goal" } | { kind: "debt" } | { kind: "contribute"; goal: GoalView } | { kind: "pay"; debt: DebtView } | null;

const todayIso = () => new Date().toISOString().slice(0, 10);

function Bar({ percent, tone }: { percent: number; tone: "ok" | "near" | "over" }) {
    return (
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted" role="presentation">
            <div className={`h-full rounded-full ${tone === "over" ? "bg-danger" : tone === "near" ? "bg-amber-500" : "bg-primary"}`} style={{ width: `${Math.min(100, Math.max(0, percent))}%` }} />
        </div>
    );
}

export function PlanScreen({ manager }: { manager: boolean }) {
    const t = useFinanceT();
    const toast = useToast();
    const money = useMoney();
    const format = hostUi.displayFormat.useDisplayFormat();
    const [confirm, confirmNode] = hostUi.confirmDialog.useConfirm();
    const [tab, setTab] = useState<Tab>("budgets");
    const [dialog, setDialog] = useState<Dialog>(null);
    const [extra, setExtra] = useState<ExtraDialog | null>(null);
    const [leaving, setLeaving] = useState<string | null>(null);
    const read = useCallback(async () => (await unwrap(() => readPlanAction(), t("errors.readFailed"))).plan, [t]);
    const plan = useFinanceRead<PlanView>("plan", read);

    const remove = async (kind: "budget" | "debt" | "goal", id: string, name: string) => {
        await confirm({ title: t("plan.removeTitle"), description: name, confirmLabel: t("actions.remove"), danger: true, run: () => removeNow(kind, id) });
    };

    // Money: the line stays, dimmed, until the server has dropped it.
    const removeNow = async (kind: "budget" | "debt" | "goal", id: string) => {
        if (!plan.data) return;
        const before = plan.data;
        const key = kind === "budget" ? "budgets" : kind === "debt" ? "debts" : "goals";
        setLeaving(id);
        try {
            await unwrap(() => removePlanItemAction({ kind, id }), t("errors.saveFailed"));
            plan.replace({ ...before, [key]: (before[key] as readonly { id: string }[]).filter((one) => one.id !== id) } as PlanView);
        } catch (caught) {
            toast.show({ title: t("errors.saveFailed"), body: (caught as Error).message });
        } finally {
            setLeaving(null);
        }
    };

    const row = (key: string, main: ReactNode, side: ReactNode, actions?: ReactNode) => (
        <li key={key} inert={leaving === key || undefined} className={cn("flex min-w-0 flex-wrap items-center gap-3 px-3 py-2.5", leaving === key && removingRow)}>
            <div className="flex min-w-0 flex-1 flex-col gap-1">{main}</div>
            <div className="flex shrink-0 flex-col items-end text-sm">{side}</div>
            {manager && actions ? <div className="flex shrink-0 gap-1">{actions}</div> : null}
        </li>
    );

    const data = plan.data;
    return (
        <section className="flex flex-col gap-4">
            {confirmNode}
            <div className="flex flex-wrap items-center gap-2">
                {/* Six lists: on a narrow screen the switch scrolls rather than squeezing its words. */}
                <div className="min-w-0 max-w-full overflow-x-auto">
                    <SegmentedControl
                        value={tab}
                        onValueChange={(value: string) => setTab(value as Tab)}
                        options={[
                            { value: "budgets", label: t("plan.budgets") },
                            { value: "goals", label: t("plan.goals") },
                            { value: "debts", label: t("plan.debts") },
                            { value: "groups", label: t("plan.groups") },
                            { value: "wishlist", label: t("plan.wishlist") },
                            { value: "risk", label: t("plan.risk.title") }
                        ]}
                        aria-label={t("tabs.plan")}
                    />
                </div>
                {manager ? (
                    <Button className="ms-auto" onClick={() => (tab === "groups" ? setExtra({ kind: "group" }) : tab === "wishlist" ? setExtra({ kind: "wish" }) : tab === "risk" ? setExtra({ kind: "venture" }) : setDialog({ kind: tab === "budgets" ? "budget" : tab === "goals" ? "goal" : "debt" }))}>
                        <Plus className="size-4 shrink-0" aria-hidden />
                        {t(`plan.add.${tab}`)}
                    </Button>
                ) : null}
            </div>
            {data === null ? (
                plan.error ? <ReadFailed message={plan.error} retry={plan.refresh} /> : <RowsSkeleton rows={4} />
            ) : EXTRA_TABS.includes(tab) ? (
                <ExtraList tab={tab as ExtraTab} plan={data} manager={manager} onDialog={setExtra} onChanged={(next) => (next ? plan.replace(next) : plan.refresh())} />
            ) : tab === "budgets" ? (
                data.budgets.length === 0 ? (
                    <EmptyState icon={<Wallet className="size-6" />} title={t("plan.empty.budgets")} description={t("plan.emptyBody.budgets")} />
                ) : (
                    <ul className="flex flex-col divide-y rounded-lg border">
                        {data.budgets.map((budget) =>
                            row(
                                budget.id,
                                <>
                                    <span className="flex min-w-0 items-center gap-2">
                                        <span className="truncate text-sm font-medium" title={budget.categoryName}>{budget.categoryName}</span>
                                        {budget.status !== "ok" ? <Badge variant={budget.status === "over" ? "danger" : "warning"}>{t(`plan.budgetStatus.${budget.status}`)}</Badge> : null}
                                    </span>
                                    <Bar percent={budget.percent} tone={budget.status} />
                                </>,
                                <>
                                    <span className="tabular-nums">{t("plan.spentOf", { spent: money(budget.spentCents, budget.currency), limit: money(budget.limitCents, budget.currency) })}</span>
                                    <span className="text-xs text-muted-foreground">{budget.limitCents - budget.spentCents >= 0 ? t("plan.left", { amount: money(budget.limitCents - budget.spentCents, budget.currency) }) : t("plan.over", { amount: money(budget.spentCents - budget.limitCents, budget.currency) })}</span>
                                </>,
                                <Button size="sm" variant="ghost" onClick={() => void remove("budget", budget.id, budget.categoryName)} aria-label={t("actions.removeNamed", { name: budget.categoryName })}>
                                    {t("actions.remove")}
                                </Button>
                            )
                        )}
                    </ul>
                )
            ) : tab === "goals" ? (
                data.goals.length === 0 ? (
                    <EmptyState icon={<Target className="size-6" />} title={t("plan.empty.goals")} description={t("plan.emptyBody.goals")} />
                ) : (
                    <ul className="flex flex-col divide-y rounded-lg border">
                        {data.goals.map((goal) =>
                            row(
                                goal.id,
                                <>
                                    <span className="flex min-w-0 items-center gap-2">
                                        <span className="truncate text-sm font-medium" title={goal.name}>{goal.name}</span>
                                        {goal.reserved ? <Badge>{t("plan.reserved")}</Badge> : null}
                                        {goal.late ? <Badge variant="warning">{t("plan.late")}</Badge> : null}
                                    </span>
                                    <Bar percent={goal.percent} tone="ok" />
                                    <span className="truncate text-xs text-muted-foreground">
                                        {[goal.deadline ? t("plan.by", { date: format.date(`${goal.deadline}T12:00:00Z`) }) : "", goal.monthlyNeededCents ? t("plan.needs", { amount: money(goal.monthlyNeededCents, goal.currency) }) : ""].filter(Boolean).join(" - ")}
                                    </span>
                                </>,
                                <span className="tabular-nums">{t("plan.spentOf", { spent: money(goal.savedCents, goal.currency), limit: money(goal.targetCents, goal.currency) })}</span>,
                                <>
                                    <Button size="sm" variant="outline" onClick={() => setDialog({ kind: "contribute", goal })}>
                                        {t("plan.contribute")}
                                    </Button>
                                    <Button size="sm" variant="ghost" onClick={() => void remove("goal", goal.id, goal.name)} aria-label={t("actions.removeNamed", { name: goal.name })}>
                                        {t("actions.remove")}
                                    </Button>
                                </>
                            )
                        )}
                    </ul>
                )
            ) : data.debts.length === 0 ? (
                <EmptyState icon={<CreditCard className="size-6" />} title={t("plan.empty.debts")} description={t("plan.emptyBody.debts")} />
            ) : (
                <ul className="flex flex-col divide-y rounded-lg border">
                    {data.debts.map((debt) =>
                        row(
                            debt.id,
                            <>
                                <span className="flex min-w-0 items-center gap-2">
                                    <span className="truncate text-sm font-medium" title={debt.name}>{debt.name}</span>
                                    <Badge variant={debt.direction === "owe" ? "neutral" : "primary"}>{t(`plan.direction.${debt.direction}`)}</Badge>
                                    {debt.closed ? <Badge variant="success">{t("plan.paidOff")}</Badge> : null}
                                </span>
                                <Bar percent={debt.principalCents ? (debt.paidCents / debt.principalCents) * 100 : 100} tone="ok" />
                                <span className="truncate text-xs text-muted-foreground">
                                    {[
                                        t(`plan.kind.${debt.kind}`),
                                        debt.annualRateBps ? t("plan.rate", { rate: format.number(debt.annualRateBps / 100, { maximumFractionDigits: 2 }) }) : "",
                                        debt.payoffDate ? t("plan.endsOn", { date: format.date(`${debt.payoffDate}T12:00:00Z`) }) : !debt.closed && debt.monthlyPaymentCents > 0 && debt.monthsLeft === null ? t("plan.neverEnds") : "",
                                        debt.interestLeftCents ? t("plan.interestLeft", { amount: money(debt.interestLeftCents, debt.currency) }) : "",
                                        debt.contactName
                                    ]
                                        .filter(Boolean)
                                        .join(" - ")}
                                </span>
                            </>,
                            <>
                                <span className="tabular-nums">{t("plan.leftOf", { left: money(debt.remainingCents, debt.currency), total: money(debt.principalCents, debt.currency) })}</span>
                                {debt.monthlyPaymentCents ? <span className="text-xs text-muted-foreground">{t("plan.perMonth", { amount: money(debt.monthlyPaymentCents, debt.currency) })}</span> : null}
                            </>,
                            <>
                                {!debt.closed ? (
                                    <Button size="sm" variant="outline" onClick={() => setDialog({ kind: "pay", debt })}>
                                        {t("plan.recordPayment")}
                                    </Button>
                                ) : null}
                                <Button size="sm" variant="ghost" onClick={() => void remove("debt", debt.id, debt.name)} aria-label={t("actions.removeNamed", { name: debt.name })}>
                                    {t("actions.remove")}
                                </Button>
                            </>
                        )
                    )}
                </ul>
            )}
            {dialog ? <PlanDialog dialog={dialog} onClose={() => setDialog(null)} onSaved={() => plan.refresh()} /> : null}
            {extra ? <ExtraDialogView dialog={extra} onClose={() => setExtra(null)} onSaved={() => plan.refresh()} /> : null}
        </section>
    );
}

function PlanDialog({ dialog, onClose, onSaved }: { dialog: NonNullable<Dialog>; onClose: () => void; onSaved: () => void }) {
    const t = useFinanceT();
    const readCategories = useCallback(async () => (await unwrap(() => listCategoriesAction(), t("errors.readFailed"))).categories, [t]);
    const categories = useFinanceRead<CategoryView[]>("categories", readCategories);
    const [name, setName] = useState("");
    const [amount, setAmount] = useState("");
    const [second, setSecond] = useState("");
    const [rate, setRate] = useState("");
    const [currency, setCurrency] = useState(dialog.kind === "contribute" ? dialog.goal.currency : dialog.kind === "pay" ? dialog.debt.currency : "EUR");
    const [categoryId, setCategoryId] = useState("");
    const [date, setDate] = useState(todayIso());
    const [deadline, setDeadline] = useState("");
    const [direction, setDirection] = useState<"owe" | "owed">("owe");
    const [kind, setKind] = useState<string>("loan");
    const [reserved, setReserved] = useState(false);
    const [withdraw, setWithdraw] = useState(false);
    const cents = parseCents(amount);
    const secondCents = second ? parseCents(second) : 0;
    const rateBps = rate ? Math.round(Number(rate.replace(",", ".")) * 100) : 0;
    const positive = cents === null ? Number.NaN : Math.abs(cents);
    const parsed =
        dialog.kind === "budget"
            ? budgetInput.safeParse({ categoryId, limitCents: positive, currency })
            : dialog.kind === "goal"
              ? goalInput.safeParse({ name, targetCents: positive, currency, deadline: deadline || null, reserved })
              : dialog.kind === "debt"
                ? debtInput.safeParse({ name, direction, kind, principalCents: positive, currency, annualRateBps: Number.isFinite(rateBps) ? rateBps : Number.NaN, monthlyPaymentCents: secondCents === null ? Number.NaN : Math.abs(secondCents), startDate: date })
                : dialog.kind === "contribute"
                  ? contributionInput.safeParse({ goalId: dialog.goal.id, amountCents: withdraw ? -positive : positive, date })
                  : debtPaymentInput.safeParse({ debtId: dialog.debt.id, amountCents: positive, date });
    const title =
        dialog.kind === "contribute" ? t("plan.contributeTo", { name: dialog.goal.name }) : dialog.kind === "pay" ? t("plan.payTo", { name: dialog.debt.name }) : t(`plan.add.${dialog.kind === "budget" ? "budgets" : dialog.kind === "goal" ? "goals" : "debts"}`);
    const currencyField = (
        <Field label={t("accounts.currency")}>
            <Select value={currency} onValueChange={setCurrency} options={CURRENCIES.map((code) => ({ value: code, label: code }))} />
        </Field>
    );
    return (
        <FormDialog
            title={title}
            ready={parsed.success}
            onClose={onClose}
            submit={async () => {
                if (!parsed.success) return;
                const data = parsed.data as never;
                await unwrap(
                    () =>
                        dialog.kind === "budget"
                            ? saveBudgetAction(data)
                            : dialog.kind === "goal"
                              ? saveGoalAction(data)
                              : dialog.kind === "debt"
                                ? saveDebtAction(data)
                                : dialog.kind === "contribute"
                                  ? addContributionAction(data)
                                  : addDebtPaymentAction(data),
                    t("errors.saveFailed")
                );
                onSaved();
            }}
        >
            {dialog.kind === "budget" ? (
                <>
                    <Field label={t("movements.category")} required>
                        <Select value={categoryId} onValueChange={setCategoryId} options={(categories.data ?? []).filter((one) => one.kind !== "income").map((one) => ({ value: one.id, label: one.name }))} placeholder={t("plan.pickCategory")} />
                    </Field>
                    <div className="grid grid-cols-2 gap-3">
                        <Field label={t("plan.monthlyLimit")} required error={amount && cents === null ? t("errors.amount") : null}>
                            <Input value={amount} onChange={(event) => setAmount(event.target.value)} inputMode="decimal" autoFocus />
                        </Field>
                        {currencyField}
                    </div>
                </>
            ) : dialog.kind === "goal" ? (
                <>
                    <Field label={t("subscriptions.name")} required>
                        <Input value={name} onChange={(event) => setName(event.target.value)} maxLength={120} autoFocus />
                    </Field>
                    <div className="grid grid-cols-2 gap-3">
                        <Field label={t("plan.target")} required error={amount && cents === null ? t("errors.amount") : null}>
                            <Input value={amount} onChange={(event) => setAmount(event.target.value)} inputMode="decimal" />
                        </Field>
                        {currencyField}
                    </div>
                    <Field label={t("plan.deadline")}>
                        <Input type="date" value={deadline} onChange={(event) => setDeadline(event.target.value)} />
                    </Field>
                    <label className="flex items-center gap-2 text-sm">
                        <Checkbox checked={reserved} onChange={(event) => setReserved(event.target.checked)} />
                        {t("plan.reserveHint")}
                    </label>
                </>
            ) : dialog.kind === "debt" ? (
                <>
                    <Field label={t("subscriptions.name")} required>
                        <Input value={name} onChange={(event) => setName(event.target.value)} maxLength={120} autoFocus />
                    </Field>
                    <div className="grid grid-cols-2 gap-3">
                        <Field label={t("plan.directionLabel")}>
                            <Select value={direction} onValueChange={(value) => setDirection(value as "owe" | "owed")} options={[{ value: "owe", label: t("plan.direction.owe") }, { value: "owed", label: t("plan.direction.owed") }]} />
                        </Field>
                        <Field label={t("plan.kindLabel")}>
                            <Select value={kind} onValueChange={setKind} options={DEBT_KINDS.map((value) => ({ value, label: t(`plan.kind.${value}`) }))} />
                        </Field>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                        <Field label={t("plan.principal")} required error={amount && cents === null ? t("errors.amount") : null}>
                            <Input value={amount} onChange={(event) => setAmount(event.target.value)} inputMode="decimal" />
                        </Field>
                        {currencyField}
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                        <Field label={t("plan.yearlyRate")} error={rate && !Number.isFinite(rateBps) ? t("plan.rateFormat") : null}>
                            <Input value={rate} onChange={(event) => setRate(event.target.value)} inputMode="decimal" placeholder="0" />
                        </Field>
                        <Field label={t("plan.monthlyPayment")} error={second && secondCents === null ? t("errors.amount") : null}>
                            <Input value={second} onChange={(event) => setSecond(event.target.value)} inputMode="decimal" />
                        </Field>
                    </div>
                    <Field label={t("plan.startDate")} required>
                        <Input type="date" value={date} onChange={(event) => setDate(event.target.value)} />
                    </Field>
                </>
            ) : (
                <>
                    <div className="grid grid-cols-2 gap-3">
                        <Field label={t("movements.amount")} required error={amount && cents === null ? t("errors.amount") : null}>
                            <Input value={amount} onChange={(event) => setAmount(event.target.value)} inputMode="decimal" autoFocus />
                        </Field>
                        <Field label={t("movements.date")} required>
                            <Input type="date" value={date} onChange={(event) => setDate(event.target.value)} />
                        </Field>
                    </div>
                    {dialog.kind === "contribute" ? (
                        <label className="flex items-center gap-2 text-sm">
                            <Checkbox checked={withdraw} onChange={(event) => setWithdraw(event.target.checked)} />
                            {t("plan.withdraw")}
                        </label>
                    ) : null}
                </>
            )}
        </FormDialog>
    );
}
