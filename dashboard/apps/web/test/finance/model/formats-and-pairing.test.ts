/**
 * Finance's OFX, QIF and CAMT statements, the pairing of transfers and refunds
 * after an import, and the CSV export: pure functions, no database.
 */

import { describe, expect, it } from "vitest";
import type { MovementView } from "@polaris-app/finance/src/model/views";
import { detectFormat, parseStatement } from "@polaris-app/finance/src/model/statements";
import { buildCsv, csvCell, decimalText, signedCents } from "@polaris-app/finance/src/model/export";
import { isRefundConcept, pairRefunds, pairTransfers, sameMerchant, type PairingLeg } from "@polaris-app/finance/src/model/pairing";
import { decimalCents, isDayFirst, parseCamt, parseOfx, parseOfxDate, parseQif } from "@polaris-app/finance/src/model/statement-formats";

const OFX_SGML = `OFXHEADER:100
DATA:OFXSGML
<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>EUR
<BANKTRANLIST>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261103120000.000[-5:EST]<TRNAMT>-42,50<FITID>A1<NAME>MERCADONA<MEMO>Compra tarjeta
<STMTTRN><TRNTYPE>CREDIT<DTPOSTED>20261105<TRNAMT>1500.00<FITID>A2<NAME>NOMINA ACME &amp; CO
<STMTTRN><TRNTYPE>OTHER<DTPOSTED>20261105<TRNAMT>0<FITID>A3<NAME>Saldo anterior
</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;

const OFX_XML = `<?xml version="1.0"?><OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>USD</CURDEF><BANKTRANLIST>
<STMTTRN><TRNTYPE>POS</TRNTYPE><DTPOSTED>20261201</DTPOSTED><TRNAMT>-9.99</TRNAMT><FITID>X1</FITID><NAME>Netflix</NAME><CURSYM>EUR</CURSYM></STMTTRN>
</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;

const QIF = `!Type:Bank
D03/11/2026
T-1,234.56
PAMAZON
^
D25/11/2026
T200.00
MSalary
^
`;

const CAMT = `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><BkToCstmrStmt><Stmt>
<Ntry><Amt Ccy="EUR">12.30</Amt><CdtDbtInd>DBIT</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>2026-11-02</Dt></BookgDt><AcctSvcrRef>R1</AcctSvcrRef>
  <NtryDtls><TxDtls><RltdPties><Cdtr><Nm>Cafe Sol</Nm></Cdtr></RltdPties></TxDtls></NtryDtls></Ntry>
<Ntry><Amt Ccy="EUR">100</Amt><CdtDbtInd>CRDT</CdtDbtInd><Sts><Cd>BOOK</Cd></Sts><BookgDt><DtTm>2026-11-03T10:00:00</DtTm></BookgDt>
  <NtryDtls><TxDtls><RmtInf><Ustrd>Invoice 7</Ustrd></RmtInf><RltdPties><Dbtr><Nm>Client SL</Nm></Dbtr></RltdPties></TxDtls></NtryDtls></Ntry>
<Ntry><Amt Ccy="EUR">5</Amt><CdtDbtInd>DBIT</CdtDbtInd><Sts>PDNG</Sts><BookgDt><Dt>2026-11-04</Dt></BookgDt></Ntry>
</Stmt></BkToCstmrStmt></Document>`;

describe("machine amounts and dates", () => {
    it("reads decimals exactly, rounding half away from zero", () => {
        expect(decimalCents("-42.50")).toBe(-4250);
        expect(decimalCents("42,5")).toBe(4250);
        expect(decimalCents("0.125")).toBe(13);
        expect(decimalCents("-0.125")).toBe(-13);
        expect(decimalCents("1,234.56")).toBeNull();
        expect(decimalCents("")).toBeNull();
    });

    it("keeps the calendar day an OFX date names", () => {
        expect(parseOfxDate("20261103120000.000[-5:EST]")).toBe("2026-11-03");
        expect(parseOfxDate("20260230")).toBeNull();
    });
});

describe("OFX", () => {
    it("reads the SGML dialect, drops balance rows and keeps FITID", () => {
        const parsed = parseOfx(OFX_SGML);
        expect(parsed.lines).toHaveLength(2);
        expect(parsed.skipped).toBe(1);
        expect(parsed.lines[0]).toMatchObject({ type: "expense", amountCents: 4250, currency: "EUR", date: "2026-11-03", concept: "MERCADONA - Compra tarjeta", reference: "A1" });
        expect(parsed.lines[1]).toMatchObject({ type: "income", amountCents: 150000, concept: "NOMINA ACME & CO" });
    });

    it("reads the XML dialect, a line's own currency over the statement's", () => {
        const parsed = parseStatement(OFX_XML, "auto");
        expect(parsed?.format).toBe("ofx");
        expect(parsed?.lines[0]).toMatchObject({ type: "expense", amountCents: 999, currency: "EUR", concept: "Netflix" });
    });
});

describe("QIF", () => {
    it("decides day-first once per file and leaves the currency to the account", () => {
        expect(isDayFirst(["03/11/2026", "25/11/2026"])).toBe(true);
        expect(isDayFirst(["03/11/2026"])).toBe(false);
        const parsed = parseQif(QIF);
        expect(detectFormat(QIF)).toBe("qif");
        expect(parsed.lines.map((line) => [line.date, line.type, line.amountCents, line.currency, line.concept])).toEqual([
            ["2026-11-03", "expense", 123456, "", "AMAZON"],
            ["2026-11-25", "income", 20000, "", "Salary"]
        ]);
    });
});

describe("CAMT", () => {
    it("imports booked entries only, direction from the indicator", () => {
        expect(detectFormat(CAMT)).toBe("camt");
        const parsed = parseCamt(CAMT);
        expect(parsed.skipped).toBe(1);
        expect(parsed.lines).toEqual([
            expect.objectContaining({ type: "expense", amountCents: 1230, currency: "EUR", date: "2026-11-02", concept: "Cafe Sol", reference: "R1" }),
            expect.objectContaining({ type: "income", amountCents: 10000, date: "2026-11-03", concept: "Invoice 7" })
        ]);
    });
});

const leg = (id: string, accountId: string, type: PairingLeg["type"], amountCents: number, date: string, concept: string): PairingLeg => ({ id, accountId, type, amountCents, currency: "EUR", date, concept });

describe("transfer pairing", () => {
    it("links a hinted same-amount pair across accounts within the window", () => {
        const result = pairTransfers([leg("o1", "a", "expense", 5000, "2026-11-01", "Transferencia a Revolut"), leg("i1", "b", "income", 5000, "2026-11-02", "Top-up")]);
        expect(result.linked).toEqual([{ outId: "o1", inId: "i1" }]);
    });

    it("leaves an unhinted match, a tie, the same account and a late leg alone", () => {
        expect(pairTransfers([leg("o", "a", "expense", 5000, "2026-11-01", "Cena"), leg("i", "b", "income", 5000, "2026-11-01", "Bizum Ana")])).toEqual({ linked: [], toReview: 1 });
        const tie = pairTransfers([leg("o", "a", "expense", 5000, "2026-11-02", "Traspaso"), leg("i1", "b", "income", 5000, "2026-11-01", "x"), leg("i2", "c", "income", 5000, "2026-11-03", "y")]);
        expect(tie).toEqual({ linked: [], toReview: 1 });
        expect(pairTransfers([leg("o", "a", "expense", 5000, "2026-11-01", "Traspaso"), leg("i", "a", "income", 5000, "2026-11-01", "Traspaso")]).linked).toEqual([]);
        expect(pairTransfers([leg("o", "a", "expense", 5000, "2026-11-01", "Traspaso"), leg("i", "b", "income", 5000, "2026-11-09", "Traspaso")]).linked).toEqual([]);
    });
});

describe("refund pairing", () => {
    it("recognizes refunds in the languages statements use", () => {
        expect(isRefundConcept("Refund from Amazon")).toBe(true);
        expect(isRefundConcept("Devolución de Zara")).toBe(true);
        expect(isRefundConcept("Amazon")).toBe(false);
        expect(sameMerchant("Refund from Mgp*vinted", "Mgp*Vinted")).toBe(true);
        expect(sameMerchant("Refund from Ab", "Ab")).toBe(false);
    });

    it("compares well-known merchants by name, past the references each line carries", () => {
        expect(sameMerchant("Devolución AMAZON* F01H30", "AMAZON* SR1IG3")).toBe(true);
        expect(sameMerchant("Refund from Cofidis Amazon", "AMZN MKTP ES*2K3AB4")).toBe(true);
        expect(sameMerchant("Refund from EPC*FORTNITE", "Fortnite")).toBe(true);
        expect(sameMerchant("Refund from Amazon", "Zara Online")).toBe(false);
        expect(sameMerchant("Refund from Netflix", "Spotify")).toBe(false);
    });

    it("links a full refund to the closest earlier purchase, each purchase once", () => {
        const purchases = [
            { ...leg("p1", "a", "expense", 2999, "2026-10-01", "ZARA ONLINE"), refunded: false },
            { ...leg("p2", "a", "expense", 2999, "2026-10-20", "ZARA ONLINE"), refunded: false },
            { ...leg("p3", "a", "expense", 1000, "2026-10-21", "ZARA ONLINE"), refunded: false }
        ];
        const refunds = [leg("r1", "a", "income", 2999, "2026-10-25", "Devolución ZARA ONLINE"), leg("r2", "a", "income", 2999, "2026-10-26", "Devolución ZARA ONLINE"), leg("r3", "a", "income", 500, "2026-10-26", "Devolución ZARA ONLINE")];
        expect(pairRefunds(refunds, purchases)).toEqual([
            { refundId: "r1", purchaseId: "p2" },
            { refundId: "r2", purchaseId: "p1" }
        ]);
    });

    it("never pairs a purchase after the refund, on another account or too old", () => {
        const refund = leg("r", "a", "income", 100, "2026-10-01", "Refund from Shop");
        expect(pairRefunds([refund], [{ ...leg("p", "a", "expense", 100, "2026-10-02", "Shop"), refunded: false }])).toEqual([]);
        expect(pairRefunds([refund], [{ ...leg("p", "b", "expense", 100, "2026-09-02", "Shop"), refunded: false }])).toEqual([]);
        expect(pairRefunds([refund], [{ ...leg("p", "a", "expense", 100, "2026-01-02", "Shop"), refunded: false }])).toEqual([]);
    });
});

describe("CSV export", () => {
    it("signs money out, writes decimals plainly and never a formula", () => {
        expect(decimalText(-123456)).toBe("-1234.56");
        expect(decimalText(5)).toBe("0.05");
        expect(signedCents({ type: "transfer", transferDirection: "out", amountCents: 100 })).toBe(-100);
        expect(csvCell("=HYPERLINK(\"x\")")).toBe("\"'=HYPERLINK(\"\"x\"\")\"");
        expect(csvCell("-12.50")).toBe("-12.50");
        expect(csvCell("a,b")).toBe('"a,b"');
        const row = { date: "2026-11-01", concept: "Cafe", contactName: "", counterparty: "Sol", categoryName: "Food", accountName: "Main", type: "expense", transferDirection: null, amountCents: 250, currency: "EUR", notes: "" } as unknown as MovementView;
        const labels = { date: "Date", concept: "Concept", counterparty: "Who", category: "Category", account: "Account", type: "Type", amount: "Amount", currency: "Currency", notes: "Notes" };
        const csv = buildCsv([row], labels, (type) => type);
        expect(csv.startsWith("﻿Date,Concept,Who")).toBe(true);
        expect(csv).toContain("2026-11-01,Cafe,Sol,Food,Main,expense,-2.50,EUR,\r\n");
    });
});
