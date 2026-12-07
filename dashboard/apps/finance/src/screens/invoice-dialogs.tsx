"use client";

/**
 * The dialogs of the Invoices screen: an invoice (issued with its lines, or
 * received with the total as printed, prefilled from a read document), the
 * movement that paid it, a day paid by hand, its steps, folders, moving
 * invoices between folders, and paying several together as a batch.
 */

import * as act from "../actions/invoices";
import { hostUi } from "@polaris/app-host/client";
import type { ContactView } from "../model/views";
import { listContactsAction } from "../actions/books";
import { CURRENCIES, parseCents } from "../model/money";
import { Field, FormDialog, RowsSkeleton } from "./parts";
import type { FinanceDocument } from "../model/documents";
import { useCallback, useState, type ReactNode } from "react";
import { unwrap, useFinanceRead, useFinanceT, useMoney } from "./i18n";
import { ArrowDown, ArrowUp, Paperclip, Plus, Trash2 } from "lucide-react";
import { DOCUMENT_ACCEPT, removeInvoiceFile, uploadInvoiceFile } from "./document-files";
import { INVOICE_STEP_STATUSES, invoiceBatchInput, invoiceFolderInput, invoiceInput, invoiceStepInput } from "../model/schemas";
import { batchRefusal, invoiceTotal, type InvoiceBatchView, type InvoiceFolderView, type InvoiceView } from "../model/invoices";
import { Button, Dialog, DialogContent, DialogHeader, DialogTitle, Input, SegmentedControl, Select, Textarea, useToast } from "@polaris/ui";

const { useChooseFiles } = hostUi.filePicker;
const NONE = "__none";
const today = () => new Date().toISOString().slice(0, 10);

/** A received document picked from the screen: the file, and what the reader found in it (null when it could not read it). */
export interface InvoiceDraft {
    readonly file: File;
    readonly document: FinanceDocument | null;
}

type Line = { description: string; quantity: string; unit: string };

const amountText = (cents: number | null | undefined) => (cents === null || cents === undefined ? "" : (cents / 100).toFixed(2));
const decimal = (text: string) => Number(text.trim().replace(",", "."));

export function InvoiceDialog(props: {
    invoice: InvoiceView | null;
    draft: InvoiceDraft | null;
    folders: readonly InvoiceFolderView[];
    pending: readonly { id: string; concept: string }[];
    canManage: boolean;
    folderId: string | null;
    onClose: () => void;
    onSaved: () => void;
}) {
    const t = useFinanceT();
    const toast = useToast();
    const money = useMoney();
    const [choose, picker] = useChooseFiles();
    const start = props.invoice;
    const read = props.draft?.document ?? null;
    const [source, setSource] = useState<"issued" | "received">(start?.source ?? (props.draft || !props.canManage ? "received" : "issued"));
    const [number, setNumber] = useState(start?.number ?? read?.number ?? "");
    const [alias, setAlias] = useState(start?.alias ?? "");
    const [senderName, setSenderName] = useState(start?.senderName ?? read?.supplierName ?? "");
    const [senderTaxId, setSenderTaxId] = useState(start?.senderTaxId ?? read?.supplierTaxId ?? "");
    const [recipientName, setRecipientName] = useState(start?.recipientName ?? "");
    const [recipientTaxId, setRecipientTaxId] = useState(start?.recipientTaxId ?? "");
    const [currency, setCurrency] = useState(start?.currency ?? read?.currency ?? "EUR");
    const [lines, setLines] = useState<Line[]>(() => (start?.items.length ? start.items.map((item) => ({ description: item.description, quantity: String(item.quantity), unit: amountText(item.unitCents) })) : [{ description: "", quantity: "1", unit: "" }]));
    const [tax, setTax] = useState(start?.taxBps !== null && start?.taxBps !== undefined ? String(start.taxBps / 100) : "");
    const [amount, setAmount] = useState(amountText(start ? start.amountCents : read?.totalCents));
    const [direction, setDirection] = useState<string>(start?.direction ?? NONE);
    const [contactId, setContactId] = useState(start?.contactId ?? NONE);
    const [paymentRef, setPaymentRef] = useState(start?.paymentRef ?? "");
    const [issuedOn, setIssuedOn] = useState(start?.issuedOn ?? read?.date ?? today());
    const [dueOn, setDueOn] = useState(start?.dueOn ?? read?.dueDate ?? "");
    const [folderId, setFolderId] = useState(start ? (start.folderId ?? NONE) : (props.folderId ?? NONE));
    const [pendingId, setPendingId] = useState(start?.pendingId ?? NONE);
    const [notes, setNotes] = useState(start?.notes ?? "");
    const [file, setFile] = useState<File | null>(props.draft?.file ?? null);
    const [dropFile, setDropFile] = useState(false);
    const readContacts = useCallback(async () => (await unwrap(() => listContactsAction({}), t("errors.readFailed"))).contacts, [t]);
    const contacts = useFinanceRead<ContactView[]>("contacts:", readContacts);

    const filled = lines.filter((line) => line.description.trim() || line.unit.trim());
    const items = filled.map((line) => ({ description: line.description.trim(), quantity: decimal(line.quantity), unitCents: Math.abs(parseCents(line.unit) ?? Number.NaN) }));
    const taxValue = tax.trim() ? decimal(tax) : null;
    const taxBps = taxValue === null ? null : Math.round(taxValue * 100);
    const amountCents = parseCents(amount);
    const useLines = source === "issued" && filled.length > 0;
    const parsed = invoiceInput.safeParse({
        id: start?.id,
        source,
        number,
        alias,
        senderName,
        senderTaxId,
        recipientName,
        recipientTaxId,
        currency,
        items: useLines ? items : [],
        taxBps: useLines ? taxBps : null,
        amountCents: useLines ? null : amountCents === null ? null : Math.abs(amountCents),
        direction: direction === NONE ? null : direction,
        contactId: contactId === NONE ? null : contactId,
        paymentRef,
        issuedOn,
        dueOn: dueOn || null,
        folderId: folderId === NONE ? null : folderId,
        pendingId: pendingId === NONE ? null : pendingId,
        notes
    });
    const total = useLines && parsed.success ? invoiceTotal(parsed.data.items, parsed.data.taxBps).totalCents : null;
    const setLine = (index: number, patch: Partial<Line>) => setLines((before) => before.map((line, at) => (at === index ? { ...line, ...patch } : line)));
    const toConfirm = new Set(read?.toConfirm ?? []);
    const check = (field: string) => (toConfirm.has(field) ? t("documents.checkField") : null);

    return (
        <FormDialog
            title={start ? t("invoices.edit") : source === "issued" ? t("invoices.new") : t("invoices.addReceived")}
            ready={parsed.success && (file !== null || dropFile || !start || JSON.stringify(parsed.data) !== JSON.stringify(snapshot(start)))}
            onClose={props.onClose}
            submit={async () => {
                if (!parsed.success) return;
                const { id } = await unwrap(() => act.saveInvoiceAction(parsed.data), t("errors.saveFailed"));
                try {
                    if (file) await uploadInvoiceFile(id, file, { tooLarge: t("invoices.file.tooLarge"), failed: t("invoices.file.storage") });
                    else if (dropFile && start?.file) await removeInvoiceFile(id, t("errors.saveFailed"));
                } catch (caught) {
                    // The invoice is saved; only its document did not go with it.
                    toast.show({ title: t("invoices.file.notKept"), body: (caught as Error).message });
                }
                props.onSaved();
            }}
        >
            {!start && props.canManage ? (
                <SegmentedControl
                    value={source}
                    onValueChange={(value: string) => setSource(value as typeof source)}
                    options={[
                        { value: "issued", label: t("invoices.source.issued") },
                        { value: "received", label: t("invoices.source.received") }
                    ]}
                />
            ) : null}
            <div className="grid grid-cols-2 gap-3">
                <Field label={t("invoices.number")} error={check("documentNumber")}>
                    <Input value={number} onChange={(event) => setNumber(event.target.value)} maxLength={60} placeholder={source === "issued" ? t("invoices.numberAuto") : undefined} />
                </Field>
                <Field label={t("invoices.alias")}>
                    <Input value={alias} onChange={(event) => setAlias(event.target.value)} maxLength={120} />
                </Field>
            </div>
            <div className="grid grid-cols-2 gap-3">
                <Field label={t("invoices.sender")} required={!recipientName.trim()} error={check("merchant")}>
                    <Input value={senderName} onChange={(event) => setSenderName(event.target.value)} maxLength={160} />
                </Field>
                <Field label={t("contacts.taxId")} error={check("merchantTaxId")}>
                    <Input value={senderTaxId} onChange={(event) => setSenderTaxId(event.target.value)} maxLength={32} />
                </Field>
            </div>
            <div className="grid grid-cols-2 gap-3">
                <Field label={t("invoices.recipient")} required={!senderName.trim()}>
                    <Input value={recipientName} onChange={(event) => setRecipientName(event.target.value)} maxLength={160} />
                </Field>
                <Field label={t("contacts.taxId")}>
                    <Input value={recipientTaxId} onChange={(event) => setRecipientTaxId(event.target.value)} maxLength={32} />
                </Field>
            </div>
            {source === "issued" ? (
                <div className="flex flex-col gap-2">
                    <span className="text-sm font-medium">{t("invoices.lines")}</span>
                    {lines.map((line, index) => (
                        <div key={index} className="grid grid-cols-[1fr_5rem_7rem_auto] items-start gap-2">
                            <Input value={line.description} onChange={(event) => setLine(index, { description: event.target.value })} maxLength={300} placeholder={t("invoices.lineDescription")} aria-label={t("invoices.lineDescription")} />
                            <Input value={line.quantity} onChange={(event) => setLine(index, { quantity: event.target.value })} inputMode="decimal" aria-label={t("prices.quantity")} />
                            <Input value={line.unit} onChange={(event) => setLine(index, { unit: event.target.value })} inputMode="decimal" placeholder={t("invoices.unitPrice")} aria-label={t("invoices.unitPrice")} />
                            <Button type="button" size="sm" variant="ghost" aria-label={t("actions.remove")} disabled={lines.length === 1} onClick={() => setLines((before) => before.filter((_, at) => at !== index))}>
                                <Trash2 className="size-4 shrink-0" aria-hidden />
                            </Button>
                        </div>
                    ))}
                    <div className="flex flex-wrap items-center gap-3">
                        <Button type="button" size="sm" variant="outline" disabled={lines.length >= 200} onClick={() => setLines((before) => [...before, { description: "", quantity: "1", unit: "" }])}>
                            <Plus className="size-4 shrink-0" aria-hidden />
                            {t("invoices.addLine")}
                        </Button>
                        <div className="w-28">
                            <Input value={tax} onChange={(event) => setTax(event.target.value)} inputMode="decimal" placeholder={t("invoices.vat")} aria-label={t("invoices.vat")} />
                        </div>
                        {total !== null ? <span className="ms-auto font-mono text-sm tabular-nums">{t("invoices.total", { amount: money(total, currency) })}</span> : null}
                    </div>
                    {filled.length === 0 ? <p className="text-xs text-muted-foreground">{t("invoices.noLinesHint")}</p> : null}
                </div>
            ) : null}
            <div className="grid grid-cols-2 gap-3">
                {!useLines ? (
                    <Field label={t("invoices.amount")} required error={(amount && amountCents === null ? t("errors.amount") : null) ?? check("total")}>
                        <Input value={amount} onChange={(event) => setAmount(event.target.value)} inputMode="decimal" />
                    </Field>
                ) : null}
                <Field label={t("accounts.currency")} error={check("currency")}>
                    <Select value={currency} onValueChange={setCurrency} options={CURRENCIES.map((value) => ({ value, label: value }))} />
                </Field>
            </div>
            <div className="grid grid-cols-2 gap-3">
                <Field label={t("invoices.issuedField")} required error={check("date")}>
                    <Input type="date" value={issuedOn} onChange={(event) => setIssuedOn(event.target.value)} />
                </Field>
                <Field label={t("invoices.dueField")} error={dueOn && dueOn < issuedOn ? t("invoices.dueBefore") : check("dueDate")}>
                    <Input type="date" value={dueOn} onChange={(event) => setDueOn(event.target.value)} />
                </Field>
            </div>
            {props.canManage ? (
                <div className="grid grid-cols-2 gap-3">
                    <Field label={t("invoices.owes")}>
                        <Select
                            value={direction}
                            onValueChange={setDirection}
                            options={[
                                { value: NONE, label: t("invoices.direction.none") },
                                { value: "receivable", label: t("invoices.direction.receivable") },
                                { value: "payable", label: t("invoices.direction.payable") }
                            ]}
                        />
                    </Field>
                    <Field label={t("invoices.contact")}>
                        <Select value={contactId} onValueChange={setContactId} options={[{ value: NONE, label: t("invoices.noContact") }, ...(contacts.data ?? []).map((contact) => ({ value: contact.id, label: contact.name }))]} />
                    </Field>
                </div>
            ) : null}
            {props.canManage && direction !== NONE ? (
                <Field label={t("invoices.referenceField")} error={paymentRef && !/^[A-Za-z0-9][A-Za-z0-9._/-]{3,63}$/.test(paymentRef.trim()) ? t("invoices.referenceInvalid") : null}>
                    <Input value={paymentRef} onChange={(event) => setPaymentRef(event.target.value)} maxLength={64} placeholder={t("invoices.referenceAuto")} />
                </Field>
            ) : null}
            <div className="grid grid-cols-2 gap-3">
                <Field label={t("invoices.folder")}>
                    <Select value={folderId} onValueChange={setFolderId} options={[{ value: NONE, label: t("invoices.noFolder") }, ...props.folders.map((folder) => ({ value: folder.id, label: folder.name }))]} />
                </Field>
                {props.canManage ? (
                    <Field label={t("invoices.pending")}>
                        <Select value={pendingId} onValueChange={setPendingId} options={[{ value: NONE, label: t("invoices.noPending") }, ...props.pending.map((one) => ({ value: one.id, label: one.concept }))]} />
                    </Field>
                ) : null}
            </div>
            <Field label={t("movements.notes")}>
                <Textarea value={notes} onChange={(event) => setNotes(event.target.value)} maxLength={4000} rows={2} />
            </Field>
            <div className="flex min-w-0 flex-wrap items-center gap-2">
                <Paperclip className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <span className="min-w-0 flex-[1_1_16rem] truncate text-sm" title={file?.name ?? start?.file?.name}>
                    {file?.name ?? (start?.file && !dropFile ? start.file.name : t("invoices.noDocument"))}
                </span>
                <Button type="button" size="sm" variant="outline" onClick={() => void choose({ accept: DOCUMENT_ACCEPT, title: t("invoices.attach") }).then(([picked]) => (picked ? (setFile(picked), setDropFile(false)) : undefined))}>
                    {file || (start?.file && !dropFile) ? t("invoices.replaceDocument") : t("invoices.attach")}
                </Button>
                {file || (start?.file && !dropFile) ? (
                    <Button type="button" size="sm" variant="ghost" onClick={() => (file ? setFile(null) : setDropFile(true))}>
                        {t("invoices.removeDocument")}
                    </Button>
                ) : null}
            </div>
            {picker}
        </FormDialog>
    );
}

/** The saved invoice as the form would send it, so an unchanged form cannot be saved. */
function snapshot(invoice: InvoiceView) {
    const parsed = invoiceInput.safeParse({ ...invoice, items: invoice.items, amountCents: invoice.items.length ? null : invoice.amountCents });
    return parsed.success ? parsed.data : null;
}

type Target = { kind: "invoice" | "batch"; id: string; title: string; outstandingCents: number; currency: string };

export function SettleDialog(props: { target: Target; onClose: () => void; onSaved: () => void }) {
    const t = useFinanceT();
    const toast = useToast();
    const money = useMoney();
    const format = hostUi.displayFormat.useDisplayFormat();
    const [search, setSearch] = useState("");
    const [busy, setBusy] = useState(false);
    const read = useCallback(async () => (await unwrap(() => act.invoiceCandidatesAction({ kind: props.target.kind, id: props.target.id, search: search.trim() }), t("errors.readFailed"))).candidates, [props.target, search, t]);
    const candidates = useFinanceRead(`invoice-candidates:${props.target.id}:${search.trim()}`, read);
    const pick = async (movementId: string) => {
        if (busy) return;
        setBusy(true);
        try {
            await unwrap(() => act.settleInvoiceAction({ action: "movement", kind: props.target.kind, id: props.target.id, movementId }), t("errors.saveFailed"));
            toast.show({ title: t("invoices.settled") });
            props.onSaved();
            props.onClose();
        } catch (caught) {
            toast.show({ title: t("errors.saveFailed"), body: (caught as Error).message });
        } finally {
            setBusy(false);
        }
    };
    return (
        <PlainDialog title={t("invoices.settleTitle", { name: props.target.title, amount: money(props.target.outstandingCents, props.target.currency) })} onClose={props.onClose}>
            <Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder={t("invoices.searchMovement")} aria-label={t("invoices.searchMovement")} autoFocus />
            {candidates.data === null ? (
                <RowsSkeleton rows={4} />
            ) : candidates.data.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("invoices.noCandidates")}</p>
            ) : (
                <ul className="flex max-h-80 flex-col divide-y overflow-y-auto rounded-lg border">
                    {candidates.data.map((movement) => (
                        <li key={movement.id}>
                            <button type="button" className="flex w-full min-w-0 items-center gap-3 px-3 py-2 text-start hover:bg-muted" aria-disabled={busy} onClick={() => void pick(movement.id)}>
                                <span className="min-w-0 flex-1 truncate text-sm" title={movement.concept}>
                                    {movement.concept}
                                </span>
                                <span className="shrink-0 text-xs text-muted-foreground">{format.date(`${movement.date}T12:00:00Z`)}</span>
                                <span className="shrink-0 font-mono text-sm tabular-nums">{money(movement.amountCents, movement.currency)}</span>
                            </button>
                        </li>
                    ))}
                </ul>
            )}
        </PlainDialog>
    );
}

function PlainDialog(props: { title: string; onClose: () => void; children: ReactNode }) {
    return (
        <Dialog open onOpenChange={(open) => (open ? undefined : props.onClose())}>
            <DialogContent className="flex max-h-[90dvh] flex-col overflow-y-auto sm:max-w-lg">
                <DialogHeader>
                    <DialogTitle className="min-w-0 break-words">{props.title}</DialogTitle>
                </DialogHeader>
                <div className="flex min-w-0 flex-col gap-3">{props.children}</div>
            </DialogContent>
        </Dialog>
    );
}

export function PaidDialog(props: { invoice: InvoiceView; onClose: () => void; onSaved: () => void }) {
    const t = useFinanceT();
    const [paidOn, setPaidOn] = useState(today());
    return (
        <FormDialog
            title={t("invoices.markPaid")}
            ready={/^\d{4}-\d{2}-\d{2}$/.test(paidOn)}
            onClose={props.onClose}
            submit={async () => {
                await unwrap(() => act.settleInvoiceAction({ action: "manual", id: props.invoice.id, paidOn }), t("errors.saveFailed"));
                props.onSaved();
            }}
        >
            <Field label={t("invoices.paidField")} required>
                <Input type="date" value={paidOn} onChange={(event) => setPaidOn(event.target.value)} autoFocus />
            </Field>
            <p className="text-sm text-muted-foreground">{t("invoices.paidHint")}</p>
        </FormDialog>
    );
}

export function StepsDialog(props: { invoice: InvoiceView; onClose: () => void; onChanged: () => void }) {
    const t = useFinanceT();
    const toast = useToast();
    const [label, setLabel] = useState("");
    const [happenedOn, setHappenedOn] = useState("");
    const steps = props.invoice.steps;
    const run = async (work: () => Promise<{ ok: boolean }>) => {
        try {
            await unwrap(work as () => Promise<{ ok: true }>, t("errors.saveFailed"));
            props.onChanged();
        } catch (caught) {
            toast.show({ title: t("errors.saveFailed"), body: (caught as Error).message });
        }
    };
    const draft = invoiceStepInput.safeParse({ invoiceId: props.invoice.id, label, happenedOn: happenedOn || null });
    return (
        <PlainDialog title={t("invoices.stepsTitle")} onClose={props.onClose}>
            {steps.length === 0 ? <p className="text-sm text-muted-foreground">{t("invoices.noSteps")}</p> : null}
            <ul className="flex flex-col divide-y rounded-lg border">
                {steps.map((step, index) => (
                    <li key={step.id} className="flex min-w-0 flex-wrap items-center gap-2 px-3 py-2">
                        <div className="flex min-w-0 flex-[1_1_16rem] flex-col">
                            <span className="truncate text-sm" title={step.label}>
                                {step.label}
                            </span>
                            {step.happenedOn || step.movementConcept ? <span className="truncate text-xs text-muted-foreground">{[step.happenedOn, step.movementConcept].filter(Boolean).join(" - ")}</span> : null}
                        </div>
                        <div className="w-36 shrink-0">
                            <Select
                                value={step.status}
                                aria-label={t("invoices.stepStatus")}
                                onValueChange={(status) => void run(() => act.saveInvoiceStepAction({ id: step.id, invoiceId: props.invoice.id, label: step.label, status, happenedOn: step.happenedOn, note: step.note, movementId: step.movementId }))}
                                options={INVOICE_STEP_STATUSES.map((value) => ({ value, label: t(`invoices.stepState.${value}`) }))}
                            />
                        </div>
                        <Button size="sm" variant="ghost" aria-label={t("invoices.stepUp")} disabled={index === 0} onClick={() => void run(() => act.moveInvoiceStepAction({ id: step.id, by: -1 }))}>
                            <ArrowUp className="size-4 shrink-0" aria-hidden />
                        </Button>
                        <Button size="sm" variant="ghost" aria-label={t("invoices.stepDown")} disabled={index === steps.length - 1} onClick={() => void run(() => act.moveInvoiceStepAction({ id: step.id, by: 1 }))}>
                            <ArrowDown className="size-4 shrink-0" aria-hidden />
                        </Button>
                        <Button size="sm" variant="ghost" aria-label={t("actions.remove")} onClick={() => void run(() => act.removeInvoiceStepAction({ id: step.id }))}>
                            <Trash2 className="size-4 shrink-0" aria-hidden />
                        </Button>
                    </li>
                ))}
            </ul>
            <div className="grid grid-cols-[1fr_9rem_auto] items-end gap-2">
                <Field label={t("invoices.stepLabel")}>
                    <Input value={label} onChange={(event) => setLabel(event.target.value)} maxLength={200} placeholder={t("invoices.stepHint")} />
                </Field>
                <Field label={t("invoices.stepDate")}>
                    <Input type="date" value={happenedOn} onChange={(event) => setHappenedOn(event.target.value)} />
                </Field>
                <Button
                    aria-disabled={!draft.success}
                    onClick={() => {
                        if (!draft.success) return;
                        void run(() => act.saveInvoiceStepAction(draft.data)).then(() => (setLabel(""), setHappenedOn("")));
                    }}
                >
                    {t("invoices.addStep")}
                </Button>
            </div>
        </PlainDialog>
    );
}

export function FoldersDialog(props: { folders: readonly InvoiceFolderView[]; canRemove: boolean; onClose: () => void; onChanged: () => void }) {
    const t = useFinanceT();
    const toast = useToast();
    const [confirm, confirmNode] = hostUi.confirmDialog.useConfirm();
    const [name, setName] = useState("");
    const [parentId, setParentId] = useState(NONE);
    const [renaming, setRenaming] = useState<{ id: string; name: string; parentId: string } | null>(null);
    const run = async (work: () => Promise<{ ok: boolean }>) => {
        try {
            await unwrap(work as () => Promise<{ ok: true }>, t("errors.saveFailed"));
            props.onChanged();
            return true;
        } catch (caught) {
            toast.show({ title: t("errors.saveFailed"), body: (caught as Error).message });
            return false;
        }
    };
    const draft = invoiceFolderInput.safeParse({ name, parentId: parentId === NONE ? null : parentId });
    const parentName = (id: string | null) => props.folders.find((folder) => folder.id === id)?.name ?? "";
    const options = (except: string | null) => [{ value: NONE, label: t("invoices.topLevel") }, ...props.folders.filter((folder) => folder.id !== except).map((folder) => ({ value: folder.id, label: folder.name }))];
    return (
        <PlainDialog title={t("invoices.folders")} onClose={props.onClose}>
            {props.folders.length === 0 ? <p className="text-sm text-muted-foreground">{t("invoices.noFolders")}</p> : null}
            <ul className="flex max-h-72 flex-col divide-y overflow-y-auto rounded-lg border">
                {props.folders.map((folder) =>
                    renaming?.id === folder.id ? (
                        <li key={folder.id} className="flex min-w-0 flex-wrap items-center gap-2 px-3 py-2">
                            <Input className="min-w-0 flex-1" value={renaming.name} onChange={(event) => setRenaming({ ...renaming, name: event.target.value })} maxLength={120} autoFocus aria-label={t("invoices.folderName")} />
                            <div className="w-40">
                                <Select value={renaming.parentId} onValueChange={(value) => setRenaming({ ...renaming, parentId: value })} options={options(folder.id)} aria-label={t("invoices.folderParent")} />
                            </div>
                            <Button
                                size="sm"
                                aria-disabled={!renaming.name.trim()}
                                onClick={() => {
                                    if (!renaming.name.trim()) return;
                                    void run(() => act.saveInvoiceFolderAction({ id: folder.id, name: renaming.name, parentId: renaming.parentId === NONE ? null : renaming.parentId })).then((ok) => (ok ? setRenaming(null) : undefined));
                                }}
                            >
                                {t("actions.save")}
                            </Button>
                        </li>
                    ) : (
                        <li key={folder.id} className="flex min-w-0 items-center gap-2 px-3 py-2">
                            <span className="min-w-0 flex-1 truncate text-sm" title={folder.name}>
                                {folder.parentId ? `${parentName(folder.parentId)} / ${folder.name}` : folder.name}
                            </span>
                            <span className="shrink-0 text-xs text-muted-foreground">{t("invoices.batchCount", { count: folder.count })}</span>
                            <Button size="sm" variant="ghost" onClick={() => setRenaming({ id: folder.id, name: folder.name, parentId: folder.parentId ?? NONE })}>
                                {t("invoices.rename")}
                            </Button>
                            {props.canRemove ? (
                                <Button
                                    size="sm"
                                    variant="ghost"
                                    aria-label={t("actions.remove")}
                                    onClick={() =>
                                        void confirm({ title: t("invoices.removeFolderTitle", { name: folder.name }), description: t("invoices.removeFolderBody"), confirmLabel: t("actions.remove"), danger: true }).then((ok) =>
                                            ok ? run(() => act.removeInvoiceFolderAction({ id: folder.id })) : undefined
                                        )
                                    }
                                >
                                    <Trash2 className="size-4 shrink-0" aria-hidden />
                                </Button>
                            ) : null}
                        </li>
                    )
                )}
            </ul>
            <div className="grid grid-cols-[1fr_10rem_auto] items-end gap-2">
                <Field label={t("invoices.folderName")}>
                    <Input value={name} onChange={(event) => setName(event.target.value)} maxLength={120} />
                </Field>
                <Field label={t("invoices.folderParent")}>
                    <Select value={parentId} onValueChange={setParentId} options={options(null)} />
                </Field>
                <Button
                    aria-disabled={!draft.success}
                    onClick={() => {
                        if (!draft.success) return;
                        void run(() => act.saveInvoiceFolderAction(draft.data)).then((ok) => (ok ? setName("") : undefined));
                    }}
                >
                    {t("invoices.addFolder")}
                </Button>
            </div>
            {confirmNode}
        </PlainDialog>
    );
}

export function MoveDialog(props: { ids: readonly string[]; folders: readonly InvoiceFolderView[]; onClose: () => void; onSaved: () => void }) {
    const t = useFinanceT();
    const [folderId, setFolderId] = useState(NONE);
    return (
        <FormDialog
            title={t("invoices.moveTitle", { count: props.ids.length })}
            ready
            onClose={props.onClose}
            submit={async () => {
                await unwrap(() => act.moveInvoicesAction({ ids: [...props.ids], folderId: folderId === NONE ? null : folderId }), t("errors.saveFailed"));
                props.onSaved();
            }}
        >
            <Field label={t("invoices.folder")}>
                <Select value={folderId} onValueChange={setFolderId} options={[{ value: NONE, label: t("invoices.noFolder") }, ...props.folders.map((folder) => ({ value: folder.id, label: folder.name }))]} />
            </Field>
        </FormDialog>
    );
}

export function BatchDialog(props: { invoices: readonly InvoiceView[]; batches: readonly InvoiceBatchView[]; onClose: () => void; onSaved: () => void }) {
    const t = useFinanceT();
    const money = useMoney();
    const first = props.invoices.find((invoice) => invoice.direction);
    const [target, setTarget] = useState(NONE);
    const [direction, setDirection] = useState<"receivable" | "payable">(first?.direction ?? "receivable");
    const [reference, setReference] = useState("");
    const [note, setNote] = useState("");
    const open = props.batches.filter((batch) => batch.status === "open");
    const joining = open.find((batch) => batch.id === target);
    const shared = props.invoices.map((invoice) => invoice.contactId).filter((id): id is string => Boolean(id));
    const contactId = shared.length === props.invoices.length && new Set(shared).size === 1 ? shared[0]! : null;
    const ids = props.invoices.map((invoice) => invoice.id);
    const refusal = batchRefusal(
        props.invoices.map((invoice) => ({ currency: invoice.currency, direction: invoice.direction, paid: invoice.state === "paid", batchId: invoice.batchId })),
        joining?.direction ?? direction,
        joining?.id ?? null
    );
    const parsed = invoiceBatchInput.safeParse({ direction, contactId, reference, note, invoiceIds: ids });
    const total = props.invoices.reduce((sum, invoice) => sum + invoice.amountCents - invoice.paidCents, 0);
    const currency = props.invoices[0]?.currency ?? "EUR";
    return (
        <FormDialog
            title={t("invoices.payTogether")}
            ready={refusal === null && (joining !== undefined || parsed.success)}
            onClose={props.onClose}
            submit={async () => {
                if (joining) await unwrap(() => act.addToInvoiceBatchAction({ batchId: joining.id, invoiceIds: ids }), t("errors.saveFailed"));
                else if (parsed.success) await unwrap(() => act.createInvoiceBatchAction(parsed.data), t("errors.saveFailed"));
                props.onSaved();
            }}
        >
            <p className="text-sm">{t("invoices.batchSummary", { count: props.invoices.length, amount: money(total, currency) })}</p>
            {refusal ? <p className="text-sm text-destructive">{t(`invoices.refused.${refusal}`)}</p> : null}
            {open.length > 0 ? (
                <Field label={t("invoices.batchJoin")}>
                    <Select value={target} onValueChange={setTarget} options={[{ value: NONE, label: t("invoices.batchNew") }, ...open.map((batch) => ({ value: batch.id, label: t("invoices.batchTitle", { reference: batch.reference }) }))]} />
                </Field>
            ) : null}
            {joining ? null : (
                <>
                    <Field label={t("invoices.owes")}>
                        <Select
                            value={direction}
                            onValueChange={(value) => setDirection(value as typeof direction)}
                            options={[
                                { value: "receivable", label: t("invoices.direction.receivable") },
                                { value: "payable", label: t("invoices.direction.payable") }
                            ]}
                        />
                    </Field>
                    <Field label={t("invoices.referenceField")} error={reference && !/^[A-Za-z0-9][A-Za-z0-9._/-]{3,63}$/.test(reference.trim()) ? t("invoices.referenceInvalid") : null}>
                        <Input value={reference} onChange={(event) => setReference(event.target.value)} maxLength={64} placeholder={t("invoices.referenceAuto")} />
                    </Field>
                    <Field label={t("movements.notes")}>
                        <Textarea value={note} onChange={(event) => setNote(event.target.value)} maxLength={500} rows={2} />
                    </Field>
                </>
            )}
        </FormDialog>
    );
}
