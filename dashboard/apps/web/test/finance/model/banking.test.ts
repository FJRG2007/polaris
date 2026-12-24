/**
 * Finance's bank connections without a network: reading a SimpleFIN setup
 * token and access address, and a bridge's answer as movements.
 */

import { describe, expect, it } from "vitest";
import { claimUrlFromToken, parseSimpleFinAccounts, splitAccessUrl } from "@polaris-app/finance/src/model/banking";

describe("SimpleFIN tokens", () => {
    it("reads the claim address from a token and refuses anything but https", () => {
        expect(claimUrlFromToken(btoa("https://bridge.example.test/simplefin/claim/abc"))).toBe("https://bridge.example.test/simplefin/claim/abc");
        expect(claimUrlFromToken(btoa("http://bridge.example.test/claim"))).toBeNull();
        expect(claimUrlFromToken(btoa("https://user:pw@bridge.example.test/claim"))).toBeNull();
        expect(claimUrlFromToken("not a token!")).toBeNull();
    });

    it("splits the credential out of an access address", () => {
        expect(splitAccessUrl("https://us%40er:p%3Ass@bridge.example.test/simplefin/")).toEqual({
            base: "https://bridge.example.test/simplefin",
            authorization: `Basic ${btoa("us@er:p:ss")}`
        });
        expect(splitAccessUrl("https://bridge.example.test/simplefin")).toBeNull();
    });
});

describe("SimpleFIN accounts", () => {
    it("turns posted transactions into lines and leaves pending ones for later", () => {
        const { accounts, errors } = parseSimpleFinAccounts({
            errors: ["Connection to Example Bank may need attention"],
            accounts: [
                {
                    id: "ACT-1",
                    name: "Checking",
                    currency: "USD",
                    balance: "100.23",
                    org: { name: "Example Bank" },
                    transactions: [
                        { id: "T1", posted: 1764547200, amount: "-12.50", description: "COFFEE SHOP", payee: "Coffee" },
                        { id: "T2", posted: 0, amount: "-1.00", description: "pending", pending: true },
                        { id: "T3", posted: 1764633600, amount: "2000.00", description: "Payroll" }
                    ]
                },
                { id: "", name: "ignored" },
                { id: "ACT-2", name: "Points", currency: "https://example.test/points", transactions: [] }
            ]
        });
        expect(errors).toEqual(["Connection to Example Bank may need attention"]);
        expect(accounts.map((account) => [account.id, account.currency, account.balanceCents, account.institution])).toEqual([
            ["ACT-1", "USD", 10023, "Example Bank"],
            ["ACT-2", "", null, ""]
        ]);
        expect(accounts[0]!.lines).toEqual([
            expect.objectContaining({ type: "expense", amountCents: 1250, date: "2025-12-01", concept: "Coffee - COFFEE SHOP", reference: "T1" }),
            expect.objectContaining({ type: "income", amountCents: 200000, date: "2025-12-02", concept: "Payroll", reference: "T3" })
        ]);
    });
});
