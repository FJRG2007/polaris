/**
 * A gift card or voucher as a ticket for the till's thermal printer: the
 * venue, what it is worth or gives, its limits, the dates, who it is for, and
 * the code in big type and as a QR. Printed as a "cash-movement" slip: a
 * paper that is not a sale (no ticket number, no VAT), which is what a gift
 * card sold is.
 *
 * Pure: the same card prints the same paper.
 */

import { TICKET_CONTRACT_VERSION, type TicketDocumentInput } from "./print-contract";
import { formatCode, readRules, ruleParts, ruleSentence } from "./gift-cards";

export interface CardPaper {
    readonly kind: string;
    readonly venueName: string;
    readonly currency: string;
    readonly locale: string;
    readonly code: string;
    readonly balance: number;
    readonly label: string;
    readonly recipient: string;
    readonly message: string;
    readonly rules: unknown;
    readonly maxUses: number;
    readonly startsOn: string | null;
    readonly expiresOn: string | null;
}

/** The document, pure: the same card prints the same paper. */
export function cardTicket(card: CardPaper, say: (key: string, values?: Record<string, string | number>) => string): TicketDocumentInput {
    const money = (cents: number) => new Intl.NumberFormat(card.locale, { style: "currency", currency: card.currency }).format(cents / 100);
    const rules = readRules(card.rules);
    const sentences = rules ? ruleParts(rules).map((p) => ruleSentence(p, say, money)) : [];
    const giftCard = card.kind === "giftCard";
    return {
        version: TICKET_CONTRACT_VERSION,
        kind: "cash-movement",
        currency: card.currency,
        locale: card.locale,
        header: [
            { text: card.venueName, bold: true, large: true, align: "center" },
            { text: giftCard ? say("gift.giftCard") : card.label || say("gift.voucher"), bold: true, align: "center" }
        ],
        meta: [
            ...(card.recipient ? [{ label: say("gift.for"), value: card.recipient }] : []),
            ...(card.startsOn ? [{ label: say("gift.from"), value: card.startsOn }] : []),
            { label: say("gift.until"), value: card.expiresOn ?? say("gift.noExpiry") },
            ...(!giftCard && card.maxUses > 1 ? [{ label: say("gift.uses"), value: String(card.maxUses) }] : [])
        ],
        rows: [
            ...(giftCard ? [{ label: say("gift.value"), amount: card.balance, bold: true }] : []),
            ...sentences.map((label) => ({ label }))
        ],
        footer: [
            ...(card.message ? [{ text: card.message, align: "center" as const }] : []),
            { text: formatCode(card.code), bold: true, large: true, align: "center" },
            { text: giftCard ? say("gift.paperGiftCard") : say("gift.paperVoucher"), align: "center" }
        ],
        qr: card.code
    };
}
