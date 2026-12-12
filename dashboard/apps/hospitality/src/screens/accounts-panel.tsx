"use client";

/**
 * Customer tabs on the till: every open account with what it owes, a new
 * one, an edit, and paying one off in cash or by card. The pay dialog picks
 * an account from the same list to charge a check to.
 */

import { randomUuid } from "@polaris/core/random-uuid";
import { TOUCH } from "./touch";
import { ListSkeleton } from "./skeleton-shapes";
import { useHospitalityFormat } from "./format";
import { unwrap, useHospitalityT } from "./i18n";
import { parsePrice } from "../model/catalog-csv";
import { offersBizum } from "../model/till-schemas";
import type { AccountView } from "../lib/accounts";
import { useHospitalityLive } from "./live-client";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Banknote, CreditCard, Pencil, Plus, Search, Smartphone } from "lucide-react";
import { readAccountsAction, saveAccountAction, settleAccountAction } from "../actions/till";
import {
    Button,
    Dialog,
    DialogContent,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Input,
    useToast
} from "@polaris/ui";

/** A venue's open accounts, reloaded when the till changes anywhere. */
export function useAccounts(venueId: string) {
    const t = useHospitalityT();
    const [accounts, setAccounts] = useState<AccountView[] | null>(null);
    const [failed, setFailed] = useState<string | null>(null);
    const load = useCallback(() => {
        unwrap(() => readAccountsAction({ venueId }), t("errors.loadFailed"))
            .then((answer) => {
                setAccounts(answer.accounts);
                setFailed(null);
            })
            .catch((caught: Error) => setFailed(caught.message));
    }, [venueId, t]);
    useEffect(load, [load]);
    useHospitalityLive(venueId, load);
    return { accounts, failed, load };
}

/** Matches by name or phone, ignoring case and accents. */
function matches(account: AccountView, query: string): boolean {
    const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
    const q = fold(query.trim());
    return (
        q === "" ||
        fold(account.name).includes(q) ||
        account.phone.replace(/\s/g, "").includes(q.replace(/\s/g, ""))
    );
}

/** The account list with a search box; `action` draws what each row offers. */
function AccountList(props: {
    accounts: AccountView[] | null;
    failed: string | null;
    onRetry: () => void;
    money: (c: number) => string;
    action: (a: AccountView) => ReactNode;
}) {
    const t = useHospitalityT();
    const [query, setQuery] = useState("");
    const shown = useMemo(
        () => (props.accounts ?? []).filter((a) => matches(a, query)),
        [props.accounts, query]
    );
    if (props.failed && !props.accounts) {
        return (
            <div className="flex items-center gap-2 text-sm">
                <span className="min-w-0 flex-1">{props.failed}</span>
                <Button variant="outline" onClick={props.onRetry}>
                    {t("actions.retry")}
                </Button>
            </div>
        );
    }
    if (!props.accounts) return <ListSkeleton count={2} framed />;
    return (
        <div className="flex min-w-0 flex-col gap-2">
            {props.accounts.length > 5 ? (
                <div className="relative">
                    <Search
                        className="absolute start-2.5 top-1/2 size-4 shrink-0 -translate-y-1/2 text-muted-foreground"
                        aria-hidden
                    />
                    <Input
                        className="ps-8"
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        placeholder={t("accounts.search")}
                        aria-label={t("accounts.search")}
                    />
                </div>
            ) : null}
            {props.accounts.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("accounts.empty")}</p>
            ) : null}
            {props.accounts.length > 0 && shown.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("accounts.noMatch")}</p>
            ) : null}
            {shown.map((a) => (
                <div key={a.id} className="flex min-w-0 items-center gap-2">
                    <span className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate font-medium" title={a.name}>
                            {a.name}
                        </span>
                        {a.phone || a.limit > 0 ? (
                            <span className="truncate text-xs text-muted-foreground">
                                {[
                                    a.phone,
                                    a.limit > 0
                                        ? t("accounts.limitOf", { amount: props.money(a.limit) })
                                        : ""
                                ]
                                    .filter(Boolean)
                                    .join(" - ")}
                            </span>
                        ) : null}
                    </span>
                    <span className="shrink-0 font-semibold tabular-nums">
                        {props.money(a.owed)}
                    </span>
                    {props.action(a)}
                </div>
            ))}
        </div>
    );
}

/** The till's tabs panel: open, edit and pay off accounts. */
export function AccountsPanel(props: {
    venueId: string;
    money: (c: number) => string;
    currency: string;
    country: string;
}) {
    const t = useHospitalityT();
    const { accounts, failed, load } = useAccounts(props.venueId);
    const [editing, setEditing] = useState<AccountView | "new" | null>(null);
    const [settling, setSettling] = useState<AccountView | null>(null);
    return (
        <div className="flex min-w-0 flex-col gap-3 rounded-lg border border-border bg-background p-4">
            <div className="flex min-w-0 items-center gap-2">
                <h3 className="min-w-0 flex-1 truncate text-base font-semibold">
                    {t("accounts.title")}
                </h3>
                <Button className={TOUCH} variant="outline" onClick={() => setEditing("new")}>
                    <Plus aria-hidden /> {t("accounts.new")}
                </Button>
            </div>
            <AccountList
                accounts={accounts}
                failed={failed}
                onRetry={load}
                money={props.money}
                action={(a) => (
                    <>
                        <Button
                            className={TOUCH}
                            size="icon"
                            variant="ghost"
                            aria-label={t("accounts.edit", { name: a.name })}
                            onClick={() => setEditing(a)}
                        >
                            <Pencil aria-hidden />
                        </Button>
                        <Button
                            className={TOUCH}
                            variant="outline"
                            disabled={a.owed <= 0}
                            onClick={() => setSettling(a)}
                        >
                            <Banknote aria-hidden /> {t("accounts.settle")}
                        </Button>
                    </>
                )}
            />
            {editing ? (
                <AccountDialog
                    venueId={props.venueId}
                    account={editing === "new" ? null : editing}
                    money={props.money}
                    onClose={() => setEditing(null)}
                    onSaved={load}
                />
            ) : null}
            {settling ? (
                <SettleDialog
                    account={settling}
                    money={props.money}
                    bizum={offersBizum(props.country)}
                    onClose={() => setSettling(null)}
                    onSaved={load}
                />
            ) : null}
        </div>
    );
}

function AccountDialog(props: {
    venueId: string;
    account: AccountView | null;
    money: (c: number) => string;
    onClose: () => void;
    onSaved: () => void;
}) {
    const t = useHospitalityT();
    const toast = useToast();
    const format = useHospitalityFormat();
    const a = props.account;
    const id = useRef(a?.id ?? randomUuid());
    const [name, setName] = useState(a?.name ?? "");
    const [phone, setPhone] = useState(a?.phone ?? "");
    const [note, setNote] = useState(a?.note ?? "");
    const [limit, setLimit] = useState(a && a.limit > 0 ? format.typed(a.limit) : "");
    const [pending, setPending] = useState(false);
    const limitCents = limit.trim() === "" ? 0 : parsePrice(limit);
    const ready = name.trim() !== "" && limitCents !== null;
    const unchanged =
        a !== null &&
        name.trim() === a.name &&
        phone.trim() === a.phone &&
        note.trim() === a.note &&
        limitCents === a.limit;
    const save = (closed: boolean) => {
        if (!ready || pending) return;
        setPending(true);
        unwrap(
            () =>
                saveAccountAction({
                    id: id.current,
                    venueId: props.venueId,
                    name,
                    phone,
                    note,
                    limit: limitCents ?? 0,
                    closed
                }),
            t("errors.saveFailed")
        )
            .then(() => {
                props.onSaved();
                props.onClose();
            })
            .catch((caught: Error) =>
                toast.show({ title: t("errors.saveFailed"), body: caught.message })
            )
            .finally(() => setPending(false));
    };
    return (
        <Dialog open onOpenChange={(open) => !open && props.onClose()}>
            <DialogContent className="sm:max-w-md">
                <DialogHeader>
                    <DialogTitle>{a ? a.name : t("accounts.new")}</DialogTitle>
                </DialogHeader>
                <form
                    className="flex flex-col gap-3"
                    onSubmit={(e) => {
                        e.preventDefault();
                        if (!unchanged) save(false);
                    }}
                >
                    <label className="flex flex-col gap-1 text-sm">
                        <span className="font-medium">{`${t("accounts.name")} *`}</span>
                        <Input
                            value={name}
                            onChange={(e) => setName(e.target.value)}
                            maxLength={120}
                            autoFocus
                        />
                    </label>
                    <label className="flex flex-col gap-1 text-sm">
                        <span className="font-medium">{t("accounts.phone")}</span>
                        <Input
                            value={phone}
                            onChange={(e) => setPhone(e.target.value)}
                            maxLength={40}
                            inputMode="tel"
                        />
                    </label>
                    <label className="flex flex-col gap-1 text-sm">
                        <span className="font-medium">{t("accounts.limit")}</span>
                        <Input
                            value={limit}
                            onChange={(e) => setLimit(e.target.value)}
                            inputMode="decimal"
                            placeholder={t("accounts.noLimit")}
                            aria-invalid={limitCents === null}
                        />
                        {limitCents === null ? (
                            <span className="text-xs text-danger">{t("errors.checkInput")}</span>
                        ) : null}
                    </label>
                    <label className="flex flex-col gap-1 text-sm">
                        <span className="font-medium">{t("accounts.note")}</span>
                        <Input
                            value={note}
                            onChange={(e) => setNote(e.target.value)}
                            maxLength={500}
                        />
                    </label>
                    {a && a.owed !== 0 ? (
                        <p className="text-sm text-muted-foreground">
                            {t("accounts.owesNow", { amount: props.money(a.owed) })}
                        </p>
                    ) : null}
                    <DialogFooter>
                        {a ? (
                            <Button
                                type="button"
                                variant="ghost"
                                disabled={pending || a.owed !== 0}
                                title={a.owed !== 0 ? t("accounts.stillOwesHint") : undefined}
                                onClick={() => save(true)}
                            >
                                {t("accounts.close")}
                            </Button>
                        ) : null}
                        <Button type="button" variant="ghost" onClick={props.onClose}>
                            {t("actions.cancel")}
                        </Button>
                        <Button
                            type="submit"
                            aria-disabled={!ready || pending || unchanged}
                            className={ready && !unchanged ? undefined : "opacity-60"}
                        >
                            {t("actions.save")}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}

function SettleDialog(props: {
    account: AccountView;
    money: (c: number) => string;
    bizum: boolean;
    onClose: () => void;
    onSaved: () => void;
}) {
    const t = useHospitalityT();
    const toast = useToast();
    const format = useHospitalityFormat();
    const [amount, setAmount] = useState(format.typed(props.account.owed));
    const [pending, setPending] = useState(false);
    // One id per amount and method while open: a retry after a lost answer is the same settlement.
    const ids = useRef(new Map<string, string>());
    const cents = parsePrice(amount);
    const ok = cents !== null && cents > 0 && cents <= props.account.owed;
    const settle = (method: "cash" | "card" | "bizum") => {
        if (!ok || pending || cents === null) return;
        const key = `${method}:${cents}`;
        const id = ids.current.get(key) ?? randomUuid();
        ids.current.set(key, id);
        setPending(true);
        unwrap(
            () => settleAccountAction({ id, accountId: props.account.id, method, amount: cents }),
            t("errors.saveFailed")
        )
            .then((answer) => {
                toast.show({
                    title:
                        answer.owed > 0
                            ? t("accounts.settledPart", { amount: props.money(answer.owed) })
                            : t("accounts.settledAll")
                });
                props.onSaved();
                props.onClose();
            })
            .catch((caught: Error) =>
                toast.show({ title: t("errors.saveFailed"), body: caught.message })
            )
            .finally(() => setPending(false));
    };
    return (
        <Dialog open onOpenChange={(open) => !open && props.onClose()}>
            <DialogContent className="sm:max-w-sm">
                <DialogHeader>
                    <DialogTitle className="truncate">
                        {t("accounts.settleTitle", { name: props.account.name })}
                    </DialogTitle>
                </DialogHeader>
                <div className="flex flex-col gap-3">
                    <p className="text-sm text-muted-foreground">
                        {t("accounts.owesNow", { amount: props.money(props.account.owed) })}
                    </p>
                    <Input
                        value={amount}
                        onChange={(e) => setAmount(e.target.value)}
                        inputMode="decimal"
                        aria-label={t("till.amount")}
                        aria-invalid={amount.trim() !== "" && !ok}
                    />
                    {amount.trim() !== "" && !ok ? (
                        <p className="text-xs text-danger">{t("accounts.overpaid")}</p>
                    ) : null}
                    <div className="grid grid-cols-2 gap-2">
                        <Button
                            className={TOUCH}
                            disabled={!ok || pending}
                            onClick={() => settle("cash")}
                        >
                            <Banknote aria-hidden /> {t("pay.methods.cash")}
                        </Button>
                        <Button
                            className={TOUCH}
                            variant="outline"
                            disabled={!ok || pending}
                            onClick={() => settle("card")}
                        >
                            <CreditCard aria-hidden /> {t("pay.methods.card")}
                        </Button>
                        {props.bizum ? (
                            <Button
                                className={`${TOUCH} col-span-2`}
                                variant="outline"
                                disabled={!ok || pending}
                                onClick={() => settle("bizum")}
                            >
                                <Smartphone aria-hidden /> {t("pay.methods.bizum")}
                            </Button>
                        ) : null}
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
}

/** In the pay dialog: pick the tab to charge `amount` to. Over its limit is shown and refused. */
export function AccountPicker(props: {
    venueId: string;
    amount: number;
    money: (c: number) => string;
    disabled: boolean;
    onPick: (account: AccountView) => void;
    onBack: () => void;
}) {
    const t = useHospitalityT();
    const { accounts, failed, load } = useAccounts(props.venueId);
    return (
        <div className="flex min-w-0 flex-col gap-3">
            <p className="text-sm text-muted-foreground">
                {t("accounts.pickHint", { amount: props.money(props.amount) })}
            </p>
            <AccountList
                accounts={accounts}
                failed={failed}
                onRetry={load}
                money={props.money}
                action={(a) => {
                    const over = a.limit > 0 && a.owed + props.amount > a.limit;
                    return (
                        <Button
                            className={TOUCH}
                            variant="outline"
                            disabled={props.disabled || over}
                            title={over ? t("accounts.overLimit") : undefined}
                            onClick={() => props.onPick(a)}
                        >
                            {over ? t("accounts.full") : t("accounts.charge")}
                        </Button>
                    );
                }}
            />
            <DialogFooter>
                <Button type="button" variant="ghost" onClick={props.onBack}>
                    {t("accounts.back")}
                </Button>
            </DialogFooter>
        </div>
    );
}
