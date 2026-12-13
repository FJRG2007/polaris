/**
 * The message receipt envelope: what a token carries, that it opens only for
 * the account it was sealed for and only under the key that made it, and that
 * every channel can carry it whole inside its own length limit.
 */

import { randomBytes } from "node:crypto";
import * as seal from "@/lib/receipts/seal";
import { describe, expect, it } from "vitest";

const key: seal.ReceiptKey = { kid: 700, secret: randomBytes(32) };
const nextKey: seal.ReceiptKey = { kid: 701, secret: randomBytes(32) };

const input: seal.ReceiptInput = {
    accountId: "0190f0c4-0000-7000-8000-000000000001",
    channel: "email",
    kind: "two-factor",
    recipient: "Someone@Example.test",
    ref: "deploy.failed",
    issuedAt: new Date("2026-12-01T10:00:00Z")
};

/** Flip one character of the token to another in the alphabet. */
function flip(token: string, at: number): string {
    const swapped = token[at] === "A" ? "B" : "A";
    return `${token.slice(0, at)}${swapped}${token.slice(at + 1)}`;
}

describe("a sealed receipt", () => {
    it("is compact, url-safe and opens to what was sealed", () => {
        const token = seal.sealReceipt(key, input);
        expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
        expect(token).toHaveLength(seal.RECEIPT_LENGTH);
        expect(seal.RECEIPT_LENGTH).toBeLessThanOrEqual(90);

        const opened = seal.openReceipt(key, token);
        expect(opened).not.toBeNull();
        expect(opened?.channel).toBe("email");
        expect(opened?.kind).toBe("two-factor");
        expect(opened?.issuedAt.toISOString()).toBe("2026-12-01T10:00:00.000Z");
        expect(opened?.ref).toMatch(/^[0-9A-F]{6}$/);
        expect(seal.receiptIsFor(key, opened!, input.accountId)).toBe(true);
        expect(opened?.recipientTag.equals(seal.recipientTagFor(key, "someone@example.test"))).toBe(
            true
        );
    });

    it("names neither the account nor the address in its bytes", () => {
        const bytes = Buffer.from(seal.sealReceipt(key, input), "base64url").toString("latin1");
        expect(bytes).not.toContain("someone");
        expect(bytes).not.toContain(input.accountId);
    });

    it("is different every time, even for the same message", () => {
        expect(seal.sealReceipt(key, input)).not.toBe(seal.sealReceipt(key, input));
    });

    it("refuses any single changed character", () => {
        const token = seal.sealReceipt(key, input);
        // Past the version and kid, which are checked before anything opens.
        for (let at = 4; at < token.length - 1; at += 3) {
            expect(seal.openReceipt(key, flip(token, at))).toBeNull();
        }
    });

    it("refuses a token cut short or grown", () => {
        const token = seal.sealReceipt(key, input);
        expect(seal.openReceipt(key, token.slice(0, -1))).toBeNull();
        expect(seal.openReceipt(key, `${token}A`)).toBeNull();
        expect(seal.receiptKid("not a receipt")).toBeNull();
    });

    it("does not open for another account", () => {
        const opened = seal.openReceipt(key, seal.sealReceipt(key, input))!;
        expect(seal.receiptIsFor(key, opened, "0190f0c4-0000-7000-8000-000000000002")).toBe(false);
    });

    it("does not open under another key, even one given the same id", () => {
        const token = seal.sealReceipt(key, input);
        expect(seal.openReceipt({ kid: key.kid, secret: randomBytes(32) }, token)).toBeNull();
        expect(seal.openReceipt(nextKey, token)).toBeNull();
    });

    it("names the key it was sealed with, so an old one still opens it after rotation", () => {
        const old = seal.sealReceipt(key, input);
        const fresh = seal.sealReceipt(nextKey, input);
        expect(seal.receiptKid(old)).toBe(700);
        expect(seal.receiptKid(fresh)).toBe(701);
        expect(seal.openReceipt(key, old)).not.toBeNull();
        expect(seal.openReceipt(nextKey, fresh)).not.toBeNull();
    });

    it("carries every channel and kind", () => {
        for (const channel of seal.RECEIPT_CHANNELS) {
            for (const kind of seal.RECEIPT_KINDS) {
                const opened = seal.openReceipt(
                    key,
                    seal.sealReceipt(key, { ...input, channel, kind })
                );
                expect([opened?.channel, opened?.kind]).toEqual([channel, kind]);
            }
        }
    });
});

describe("a pasted receipt", () => {
    const token = seal.sealReceipt(key, input);

    it("is found in every form a message shows it in", () => {
        expect(seal.extractReceipt(token)).toBe(token);
        expect(seal.extractReceipt(`  ${token}\n`)).toBe(token);
        expect(seal.extractReceipt(seal.groupedReceipt(token))).toBe(token);
        expect(seal.extractReceipt(`Receipt: ${seal.groupedReceipt(token)}`)).toBe(token);
        expect(
            seal.extractReceipt(`https://polaris.example.test/account/security#receipt=${token}`)
        ).toBe(token);
    });

    it("is nothing when it is not a whole token", () => {
        expect(seal.extractReceipt("")).toBeNull();
        expect(seal.extractReceipt(token.slice(0, 40))).toBeNull();
        expect(seal.extractReceipt("x".repeat(5_000))).toBeNull();
    });
});

describe("recipient addresses", () => {
    it("match however the address was written", () => {
        expect(seal.normalizeRecipient(" Someone@Example.TEST ")).toBe("someone@example.test");
        expect(seal.normalizeRecipient("+34 600 11-22-33")).toBe("34600112233");
        expect(seal.normalizeRecipient("34600112233@c.us")).toBe("34600112233");
        expect(seal.normalizeRecipient("34600112233@s.whatsapp.net")).toBe("34600112233");
        expect(
            seal
                .recipientTagFor(key, "34600112233@c.us")
                .equals(seal.recipientTagFor(key, "+34600112233"))
        ).toBe(true);
        expect(
            seal
                .recipientTagFor(key, "+34 600 112 233")
                .equals(seal.recipientTagFor(key, "+34600112233"))
        ).toBe(true);
    });
});

describe("the receipt line in each channel", () => {
    const token = seal.sealReceipt(key, input);
    const limits = {
        sms: 1600,
        whatsapp: 4096,
        telegram: 4096,
        discord: 2000,
        slack: 3000,
        teams: 4000
    };

    it("keeps the grouped SMS form in characters every phone sends as plain text", () => {
        const line = `Receipt: ${seal.groupedReceipt(token)}`;
        expect(line.length).toBeLessThanOrEqual(112);
        // The GSM 03.38 basic set holds every character of base64url and a space.
        expect(line).toMatch(/^[A-Za-z0-9 :_-]+$/);
    });

    it("fits inside every channel's limit, cutting the message and never the receipt", () => {
        for (const [channel, limit] of Object.entries(limits)) {
            const line = `Receipt: ${channel === "sms" ? seal.groupedReceipt(token) : token}`;
            const stamped = seal.withReceiptLine("x".repeat(limit + 500), line, limit);
            expect(stamped.length).toBeLessThanOrEqual(limit);
            expect(stamped.endsWith(line)).toBe(true);
            expect(seal.extractReceipt(stamped.slice(stamped.lastIndexOf("Receipt:")))).toBe(token);
        }
    });

    it("leaves a short message whole", () => {
        expect(seal.withReceiptLine("Your code is 123456", "Receipt: abc", 1600)).toBe(
            "Your code is 123456\n\nReceipt: abc"
        );
    });
});
