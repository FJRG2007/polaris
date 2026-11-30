/**
 * `/hospitality-link/r/<token>`: the receipt a customer opens from the QR on
 * the paper. No sign-in: the token is the only key, and it opens one paid
 * check's receipt and nothing else. Limited per address, since anybody can ask.
 *
 * A takeaway's receipt leads with its number and whether it is ready
 * (`pickup-status`), which is how the guest hears it is ready: the QR on the
 * paper they were handed when they paid.
 *
 * Under the receipt the customer may ask for a full invoice of the check
 * (`invoice-request`) while the venue still takes requests, or open the one
 * already issued.
 */

import { cn } from "@polaris/ui";
import { host } from "@polaris/app-host";
import { hospitalityT } from "../lib/i18n";
import { PrintPageButton } from "./print-page-button";
import { readReceiptLayout, type ReceiptBlock } from "../lib/printing";
import { pickupStatus } from "../lib/pickup-push";
import { receiptLoyalty } from "../lib/loyalty";
import { PickupStatus, type PickupWords } from "./pickup-status";
import { invoiceOffer } from "../lib/invoices";
import { InvoiceRequest, type InvoiceRequestWords } from "./invoice-request";
import { customerWords } from "./invoice-words";
import type { HospitalityTranslator } from "../lib/i18n";

/** Receipt pages one address may open per minute: a phone opens one, maybe twice. */
const PER_MINUTE = 30;

async function allowed(): Promise<boolean> {
    const ip = (await host.requestContext.clientIp()) ?? "unknown";
    return (await host.rateLimitService.rateLimit(`hospitality.receipt:${ip}`, PER_MINUTE, 60_000)).ok;
}

export async function ReceiptPage({ token }: { token: string }) {
    const t = await hospitalityT();
    if (!(await allowed())) return <Gone title={t("receipt.slowTitle")} body={t("receipt.slow")} />;
    const blocks = await readReceiptLayout(token);
    if (!blocks) return <Gone title={t("receipt.goneTitle")} body={t("receipt.gone")} />;
    const [pickup, offer, locale, loyalty] = await Promise.all([pickupStatus(token), invoiceOffer(token), host.i18nRequest.getLocale(), receiptLoyalty(token).catch(() => null)]);
    // The key is only needed while there is something left to be told. A dashboard
    // older than host API 1.4 has no webPush: the page then offers keep-open only.
    const vapidKey = pickup && pickup.state !== "collected" ? await (host.webPush?.vapidPublicKey() ?? Promise.resolve(null)).catch(() => null) : null;
    const words: PickupWords | null = pickup
        ? {
              number: t("guestPickup.number"),
              preparing: t("guestPickup.preparing"),
              preparingHint: t("guestPickup.preparingHint"),
              ready: t("guestPickup.ready"),
              readyHint: t("guestPickup.readyHint"),
              collected: t("guestPickup.collected"),
              notify: t("guestPickup.notify"),
              notifyOn: t("guestPickup.notifyOn"),
              notifyOff: t("guestPickup.notifyOff"),
              keepOpen: t("guestPickup.keepOpen"),
              blocked: t("guestPickup.blocked"),
              failed: t("guestPickup.failed"),
              readyTitle: t("guestPickup.readyTitle", { no: `#${pickup.no}` })
          }
        : null;
    return (
        <main className="flex min-h-dvh justify-center bg-muted/40 px-4 py-6 print:bg-background print:p-0">
            <div className="flex w-full max-w-sm min-w-0 flex-col gap-4">
                <h1 className="sr-only">{t("receipt.title")}</h1>
                {pickup && words ? <PickupStatus token={token} initial={pickup} vapidKey={vapidKey} words={words} /> : null}
                <article className="min-w-0 rounded-lg border bg-background p-4 font-mono text-sm shadow-sm print:border-0 print:shadow-none">
                    {blocks.map((block, index) => <Block key={index} block={block} />)}
                </article>
                {/* The check had a customer: their card's balance, now that this check counted. */}
                {loyalty ? (
                    <section className="flex min-w-0 flex-col items-center gap-1 rounded-lg border bg-background p-4 text-center" data-testid="receipt-loyalty">
                        <p className="text-base font-semibold">
                            {loyalty.unit === "points" ? t("loyalty.yourPoints", { count: loyalty.balance }) : t("loyalty.yourStamps", { count: loyalty.balance, target: loyalty.target })}
                        </p>
                        {loyalty.cardToken ? (
                            <a className="text-sm underline print:hidden" href={`/hospitality-link/c/${loyalty.cardToken}`}>
                                {t("card.open")}
                            </a>
                        ) : null}
                    </section>
                ) : null}
                <div className="flex justify-center">
                    <PrintPageButton label={t("receipt.print")} />
                </div>
                {offer?.token ? (
                    <a className="inline-flex min-h-11 items-center justify-center rounded-md border bg-background px-4 text-sm font-medium underline-offset-4 hover:underline print:hidden" href={`/hospitality-link/f/${offer.token}`}>
                        {t("invoice.request.view", { number: offer.number ?? "" })}
                    </a>
                ) : offer?.open && offer.until ? (
                    <InvoiceRequest token={token} locale={locale} words={requestWords(t, format(offer.until, locale))} />
                ) : null}
            </div>
        </main>
    );
}

/** "2026-12-31" as the reader writes a date. */
function format(day: string, locale: string): string {
    return new Intl.DateTimeFormat(locale, { dateStyle: "long", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));
}

function requestWords(t: HospitalityTranslator, until: string): InvoiceRequestWords {
    return {
        title: t("invoice.request.title"),
        hint: t("invoice.request.hint", { day: until }),
        open: t("invoice.request.open"),
        send: t("invoice.request.send"),
        sending: t("invoice.request.sending"),
        failed: t("invoice.request.failed"),
        fields: customerWords(t)
    };
}

function Block({ block }: { block: ReceiptBlock }) {
    const big = "size" in block && (block.size === "large" || block.size === "tall" || block.size === "wide");
    switch (block.type) {
        case "rule":
            return <hr className="my-2 border-dashed" />;
        case "feed":
            return <div aria-hidden className="h-3" />;
        case "text":
            return (
                <p className={cn("break-words whitespace-pre-wrap", block.align === "center" && "text-center", block.align === "right" && "text-end", block.bold && "font-bold", big && "text-lg")}>
                    {block.text}
                </p>
            );
        case "row":
            return (
                <div className={cn("flex min-w-0 items-baseline gap-3", block.bold && "font-bold", big && "text-lg")}>
                    <span className="min-w-0 flex-1 break-words whitespace-pre-wrap">{block.left}</span>
                    <span className="shrink-0 tabular-nums">{block.right}</span>
                </div>
            );
    }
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
