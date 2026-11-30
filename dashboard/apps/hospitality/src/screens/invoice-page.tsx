/**
 * `/hospitality-link/f/<token>`: a full (or rectifying) invoice as an A4 page,
 * to print or save as PDF from the browser. Opened by the customer right after
 * asking for it from the receipt, and by the till from the paid check. No
 * sign-in: the token is the only key, and it opens that one invoice. Limited
 * per address, since anybody can ask.
 */

import { cn } from "@polaris/ui";
import { host } from "@polaris/app-host";
import { hospitalityT, type HospitalityTranslator } from "../lib/i18n";
import { invoicePage } from "../lib/invoices";
import { PrintPageButton } from "./print-page-button";
import { customerLines, lineName, type InvoiceView } from "../model/invoices";

/** Invoice pages one address may open per minute. */
const PER_MINUTE = 30;

/** The paper the browser prints it on. */
const PAGE_CSS = "@page { size: A4; margin: 14mm; }";

async function allowed(): Promise<boolean> {
    const ip = (await host.requestContext.clientIp()) ?? "unknown";
    return (await host.rateLimitService.rateLimit(`hospitality.invoice-page:${ip}`, PER_MINUTE, 60_000)).ok;
}

export async function InvoicePage({ token }: { token: string }) {
    const t = await hospitalityT();
    if (!(await allowed())) return <Gone title={t("receipt.slowTitle")} body={t("receipt.slow")} />;
    const found = await invoicePage(token);
    if (!found) return <Gone title={t("invoice.doc.goneTitle")} body={t("invoice.doc.gone")} />;
    const locale = await host.i18nRequest.getLocale();
    return <InvoiceSheet invoice={found.invoice} zone={found.zone} locale={locale} t={t} />;
}

export function InvoiceSheet({ invoice, zone, locale, t }: { invoice: InvoiceView; zone: string; locale: string; t: HospitalityTranslator }) {
    const money = (cents: number) => new Intl.NumberFormat(locale, { style: "currency", currency: invoice.currency }).format(cents / 100);
    const rate = (bp: number) => new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 2 }).format(bp / 10_000);
    const date = new Intl.DateTimeFormat(locale, { dateStyle: "long", timeZone: zone }).format(new Date(invoice.issuedAt));
    const s = invoice.seller;
    const words = { givenBack: t("invoice.doc.givenBack") };
    const cell = "px-2 py-1.5";
    return (
        <main className="flex min-h-dvh justify-center bg-muted/40 px-4 py-6 print:block print:bg-background print:p-0">
            <style>{PAGE_CSS}</style>
            <div className="flex w-full max-w-3xl min-w-0 flex-col gap-4">
                <article className="flex min-w-0 flex-col gap-6 rounded-lg border bg-background p-6 text-sm shadow-sm print:border-0 print:p-0 print:shadow-none" data-invoice={invoice.number}>
                    <header className="flex min-w-0 flex-wrap items-start justify-between gap-4">
                        <div className="flex min-w-0 flex-col gap-0.5">
                            <span className="text-xs text-muted-foreground">{t("invoice.doc.seller")}</span>
                            <span className="break-words text-base font-semibold">{s.businessName || s.name}</span>
                            {s.businessName && s.businessName !== s.name ? <span className="break-words">{s.name}</span> : null}
                            {s.taxId ? <span>{t("invoice.doc.taxId")}: {s.taxId}</span> : null}
                            {s.address.split("\n").filter((l) => l.trim()).map((l, i) => <span key={i} className="break-words">{l}</span>)}
                        </div>
                        <div className="flex min-w-0 flex-col gap-0.5 text-end">
                            <h1 className="text-xl font-bold tracking-wide">{invoice.kind === "full" ? t("invoice.doc.fullTitle") : t("invoice.doc.rectifyingTitle")}</h1>
                            <span>{t("invoice.doc.number")}: <strong className="tabular-nums">{invoice.number}</strong></span>
                            <span>{t("invoice.doc.date")}: {date}</span>
                            {invoice.kind === "full" && invoice.replacesTicketNo ? <span>{t("invoice.doc.replaces")}: {invoice.replacesTicketNo}</span> : null}
                            {invoice.kind === "rectifying" && invoice.correctsNumber ? <span>{t("invoice.doc.rectifies")}: {invoice.correctsNumber}</span> : null}
                        </div>
                    </header>
                    <section className="flex min-w-0 flex-col gap-0.5 rounded-md border p-3">
                        <span className="text-xs text-muted-foreground">{t("invoice.doc.customer")}</span>
                        <span className="break-words font-semibold">{invoice.customer.name}</span>
                        <span>{t("invoice.doc.taxId")}: {invoice.customer.taxId}</span>
                        {customerLines(invoice.customer).map((l, i) => <span key={i} className="break-words">{l}</span>)}
                    </section>
                    <div className="min-w-0 overflow-x-auto">
                        <table className="w-full min-w-[32rem] border-collapse">
                            <thead>
                                <tr className="border-b text-start text-xs text-muted-foreground">
                                    <th className={cn(cell, "text-end font-medium")}>{t("invoice.doc.qty")}</th>
                                    <th className={cn(cell, "text-start font-medium")}>{t("invoice.doc.description")}</th>
                                    <th className={cn(cell, "text-end font-medium")}>{t("invoice.doc.rate")}</th>
                                    <th className={cn(cell, "text-end font-medium")}>{t("invoice.doc.unitNet")}</th>
                                    <th className={cn(cell, "text-end font-medium")}>{t("invoice.doc.amount")}</th>
                                </tr>
                            </thead>
                            <tbody>
                                {invoice.lines.map((l, i) => (
                                    <tr key={i} className="border-b border-border/60">
                                        <td className={cn(cell, "text-end tabular-nums")}>{l.quantity}</td>
                                        <td className={cn(cell, "break-words")}>{lineName(l, words)}</td>
                                        <td className={cn(cell, "text-end tabular-nums")}>{rate(l.taxRateBp)}</td>
                                        <td className={cn(cell, "text-end tabular-nums")}>{money(l.unitNet)}</td>
                                        <td className={cn(cell, "text-end tabular-nums")}>{money(l.total)}</td>
                                    </tr>
                                ))}
                                {invoice.adjustments.map((a, i) => (
                                    <tr key={`a${i}`} className="border-b border-border/60">
                                        <td className={cell} />
                                        <td className={cn(cell, "break-words")} colSpan={3}>{a.label || (a.kind === "discount" ? t("print.order.discount") : t("order.service"))}</td>
                                        <td className={cn(cell, "text-end tabular-nums")}>{money(a.amount)}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                    <section className="flex min-w-0 flex-col items-end gap-2">
                        <h2 className="text-xs font-medium text-muted-foreground">{t("invoice.doc.byRate")}</h2>
                        <div className="min-w-0 max-w-full overflow-x-auto">
                            <table className="border-collapse">
                                <thead>
                                    <tr className="border-b text-xs text-muted-foreground">
                                        <th className={cn(cell, "text-end font-medium")}>{t("invoice.doc.rate")}</th>
                                        <th className={cn(cell, "text-end font-medium")}>{t("invoice.doc.base")}</th>
                                        <th className={cn(cell, "text-end font-medium")}>{t("invoice.doc.taxAmount")}</th>
                                        <th className={cn(cell, "text-end font-medium")}>{t("invoice.doc.total")}</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {invoice.taxes.map((x) => (
                                        <tr key={x.rateBp} className="border-b border-border/60">
                                            <td className={cn(cell, "text-end tabular-nums")}>{rate(x.rateBp)}</td>
                                            <td className={cn(cell, "text-end tabular-nums")}>{money(x.base)}</td>
                                            <td className={cn(cell, "text-end tabular-nums")}>{money(x.amount)}</td>
                                            <td className={cn(cell, "text-end tabular-nums")}>{money(x.base + x.amount)}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                        <p className="flex min-w-0 items-baseline gap-4 text-lg font-bold">
                            <span>{t("invoice.doc.total")}</span>
                            <span className="tabular-nums" data-invoice-total>{money(invoice.total)}</span>
                        </p>
                    </section>
                </article>
                <div className="flex justify-center">
                    <PrintPageButton label={t("invoice.doc.printPdf")} />
                </div>
            </div>
        </main>
    );
}

function Gone({ title, body }: { title: string; body: string }) {
    return (
        <main className="flex min-h-dvh items-center justify-center bg-background px-4">
            <div className="flex max-w-sm min-w-0 flex-col gap-2 text-center">
                <h1 className="text-lg font-semibold">{title}</h1>
                <p className="text-sm text-muted-foreground">{body}</p>
            </div>
        </main>
    );
}
