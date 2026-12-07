"use client";

/**
 * "Invoice" on a paid check: the full invoice that replaces its simplified
 * ticket. A check that has one shows it - number, the rectifying invoices
 * after it, print again, the A4 page to print or save as PDF - and is never
 * invoiced twice; one that has none asks for the customer's tax details and
 * issues it, printing it on the till.
 */

import { TOUCH, TOUCH_ROW } from "./touch";
import { FieldsSkeleton, LinesSkeleton } from "./skeleton-shapes";
import { useHospitalityFormat } from "./format";
import { useEffect, useState } from "react";
import { ExternalLink, FileText, Printer } from "lucide-react";
import { unwrap, useHospitalityLocale, useHospitalityT } from "./i18n";
import { customerWords } from "./invoice-words";
import type { InvoiceView } from "../model/invoices";
import { CustomerFields, EMPTY_CUSTOMER, type CustomerDraft } from "./invoice-fields";
import { customerProblem } from "../model/invoice-schemas";
import { issueInvoiceAction, printInvoiceAction, readCheckInvoicesAction } from "../actions/invoices";
import { Button, Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, useToast } from "@polaris/ui";

export function InvoiceButton(props: { orderId: string; ticketNo: string | null; disabled?: boolean }) {
    const t = useHospitalityT();
    const [open, setOpen] = useState(false);
    return (
        <>
            <Button className={TOUCH} variant="outline" disabled={props.disabled} onClick={() => setOpen(true)}>
                <FileText aria-hidden /> {t("invoice.button")}
            </Button>
            {open ? <InvoiceDialog orderId={props.orderId} ticketNo={props.ticketNo} onClose={() => setOpen(false)} /> : null}
        </>
    );
}

export function InvoiceDialog(props: { orderId: string; ticketNo: string | null; onClose: () => void }) {
    const t = useHospitalityT();
    const locale = useHospitalityLocale();
    const toast = useToast();
    // undefined: still reading; [] : none issued yet.
    const [invoices, setInvoices] = useState<InvoiceView[] | undefined>(undefined);
    const [failure, setFailure] = useState<string | null>(null);
    const [draft, setDraft] = useState<CustomerDraft>(EMPTY_CUSTOMER);
    const [tried, setTried] = useState(false);
    const [busy, setBusy] = useState(false);
    useEffect(() => {
        let live = true;
        unwrap(() => readCheckInvoicesAction({ orderId: props.orderId }), t("invoice.loadFailed"))
            .then((answer) => live && setInvoices(answer.invoices))
            .catch((caught: Error) => live && setFailure(caught.message));
        return () => {
            live = false;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [props.orderId]);
    const full = invoices?.find((i) => i.kind === "full") ?? null;
    const corrections = invoices?.filter((i) => i.kind === "rectifying") ?? [];
    const format = useHospitalityFormat();
    const money = (cents: number, currency: string) => format.money(cents, currency);
    const printed = (outcome: string | null) =>
        outcome === "printed" ? t("invoice.printed") : outcome === "noPrinter" || outcome === "busy" || outcome === "backup" ? t(`print.slip.${outcome}`) : undefined;

    const issue = () => {
        setTried(true);
        if (customerProblem(draft) || busy) return;
        setBusy(true);
        unwrap(() => issueInvoiceAction({ orderId: props.orderId, customer: draft }), t("errors.saveFailed"))
            .then((answer) => {
                toast.show({ title: answer.created ? t("invoice.issued", { number: answer.invoice.number }) : t("invoice.existing", { number: answer.invoice.number }), body: printed(answer.printed) });
                setInvoices([answer.invoice]);
            })
            .catch((caught: Error) => toast.show({ title: t("errors.saveFailed"), body: caught.message }))
            .finally(() => setBusy(false));
    };
    const again = (invoice: InvoiceView) =>
        unwrap(() => printInvoiceAction({ invoiceId: invoice.id }), t("print.slip.failed"))
            .then((answer) => toast.show({ title: printed(answer.printed) ?? t("invoice.printed") }))
            .catch((caught: Error) => toast.show({ title: t("print.slip.failed"), body: caught.message }));

    return (
        <Dialog open onOpenChange={(open) => !open && props.onClose()}>
            <DialogContent className="flex max-h-[90dvh] flex-col overflow-hidden sm:max-w-lg">
                <DialogHeader>
                    <DialogTitle>{full ? t("invoice.titleNo", { number: full.number }) : t("invoice.title")}</DialogTitle>
                </DialogHeader>
                <div className="-mx-1 flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain px-1 pb-1">
                    {failure ? (
                        <p role="alert" className="text-sm text-danger">{failure}</p>
                    ) : invoices === undefined ? (
                        <div className="flex flex-col gap-2" aria-busy>
                            <FieldsSkeleton count={2} />
                            <LinesSkeleton count={4} />
                        </div>
                    ) : full ? (
                        <div className="flex min-w-0 flex-col gap-3" data-invoice={full.number}>
                            <p className="text-sm text-muted-foreground">{t("invoice.existing", { number: full.number })}</p>
                            <dl className="grid min-w-0 grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
                                <dt className="text-muted-foreground">{t("invoice.doc.customer")}</dt>
                                <dd className="min-w-0 truncate" title={full.customer.name}>{full.customer.name}</dd>
                                <dt className="text-muted-foreground">{t("invoice.doc.taxId")}</dt>
                                <dd className="min-w-0 truncate">{full.customer.taxId}</dd>
                                <dt className="text-muted-foreground">{t("invoice.doc.total")}</dt>
                                <dd className="min-w-0 truncate tabular-nums">{money(full.total, full.currency)}</dd>
                            </dl>
                            {corrections.length > 0 ? (
                                <ul className="flex min-w-0 flex-col gap-1 text-sm">
                                    {corrections.map((c) => (
                                        <li key={c.id} className="flex min-w-0 items-center gap-2">
                                            <span className="min-w-0 flex-1 truncate">{t("invoice.rectifiedBy", { number: c.number, amount: money(c.total, c.currency) })}</span>
                                            <Button variant="ghost" size="icon" className={TOUCH} aria-label={t("invoice.printAgain", { number: c.number })} title={t("invoice.printAgain", { number: c.number })} onClick={() => void again(c)}>
                                                <Printer aria-hidden />
                                            </Button>
                                            <a className={`inline-flex min-h-8 items-center px-2 text-sm underline ${TOUCH_ROW}`} href={`/hospitality-link/f/${c.token}`} target="_blank" rel="noreferrer">
                                                {t("invoice.page")}
                                            </a>
                                        </li>
                                    ))}
                                </ul>
                            ) : null}
                        </div>
                    ) : (
                        <>
                            <p className="text-sm text-muted-foreground">{t("invoice.hint", { ticket: props.ticketNo ?? "" })}</p>
                            <form
                                id="invoice-form"
                                onSubmit={(event) => {
                                    event.preventDefault();
                                    issue();
                                }}
                            >
                                <CustomerFields value={draft} onChange={setDraft} words={customerWords(t)} locale={locale} tried={tried} disabled={busy} />
                            </form>
                        </>
                    )}
                </div>
                <DialogFooter className="mt-4 shrink-0 flex-wrap">
                    <Button type="button" variant="ghost" onClick={props.onClose}>{t("actions.cancel")}</Button>
                    {full ? (
                        <>
                            <Button type="button" variant="outline" className={TOUCH} asChild>
                                <a href={`/hospitality-link/f/${full.token}`} target="_blank" rel="noreferrer">
                                    <ExternalLink aria-hidden /> {t("invoice.page")}
                                </a>
                            </Button>
                            <Button type="button" className={TOUCH} data-primary-action onClick={() => void again(full)}>
                                <Printer aria-hidden /> {t("invoice.print")}
                            </Button>
                        </>
                    ) : invoices !== undefined && !failure ? (
                        <Button type="submit" form="invoice-form" className={TOUCH} data-primary-action aria-disabled={busy}>
                            {busy ? t("invoice.issuing") : t("invoice.issue")}
                        </Button>
                    ) : null}
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

/**
 * The invoice offered right after paying (the venue's drawer settings turn it
 * on per way to pay): `offer` opens the same dialog as the paid check's
 * "Invoice" button; render `dialog` once on the screen.
 */
export function useInvoiceOffer() {
    const [open, setOpen] = useState<{ orderId: string; ticketNo: string | null } | null>(null);
    return {
        dialog: open ? <InvoiceDialog orderId={open.orderId} ticketNo={open.ticketNo} onClose={() => setOpen(null)} /> : null,
        offer: (orderId: string, ticketNo: string | null) => setOpen({ orderId, ticketNo })
    };
}
