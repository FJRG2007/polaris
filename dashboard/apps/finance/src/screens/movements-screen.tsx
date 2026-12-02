"use client";

/**
 * Movements: searched and filtered on the server, newest first, a page at a
 * time. A new movement opens in a dialog (also from `?new=1`, the launcher's
 * "New movement"); removing one takes it off the list at once and puts it back
 * if the server refuses.
 */

import { parseCents } from "../model/money";
import { MovementRow } from "./movement-row";
import { ImportDialog } from "./import-dialog";
import { hostUi } from "@polaris/app-host/client";
import { ArrowLeftRight, Plus } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { unwrap, useFinanceRead, useFinanceT } from "./i18n";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Field, FormDialog, ReadFailed, RowsSkeleton } from "./parts";
import { Button, EmptyState, Input, Select, useToast } from "@polaris/ui";
import { MOVEMENT_TYPES, PAYMENT_METHODS, movementInput } from "../model/schemas";
import type { AccountView, CategoryView, MovementPage, MovementView } from "../model/views";
import { listAccountsAction, listCategoriesAction, listMovementsAction, removeMovementAction, saveMovementAction } from "../actions/books";

const ALL = "all";

export function MovementsScreen({ manager }: { manager: boolean }) {
    const t = useFinanceT();
    const toast = useToast();
    const router = useRouter();
    const params = useSearchParams();
    const [confirm, confirmNode] = hostUi.confirmDialog.useConfirm();
    const [search, setSearch] = useState("");
    const [typed, setTyped] = useState("");
    const [accountId, setAccountId] = useState(ALL);
    const [type, setType] = useState(ALL);
    const [more, setMore] = useState<MovementView[]>([]);
    const [next, setNext] = useState<MovementPage["next"]>(null);
    const [loadingMore, setLoadingMore] = useState(false);
    const [importing, setImporting] = useState(false);
    const creating = manager && params.get("new") === "1";

    useEffect(() => {
        const timer = setTimeout(() => setSearch(typed.trim()), 250);
        return () => clearTimeout(timer);
    }, [typed]);

    const filters = useMemo(() => ({ search, accountId: accountId === ALL ? null : accountId, type: type === ALL ? null : type }), [search, accountId, type]);
    const read = useCallback(async () => (await unwrap(() => listMovementsAction(filters), t("errors.readFailed"))).page, [filters, t]);
    const page = useFinanceRead<MovementPage>(`movements:${JSON.stringify(filters)}`, read);
    const readAccounts = useCallback(async () => (await unwrap(() => listAccountsAction(), t("errors.readFailed"))).accounts, [t]);
    const accounts = useFinanceRead<AccountView[]>("accounts", readAccounts);

    useEffect(() => {
        setMore([]);
        setNext(page.data?.next ?? null);
    }, [page.data]);

    const rows = [...(page.data?.rows ?? []), ...more];

    const loadMore = async () => {
        if (!next || loadingMore) return;
        setLoadingMore(true);
        try {
            const answer = await unwrap(() => listMovementsAction({ ...filters, cursor: next }), t("errors.readFailed"));
            setMore((before) => [...before, ...answer.page.rows]);
            setNext(answer.page.next);
        } catch (caught) {
            toast.show({ title: t("errors.readFailed"), body: (caught as Error).message });
        } finally {
            setLoadingMore(false);
        }
    };

    const remove = async (movement: MovementView) => {
        const ok = await confirm({ title: t("movements.removeTitle"), description: movement.concept, confirmLabel: t("actions.remove"), danger: true });
        if (!ok || !page.data) return;
        const before = page.data;
        page.replace({ ...before, rows: before.rows.filter((row) => row.id !== movement.id) });
        setMore((rest) => rest.filter((row) => row.id !== movement.id));
        try {
            await unwrap(() => removeMovementAction({ id: movement.id }), t("errors.saveFailed"));
        } catch (caught) {
            page.replace(before);
            toast.show({ title: t("errors.saveFailed"), body: (caught as Error).message });
        }
    };

    const closeNew = () => {
        const left = new URLSearchParams(params.toString());
        left.delete("new");
        router.replace(left.size ? `/finance/transactions?${left}` : "/finance/transactions");
    };

    const accountOptions = [{ value: ALL, label: t("movements.allAccounts") }, ...(accounts.data ?? []).map((account) => ({ value: account.id, label: account.name }))];

    return (
        <section className="flex flex-col gap-3">
            {confirmNode}
            <div className="flex min-w-0 flex-wrap items-center gap-2">
                <Input className="min-w-0 flex-1 sm:max-w-xs" value={typed} onChange={(event) => setTyped(event.target.value)} placeholder={t("movements.search")} aria-label={t("movements.search")} />
                <Select className="w-44" value={accountId} onValueChange={setAccountId} options={accountOptions} aria-label={t("movements.account")} />
                <Select className="w-36" value={type} onValueChange={setType} options={[{ value: ALL, label: t("movements.allTypes") }, ...MOVEMENT_TYPES.map((value) => ({ value, label: t(`movements.type.${value}`) }))]} aria-label={t("movements.typeLabel")} />
                {manager ? (
                    <div className="ms-auto flex gap-2">
                        <Button variant="outline" onClick={() => setImporting(true)} disabled={!accounts.data?.length}>{t("import.open")}</Button>
                        <Button onClick={() => router.replace("/finance/transactions?new=1")}>
                            <Plus className="size-4 shrink-0" aria-hidden />
                            {t("movements.new")}
                        </Button>
                    </div>
                ) : null}
            </div>
            {page.data === null ? (
                page.error ? <ReadFailed message={page.error} retry={page.refresh} /> : <RowsSkeleton />
            ) : rows.length === 0 ? (
                <EmptyState icon={<ArrowLeftRight className="size-6" />} title={search || filters.accountId || filters.type ? t("movements.noMatch") : t("movements.emptyTitle")} description={t("movements.emptyBody")} />
            ) : (
                <ul className="flex flex-col divide-y rounded-lg border">
                    {rows.map((movement) => (
                        <MovementRow
                            key={movement.id}
                            movement={movement}
                            actions={manager ? <Button variant="ghost" size="sm" onClick={() => void remove(movement)} aria-label={t("movements.removeNamed", { name: movement.concept })}>{t("actions.remove")}</Button> : undefined}
                        />
                    ))}
                </ul>
            )}
            {next ? (
                <Button variant="outline" className="self-center" onClick={() => void loadMore()} aria-disabled={loadingMore}>
                    {t("movements.loadMore")}
                </Button>
            ) : null}
            {creating ? <MovementDialog accounts={accounts.data ?? []} onClose={closeNew} onSaved={() => page.refresh()} /> : null}
            {importing && accounts.data ? <ImportDialog accounts={accounts.data} onClose={() => setImporting(false)} onDone={() => page.refresh()} /> : null}
        </section>
    );
}

function MovementDialog(props: { accounts: readonly AccountView[]; onClose: () => void; onSaved: () => void }) {
    const t = useFinanceT();
    const readCategories = useCallback(async () => (await unwrap(() => listCategoriesAction(), t("errors.readFailed"))).categories, [t]);
    const categories = useFinanceRead<CategoryView[]>("categories", readCategories);
    const first = props.accounts[0];
    const [accountId, setAccountId] = useState(first?.id ?? "");
    const [type, setType] = useState<string>("expense");
    const [amount, setAmount] = useState("");
    const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
    const [concept, setConcept] = useState("");
    const [method, setMethod] = useState<string>("");
    const [categoryId, setCategoryId] = useState("");
    const account = props.accounts.find((one) => one.id === accountId);
    const amountCents = parseCents(amount);
    const parsed = movementInput.safeParse({
        accountId: accountId || null,
        type,
        amountCents: amountCents === null ? Number.NaN : Math.abs(amountCents),
        currency: account?.currency ?? "EUR",
        date,
        concept,
        method,
        categoryId: categoryId || null
    });
    return (
        <FormDialog
            title={t("movements.new")}
            ready={parsed.success}
            onClose={props.onClose}
            submit={async () => {
                if (!parsed.success) return;
                await unwrap(() => saveMovementAction(parsed.data), t("errors.saveFailed"));
                props.onSaved();
            }}
        >
            <Field label={t("movements.concept")} required>
                <Input value={concept} onChange={(event) => setConcept(event.target.value)} maxLength={300} autoFocus />
            </Field>
            <div className="grid grid-cols-2 gap-3">
                <Field label={t("movements.typeLabel")}>
                    <Select value={type} onValueChange={setType} options={MOVEMENT_TYPES.map((value) => ({ value, label: t(`movements.type.${value}`) }))} />
                </Field>
                <Field label={t("movements.amount")} required error={amount && amountCents === null ? t("errors.amount") : null}>
                    <Input value={amount} onChange={(event) => setAmount(event.target.value)} inputMode="decimal" />
                </Field>
            </div>
            <div className="grid grid-cols-2 gap-3">
                <Field label={t("movements.date")} required>
                    <Input type="date" value={date} onChange={(event) => setDate(event.target.value)} />
                </Field>
                <Field label={t("movements.method")}>
                    <Select value={method} onValueChange={setMethod} options={PAYMENT_METHODS.map((value) => ({ value, label: t(`movements.methods.${value || "none"}`) }))} />
                </Field>
            </div>
            <Field label={t("movements.account")}>
                <Select value={accountId} onValueChange={setAccountId} options={props.accounts.map((one) => ({ value: one.id, label: `${one.name} (${one.currency})` }))} placeholder={t("movements.noAccount")} />
            </Field>
            <Field label={t("movements.category")}>
                <Select value={categoryId} onValueChange={setCategoryId} options={[{ value: "", label: t("movements.uncategorized") }, ...(categories.data ?? []).map((one) => ({ value: one.id, label: one.name }))]} />
            </Field>
        </FormDialog>
    );
}
