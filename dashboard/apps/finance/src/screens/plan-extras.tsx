"use client";

/**
 * The Plan's other lists: budgets over a group of categories, the wishlist
 * (with the prices seen and whether the latest reached the target), and risk
 * capital (what went in, what came back, what it is worth). Each row records
 * from itself; every dialog opens empty and checks its fields as they are
 * typed, against the same schema the server uses.
 */

import { Field, FormDialog } from "./parts";
import { hostUi } from "@polaris/app-host/client";
import { CURRENCIES, parseCents } from "../model/money";
import { listCategoriesAction } from "../actions/books";
import { useCallback, useState, type ReactNode } from "react";
import { ExternalLink, Gem, Layers, Rocket } from "lucide-react";
import { unwrap, useFinanceRead, useFinanceT, useMoney } from "./i18n";
import { Badge, Button, Checkbox, EmptyState, Input, Select, cn, useToast, removingRow } from "@polaris/ui";
import type { CategoryView, GroupBudgetView, PlanView, VentureView, WishView } from "../model/views";
import { groupBudgetInput, riskEntryInput, ventureInput, wishBoughtInput, wishInput, wishPriceInput } from "../model/schemas";
import { addRiskEntryAction, addWishPriceAction, markWishBoughtAction, removeExtraAction, saveGroupBudgetAction, saveVentureAction, saveWishAction } from "../actions/extras";

export type ExtraTab = "groups" | "wishlist" | "risk";
export type ExtraDialog = { kind: "group" } | { kind: "wish" } | { kind: "venture" } | { kind: "price"; wish: WishView } | { kind: "bought"; wish: WishView } | { kind: "entry"; venture: VentureView };

const todayIso = () => new Date().toISOString().slice(0, 10);

function Bar({ percent, tone }: { percent: number; tone: "ok" | "near" | "over" }) {
    return (
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted" role="presentation">
            <div className={cn("h-full rounded-full", tone === "over" ? "bg-danger" : tone === "near" ? "bg-amber-500" : "bg-primary")} style={{ width: `${Math.min(100, Math.max(0, percent))}%` }} />
        </div>
    );
}

export function ExtraList({ tab, plan, manager, onDialog, onChanged }: { tab: ExtraTab; plan: PlanView; manager: boolean; onDialog: (dialog: ExtraDialog) => void; onChanged: (next: PlanView | null) => void }) {
    const t = useFinanceT();
    const money = useMoney();
    const toast = useToast();
    const format = hostUi.displayFormat.useDisplayFormat();
    const [confirm, confirmNode] = hostUi.confirmDialog.useConfirm();
    const [leaving, setLeaving] = useState<string | null>(null);
    const day = (iso: string) => format.date(`${iso}T12:00:00Z`);
    const percent = (bps: number) => `${bps > 0 ? "+" : ""}${format.number(bps / 100, { maximumFractionDigits: 1 })}%`;

    const remove = async (kind: "group" | "wish" | "venture", id: string, name: string) => {
        await confirm({ title: t("plan.removeTitle"), description: name, confirmLabel: t("actions.remove"), danger: true, run: () => removeNow(kind, id) });
    };

    // Money: the line stays, dimmed, until the server has dropped it.
    const removeNow = async (kind: "group" | "wish" | "venture", id: string) => {
        const key = kind === "group" ? "groups" : kind === "wish" ? "wishes" : "ventures";
        setLeaving(id);
        try {
            await unwrap(() => removeExtraAction({ kind, id }), t("errors.saveFailed"));
            onChanged({ ...plan, [key]: (plan[key] as readonly { id: string }[]).filter((one) => one.id !== id) } as PlanView);
        } catch (caught) {
            toast.show({ title: t("errors.saveFailed"), body: (caught as Error).message });
        } finally {
            setLeaving(null);
        }
        onChanged(null);
    };

    /** The spotted expense was the purchase: marked bought on its day for its amount, shown at once. */
    const confirmSpotted = async (wish: WishView) => {
        if (!wish.spotted) return;
        const { date, amountCents } = wish.spotted;
        onChanged({ ...plan, wishes: plan.wishes.map((one) => (one.id === wish.id ? { ...one, boughtOn: date, boughtCents: amountCents, spotted: null } : one)) });
        try {
            await unwrap(() => markWishBoughtAction({ wishId: wish.id, boughtOn: date, boughtCents: amountCents }), t("errors.saveFailed"));
        } catch (caught) {
            onChanged(plan);
            toast.show({ title: t("errors.saveFailed"), body: (caught as Error).message });
        }
        onChanged(null);
    };

    const row = (key: string, main: ReactNode, side: ReactNode, actions?: ReactNode) => (
        <li key={key} inert={leaving === key || undefined} className={cn("flex min-w-0 flex-wrap items-center gap-3 px-3 py-2.5", leaving === key && removingRow)}>
            <div className="flex min-w-0 flex-1 flex-col gap-1">{main}</div>
            <div className="flex shrink-0 flex-col items-end text-sm">{side}</div>
            {manager && actions ? <div className="flex shrink-0 flex-wrap gap-1">{actions}</div> : null}
        </li>
    );
    const removeButton = (kind: "group" | "wish" | "venture", id: string, name: string) => (
        <Button size="sm" variant="ghost" onClick={() => void remove(kind, id, name)} aria-label={t("actions.removeNamed", { name })}>
            {t("actions.remove")}
        </Button>
    );

    if (tab === "groups") {
        const groups: readonly GroupBudgetView[] = plan.groups ?? [];
        if (groups.length === 0) return <>{confirmNode}<EmptyState icon={<Layers className="size-6" />} title={t("plan.empty.groups")} description={t("plan.emptyBody.groups")} /></>;
        return (
            <ul className="flex flex-col divide-y rounded-lg border">
                {confirmNode}
                {groups.map((group) =>
                    row(
                        group.id,
                        <>
                            <span className="flex min-w-0 items-center gap-2">
                                <span className="truncate text-sm font-medium" title={group.name}>{group.name}</span>
                                {group.status !== "ok" ? <Badge variant={group.status === "over" ? "danger" : "warning"}>{t(`plan.budgetStatus.${group.status}`)}</Badge> : null}
                            </span>
                            <Bar percent={group.percent} tone={group.status} />
                            <span className="truncate text-xs text-muted-foreground" title={group.categoryNames.join(", ")}>{group.categoryNames.join(", ")}</span>
                        </>,
                        <>
                            <span className="tabular-nums">{t("plan.spentOf", { spent: money(group.spentCents, group.currency), limit: money(group.limitCents, group.currency) })}</span>
                            <span className="text-xs text-muted-foreground">{group.limitCents - group.spentCents >= 0 ? t("plan.left", { amount: money(group.limitCents - group.spentCents, group.currency) }) : t("plan.over", { amount: money(group.spentCents - group.limitCents, group.currency) })}</span>
                        </>,
                        removeButton("group", group.id, group.name)
                    )
                )}
            </ul>
        );
    }

    if (tab === "wishlist") {
        const wishes: readonly WishView[] = plan.wishes ?? [];
        if (wishes.length === 0) return <>{confirmNode}<EmptyState icon={<Gem className="size-6" />} title={t("plan.empty.wishlist")} description={t("plan.emptyBody.wishlist")} /></>;
        return (
            <ul className="flex flex-col divide-y rounded-lg border">
                {confirmNode}
                {wishes.map((wish) =>
                    row(
                        wish.id,
                        <>
                            <span className="flex min-w-0 items-center gap-2">
                                <span className={cn("truncate text-sm font-medium", wish.boughtOn && "text-muted-foreground line-through")} title={wish.name}>{wish.name}</span>
                                {wish.url ? (
                                    <a href={wish.url} target="_blank" rel="noopener noreferrer nofollow" className="shrink-0 text-muted-foreground hover:text-foreground" aria-label={t("plan.wish.open", { name: wish.name })} title={wish.url}>
                                        <ExternalLink className="size-3.5" aria-hidden />
                                    </a>
                                ) : null}
                                {wish.boughtOn ? <Badge variant="success">{t("plan.wish.bought")}</Badge> : wish.atTarget ? <Badge variant="success">{t("plan.wish.atTarget")}</Badge> : null}
                                <Badge variant="neutral">{t(`plan.wish.priority.${wish.priority}`)}</Badge>
                            </span>
                            <span className="truncate text-xs text-muted-foreground">
                                {[
                                    wish.targetCents !== null ? t("plan.wish.target", { amount: money(wish.targetCents, wish.currency) }) : "",
                                    wish.lowestCents !== null ? t("plan.wish.lowest", { amount: money(wish.lowestCents, wish.currency), store: wish.lowestStore || "-" }) : "",
                                    wish.changeBps !== null ? t("plan.wish.change", { percent: percent(wish.changeBps) }) : "",
                                    wish.boughtOn ? t("plan.wish.boughtOn", { date: day(wish.boughtOn), amount: wish.boughtCents === null ? "" : money(wish.boughtCents, wish.currency) }) : ""
                                ]
                                    .filter(Boolean)
                                    .join(" - ")}
                            </span>
                            {wish.spotted && !wish.boughtOn ? (
                                <span className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
                                    <span className="min-w-0 truncate text-amber-700 dark:text-amber-400" title={wish.spotted.concept}>
                                        {t("plan.wish.spotted", { concept: wish.spotted.concept, date: day(wish.spotted.date), amount: money(wish.spotted.amountCents, wish.currency) })}
                                    </span>
                                    {manager ? (
                                        <Button size="sm" variant="outline" onClick={() => void confirmSpotted(wish)}>
                                            {t("plan.wish.spottedYes")}
                                        </Button>
                                    ) : null}
                                </span>
                            ) : null}
                        </>,
                        <span className="tabular-nums">{wish.latestCents !== null ? money(wish.latestCents, wish.currency) : t("plan.wish.noPrice")}</span>,
                        <>
                            {!wish.boughtOn ? (
                                <Button size="sm" variant="outline" onClick={() => onDialog({ kind: "price", wish })}>
                                    {t("plan.wish.addPrice")}
                                </Button>
                            ) : null}
                            <Button size="sm" variant="outline" onClick={() => onDialog({ kind: "bought", wish })}>
                                {wish.boughtOn ? t("plan.wish.notBought") : t("plan.wish.markBought")}
                            </Button>
                            {removeButton("wish", wish.id, wish.name)}
                        </>
                    )
                )}
            </ul>
        );
    }

    const ventures: readonly VentureView[] = plan.ventures ?? [];
    if (ventures.length === 0) return <>{confirmNode}<EmptyState icon={<Rocket className="size-6" />} title={t("plan.empty.risk")} description={t("plan.emptyBody.risk")} /></>;
    return (
        <ul className="flex flex-col divide-y rounded-lg border">
            {confirmNode}
            {ventures.map((venture) =>
                row(
                    venture.id,
                    <>
                        <span className="flex min-w-0 items-center gap-2">
                            <span className="truncate text-sm font-medium" title={venture.name}>{venture.name}</span>
                            {venture.closed ? <Badge variant="neutral">{t("plan.risk.closed")}</Badge> : null}
                            {venture.multiple !== null ? <Badge variant={venture.multiple >= 1 ? "success" : "danger"}>{t("plan.risk.multiple", { multiple: format.number(venture.multiple, { maximumFractionDigits: 2 }) })}</Badge> : null}
                        </span>
                        <span className="truncate text-xs text-muted-foreground">
                            {[
                                t("plan.risk.invested", { amount: money(venture.investedCents, venture.currency) }),
                                venture.returnedCents ? t("plan.risk.returned", { amount: money(venture.returnedCents, venture.currency) }) : "",
                                venture.valuedOn ? t("plan.risk.valuedOn", { date: day(venture.valuedOn) }) : t("plan.risk.atCost"),
                                venture.note
                            ]
                                .filter(Boolean)
                                .join(" - ")}
                        </span>
                    </>,
                    <>
                        <span className="tabular-nums">{money(venture.valueCents, venture.currency)}</span>
                        <span className={cn("text-xs tabular-nums", venture.gainCents < 0 ? "text-danger" : "text-muted-foreground")}>{t("plan.risk.gain", { amount: money(venture.gainCents, venture.currency) })}</span>
                    </>,
                    <>
                        <Button size="sm" variant="outline" onClick={() => onDialog({ kind: "entry", venture })}>
                            {t("plan.risk.record")}
                        </Button>
                        {removeButton("venture", venture.id, venture.name)}
                    </>
                )
            )}
        </ul>
    );
}

export function ExtraDialogView({ dialog, onClose, onSaved }: { dialog: ExtraDialog; onClose: () => void; onSaved: () => void }) {
    const t = useFinanceT();
    const readCategories = useCallback(async () => (await unwrap(() => listCategoriesAction(), t("errors.readFailed"))).categories, [t]);
    const categories = useFinanceRead<CategoryView[]>("categories", readCategories);
    const fixedCurrency = dialog.kind === "price" || dialog.kind === "bought" ? dialog.wish.currency : dialog.kind === "entry" ? dialog.venture.currency : null;
    const [name, setName] = useState("");
    const [amount, setAmount] = useState("");
    const [currency, setCurrency] = useState(fixedCurrency ?? "EUR");
    const [url, setUrl] = useState("");
    const [note, setNote] = useState("");
    const [store, setStore] = useState("");
    const [priority, setPriority] = useState("2");
    const [entryKind, setEntryKind] = useState<"invest" | "return" | "value">("invest");
    const [date, setDate] = useState(todayIso());
    const [picked, setPicked] = useState<readonly string[]>([]);
    const cents = amount ? parseCents(amount) : null;
    const positive = cents === null ? Number.NaN : Math.abs(cents);
    const unbuy = dialog.kind === "bought" && dialog.wish.boughtOn !== null;

    const parsed =
        dialog.kind === "group"
            ? groupBudgetInput.safeParse({ name, limitCents: positive, currency, categoryIds: picked })
            : dialog.kind === "wish"
              ? wishInput.safeParse({ name, url, targetCents: amount ? positive : null, currency, priority: Number(priority), note })
              : dialog.kind === "venture"
                ? ventureInput.safeParse({ name, currency, note })
                : dialog.kind === "price"
                  ? wishPriceInput.safeParse({ wishId: dialog.wish.id, cents: positive, seenOn: date, store })
                  : dialog.kind === "bought"
                    ? wishBoughtInput.safeParse(unbuy ? { wishId: dialog.wish.id, boughtOn: null } : { wishId: dialog.wish.id, boughtOn: date, boughtCents: amount ? positive : null })
                    : riskEntryInput.safeParse({ ventureId: dialog.venture.id, kind: entryKind, amountCents: positive, date });

    const title =
        dialog.kind === "group"
            ? t("plan.add.groups")
            : dialog.kind === "wish"
              ? t("plan.add.wishlist")
              : dialog.kind === "venture"
                ? t("plan.add.risk")
                : dialog.kind === "price"
                  ? t("plan.wish.priceFor", { name: dialog.wish.name })
                  : dialog.kind === "bought"
                    ? unbuy
                        ? t("plan.wish.notBoughtTitle", { name: dialog.wish.name })
                        : t("plan.wish.boughtTitle", { name: dialog.wish.name })
                    : t("plan.risk.recordFor", { name: dialog.venture.name });

    const amountError = amount && cents === null ? t("errors.amount") : null;
    const currencyField = (
        <Field label={t("accounts.currency")}>
            <Select value={currency} onValueChange={setCurrency} options={CURRENCIES.map((code) => ({ value: code, label: code }))} />
        </Field>
    );
    const urlError = dialog.kind === "wish" && url && !wishInput.shape.url.safeParse(url).success ? t("plan.wish.urlInvalid") : null;

    return (
        <FormDialog
            title={title}
            ready={parsed.success}
            onClose={onClose}
            submitLabel={unbuy ? t("plan.wish.notBought") : undefined}
            submit={async () => {
                if (!parsed.success) return;
                const data = parsed.data as never;
                await unwrap(
                    () =>
                        dialog.kind === "group"
                            ? saveGroupBudgetAction(data)
                            : dialog.kind === "wish"
                              ? saveWishAction(data)
                              : dialog.kind === "venture"
                                ? saveVentureAction(data)
                                : dialog.kind === "price"
                                  ? addWishPriceAction(data)
                                  : dialog.kind === "bought"
                                    ? markWishBoughtAction(data)
                                    : addRiskEntryAction(data),
                    t("errors.saveFailed")
                );
                onSaved();
            }}
        >
            {dialog.kind === "group" ? (
                <>
                    <Field label={t("subscriptions.name")} required>
                        <Input value={name} onChange={(event) => setName(event.target.value)} maxLength={120} autoFocus placeholder={t("plan.groupPlaceholder")} />
                    </Field>
                    <div className="grid grid-cols-2 gap-3">
                        <Field label={t("plan.monthlyLimit")} required error={amountError}>
                            <Input value={amount} onChange={(event) => setAmount(event.target.value)} inputMode="decimal" />
                        </Field>
                        {currencyField}
                    </div>
                    <Field label={t("plan.groupCategories")} required>
                        <ul className="flex max-h-56 flex-col gap-1 overflow-y-auto rounded-lg border p-2">
                            {(categories.data ?? [])
                                .filter((one) => one.kind !== "income")
                                .map((one) => (
                                    <li key={one.id}>
                                        <label className="flex min-w-0 items-center gap-2 text-sm">
                                            <Checkbox checked={picked.includes(one.id)} onChange={(event) => setPicked(event.target.checked ? [...picked, one.id] : picked.filter((id) => id !== one.id))} />
                                            <span className="truncate" title={one.name}>{one.name}</span>
                                        </label>
                                    </li>
                                ))}
                        </ul>
                    </Field>
                </>
            ) : dialog.kind === "wish" ? (
                <>
                    <Field label={t("subscriptions.name")} required>
                        <Input value={name} onChange={(event) => setName(event.target.value)} maxLength={120} autoFocus />
                    </Field>
                    <Field label={t("plan.wish.url")} error={urlError}>
                        <Input value={url} onChange={(event) => setUrl(event.target.value)} inputMode="url" placeholder="https://" maxLength={2000} />
                    </Field>
                    <div className="grid grid-cols-2 gap-3">
                        <Field label={t("plan.wish.targetLabel")} error={amountError}>
                            <Input value={amount} onChange={(event) => setAmount(event.target.value)} inputMode="decimal" />
                        </Field>
                        {currencyField}
                    </div>
                    <Field label={t("plan.wish.priorityLabel")}>
                        <Select value={priority} onValueChange={setPriority} options={["1", "2", "3"].map((value) => ({ value, label: t(`plan.wish.priority.${value as "1" | "2" | "3"}`) }))} />
                    </Field>
                    <Field label={t("movements.notes")}>
                        <Input value={note} onChange={(event) => setNote(event.target.value)} maxLength={500} />
                    </Field>
                </>
            ) : dialog.kind === "venture" ? (
                <>
                    <Field label={t("subscriptions.name")} required>
                        <Input value={name} onChange={(event) => setName(event.target.value)} maxLength={120} autoFocus />
                    </Field>
                    {currencyField}
                    <Field label={t("movements.notes")}>
                        <Input value={note} onChange={(event) => setNote(event.target.value)} maxLength={500} />
                    </Field>
                </>
            ) : unbuy ? (
                <p className="text-sm text-muted-foreground">{t("plan.wish.notBoughtBody")}</p>
            ) : (
                <>
                    {dialog.kind === "entry" ? (
                        <Field label={t("plan.risk.kindLabel")}>
                            <Select value={entryKind} onValueChange={(value) => setEntryKind(value as typeof entryKind)} options={(["invest", "return", "value"] as const).map((value) => ({ value, label: t(`plan.risk.kind.${value}`) }))} />
                        </Field>
                    ) : null}
                    <div className="grid grid-cols-2 gap-3">
                        <Field label={dialog.kind === "bought" ? t("plan.wish.paid") : t("movements.amount")} required={dialog.kind !== "bought"} error={amountError}>
                            <Input value={amount} onChange={(event) => setAmount(event.target.value)} inputMode="decimal" autoFocus />
                        </Field>
                        <Field label={t("movements.date")} required>
                            <Input type="date" value={date} onChange={(event) => setDate(event.target.value)} />
                        </Field>
                    </div>
                    {dialog.kind === "price" ? (
                        <Field label={t("plan.wish.store")}>
                            <Input value={store} onChange={(event) => setStore(event.target.value)} maxLength={120} />
                        </Field>
                    ) : null}
                </>
            )}
        </FormDialog>
    );
}
