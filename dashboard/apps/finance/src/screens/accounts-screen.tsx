"use client";

/**
 * Accounts and cards: each with its balance (opening balance plus every
 * movement on it, worked out on the server), added and edited in a dialog,
 * archived with an undo-safe confirm. The list paints the last answer at once.
 */

import { Landmark, Plus } from "lucide-react";
import { BalanceDialog } from "./balance-dialog";
import { hostUi } from "@polaris/app-host/client";
import type { AccountView } from "../model/views";
import { useCallback, useMemo, useState } from "react";
import { CURRENCIES, parseCents } from "../model/money";
import { ACCOUNT_KINDS, accountInput } from "../model/schemas";
import { unwrap, useFinanceRead, useFinanceT, useMoney } from "./i18n";
import { Button, EmptyState, Input, Select, useToast, cn, removingRow } from "@polaris/ui";
import { Amount, Field, FormDialog, ReadFailed, RowsSkeleton } from "./parts";
import { archiveAccountAction, listAccountsAction, saveAccountAction } from "../actions/books";

export function AccountsScreen({ manager }: { manager: boolean }) {
    const t = useFinanceT();
    const money = useMoney();
    const toast = useToast();
    const [confirm, confirmNode] = hostUi.confirmDialog.useConfirm();
    const read = useCallback(async () => (await unwrap(() => listAccountsAction(), t("errors.readFailed"))).accounts, [t]);
    const accounts = useFinanceRead<AccountView[]>("accounts", read);
    const [editing, setEditing] = useState<AccountView | "new" | null>(null);
    const [historyOf, setHistoryOf] = useState<AccountView | null>(null);
    const [leaving, setLeaving] = useState<string | null>(null);

    const archive = async (account: AccountView) => {
        await confirm({ title: t("accounts.archiveTitle", { name: account.name }), description: t("accounts.archiveBody"), confirmLabel: t("accounts.archive"), danger: true, pendingLabel: t("accounts.archive"), run: () => archiveNow(account) });
    };

    // Money: the account stays, dimmed, until the server has archived it.
    const archiveNow = async (account: AccountView) => {
        if (!accounts.data) return;
        const before = accounts.data;
        setLeaving(account.id);
        try {
            await unwrap(() => archiveAccountAction({ id: account.id }), t("errors.saveFailed"));
            accounts.replace(before.filter((row) => row.id !== account.id));
        } catch (caught) {
            toast.show({ title: t("errors.saveFailed"), body: (caught as Error).message });
        } finally {
            setLeaving(null);
        }
    };

    return (
        <section className="flex flex-col gap-3">
            {confirmNode}
            {manager ? (
                <div className="flex justify-end">
                    <Button onClick={() => setEditing("new")}>
                        <Plus className="size-4 shrink-0" aria-hidden />
                        {t("accounts.new")}
                    </Button>
                </div>
            ) : null}
            {accounts.data === null ? (
                accounts.error ? <ReadFailed message={accounts.error} retry={accounts.refresh} /> : <RowsSkeleton rows={4} />
            ) : accounts.data.length === 0 ? (
                <EmptyState icon={<Landmark className="size-6" />} title={t("accounts.emptyTitle")} description={t("accounts.emptyBody")} action={manager ? <Button onClick={() => setEditing("new")}>{t("accounts.new")}</Button> : undefined} />
            ) : (
                <ul className="flex flex-col divide-y rounded-lg border">
                    {accounts.data.map((account) => (
                        <li key={account.id} inert={leaving === account.id || undefined} className={cn("flex min-w-0 items-center gap-3 px-3 py-2.5", leaving === account.id && removingRow)}>
                            <div className="flex min-w-0 flex-1 flex-col">
                                <button type="button" className="min-w-0 truncate text-start font-medium hover:underline" title={t("balance.open", { name: account.name })} onClick={() => setHistoryOf(account)}>
                                    {account.name}
                                </button>
                                <span className="truncate text-xs text-muted-foreground">
                                    {[t(`accounts.kind.${account.kind as (typeof ACCOUNT_KINDS)[number]}`), account.bankName, account.iban ? `${account.iban.slice(0, 4)} ... ${account.iban.slice(-4)}` : "", account.cardLast4 ? `**** ${account.cardLast4}` : ""].filter(Boolean).join(" - ")}
                                </span>
                            </div>
                            <span className="hidden text-xs text-muted-foreground sm:inline">{t("accounts.movements", { count: account.movements })}</span>
                            <Amount cents={account.balanceCents} currency={account.currency} direction={account.balanceCents < 0 ? "out" : "neutral"} />
                            {manager ? (
                                <div className="flex shrink-0 gap-1">
                                    <Button variant="ghost" size="sm" onClick={() => setEditing(account)} aria-label={t("actions.editNamed", { name: account.name })}>{t("actions.edit")}</Button>
                                    <Button variant="ghost" size="sm" onClick={() => void archive(account)} aria-label={t("accounts.archiveNamed", { name: account.name })}>{t("accounts.archive")}</Button>
                                </div>
                            ) : null}
                        </li>
                    ))}
                </ul>
            )}
            {historyOf ? <BalanceDialog account={historyOf} manager={manager} onClose={() => setHistoryOf(null)} onChanged={() => accounts.refresh()} /> : null}
            {editing ? (
                <AccountDialog
                    account={editing === "new" ? null : editing}
                    onClose={() => setEditing(null)}
                    onSaved={() => accounts.refresh()}
                    preview={(cents, currency) => money(cents, currency)}
                />
            ) : null}
        </section>
    );
}

function AccountDialog(props: { account: AccountView | null; onClose: () => void; onSaved: () => void; preview: (cents: number, currency: string) => string }) {
    const t = useFinanceT();
    const start = props.account;
    const [name, setName] = useState(start?.name ?? "");
    const [kind, setKind] = useState<string>(start?.kind ?? "checking");
    const [bankName, setBankName] = useState(start?.bankName ?? "");
    const [iban, setIban] = useState(start?.iban ?? "");
    const [cardLast4, setCardLast4] = useState(start?.cardLast4 ?? "");
    const [currency, setCurrency] = useState(start?.currency ?? "EUR");
    const [opening, setOpening] = useState(start ? (start.openingBalanceCents / 100).toFixed(2) : "");
    const openingCents = opening.trim() === "" ? 0 : parseCents(opening);
    const parsed = useMemo(
        () => accountInput.safeParse({ id: start?.id, name, kind, bankName, iban, cardLast4, currency, openingBalanceCents: openingCents ?? Number.NaN }),
        [start?.id, name, kind, bankName, iban, cardLast4, currency, openingCents]
    );
    const issue = (path: string) => (parsed.success ? null : parsed.error.issues.find((one) => one.path[0] === path) ? t(`accounts.invalid.${path as "iban"}`) : null);
    const unchanged = start !== null && parsed.success && name.trim() === start.name && kind === start.kind && bankName.trim() === start.bankName && parsed.data.iban === start.iban && cardLast4 === start.cardLast4 && currency === start.currency && openingCents === start.openingBalanceCents;
    return (
        <FormDialog
            title={start ? t("accounts.edit") : t("accounts.new")}
            ready={parsed.success && !unchanged}
            onClose={props.onClose}
            submit={async () => {
                if (!parsed.success) return;
                await unwrap(() => saveAccountAction(parsed.data), t("errors.saveFailed"));
                props.onSaved();
            }}
        >
            <Field label={t("accounts.name")} required>
                <Input value={name} onChange={(event) => setName(event.target.value)} maxLength={120} autoFocus />
            </Field>
            <Field label={t("accounts.kindLabel")}>
                <Select value={kind} onValueChange={setKind} options={ACCOUNT_KINDS.map((value) => ({ value, label: t(`accounts.kind.${value}`) }))} />
            </Field>
            <Field label={t("accounts.bank")}>
                <Input value={bankName} onChange={(event) => setBankName(event.target.value)} maxLength={80} />
            </Field>
            {kind === "card" ? (
                <Field label={t("accounts.cardLast4")} error={cardLast4 ? issue("cardLast4") : null}>
                    <Input value={cardLast4} onChange={(event) => setCardLast4(event.target.value.replace(/\D/g, "").slice(0, 4))} inputMode="numeric" />
                </Field>
            ) : (
                <Field label={t("accounts.iban")} error={iban ? issue("iban") : null}>
                    <Input value={iban} onChange={(event) => setIban(event.target.value)} maxLength={42} autoCapitalize="characters" />
                </Field>
            )}
            <div className="grid grid-cols-2 gap-3">
                <Field label={t("accounts.currency")}>
                    <Select value={currency} onValueChange={setCurrency} options={CURRENCIES.map((code) => ({ value: code, label: code }))} />
                </Field>
                <Field label={t("accounts.opening")} error={openingCents === null ? t("errors.amount") : null}>
                    <Input value={opening} onChange={(event) => setOpening(event.target.value)} inputMode="decimal" placeholder={props.preview(0, currency)} />
                </Field>
            </div>
        </FormDialog>
    );
}
