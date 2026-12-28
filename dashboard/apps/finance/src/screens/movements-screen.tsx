"use client";

/**
 * Movements: searched and filtered on the server, newest first, a page at a
 * time. A new movement opens in a dialog (also from `?new=1`, the launcher's
 * "New movement"), and a movement's concept opens it for editing. Several can
 * be selected and filed under one category at once. Removing or filing shows
 * at once and is put back if the server refuses. Export writes what the
 * filters keep as a CSV.
 */

import { parseCents } from "../model/money";
import { MovementRow } from "./movement-row";
import { ImportDialog } from "./import-dialog";
import { hostUi } from "@polaris/app-host/client";
import { useRouter, useSearchParams } from "next/navigation";
import { unwrap, useFinanceRead, useFinanceT } from "./i18n";
import { setFlagAction } from "../actions/payments";
import { ArrowLeftRight, Download, Flag, Plus, ScanLine } from "lucide-react";
import { DOCUMENT_ACCEPT, readDocumentFile } from "./document-files";
import type { FinanceDocument } from "../model/documents";
import { MovementExtraDialog, MovementMenu, type MovementExtra } from "./movement-extras";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Field, FormDialog, ReadFailed, RowsSkeleton } from "./parts";
import { MOVEMENT_TYPES, PAYMENT_METHODS, movementInput } from "../model/schemas";
import type { AccountView, CategoryView, MovementPage, MovementView } from "../model/views";
import { Button, Checkbox, EmptyState, Input, Select, Textarea, useToast } from "@polaris/ui";
import {
    categorizeManyAction,
    exportMovementsAction,
    listAccountsAction,
    listCategoriesAction,
    listMovementsAction,
    removeMovementAction,
    saveMovementAction,
    unpairTransferAction
} from "../actions/books";

const ALL = "all";
const NONE = "none";

export function MovementsScreen({ manager }: { manager: boolean }) {
    const t = useFinanceT();
    const toast = useToast();
    const router = useRouter();
    const [confirm, confirmNode] = hostUi.confirmDialog.useConfirm();
    const [leaving, setLeaving] = useState<string | null>(null);
    const params = useSearchParams();
    // A search result opens the list already searched for it (`?q=`).
    const [search, setSearch] = useState(() => params.get("q")?.trim().slice(0, 120) ?? "");
    const [typed, setTyped] = useState(() => params.get("q")?.slice(0, 120) ?? "");
    const [flagged, setFlagged] = useState(false);
    const [extra, setExtra] = useState<MovementExtra | null>(null);
    const [accountId, setAccountId] = useState(ALL);
    const [type, setType] = useState(ALL);
    const [more, setMore] = useState<MovementView[]>([]);
    const [next, setNext] = useState<MovementPage["next"]>(null);
    const [loadingMore, setLoadingMore] = useState(false);
    const [importing, setImporting] = useState(false);
    const [exporting, setExporting] = useState(false);
    const [editing, setEditing] = useState<MovementView | null>(null);
    const [scanned, setScanned] = useState<FinanceDocument | null>(null);
    const [scanning, setScanning] = useState(false);
    const [chooseReceipt, receiptPicker] = hostUi.filePicker.useChooseFiles();
    const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
    const [bulkCategory, setBulkCategory] = useState("");
    const creating = manager && params.get("new") === "1";

    useEffect(() => {
        const timer = setTimeout(() => setSearch(typed.trim()), 250);
        return () => clearTimeout(timer);
    }, [typed]);

    const filters = useMemo(() => ({ search, accountId: accountId === ALL ? null : accountId, type: type === ALL ? null : type, flagged }), [search, accountId, type, flagged]);
    const read = useCallback(async () => (await unwrap(() => listMovementsAction(filters), t("errors.readFailed"))).page, [filters, t]);
    const page = useFinanceRead<MovementPage>(`movements:${JSON.stringify(filters)}`, read);
    const readAccounts = useCallback(async () => (await unwrap(() => listAccountsAction(), t("errors.readFailed"))).accounts, [t]);
    const accounts = useFinanceRead<AccountView[]>("accounts", readAccounts);
    const readCategories = useCallback(async () => (await unwrap(() => listCategoriesAction(), t("errors.readFailed"))).categories, [t]);
    const categories = useFinanceRead<CategoryView[]>("categories", readCategories);

    useEffect(() => {
        setMore([]);
        setNext(page.data?.next ?? null);
    }, [page.data]);
    useEffect(() => setSelected(new Set()), [filters]);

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

    /** Changes the shown rows at once and hands back how to put them back. */
    const patchRows = (change: (row: MovementView) => MovementView | null) => {
        const before = { data: page.data, more };
        const apply = (list: readonly MovementView[]) => list.map(change).filter((row): row is MovementView => row !== null);
        if (page.data) page.replace({ ...page.data, rows: apply(page.data.rows) });
        setMore((rest) => apply(rest));
        return () => {
            if (before.data) page.replace(before.data);
            setMore(before.more);
        };
    };

    const remove = async (movement: MovementView) => {
        await confirm({ title: t("movements.removeTitle"), description: movement.concept, confirmLabel: t("actions.remove"), danger: true, run: () => removeNow(movement) });
    };

    // Money: the line stays, dimmed, until the server has dropped it.
    const removeNow = async (movement: MovementView) => {
        setLeaving(movement.id);
        try {
            await unwrap(() => removeMovementAction({ id: movement.id }), t("errors.saveFailed"));
            patchRows((row) => (row.id === movement.id ? null : row));
        } catch (caught) {
            toast.show({ title: t("errors.saveFailed"), body: (caught as Error).message });
        } finally {
            setLeaving(null);
        }
    };

    const unflag = async (movement: MovementView) => {
        const undo = patchRows((row) => (row.id === movement.id ? { ...row, flagged: false, flagNote: "" } : row));
        try {
            await unwrap(() => setFlagAction({ id: movement.id, flagged: false }), t("errors.saveFailed"));
        } catch (caught) {
            undo();
            toast.show({ title: t("errors.saveFailed"), body: (caught as Error).message });
        }
    };

    const unpair = async (movement: MovementView) => {
        const ok = await confirm({ title: t("transfers.unpairTitle"), description: t("transfers.unpairBody"), confirmLabel: t("transfers.unpair") });
        if (!ok || !movement.transferGroup) return;
        const group = movement.transferGroup;
        const undo = patchRows((row) => (row.transferGroup === group ? { ...row, transferGroup: null } : row));
        try {
            await unwrap(() => unpairTransferAction({ movementId: movement.id }), t("errors.saveFailed"));
            page.refresh();
        } catch (caught) {
            undo();
            toast.show({ title: t("errors.saveFailed"), body: (caught as Error).message });
        }
    };

    const fileSelected = async () => {
        const ids = [...selected];
        const categoryId = bulkCategory === NONE ? null : bulkCategory;
        const category = categories.data?.find((one) => one.id === categoryId);
        const undo = patchRows((row) => (selected.has(row.id) ? { ...row, categoryId, categoryName: category?.name ?? "", categorySource: "manual" } : row));
        setSelected(new Set());
        setBulkCategory("");
        try {
            const { updated } = await unwrap(() => categorizeManyAction({ ids, categoryId }), t("errors.saveFailed"));
            toast.show({ title: t("movements.categorized", { count: updated }) });
        } catch (caught) {
            undo();
            setSelected(new Set(ids));
            toast.show({ title: t("errors.saveFailed"), body: (caught as Error).message });
        }
    };

    const exportCsv = async () => {
        if (exporting) return;
        setExporting(true);
        try {
            const answer = await unwrap(() => exportMovementsAction(filters), t("errors.readFailed"));
            const url = URL.createObjectURL(new Blob([answer.csv], { type: "text/csv;charset=utf-8" }));
            const link = document.createElement("a");
            link.href = url;
            link.download = `${t("export.fileName")}-${new Date().toISOString().slice(0, 10)}.csv`;
            link.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
            toast.show({ title: t("export.done", { count: answer.rows }), body: answer.truncated ? t("export.truncated", { count: answer.rows }) : undefined });
        } catch (caught) {
            toast.show({ title: t("errors.readFailed"), body: (caught as Error).message });
        } finally {
            setExporting(false);
        }
    };

    /** A receipt read into a new expense the person checks before saving; nothing is kept from the picture. */
    const scanReceipt = async () => {
        if (scanning) return;
        const [file] = await chooseReceipt({ accept: DOCUMENT_ACCEPT, title: t("documents.scan") });
        if (!file) return;
        setScanning(true);
        try {
            const read = await readDocumentFile(file, { tooLarge: t("invoices.file.tooLarge"), failed: t("documents.failure.providerError") });
            setScanned(read);
            if (read.toConfirm.length || !read.confident) toast.show({ title: t("documents.check") });
        } catch (caught) {
            toast.show({ title: t("documents.unread"), body: (caught as Error).message });
        } finally {
            setScanning(false);
        }
    };

    const closeNew = () => {
        const left = new URLSearchParams(params.toString());
        left.delete("new");
        router.replace(left.size ? `/finance/transactions?${left}` : "/finance/transactions");
    };

    const toggle = (id: string) =>
        setSelected((before) => {
            const after = new Set(before);
            if (after.has(id)) after.delete(id);
            else after.add(id);
            return after;
        });
    const allShown = rows.length > 0 && rows.every((row) => selected.has(row.id));

    const accountOptions = [{ value: ALL, label: t("movements.allAccounts") }, ...(accounts.data ?? []).map((account) => ({ value: account.id, label: account.name }))];
    const categoryOptions = [{ value: NONE, label: t("movements.uncategorized") }, ...(categories.data ?? []).map((one) => ({ value: one.id, label: one.name }))];

    return (
        <section className="flex flex-col gap-3">
            {confirmNode}
            <div className="flex min-w-0 flex-wrap items-center gap-2">
                <Input className="min-w-0 flex-1 sm:max-w-xs" value={typed} onChange={(event) => setTyped(event.target.value)} placeholder={t("movements.search")} aria-label={t("movements.search")} />
                <Select className="w-44" value={accountId} onValueChange={setAccountId} options={accountOptions} aria-label={t("movements.account")} />
                <Select className="w-36" value={type} onValueChange={setType} options={[{ value: ALL, label: t("movements.allTypes") }, ...MOVEMENT_TYPES.map((value) => ({ value, label: t(`movements.type.${value}`) }))]} aria-label={t("movements.typeLabel")} />
                <Button variant={flagged ? "primary" : "outline"} aria-pressed={flagged} onClick={() => setFlagged(!flagged)}>
                    <Flag className="size-4 shrink-0" aria-hidden />
                    {t("flag.filter")}
                </Button>
                <div className="ms-auto flex flex-wrap gap-2">
                    <Button variant="outline" onClick={() => void exportCsv()} aria-disabled={exporting || rows.length === 0}>
                        <Download className="size-4 shrink-0" aria-hidden />
                        {t("export.open")}
                    </Button>
                    {manager ? (
                        <>
                            <Button variant="outline" onClick={() => setImporting(true)} disabled={!accounts.data?.length}>
                                {t("import.open")}
                            </Button>
                            <Button variant="outline" onClick={() => void scanReceipt()} aria-disabled={scanning}>
                                <ScanLine className="size-4 shrink-0" aria-hidden />
                                {scanning ? t("documents.reading") : t("documents.scan")}
                            </Button>
                            <Button onClick={() => router.replace("/finance/transactions?new=1")}>
                                <Plus className="size-4 shrink-0" aria-hidden />
                                {t("movements.new")}
                            </Button>
                        </>
                    ) : null}
                </div>
            </div>
            {manager && selected.size > 0 ? (
                <div className="flex min-w-0 flex-wrap items-center gap-2 rounded-lg border bg-muted/40 px-3 py-2 text-sm">
                    <span className="font-medium">{t("movements.selected", { count: selected.size })}</span>
                    <Select className="w-48" value={bulkCategory} onValueChange={setBulkCategory} options={categoryOptions} placeholder={t("movements.setCategory")} aria-label={t("movements.setCategory")} />
                    <Button size="sm" onClick={() => void fileSelected()} disabled={!bulkCategory}>
                        {t("actions.save")}
                    </Button>
                    <Button size="sm" variant="ghost" className="ms-auto" onClick={() => setSelected(new Set())}>
                        {t("movements.clearSelection")}
                    </Button>
                </div>
            ) : null}
            {page.data === null ? (
                page.error ? <ReadFailed message={page.error} retry={page.refresh} /> : <RowsSkeleton />
            ) : rows.length === 0 ? (
                <EmptyState icon={<ArrowLeftRight className="size-6" />} title={search || filters.accountId || filters.type || flagged ? t("movements.noMatch") : t("movements.emptyTitle")} description={t("movements.emptyBody")} />
            ) : (
                <ul className="flex flex-col divide-y rounded-lg border">
                    {manager ? (
                        <li className="flex items-center gap-3 px-3 py-1.5 text-xs text-muted-foreground">
                            <Checkbox
                                checked={allShown}
                                indeterminate={!allShown && selected.size > 0}
                                onChange={() => setSelected(allShown ? new Set() : new Set(rows.map((row) => row.id)))}
                                aria-label={t("movements.selectAll")}
                            />
                            <span>{t("movements.selectAll")}</span>
                        </li>
                    ) : null}
                    {rows.map((movement) => (
                        <MovementRow
                            key={movement.id}
                            movement={movement}
                            leaving={leaving === movement.id}
                            onOpen={manager ? () => setEditing(movement) : undefined}
                            leading={manager ? <Checkbox checked={selected.has(movement.id)} onChange={() => toggle(movement.id)} aria-label={t("movements.select", { name: movement.concept })} /> : undefined}
                            actions={
                                manager ? (
                                    <MovementMenu
                                        movement={movement}
                                        onExtra={setExtra}
                                        onRemove={() => void remove(movement)}
                                        onUnflag={() => void unflag(movement)}
                                        onUnpair={() => void unpair(movement)}
                                    />
                                ) : undefined
                            }
                        />
                    ))}
                </ul>
            )}
            {next ? (
                <Button variant="outline" className="self-center" onClick={() => void loadMore()} aria-disabled={loadingMore}>
                    {t("movements.loadMore")}
                </Button>
            ) : null}
            {creating ? <MovementDialog accounts={accounts.data ?? []} categories={categories.data ?? []} onClose={closeNew} onSaved={() => page.refresh()} /> : null}
            {scanned ? <MovementDialog draft={scanned} accounts={accounts.data ?? []} categories={categories.data ?? []} onClose={() => setScanned(null)} onSaved={() => page.refresh()} /> : null}
            {receiptPicker}
            {editing ? (
                <MovementDialog
                    movement={editing}
                    accounts={accounts.data ?? []}
                    categories={categories.data ?? []}
                    onClose={() => setEditing(null)}
                    onSaved={(saved) => {
                        patchRows((row) => (row.id === saved.id ? saved : row));
                        page.refresh();
                    }}
                />
            ) : null}
            {extra ? (
                <MovementExtraDialog
                    extra={extra}
                    onClose={() => setExtra(null)}
                    onChanged={(patch) => {
                        if (patch) patchRows((row) => (row.id === extra.movement.id ? { ...row, ...patch } : row));
                        else page.refresh();
                    }}
                />
            ) : null}
            {importing && accounts.data ? <ImportDialog accounts={accounts.data} onClose={() => setImporting(false)} onDone={() => page.refresh()} /> : null}
        </section>
    );
}

function MovementDialog(props: { movement?: MovementView; draft?: FinanceDocument; accounts: readonly AccountView[]; categories: readonly CategoryView[]; onClose: () => void; onSaved: (movement: MovementView) => void }) {
    const t = useFinanceT();
    const start = props.movement;
    const read = props.draft;
    // A read receipt goes to an account in its own currency when there is one.
    const firstAccount = (read?.currency ? props.accounts.find((one) => one.currency === read.currency) : undefined) ?? props.accounts[0];
    const [accountId, setAccountId] = useState(start ? (start.accountId ?? "") : (firstAccount?.id ?? ""));
    const [type, setType] = useState<string>(start?.type ?? "expense");
    const [amount, setAmount] = useState(start ? (start.amountCents / 100).toFixed(2) : read?.totalCents ? (read.totalCents / 100).toFixed(2) : "");
    const [date, setDate] = useState(() => start?.date ?? read?.date ?? new Date().toISOString().slice(0, 10));
    const [concept, setConcept] = useState(start?.concept ?? read?.supplierName ?? "");
    const [notes, setNotes] = useState(start?.notes ?? (read?.number ? read.number : ""));
    const [method, setMethod] = useState<string>(start?.method ?? "");
    const [categoryId, setCategoryId] = useState(start?.categoryId ?? "");
    const account = props.accounts.find((one) => one.id === accountId);
    const amountCents = parseCents(amount);
    const parsed = movementInput.safeParse({
        id: start?.id,
        accountId: accountId || null,
        costCenterId: start?.costCenterId ?? null,
        type,
        amountCents: amountCents === null ? Number.NaN : Math.abs(amountCents),
        currency: account?.currency ?? start?.currency ?? "EUR",
        date,
        concept,
        notes,
        method,
        categoryId: categoryId || null,
        contactId: start?.contactId ?? null
    });
    const unchanged =
        start !== undefined &&
        parsed.success &&
        parsed.data.accountId === start.accountId &&
        parsed.data.type === start.type &&
        parsed.data.amountCents === start.amountCents &&
        parsed.data.date === start.date &&
        parsed.data.concept === start.concept &&
        parsed.data.notes === start.notes &&
        parsed.data.method === start.method &&
        parsed.data.categoryId === start.categoryId;
    return (
        <FormDialog
            title={start ? t("movements.edit") : t("movements.new")}
            ready={parsed.success && !unchanged}
            onClose={props.onClose}
            submit={async () => {
                if (!parsed.success) return;
                const { movement } = await unwrap(() => saveMovementAction(parsed.data), t("errors.saveFailed"));
                props.onSaved(movement);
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
                <Select value={categoryId} onValueChange={setCategoryId} options={[{ value: "", label: t("movements.uncategorized") }, ...props.categories.map((one) => ({ value: one.id, label: one.name }))]} />
            </Field>
            <Field label={t("movements.notes")}>
                <Textarea value={notes} onChange={(event) => setNotes(event.target.value)} maxLength={2000} rows={3} />
            </Field>
        </FormDialog>
    );
}
