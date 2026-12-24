/**
 * Putting a receipt on an outbound message: the one call every channel's send
 * path makes before it hands the message to a provider.
 *
 * Never throws and never blocks a send. A receipt is evidence for later; a
 * message that cannot carry one - no key volume, an unreadable locale - goes
 * out exactly as it would have before.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { currentReceiptKey } from "./keys";
import { displayReceipt } from "./format";
import { appBaseUrl } from "@/lib/domain-service";
import type { EmailMessage } from "@/lib/mail/types";
import { wordsFor } from "@/lib/notifications/notice-words";
import {
    groupedReceipt,
    sealReceipt,
    withReceiptLine,
    type ReceiptChannel,
    type ReceiptInput,
    type ReceiptKind
} from "./seal";

/**
 * What a send path knows about the message it is about to send. Null for a mail
 * that carries words somebody else chose (a shared item's note, an organizer's
 * event, an organization's name): a receipt would vouch for them, so it goes
 * out without one even when the address belongs to an account.
 */
export type ReceiptRequest = {
    /** The account it is for. Left out for mail, it is looked up by the address. */
    readonly accountId?: string | null;
    readonly kind: ReceiptKind;
    readonly ref?: string;
} | null;

/**
 * What a text send path passes: the account the message is for. Null only
 * where the recipient is not an account (a booking page's guest), and then the
 * message goes out without a receipt because nobody could sign in to check it.
 */
export type TextReceipt = {
    readonly accountId: string;
    readonly kind: ReceiptKind;
    readonly ref?: string;
    /** The address as the account knows it, when that is not the raw one sent to
     *  (a notification destination, known by its id rather than its webhook URL). */
    readonly recipient?: string;
} | null;

/** The header a receipt travels in on mail, beside the footer. */
export const RECEIPT_HEADER = "X-Polaris-Receipt";

/**
 * The most text each channel takes in one message. The receipt line is kept
 * whole and the message's own text is cut to make room, so the receipt is
 * never the part a provider truncates.
 */
export const CHANNEL_TEXT_LIMITS: Record<Exclude<ReceiptChannel, "email" | "webhook">, number> = {
    // The most a single send takes at the SMS provider, split into segments by it.
    sms: 1600,
    whatsapp: 4096,
    telegram: 4096,
    discord: 2000,
    slack: 3000,
    teams: 4000
};

/** Seal a receipt, or null when there is no key to seal it with. */
export async function issueReceipt(input: ReceiptInput): Promise<string | null> {
    try {
        const key = await currentReceiptKey();
        return key ? sealReceipt(key, input) : null;
    } catch (error) {
        console.error(
            "polaris: could not seal a message receipt:",
            error instanceof Error ? error.message : error
        );
        return null;
    }
}

/** The receipt line in the reader's words. The grouped form on SMS, where it may be read off a screen. */
export async function receiptLine(
    accountId: string,
    channel: ReceiptChannel,
    token: string
): Promise<string> {
    const shown = channel === "sms" ? groupedReceipt(token) : displayReceipt(token);
    try {
        return (await wordsFor(accountId, "notices"))("receipt.line", { token: shown });
    } catch {
        return `Receipt: ${shown}`; // i18n-ignore the fallback when the reader's words cannot be loaded
    }
}

/**
 * A text message with its receipt line, for every channel that carries plain
 * text (SMS, WhatsApp, Telegram, Discord, Slack, Teams). Unchanged when no
 * receipt could be made.
 */
export async function stampText(
    receipt: TextReceipt,
    target: { channel: keyof typeof CHANNEL_TEXT_LIMITS; recipient: string },
    text: string
): Promise<string> {
    if (!receipt) return text;
    const request = {
        ...receipt,
        channel: target.channel,
        recipient: receipt.recipient ?? target.recipient
    };
    const token = await issueReceipt(request);
    if (!token) return text;
    return withReceiptLine(
        text,
        await receiptLine(request.accountId, request.channel, token),
        CHANNEL_TEXT_LIMITS[request.channel]
    );
}

/** The account an address belongs to: its sign-in address or one it added. */
async function accountByAddress(address: string): Promise<string | null> {
    const email = address.trim().toLowerCase();
    if (!email) return null;
    const user = await prisma.user.findFirst({ where: { email }, select: { id: true } });
    if (user) return user.id;
    const added = await prisma.userEmail.findUnique({ where: { email }, select: { userId: true } });
    return added?.userId ?? null;
}

function escapeHtml(value: string): string {
    return value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

/**
 * A mail with its receipt: a footer in the text and HTML copies, and the same
 * token in a header. The link to check it puts the token after `#`, so it is
 * never sent to the server or written to an access log by opening it.
 *
 * Mail to an address no account holds (an invitation, a guest) goes out
 * unchanged: nobody could sign in to check it.
 */
export async function stampEmail(
    message: EmailMessage,
    request: ReceiptRequest
): Promise<EmailMessage> {
    if (!request) return message;
    try {
        const accountId = request.accountId ?? (await accountByAddress(message.to));
        if (!accountId) return message;
        const token = await issueReceipt({
            accountId,
            channel: "email",
            kind: request.kind,
            recipient: message.to,
            ref: request.ref
        });
        if (!token) return message;
        const [t, base] = await Promise.all([wordsFor(accountId, "notices"), appBaseUrl()]);
        const shown = displayReceipt(token);
        const url = `${base.replace(/\/+$/, "")}/account/security#receipt=${shown}`;
        const line = t("receipt.mailLine", { token: shown });
        const check = t("receipt.mailCheck", { url });
        const link = `<a href="${escapeHtml(url)}" style="color:#6b7280">${escapeHtml(t("receipt.mailCheckLink"))}</a>`;
        const footer = `<p style="margin-top:24px;font-size:12px;color:#6b7280">${escapeHtml(line)}<br>${link}</p>`;
        const html = message.html
            ? /<\/body>/i.test(message.html)
                ? message.html.replace(/<\/body>/i, () => `${footer}</body>`)
                : `${message.html}${footer}`
            : undefined;
        return {
            ...message,
            text: `${message.text}\n\n--\n${line}\n${check}`,
            ...(html ? { html } : {}),
            headers: { ...message.headers, [RECEIPT_HEADER]: shown }
        };
    } catch (error) {
        console.error(
            "polaris: could not put a receipt on a mail:",
            error instanceof Error ? error.message : error
        );
        return message;
    }
}
