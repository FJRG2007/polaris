/**
 * A receipt as it is shown and pasted back: with its `plr_` prefix, grouped on
 * SMS, inside a link or a line, and bare for receipts sent before the prefix.
 */

import { describe, expect, it } from "vitest";
import {
    RECEIPT_TOKEN_LENGTH,
    displayReceipt,
    extractReceipt,
    groupedReceipt,
    looksLikeReceipt
} from "@/lib/receipts/format";

// A stand-in of the right length and alphabet, with `plr_` inside it on purpose.
const TOKEN = `AbC-0plr_${"x".repeat(RECEIPT_TOKEN_LENGTH - 9)}`;

describe("receipt format", () => {
    it("shows a receipt with its prefix and reads it back", () => {
        expect(TOKEN).toHaveLength(RECEIPT_TOKEN_LENGTH);
        expect(displayReceipt(TOKEN)).toBe(`plr_${TOKEN}`);
        expect(extractReceipt(displayReceipt(TOKEN))).toBe(TOKEN);
    });

    it("reads the grouped SMS form, a receipt line and a mail link", () => {
        expect(extractReceipt(groupedReceipt(TOKEN))).toBe(TOKEN);
        expect(extractReceipt(`Receipt: ${groupedReceipt(TOKEN)}`)).toBe(TOKEN);
        expect(
            extractReceipt(`https://polaris.example/account/security#receipt=${displayReceipt(TOKEN)}`)
        ).toBe(TOKEN);
    });

    it("still reads receipts sent before the prefix", () => {
        expect(extractReceipt(TOKEN)).toBe(TOKEN);
        expect(extractReceipt(`Receipt: ${TOKEN}`)).toBe(TOKEN);
        expect(extractReceipt(`https://polaris.example/account/security#receipt=${TOKEN}`)).toBe(TOKEN);
    });

    it("refuses what cannot be a receipt, so the check button stays off", () => {
        expect(looksLikeReceipt("")).toBe(false);
        expect(looksLikeReceipt("plr_")).toBe(false);
        expect(looksLikeReceipt(`plr_${TOKEN.slice(1)}`)).toBe(false);
        expect(looksLikeReceipt(`plr_${TOKEN}x`)).toBe(false);
        expect(looksLikeReceipt("hello there")).toBe(false);
        expect(looksLikeReceipt(displayReceipt(TOKEN))).toBe(true);
    });
});
