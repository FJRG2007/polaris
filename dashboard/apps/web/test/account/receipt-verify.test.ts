/**
 * Account > Security > "Verify a message", end to end through its action: a
 * receipt sealed by the real send path's key, pasted back by the signed-in
 * account, reads as sent by Polaris with the masked address it went to; every
 * other token - forged, altered, another account's, under an unknown key -
 * gets one identical answer, and checking is throttled.
 */

import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtemp } from "node:fs/promises";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ME = "0190f0c4-0000-7000-8000-00000000000a";
const SOMEONE_ELSE = "0190f0c4-0000-7000-8000-00000000000b";
const rateLimit = vi.fn(async () => ({ ok: true, retryAfterMs: 0 }));

vi.mock("@/lib/session", () => ({ requireUser: async () => ({ id: ME }) }));
vi.mock("@/lib/rate-limit-service", () => ({ rateLimit }));
vi.mock("@/lib/i18n/request", () => ({
    getTranslations: async () => (key: string, values?: Record<string, unknown>) =>
        values ? `${key} ${JSON.stringify(values)}` : key
}));
vi.mock("@/lib/domain-service", () => ({
    appBaseUrl: async () => "https://polaris.example.test/"
}));
vi.mock("@polaris/db", () => ({
    prisma: {
        user: {
            findUnique: async () => ({ email: "owner@example.test" }),
            findFirst: async () => null
        },
        userEmail: {
            findMany: async () => [{ email: "second@example.test" }],
            findUnique: async () => null
        },
        userPhone: { findMany: async () => [{ phone: "+34600112233" }] },
        userTelegram: { findUnique: async () => null },
        notificationDestination: {
            findMany: async () => [{ id: "dest-1", targetHint: "hooks.example.test/..." }]
        }
    }
}));

process.env.POLARIS_RECEIPT_KEY_DIR = await mkdtemp(join(tmpdir(), "polaris-receipt-verify-"));

const { issueReceipt, stampEmail, RECEIPT_HEADER } = await import("@/lib/receipts/stamp");
const { verifyReceiptAction } = await import("@/app/(app)/account/security/receipt-actions");
const { groupedReceipt, destinationRecipient, sealReceipt } = await import("@/lib/receipts/seal");
const { randomBytes } = await import("node:crypto");
const { receiptPeriod } = await import("@/lib/receipts/keys");
const { prisma } = await import("@polaris/db");

beforeEach(() => {
    rateLimit.mockClear();
    rateLimit.mockResolvedValue({ ok: true, retryAfterMs: 0 });
});

describe("verifying a message receipt", () => {
    it("confirms one of this account's own, with the masked address it went to", async () => {
        const token = (await issueReceipt({
            accountId: ME,
            channel: "email",
            kind: "two-factor",
            recipient: "Owner@Example.test"
        }))!;
        const verdict = await verifyReceiptAction(`Message receipt: ${token}`);
        expect(verdict).toMatchObject({
            valid: true,
            kind: "two-factor",
            channel: "email",
            recipient: "ow***@example.test"
        });
        expect(rateLimit).toHaveBeenCalledWith(
            `receipt-check:${ME}`,
            expect.any(Number),
            expect.any(Number)
        );
    });

    it("reads the grouped form a text message shows", async () => {
        const token = (await issueReceipt({
            accountId: ME,
            channel: "sms",
            kind: "verification",
            recipient: "+34 600 112 233"
        }))!;
        expect(await verifyReceiptAction(groupedReceipt(token))).toMatchObject({
            valid: true,
            channel: "sms",
            recipient: "+34*******33"
        });
    });

    it("names a destination by what the account sees of it", async () => {
        const token = (await issueReceipt({
            accountId: ME,
            channel: "slack",
            kind: "notification",
            recipient: destinationRecipient("dest-1")
        }))!;
        expect(await verifyReceiptAction(token)).toMatchObject({
            valid: true,
            recipient: "hooks.example.test/..."
        });
    });

    it("says when the address is no longer on the account rather than guessing one", async () => {
        const token = (await issueReceipt({
            accountId: ME,
            channel: "email",
            kind: "security",
            recipient: "old@example.test"
        }))!;
        expect(await verifyReceiptAction(token)).toMatchObject({ valid: true, recipient: null });
    });

    it("gives forged, altered, other-account and unknown-key tokens the same answer", async () => {
        const mine = (await issueReceipt({
            accountId: ME,
            channel: "email",
            kind: "notification",
            recipient: "owner@example.test"
        }))!;
        const theirs = (await issueReceipt({
            accountId: SOMEONE_ELSE,
            channel: "email",
            kind: "notification",
            recipient: "owner@example.test"
        }))!;
        const altered = `${mine.slice(0, 40)}${mine[40] === "A" ? "B" : "A"}${mine.slice(41)}`;
        const forged = sealReceipt(
            { kid: receiptPeriod(), secret: randomBytes(32) },
            {
                accountId: ME,
                channel: "email",
                kind: "notification",
                recipient: "owner@example.test"
            }
        );
        const unknownKid = sealReceipt(
            { kid: receiptPeriod() - 3, secret: randomBytes(32) },
            {
                accountId: ME,
                channel: "email",
                kind: "notification",
                recipient: "owner@example.test"
            }
        );

        const answers = await Promise.all(
            [theirs, altered, forged, unknownKid, "not a receipt at all"].map((value) =>
                verifyReceiptAction(value)
            )
        );
        for (const answer of answers) expect(answer).toEqual({ valid: false });
    });

    it("confirms the receipt a mail carries, from its header, its footer and its link", async () => {
        const mail = await stampEmail(
            {
                to: "owner@example.test",
                subject: "Your code",
                text: "Code: 123456",
                html: "<html><body><p>Code: 123456</p></body></html>"
            },
            { accountId: ME, kind: "two-factor" }
        );
        const token = mail.headers?.[RECEIPT_HEADER] ?? "";
        expect(mail.text).toContain(token);
        expect(mail.html).toMatch(
            new RegExp(`/account/security#receipt=${token}"[^>]*>[^<]+</a></p></body>`)
        );
        expect(mail.text).toContain(
            `https://polaris.example.test/account/security#receipt=${token}`
        );
        expect(await verifyReceiptAction(mail.text)).toMatchObject({
            valid: true,
            kind: "two-factor",
            channel: "email"
        });
    });

    it("leaves mail to an address no account holds as it was", async () => {
        const message = { to: "guest@example.test", subject: "Invited", text: "Join us" };
        expect(await stampEmail(message, { kind: "invitation" })).toEqual(message);
    });

    it("puts no receipt on a mail carrying somebody else's words, even to an account's own address", async () => {
        const findFirst = prisma.user.findFirst;
        prisma.user.findFirst = (async () => ({ id: ME })) as typeof findFirst;
        try {
            const message = {
                to: "owner@example.test",
                subject: "A task was shared with you",
                text: "Note: open this link"
            };
            expect(await stampEmail(message, null)).toEqual(message);
            expect(
                (await stampEmail(message, { kind: "notification" })).headers?.[RECEIPT_HEADER]
            ).toBeTruthy();
        } finally {
            prisma.user.findFirst = findFirst;
        }
    });

    it("names a WhatsApp code by the number on the account, not the chat id it was sent to", async () => {
        const token = (await issueReceipt({
            accountId: ME,
            channel: "whatsapp",
            kind: "two-factor",
            recipient: "+34600112233"
        }))!;
        expect(await verifyReceiptAction(token)).toMatchObject({
            valid: true,
            recipient: "+34*******33"
        });
    });

    it("refuses an empty paste without spending a check", async () => {
        expect(await verifyReceiptAction("   ")).toEqual({ error: "receipts.errors.empty" });
        expect(rateLimit).not.toHaveBeenCalled();
    });

    it("stops answering once the account has checked too many", async () => {
        rateLimit.mockResolvedValueOnce({ ok: false, retryAfterMs: 120_000 });
        const token = (await issueReceipt({
            accountId: ME,
            channel: "email",
            kind: "notification",
            recipient: "owner@example.test"
        }))!;
        expect(await verifyReceiptAction(token)).toEqual({
            error: 'errors.tooManyAttempts {"minutes":2}'
        });
    });
});
