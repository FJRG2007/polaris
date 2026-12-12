/**
 * Checking a pasted message receipt for the signed-in account.
 *
 * One answer for everything that is not a receipt this Polaris made for this
 * account - forged, tampered, cut short, sealed for somebody else, under a key
 * long gone - so the screen can never be used to learn which of those it was,
 * or whether a token belongs to another account. Nothing is stored: the token
 * says everything, and the account's own addresses are read only to say which
 * one it went to, masked.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { receiptKeyFor } from "./keys";
import { maskEmail, maskPhone } from "@polaris/core";
import * as seal from "./seal";
import { timingSafeEqual } from "node:crypto";

/** What the screen shows. `recipient` is null when the address is no longer on the account. */
export type ReceiptVerdict =
    | { readonly valid: false }
    | {
          readonly valid: true;
          readonly kind: seal.ReceiptKind;
          readonly channel: seal.ReceiptChannel;
          readonly issuedAt: string;
          readonly recipient: string | null;
          readonly ref: string;
      };

const INVALID: ReceiptVerdict = { valid: false };

/** How many of each kind of address are compared: more than an account holds in practice. */
const CANDIDATE_LIMIT = 50;

/** Every address the account has, as the sender used it, with the masked form to show. */
async function candidates(accountId: string): Promise<Array<{ address: string; masked: string }>> {
    const [user, emails, phones, telegram, destinations] = await Promise.all([
        prisma.user.findUnique({ where: { id: accountId }, select: { email: true } }),
        prisma.userEmail.findMany({
            where: { userId: accountId },
            select: { email: true },
            take: CANDIDATE_LIMIT
        }),
        prisma.userPhone.findMany({
            where: { userId: accountId },
            select: { phone: true },
            take: CANDIDATE_LIMIT
        }),
        prisma.userTelegram.findUnique({
            where: { userId: accountId },
            select: { chatId: true, username: true }
        }),
        prisma.notificationDestination.findMany({
            where: { userId: accountId },
            select: { id: true, targetHint: true },
            take: CANDIDATE_LIMIT
        })
    ]);
    return [
        ...(user?.email ? [{ address: user.email, masked: maskEmail(user.email) }] : []),
        ...emails.map((row) => ({ address: row.email, masked: maskEmail(row.email) })),
        ...phones.map((row) => ({ address: row.phone, masked: maskPhone(row.phone) })),
        ...(telegram?.chatId
            ? [
                  {
                      address: telegram.chatId,
                      masked: telegram.username
                          ? `@${telegram.username}`
                          : maskPhone(telegram.chatId)
                  }
              ]
            : []),
        ...destinations.map((row) => ({
            address: seal.destinationRecipient(row.id),
            masked: row.targetHint
        })),
        { address: seal.PUSH_RECIPIENT, masked: "" }
    ];
}

/** The masked address a recipient tag stands for, or null when none of the account's matches. */
async function recipientFor(
    key: seal.ReceiptKey,
    accountId: string,
    tag: Buffer
): Promise<string | null> {
    for (const candidate of await candidates(accountId)) {
        if (timingSafeEqual(seal.recipientTagFor(key, candidate.address), tag))
            return candidate.masked;
    }
    return null;
}

/** Check one pasted receipt for one account. Never throws. */
export async function verifyReceipt(accountId: string, pasted: string): Promise<ReceiptVerdict> {
    try {
        const token = seal.extractReceipt(pasted);
        const kid = token ? seal.receiptKid(token) : null;
        if (!token || kid === null) return INVALID;
        const key = await receiptKeyFor(kid);
        if (!key) return INVALID;
        const opened = seal.openReceipt(key, token);
        if (!opened || !seal.receiptIsFor(key, opened, accountId)) return INVALID;
        return {
            valid: true,
            kind: opened.kind,
            channel: opened.channel,
            issuedAt: opened.issuedAt.toISOString(),
            recipient: await recipientFor(key, accountId, opened.recipientTag),
            ref: opened.ref
        };
    } catch (error) {
        console.error(
            "polaris: could not check a message receipt:",
            error instanceof Error ? error.message : error
        );
        return INVALID;
    }
}
