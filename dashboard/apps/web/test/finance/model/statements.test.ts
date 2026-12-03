/**
 * Finance's statement import, money parsing and the rules and contacts a
 * movement is filed under: pure functions, no database.
 */

import { describe, expect, it } from "vitest";
import { applyRules, ruleKeyFor } from "@polaris-app/finance/src/model/rules";
import { formatCents, parseCents } from "@polaris-app/finance/src/model/money";
import { GENERIC_TOKENS, nameTokens, textMatchesTokens } from "@polaris-app/finance/src/model/matching";
import { extractCounterparty, matchContact, partialMatchesFull } from "@polaris-app/finance/src/model/contact-extract";
import { detectFormat, lineSignature, newLines, parseCaixaBank, parseRevolut, parseStatement } from "@polaris-app/finance/src/model/statements";

describe("parseCents", () => {
    it("reads amounts the way banks and people write them", () => {
        expect(parseCents("12,50")).toBe(1250);
        expect(parseCents("1.234,56")).toBe(123456);
        expect(parseCents("-1,234.56")).toBe(-123456);
        expect(parseCents("12,50 EUR")).toBe(1250);
        expect(parseCents("(7.00)")).toBe(-700);
        expect(parseCents("1 000")).toBe(100000);
        expect(parseCents("3")).toBe(300);
        expect(parseCents("0,5")).toBe(50);
    });

    it("refuses what is not an amount", () => {
        expect(parseCents("")).toBeNull();
        expect(parseCents("abc")).toBeNull();
        expect(parseCents("1,2,3x")).toBeNull();
        expect(parseCents("99999999999999999")).toBeNull();
    });

    it("formats cents in their own currency", () => {
        expect(formatCents(123456, "EUR", "en-US")).toBe("€1,234.56");
        expect(formatCents(-500, "USD", "en-US")).toBe("-$5.00");
    });
});

const CAIXA = [
    "Concepto;Fecha;Importe;Saldo",
    "BIZUM DE JOSE MARIA M.D.;03/02/2026;25,00EUR;1.025,00EUR",
    "TARJ. MERCADONA;02/02/2026;-45,30EUR;1.000,00EUR",
    "NOMINA FEBRERO;01/02/2026;1.045,30;1.045,30",
    "sin fecha;;10,00;0"
].join("\n");

const REVOLUT = [
    "Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance",
    "Card Payment,Current,2026-02-01 10:00:00,2026-02-02 09:00:00,Netflix,-12.99,0.00,EUR,COMPLETED,100.00",
    "Card Payment,Current,2026-02-01 10:00:00,2026-02-02 09:00:00,Amazon,-5.00,0.00,EUR,REVERTED,100.00",
    "Exchange,Current,2026-02-03 10:00:00,2026-02-03 10:00:01,Exchanged to USD,-50.00,0.50,EUR,COMPLETED,49.50",
    "Transfer,Current,2026-02-04 10:00:00,2026-02-04 10:00:00,Payment from Ana,30.00,0.00,EUR,COMPLETED,79.50"
].join("\n");

describe("statements", () => {
    it("recognises CaixaBank and Revolut exports from their columns", () => {
        expect(detectFormat(CAIXA)).toBe("caixabank");
        expect(detectFormat(REVOLUT)).toBe("revolut");
        expect(detectFormat("a,b,c\n1,2,3")).toBeNull();
        expect(parseStatement("a,b\n1,2", "auto")).toBeNull();
    });

    it("reads CaixaBank's Spanish amounts and day-first dates", () => {
        const parsed = parseCaixaBank(CAIXA);
        expect(parsed.failed).toBe(1);
        expect(parsed.lines[0]).toMatchObject({ type: "income", amountCents: 2500, date: "2026-02-03", method: "bizum", balanceCents: 102500 });
        expect(parsed.lines[1]).toMatchObject({ type: "expense", amountCents: 4530, method: "card" });
    });

    it("skips reverted Revolut payments and keeps own-pocket moves as transfers with the fee", () => {
        const parsed = parseRevolut(REVOLUT);
        expect(parsed.skipped).toBe(1);
        expect(parsed.lines).toHaveLength(3);
        expect(parsed.lines[0]).toMatchObject({ type: "expense", amountCents: 1299, date: "2026-02-02", method: "card" });
        expect(parsed.lines[1]).toMatchObject({ type: "transfer", transferDirection: "out", amountCents: 5050 });
        expect(parsed.lines[2]).toMatchObject({ type: "income", amountCents: 3000, method: "bank_transfer" });
    });

    it("adds nothing when the same statement is imported again, and keeps genuine repeats", () => {
        const { lines } = parseCaixaBank(`${CAIXA}\nTARJ. MERCADONA;02/02/2026;-45,30EUR;954,70EUR`);
        const sign = (line: (typeof lines)[number]) => lineSignature(line, "acc");
        const first = newLines(lines, sign, new Map());
        expect(first).toHaveLength(4);
        const stored = new Map<string, number>();
        for (const one of first) stored.set(one.signature, (stored.get(one.signature) ?? 0) + 1);
        expect(newLines(lines, sign, stored)).toHaveLength(0);
        // The same statement with one more line adds exactly that one.
        const more = parseCaixaBank(`${CAIXA}\nTARJ. MERCADONA;02/02/2026;-45,30EUR;954,70EUR\nTARJ. MERCADONA;02/02/2026;-45,30EUR;909,40EUR`).lines;
        expect(newLines(more, sign, stored)).toHaveLength(1);
    });
});

describe("contacts", () => {
    it("reads who a transfer or Bizum was with, and not a card merchant", () => {
        expect(extractCounterparty("Bizum de JOSE MARIA M.D.")).toEqual({ name: "JOSE MARIA M.D", direction: "FROM" });
        expect(extractCounterparty("Transferencia a Ana Lopez")).toEqual({ name: "Ana Lopez", direction: "TO" });
        expect(extractCounterparty("Payment from PAYPAL EUROPE S.A.R.L.")).toEqual({ name: "PayPal", direction: "FROM" });
        expect(extractCounterparty("McDonald's")).toBeNull();
        expect(extractCounterparty("Bizum a bizum")).toBeNull();
    });

    it("links a Bizum's initials to the one full name they fit, never a guess", () => {
        expect(partialMatchesFull("JOSE MARIA M.D.", "JOSE MARIA MARTINEZ DELGADO")).toBe(true);
        expect(partialMatchesFull("JOSE MARIA M.D.", "JOSE MARIA DELGADO MARTINEZ")).toBe(false);
        const contacts = [
            { id: "a", name: "Pepe", aliases: ["JOSE MARIA MARTINEZ DELGADO"] },
            { id: "b", name: "Dymo", aliases: ["DYMO AGI, SL"] }
        ];
        expect(matchContact("dymo agi sl", contacts)).toEqual({ kind: "exact", contactId: "b" });
        expect(matchContact("JOSE MARIA M.D.", contacts)).toEqual({ kind: "partial", contactId: "a" });
        expect(matchContact("JOSE MARIA M.D.", [...contacts, { id: "c", name: "JOSE MARIA MORENO DIAZ", aliases: [] }])).toEqual({ kind: "ambiguous" });
        expect(matchContact("Nobody", contacts)).toBeNull();
    });
});

describe("rules and merchant tokens", () => {
    it("remembers a merchant by who, and a concept without its month and numbers", () => {
        expect(ruleKeyFor("x", "Netflix")).toEqual({ matchType: "merchant", matchValue: "netflix" });
        expect(ruleKeyFor("NOMINA JULIO 2026 Payment from X")).toEqual(ruleKeyFor("NOMINA AGOSTO 2026 Payment from X"));
        const rules = [
            { matchType: "merchant" as const, matchValue: "ana lopez", categoryId: "gifts" },
            { matchType: "concept" as const, matchValue: "netflix", categoryId: "subs" },
            { matchType: "concept" as const, matchValue: "nomina payment from x", categoryId: "salary" }
        ];
        expect(applyRules("Transferencia a Ana", "Ana López", rules)).toBe("gifts");
        expect(applyRules("NETFLIX.COM 12/26", "", rules)).toBe("subs");
        expect(applyRules("NOMINA SEPTIEMBRE 2026 Payment from X", "", rules)).toBe("salary");
        expect(applyRules("Mercadona", "", rules)).toBeNull();
    });

    it("never matches on generic statement words", () => {
        expect(GENERIC_TOKENS.has("internet")).toBe(true);
        expect(nameTokens("Internet 1GB")).toEqual(["1gb"]);
        expect(textMatchesTokens("Renfe Virtual Internet", nameTokens("Movil Internet"))).toBe(false);
        expect(textMatchesTokens("NETFLIX.COM", nameTokens("Netflix"))).toBe(true);
        expect(textMatchesTokens("SHBOX", nameTokens("HBO"))).toBe(false);
    });
});
