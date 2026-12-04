"use client";

/**
 * Invoices: the ones issued here and the ones received, filed in folders,
 * with what is owed to the shelf and by it per currency. A payment that looks
 * like it settles an open invoice or batch is offered at the top (a matching
 * reference is applied on its own after an import); anything else is settled
 * from the row's menu by picking the movement, or marked paid by hand.
 * Several invoices owed by the same party can be paid together as a batch.
 */

import * as act from "../actions/invoices";
import { hostUi } from "@polaris/app-host/client";
import { ReadFailed, RowsSkeleton } from "./parts";
import { useCallback, useEffect, useState } from "react";
import { unwrap, useFinanceRead, useFinanceT, useMoney } from "./i18n";
import type { InvoiceBatchView, InvoicesView, InvoiceView } from "../model/invoices";
import { ChevronDown, FileText, FolderTree, Layers, Paperclip, Plus, Upload } from "lucide-react";
import { DOCUMENT_ACCEPT, invoiceFileHref, readDocumentFile, saveBase64 } from "./document-files";
import { BatchDialog, FoldersDialog, InvoiceDialog, MoveDialog, PaidDialog, SettleDialog, StepsDialog, type InvoiceDraft } from "./invoice-dialogs";
import { Badge, Button, Checkbox, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, EmptyState, Input, SegmentedControl, Select, useToast } from "@polaris/ui";

const { useChooseFiles } = hostUi.filePicker;

type View = "all" | "owed" | "paid" | "documents";
type Page = { invoices: InvoicesView; can: { manage: boolean; record: boolean } };
const ALL = "__all";

export type InvoiceDialogState =
    | { kind: "edit"; invoice: InvoiceView | null; draft: InvoiceDraft | null }
    | { kind: "settle"; target: { kind: "invoice" | "batch"; id: string; title: string; outstandingCents: number; currency: string } }
    | { kind: "paid"; invoice: InvoiceView }
    | { kind: "steps"; invoice: InvoiceView }
    | { kind: "folders" }
    | { kind: "move"; ids: string[] }
    | { kind: "batch"; ids: string[] };

export function invoiceTitle(invoice: Pick<InvoiceView, "alias" | "number" | "file" | "senderName" | "recipientName">): string {
    return invoice.alias || invoice.number || invoice.file?.name || [invoice.senderName, invoice.recipientName].filter(Boolean).join(" -> ");
}

export function InvoicesScreen(_props: { manager: boolean }) {
    const t = useFinanceT();
    const toast = useToast();
    const money = useMoney();
    const format = hostUi.displayFormat.useDisplayFormat();
    const [confirm, confirmNode] = hostUi.confirmDialog.useConfirm();
    const [choose, picker] = useChooseFiles();
    const [view, setView] = useState<View>("all");
    const [folderId, setFolderId] = useState(ALL);
    const [typed, setTyped] = useState("");
    const [search, setSearch] = useState("");
    const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
    const [dialog, setDialog] = useState<InvoiceDialogState | null>(null);
    const [reading, setReading] = useState(false);
    const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
    useEffect(() => {
        const timer = setTimeout(() => setSearch(typed.trim()), 250);
        return () => clearTimeout(timer);
    }, [typed]);
    const read = useCallback(async () => {
        const answer = await unwrap(() => act.readInvoicesAction({ view, search, folderId: folderId === ALL ? null : folderId }), t("errors.readFailed"));
        return { invoices: answer.invoices, can: answer.can };
    }, [view, search, folderId, t]);
    const page = useFinanceRead<Page>(`invoices:${view}:${folderId}:${search}`, read);
    const data = page.data;
    const date = (day: string) => format.date(`${day}T12:00:00Z`);
    const folderName = (id: string | null) => data?.invoices.folders.find((folder) => folder.id === id)?.name ?? "";

    const run = async (work: () => Promise<{ ok: boolean }>, done?: string) => {
        try {
            await unwrap(work as () => Promise<{ ok: true }>, t("errors.saveFailed"));
            if (done) toast.show({ title: done });
            page.refresh();
        } catch (caught) {
            toast.show({ title: t("errors.saveFailed"), body: (caught as Error).message });
        }
    };

    /** A received document: read it, then open the form with what was read, the file attached on save. */
    const addReceived = async () => {
        const [file] = await choose({ accept: DOCUMENT_ACCEPT, title: t("invoices.addReceived") });
        if (!file) return;
        setReading(true);
        try {
            const document = await readDocumentFile(file, { tooLarge: t("invoices.file.tooLarge"), failed: t("documents.failure.providerError") });
            setDialog({ kind: "edit", invoice: null, draft: { file, document } });
            if (document.toConfirm.length || !document.confident) toast.show({ title: t("documents.check") });
        } catch (caught) {
            // Unread is not lost: the form opens empty with the file still attached.
            setDialog({ kind: "edit", invoice: null, draft: { file, document: null } });
            toast.show({ title: t("documents.unread"), body: (caught as Error).message });
        } finally {
            setReading(false);
        }
    };

    const remove = async (invoice: InvoiceView) => {
        const ok = await confirm({ title: t("invoices.removeTitle", { name: invoiceTitle(invoice) }), description: t("invoices.removeBody"), confirmLabel: t("actions.remove"), danger: true });
        if (!ok || !data) return;
        const before = data;
        page.replace({ ...before, invoices: { ...before.invoices, invoices: before.invoices.invoices.filter((one) => one.id !== invoice.id) } });
        try {
            await unwrap(() => act.removeInvoiceAction({ id: invoice.id }), t("errors.saveFailed"));
            page.refresh();
        } catch (caught) {
            page.replace(before);
            toast.show({ title: t("errors.saveFailed"), body: (caught as Error).message });
        }
    };

    const pdf = async (invoice: InvoiceView) => {
        try {
            const made = await unwrap(() => act.invoicePdfAction({ id: invoice.id }), t("errors.readFailed"));
            saveBase64(made.base64, made.fileName, "application/pdf");
        } catch (caught) {
            toast.show({ title: t("errors.readFailed"), body: (caught as Error).message });
        }
    };

    const toggle = (id: string) =>
        setSelected((before) => {
            const after = new Set(before);
            if (after.has(id)) after.delete(id);
            else after.add(id);
            return after;
        });

    const canManage = data?.can.manage ?? false;
    const canRecord = data?.can.record ?? false;
    const suggestions = (data?.invoices.suggestions ?? []).filter((one) => !hidden.has(`${one.targetId}:${one.movementId}`));
    const batchOf = (id: string | null): InvoiceBatchView | undefined => (id ? data?.invoices.batches.find((batch) => batch.id === id) : undefined);

    return (
        <section className="flex flex-col gap-4">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
                <SegmentedControl
                    value={view}
                    onValueChange={(value: string) => setView(value as View)}
                    options={(["all", "owed", "paid", "documents"] as const).map((value) => ({ value, label: t(`invoices.view.${value}`) }))}
                />
                <div className="min-w-0 sm:w-48">
                    <Select
                        value={folderId}
                        onValueChange={setFolderId}
                        aria-label={t("invoices.folder")}
                        options={[{ value: ALL, label: t("invoices.allFolders") }, ...(data?.invoices.folders ?? []).map((folder) => ({ value: folder.id, label: t("invoices.folderCount", { name: folder.name, count: folder.count }) }))]}
                    />
                </div>
                <Input className="min-w-0 flex-1 sm:max-w-xs" value={typed} onChange={(event) => setTyped(event.target.value)} placeholder={t("invoices.search")} aria-label={t("invoices.search")} />
                <div className="ms-auto flex shrink-0 flex-wrap gap-2">
                    {canRecord ? (
                        <Button variant="outline" onClick={() => setDialog({ kind: "folders" })}>
                            <FolderTree className="size-4 shrink-0" aria-hidden />
                            {t("invoices.folders")}
                        </Button>
                    ) : null}
                    {canRecord ? (
                        <Button variant="outline" onClick={() => void addReceived()} aria-disabled={reading}>
                            <Upload className="size-4 shrink-0" aria-hidden />
                            {reading ? t("documents.reading") : t("invoices.addReceived")}
                        </Button>
                    ) : null}
                    {canManage ? (
                        <Button onClick={() => setDialog({ kind: "edit", invoice: null, draft: null })}>
                            <Plus className="size-4 shrink-0" aria-hidden />
                            {t("invoices.new")}
                        </Button>
                    ) : null}
                </div>
            </div>

            {data && data.invoices.owed.length > 0 ? (
                <div className="flex flex-wrap gap-2">
                    {data.invoices.owed.map((owed) => (
                        <div key={owed.currency} className="flex min-w-0 flex-col rounded-lg border px-3 py-2 text-sm">
                            {owed.receivableCount ? <span className="truncate">{t("invoices.owedToYou", { amount: money(owed.receivableCents, owed.currency), count: owed.receivableCount })}</span> : null}
                            {owed.payableCount ? <span className="truncate">{t("invoices.youOwe", { amount: money(owed.payableCents, owed.currency), count: owed.payableCount })}</span> : null}
                        </div>
                    ))}
                </div>
            ) : null}

            {canManage && suggestions.length > 0 ? (
                <div className="flex flex-col gap-2 rounded-lg border p-3">
                    <h3 className="text-sm font-medium">{t("invoices.suggestions")}</h3>
                    <ul className="flex flex-col divide-y">
                        {suggestions.map((match) => (
                            <li key={`${match.targetId}:${match.movementId}`} className="flex min-w-0 flex-wrap items-center gap-3 py-2">
                                <div className="flex min-w-0 flex-[1_1_16rem] flex-col">
                                    <span className="truncate text-sm" title={match.targetTitle}>
                                        {match.kind === "batch" ? t("invoices.batchTitle", { reference: match.targetTitle }) : match.targetTitle} - {money(match.outstandingCents, match.currency)}
                                    </span>
                                    <span className="truncate text-xs text-muted-foreground" title={match.movementConcept}>
                                        {t("invoices.paidBy", { concept: match.movementConcept, date: date(match.movementDate), amount: money(match.movementCents, match.currency) })}
                                    </span>
                                </div>
                                <Badge variant={match.exact ? "success" : "neutral"}>{match.exact ? t("invoices.exact") : t("invoices.confidence", { percent: match.confidence })}</Badge>
                                <div className="flex shrink-0 gap-1">
                                    <Button size="sm" onClick={() => void run(() => act.settleInvoiceAction({ action: "movement", kind: match.kind, id: match.targetId, movementId: match.movementId }), t("invoices.settled"))}>
                                        {t("invoices.apply")}
                                    </Button>
                                    <Button size="sm" variant="ghost" onClick={() => setHidden((before) => new Set([...before, `${match.targetId}:${match.movementId}`]))}>
                                        {t("invoices.notThis")}
                                    </Button>
                                </div>
                            </li>
                        ))}
                    </ul>
                </div>
            ) : null}

            {canManage && selected.size > 0 ? (
                <div className="flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-sm">
                    <span className="me-auto">{t("invoices.selected", { count: selected.size })}</span>
                    <Button size="sm" variant="outline" onClick={() => setDialog({ kind: "move", ids: [...selected] })}>
                        {t("invoices.moveTo")}
                    </Button>
                    <Button size="sm" onClick={() => setDialog({ kind: "batch", ids: [...selected] })}>
                        <Layers className="size-4 shrink-0" aria-hidden />
                        {t("invoices.payTogether")}
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
                        {t("invoices.clearSelection")}
                    </Button>
                </div>
            ) : null}

            {data === null ? (
                page.error ? <ReadFailed message={page.error} retry={page.refresh} /> : <RowsSkeleton rows={6} />
            ) : data.invoices.invoices.length === 0 ? (
                <EmptyState icon={<FileText className="size-6" />} title={search ? t("invoices.noMatch") : t("invoices.emptyTitle")} description={search ? undefined : t("invoices.emptyBody")} />
            ) : (
                <ul className="flex flex-col divide-y rounded-lg border">
                    {data.invoices.invoices.map((invoice) => {
                        const title = invoiceTitle(invoice);
                        const batch = batchOf(invoice.batchId);
                        const owedLeft = invoice.amountCents - invoice.paidCents;
                        return (
                            <li key={invoice.id} className="flex min-w-0 flex-wrap items-center gap-3 px-3 py-2.5">
                                {canManage ? <Checkbox checked={selected.has(invoice.id)} onChange={() => toggle(invoice.id)} aria-label={t("invoices.select", { name: title })} /> : null}
                                <div className="flex min-w-0 flex-[1_1_16rem] flex-col">
                                    <span className="flex min-w-0 flex-wrap items-center gap-2">
                                        {canManage ? (
                                            <button type="button" className="min-w-0 truncate text-start text-sm font-medium hover:underline" title={title} onClick={() => setDialog({ kind: "edit", invoice, draft: null })}>
                                                {title}
                                            </button>
                                        ) : (
                                            <span className="min-w-0 truncate text-sm font-medium" title={title}>
                                                {title}
                                            </span>
                                        )}
                                        <Badge variant={invoice.state === "paid" ? "success" : invoice.state === "overdue" ? "danger" : invoice.state === "pending" ? "warning" : "neutral"}>{t(`invoices.state.${invoice.state}`)}</Badge>
                                        {invoice.direction ? <Badge variant="neutral">{t(`invoices.direction.${invoice.direction}`)}</Badge> : null}
                                        {batch ? <Badge variant="neutral">{t("invoices.batchTitle", { reference: batch.reference })}</Badge> : null}
                                        {invoice.file ? (
                                            <a className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground hover:underline" href={invoiceFileHref(invoice.id)} target="_blank" rel="noopener noreferrer" title={invoice.file.name}>
                                                <Paperclip className="size-3.5 shrink-0" aria-hidden />
                                                {t("invoices.document")}
                                            </a>
                                        ) : null}
                                    </span>
                                    <span className="truncate text-xs text-muted-foreground">
                                        {[
                                            [invoice.senderName, invoice.recipientName].filter(Boolean).join(" -> "),
                                            invoice.contactName,
                                            t("invoices.issuedOn", { date: date(invoice.issuedOn) }),
                                            invoice.paidOn ? t("invoices.paidOn", { date: date(invoice.paidOn) }) : invoice.dueOn ? t("invoices.dueOn", { date: date(invoice.dueOn) }) : "",
                                            invoice.paymentRef ? t("invoices.reference", { reference: invoice.paymentRef }) : "",
                                            invoice.settledMovementConcept ? t("invoices.settledBy", { concept: invoice.settledMovementConcept }) : "",
                                            folderId === ALL && invoice.folderId ? folderName(invoice.folderId) : "",
                                            invoice.steps.length ? t("invoices.stepsDone", { done: invoice.steps.filter((step) => step.status === "done").length, count: invoice.steps.length }) : ""
                                        ]
                                            .filter(Boolean)
                                            .join(" - ")}
                                    </span>
                                </div>
                                <div className="flex shrink-0 flex-col items-end">
                                    <span className="whitespace-nowrap font-mono text-sm tabular-nums">{money(invoice.amountCents, invoice.currency)}</span>
                                    {invoice.state !== "paid" && invoice.direction && invoice.paidCents > 0 ? <span className="text-xs text-muted-foreground">{t("invoices.left", { amount: money(owedLeft, invoice.currency) })}</span> : null}
                                </div>
                                <DropdownMenu>
                                    <DropdownMenuTrigger asChild>
                                        <Button size="sm" variant="ghost" aria-label={t("invoices.actions", { name: title })}>
                                            <ChevronDown className="size-4 shrink-0" aria-hidden />
                                        </Button>
                                    </DropdownMenuTrigger>
                                    <DropdownMenuContent align="end" className="w-60">
                                        {invoice.file ? (
                                            <DropdownMenuItem onSelect={() => window.open(invoiceFileHref(invoice.id), "_blank", "noopener")}>{t("invoices.openDocument")}</DropdownMenuItem>
                                        ) : null}
                                        {invoice.source === "issued" ? <DropdownMenuItem onSelect={() => void pdf(invoice)}>{t("invoices.downloadPdf")}</DropdownMenuItem> : null}
                                        {canManage ? <DropdownMenuItem onSelect={() => setDialog({ kind: "edit", invoice, draft: null })}>{t("invoices.edit")}</DropdownMenuItem> : null}
                                        {canManage && invoice.direction && invoice.state !== "paid" && !invoice.batchId ? (
                                            <DropdownMenuItem onSelect={() => setDialog({ kind: "settle", target: { kind: "invoice", id: invoice.id, title, outstandingCents: owedLeft, currency: invoice.currency } })}>{t("invoices.settleWith")}</DropdownMenuItem>
                                        ) : null}
                                        {canManage && invoice.state !== "paid" && !invoice.batchId ? <DropdownMenuItem onSelect={() => setDialog({ kind: "paid", invoice })}>{t("invoices.markPaid")}</DropdownMenuItem> : null}
                                        {canManage && invoice.state === "paid" && !invoice.batchId ? (
                                            <DropdownMenuItem onSelect={() => void run(() => act.settleInvoiceAction({ action: "undo", kind: "invoice", id: invoice.id }), t("invoices.unsettled"))}>{t("invoices.undoPayment")}</DropdownMenuItem>
                                        ) : null}
                                        {canManage ? <DropdownMenuItem onSelect={() => setDialog({ kind: "steps", invoice })}>{t("invoices.steps")}</DropdownMenuItem> : null}
                                        {canRecord ? <DropdownMenuItem onSelect={() => setDialog({ kind: "move", ids: [invoice.id] })}>{t("invoices.moveTo")}</DropdownMenuItem> : null}
                                        {canManage && batch?.status === "open" ? (
                                            <DropdownMenuItem onSelect={() => void run(() => act.removeFromInvoiceBatchAction({ id: invoice.id }))}>{t("invoices.leaveBatch")}</DropdownMenuItem>
                                        ) : null}
                                        {canManage ? (
                                            <DropdownMenuItem className="text-destructive" onSelect={() => void remove(invoice)}>
                                                {t("actions.remove")}
                                            </DropdownMenuItem>
                                        ) : null}
                                    </DropdownMenuContent>
                                </DropdownMenu>
                            </li>
                        );
                    })}
                </ul>
            )}
            {data?.invoices.truncated ? <p className="text-sm text-muted-foreground">{t("invoices.truncated")}</p> : null}

            {data && data.invoices.batches.length > 0 ? (
                <div className="flex flex-col gap-2">
                    <h3 className="text-sm font-medium">{t("invoices.batches")}</h3>
                    <ul className="flex flex-col divide-y rounded-lg border">
                        {data.invoices.batches.map((batch) => (
                            <li key={batch.id} className="flex min-w-0 flex-wrap items-center gap-3 px-3 py-2.5">
                                <div className="flex min-w-0 flex-[1_1_16rem] flex-col">
                                    <span className="flex min-w-0 items-center gap-2">
                                        <span className="min-w-0 truncate text-sm font-medium" title={batch.reference}>
                                            {t("invoices.batchTitle", { reference: batch.reference })}
                                        </span>
                                        <Badge variant={batch.status === "settled" ? "success" : batch.status === "canceled" ? "neutral" : "warning"}>{t(`invoices.batchStatus.${batch.status}`)}</Badge>
                                    </span>
                                    <span className="truncate text-xs text-muted-foreground">
                                        {[
                                            t(`invoices.direction.${batch.direction}`),
                                            batch.contactName,
                                            t("invoices.batchCount", { count: batch.invoiceIds.length }),
                                            batch.settledOn ? t("invoices.paidOn", { date: date(batch.settledOn) }) : "",
                                            batch.settledMovementConcept ? t("invoices.settledBy", { concept: batch.settledMovementConcept }) : "",
                                            batch.note
                                        ]
                                            .filter(Boolean)
                                            .join(" - ")}
                                    </span>
                                </div>
                                {batch.currency ? <span className="whitespace-nowrap font-mono text-sm tabular-nums">{money(batch.status === "open" ? batch.outstandingCents : batch.totalCents, batch.currency)}</span> : null}
                                {canManage && batch.status === "open" ? (
                                    <div className="flex shrink-0 gap-1">
                                        <Button size="sm" variant="outline" disabled={batch.outstandingCents <= 0} onClick={() => setDialog({ kind: "settle", target: { kind: "batch", id: batch.id, title: batch.reference, outstandingCents: batch.outstandingCents, currency: batch.currency } })}>
                                            {t("invoices.settleWith")}
                                        </Button>
                                        <Button size="sm" variant="ghost" onClick={() => void run(() => act.cancelInvoiceBatchAction({ id: batch.id }), t("invoices.batchCanceled"))}>
                                            {t("invoices.cancelBatch")}
                                        </Button>
                                    </div>
                                ) : null}
                                {canManage && batch.status === "settled" ? (
                                    <Button size="sm" variant="ghost" onClick={() => void run(() => act.settleInvoiceAction({ action: "undo", kind: "batch", id: batch.id }), t("invoices.unsettled"))}>
                                        {t("invoices.undoPayment")}
                                    </Button>
                                ) : null}
                            </li>
                        ))}
                    </ul>
                </div>
            ) : null}

            {dialog && data ? (
                dialog.kind === "edit" ? (
                    <InvoiceDialog invoice={dialog.invoice} draft={dialog.draft} folders={data.invoices.folders} pending={data.invoices.pending} canManage={canManage} folderId={folderId === ALL ? null : folderId} onClose={() => setDialog(null)} onSaved={() => page.refresh()} />
                ) : dialog.kind === "settle" ? (
                    <SettleDialog target={dialog.target} onClose={() => setDialog(null)} onSaved={() => page.refresh()} />
                ) : dialog.kind === "paid" ? (
                    <PaidDialog invoice={dialog.invoice} onClose={() => setDialog(null)} onSaved={() => page.refresh()} />
                ) : dialog.kind === "steps" ? (
                    <StepsDialog invoice={data.invoices.invoices.find((one) => one.id === dialog.invoice.id) ?? dialog.invoice} onClose={() => setDialog(null)} onChanged={() => page.refresh()} />
                ) : dialog.kind === "folders" ? (
                    <FoldersDialog folders={data.invoices.folders} canRemove={canManage} onClose={() => setDialog(null)} onChanged={() => page.refresh()} />
                ) : dialog.kind === "move" ? (
                    <MoveDialog ids={dialog.ids} folders={data.invoices.folders} onClose={() => setDialog(null)} onSaved={() => (setSelected(new Set()), page.refresh())} />
                ) : (
                    <BatchDialog invoices={data.invoices.invoices.filter((one) => dialog.ids.includes(one.id))} batches={data.invoices.batches} onClose={() => setDialog(null)} onSaved={() => (setSelected(new Set()), page.refresh())} />
                )
            ) : null}
            {picker}
            {confirmNode}
        </section>
    );
}
