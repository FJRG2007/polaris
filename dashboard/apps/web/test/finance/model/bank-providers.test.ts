/**
 * Enable Banking and PayPal without a network: the signed token, a session's
 * accounts, transactions and balances as movements, the bank list, PayPal's
 * 31-day windows, and the application form's schema.
 */

import { join } from "node:path";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as banking from "@polaris-app/finance/src/model/banking";
import { createPublicKey, createVerify, generateKeyPairSync } from "node:crypto";
import {
    paypalConnectInput,
    paypalPartnerInput,
    paypalPartnerStartInput,
    providerAppInput
} from "@polaris-app/finance/src/model/schemas";
import { enableBankingJwt, readPrivateKey } from "@polaris-app/finance/src/lib/enable-banking-jwt";
import { readAppPackage } from "../../../../../scripts/app-package.mjs";

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();

describe("Enable Banking", () => {
    it("signs an RS256 token for the application that the public key verifies, valid an hour", () => {
        const key = readPrivateKey(pem);
        expect(key).not.toBeNull();
        const token = enableBankingJwt(
            "8f14e45f-ceea-4c6f-a8b1-9a2b3c4d5e6f",
            key!,
            new Date("2026-12-01T10:00:00Z")
        );
        const [header, payload, signature] = token.split(".");
        expect(JSON.parse(Buffer.from(header!, "base64url").toString())).toEqual({
            typ: "JWT",
            alg: "RS256",
            kid: "8f14e45f-ceea-4c6f-a8b1-9a2b3c4d5e6f"
        });
        const claims = JSON.parse(Buffer.from(payload!, "base64url").toString());
        expect(claims).toMatchObject({ iss: "enablebanking.com", aud: "api.enablebanking.com" });
        expect(claims.exp - claims.iat).toBe(3600);
        const verified = createVerify("RSA-SHA256")
            .update(`${header}.${payload}`)
            .verify(createPublicKey(privateKey), Buffer.from(signature!, "base64url"));
        expect(verified).toBe(true);
        expect(readPrivateKey("not a key")).toBeNull();
    });

    it("reads a session's accounts by the id that survives a new sign-in", () => {
        const session = banking.parseEnableBankingSession({
            session_id: "s1",
            accounts: [
                {
                    uid: "u1",
                    identification_hash: "h1",
                    currency: "eur",
                    name: "Cuenta Nómina",
                    account_id: { iban: "ES9121000418450200051332" }
                },
                { uid: "u2", account_id: { iban: "ES7921000813610123456789" } },
                { name: "no uid" }
            ]
        });
        expect(session?.sessionId).toBe("s1");
        expect(session?.accounts).toEqual([
            { uid: "u1", remoteId: "h1", name: "Cuenta Nómina", currency: "EUR" },
            { uid: "u2", remoteId: "ES7921000813610123456789", name: "ES79 ...6789", currency: "" }
        ]);
        expect(banking.parseEnableBankingSession({ accounts: [] })).toBeNull();
    });

    it("turns booked transactions into lines, debits out, pending ones left for later", () => {
        const page = banking.parseEnableBankingTransactions({
            transactions: [
                {
                    entry_reference: "e1",
                    transaction_amount: { amount: "12.30", currency: "EUR" },
                    credit_debit_indicator: "DBIT",
                    status: "BOOK",
                    booking_date: "2026-11-02",
                    creditor: { name: "MERCADONA" },
                    remittance_information: ["Compra", "tarjeta"]
                },
                {
                    transaction_amount: { amount: "1500.00", currency: "EUR" },
                    credit_debit_indicator: "CRDT",
                    status: "BOOK",
                    value_date: "2026-11-01",
                    debtor: { name: "ACME SL" }
                },
                {
                    transaction_amount: { amount: "5.00", currency: "EUR" },
                    credit_debit_indicator: "DBIT",
                    status: "PDNG",
                    booking_date: "2026-11-03"
                }
            ],
            continuation_key: "next"
        });
        expect(page.continuationKey).toBe("next");
        expect(page.lines).toHaveLength(2);
        expect(page.lines[0]).toMatchObject({
            type: "expense",
            amountCents: 1230,
            currency: "EUR",
            date: "2026-11-02",
            concept: "MERCADONA - Compra tarjeta",
            reference: "e1"
        });
        expect(page.lines[1]).toMatchObject({
            type: "income",
            amountCents: 150_000,
            date: "2026-11-01",
            concept: "ACME SL"
        });
        expect(
            banking.parseEnableBankingTransactions({ transactions: [] }).continuationKey
        ).toBeNull();
    });

    it("takes the booked balance first", () => {
        expect(
            banking.pickEnableBankingBalance({
                balances: [
                    { balance_type: "CLAV", balance_amount: { amount: "90.00" } },
                    { balance_type: "CLBD", balance_amount: { amount: "-12.50" } }
                ]
            })
        ).toBe(-1250);
        expect(banking.pickEnableBankingBalance({ balances: [] })).toBeNull();
    });

    it("lists a country's banks once each, with the consent they allow, capped", () => {
        const banks = banking.parseAspsps(
            {
                aspsps: [
                    { name: "Banco B", country: "ES", maximum_consent_validity: 90 * 86_400 },
                    { name: "Banco A", country: "ES", maximum_consent_validity: 10 * 365 * 86_400 },
                    { name: "Banco A", country: "ES" },
                    { name: "Other", country: "FR" }
                ]
            },
            "ES"
        );
        expect(banks).toEqual([
            { name: "Banco A", country: "ES", maxConsentDays: banking.MAX_CONSENT_DAYS },
            { name: "Banco B", country: "ES", maxConsentDays: 90 }
        ]);
    });
});

describe("PayPal", () => {
    it("reads 90 days in windows of at most 31", () => {
        const windows = banking.paypalWindows(new Date("2026-12-01T12:00:00.500Z"), 90);
        expect(windows).toHaveLength(3);
        expect(windows.at(-1)!.end).toBe("2026-12-01T12:00:00Z");
        for (const window of windows)
            expect(Date.parse(window.end) - Date.parse(window.start)).toBeLessThanOrEqual(
                31 * 86_400_000
            );
    });

    it("keeps completed movements, the fee apart, one account per currency", () => {
        const page = banking.parsePayPalTransactions({
            total_pages: 2,
            transaction_details: [
                {
                    transaction_info: {
                        transaction_id: "T1",
                        transaction_initiation_date: "2026-11-05T09:00:00+0000",
                        transaction_amount: { currency_code: "EUR", value: "25.00" },
                        fee_amount: { currency_code: "EUR", value: "-1.10" },
                        transaction_status: "S",
                        transaction_subject: "Order 7"
                    },
                    payer_info: { payer_name: { alternate_full_name: "Ana Lopez" } }
                },
                {
                    transaction_info: {
                        transaction_id: "T2",
                        transaction_initiation_date: "2026-11-06T09:00:00+0000",
                        transaction_amount: { currency_code: "USD", value: "-10.00" },
                        transaction_status: "S"
                    }
                },
                {
                    transaction_info: {
                        transaction_id: "T3",
                        transaction_initiation_date: "2026-11-07T09:00:00+0000",
                        transaction_amount: { currency_code: "EUR", value: "-3.00" },
                        transaction_status: "P"
                    }
                }
            ]
        });
        expect(page.totalPages).toBe(2);
        expect(
            page.lines.map((line) => [line.type, line.amountCents, line.currency, line.reference])
        ).toEqual([
            ["income", 2500, "EUR", "T1"],
            ["expense", 110, "EUR", "T1:fee"],
            ["expense", 1000, "USD", "T2"]
        ]);
        expect(page.lines[0]!.concept).toBe("Ana Lopez - Order 7");
        const accounts = banking.paypalAccounts(
            page.lines,
            banking.parsePayPalBalances({
                balances: [
                    { currency: "EUR", total_balance: { currency_code: "EUR", value: "100.00" } }
                ]
            })
        );
        expect(accounts.map((one) => [one.id, one.lines.length, one.balanceCents])).toEqual([
            ["EUR", 2, 10_000],
            ["USD", 1, null]
        ]);
    });

    it("takes the instance's Enable Banking application only in the shape the provider gives it", () => {
        expect(
            providerAppInput.safeParse({
                provider: "enable_banking",
                applicationId: "8f14e45f-ceea-4c6f-a8b1-9a2b3c4d5e6f",
                privateKey: pem
            }).success
        ).toBe(true);
        expect(
            providerAppInput.safeParse({
                provider: "enable_banking",
                applicationId: "8f14e45f-ceea-4c6f-a8b1-9a2b3c4d5e6f",
                privateKey: "hello"
            }).success
        ).toBe(false);
        // PayPal is not an instance application: its credentials are the person's own account.
        expect(
            providerAppInput.safeParse({
                provider: "paypal",
                clientId: "AbC-123_xyz0",
                secret: "EFg-456_uvw9"
            }).success
        ).toBe(false);
        expect(banking.PROVIDERS_WITH_APP).toEqual(["enable_banking"]);
        expect(banking.needsApp("paypal")).toBe(false);
        expect(banking.needsApp("enable_banking")).toBe(true);
    });

    it("connects PayPal with the account's own REST app, or renews a connection's", () => {
        expect(
            paypalConnectInput.safeParse({ clientId: "AbC-123_xyz0", secret: "EFg-456_uvw9" }).data
        ).toEqual({
            label: "",
            clientId: "AbC-123_xyz0",
            secret: "EFg-456_uvw9",
            environment: "live",
            connectionId: null
        });
        expect(
            paypalConnectInput.safeParse({
                clientId: " AbC-123_xyz0 ",
                secret: "EFg-456_uvw9",
                environment: "sandbox",
                connectionId: "8f14e45f-ceea-4c6f-a8b1-9a2b3c4d5e6f"
            }).data
        ).toMatchObject({ clientId: "AbC-123_xyz0", environment: "sandbox" });
        expect(
            paypalConnectInput.safeParse({ clientId: "short", secret: "EFg-456_uvw9" }).success
        ).toBe(false);
        expect(
            paypalConnectInput.safeParse({ clientId: "AbC-123_xyz0", secret: "EFg 456 uvw9" })
                .success
        ).toBe(false);
        expect(
            paypalConnectInput.safeParse({
                clientId: "AbC-123_xyz0",
                secret: "EFg-456_uvw9",
                connectionId: "nope"
            }).success
        ).toBe(false);
    });

    it("opens a connection's sealed PayPal credential, and nothing that is not one", () => {
        expect(
            banking.readPayPalCredential(
                JSON.stringify({ clientId: "AbC-123_xyz0", secret: "EFg-456_uvw9", extra: 1 })
            )
        ).toEqual({ clientId: "AbC-123_xyz0", secret: "EFg-456_uvw9" });
        expect(
            banking.readPayPalCredential(JSON.stringify({ clientId: "AbC-123_xyz0" }))
        ).toBeNull();
        expect(
            banking.readPayPalCredential(JSON.stringify({ clientId: "", secret: "x" }))
        ).toBeNull();
        expect(banking.readPayPalCredential("null")).toBeNull();
        expect(banking.readPayPalCredential("simplefin-access-url")).toBeNull();
    });
});

describe("provider applications are the instance's", () => {
    const app = join(__dirname, "../../../../finance");
    const manifest = readAppPackage(join(app, "package.json"));
    const sql = readFileSync(join(app, "migrations", "0011_finance_instance_bank_app.sql"), "utf8");

    it("are set up in the app's administrator settings, under Management", () => {
        expect(manifest.polaris.catalog.settingsAt).toBe("/finance/admin");
        expect(banking.FINANCE_ADMIN_SETTINGS_HREF).toBe("/admin/apps/finance/settings");
    });

    it("carry the first application a shelf set up over to the instance, keeping every shelf row", () => {
        expect(sql).toMatch(
            /INSERT INTO bank_instance_app[\s\S]*SELECT DISTINCT ON \(provider\)[\s\S]*FROM bank_provider_app[\s\S]*ORDER BY provider, updated_at[\s\S]*ON CONFLICT \(provider\) DO NOTHING/
        );
        expect(sql).toMatch(
            /UPDATE bank_connection[\s\S]*FROM bank_provider_app[\s\S]*bank_connection\.secret_cipher IS NULL/
        );
        expect(sql).not.toMatch(/\bDELETE\s+FROM\b|\bDROP\b/i);
    });
});

describe("PayPal partner mode", () => {
    const client = "AbC-partner_client0";
    const decode = (part: string) => JSON.parse(Buffer.from(part, "base64").toString("utf8"));

    it("sends Connect through PayPal's consent when the partner is set up, and asks for the person's own app when it is not", () => {
        expect(banking.paypalConnectKind(true)).toBe("partner");
        expect(banking.paypalConnectKind(false)).toBe("own");
    });

    it("names the merchant with an unsigned PayPal-Auth-Assertion: alg none, iss the partner client, payer_id the merchant", () => {
        const assertion = banking.paypalAuthAssertion(client, "5VT3RDX64P5Z6");
        const parts = assertion.split(".");
        expect(parts).toHaveLength(3);
        expect(decode(parts[0]!)).toEqual({ alg: "none" });
        expect(decode(parts[1]!)).toEqual({ iss: client, payer_id: "5VT3RDX64P5Z6" });
        expect(parts[2]).toBe("");
        expect(assertion.endsWith(".")).toBe(true);
    });

    it("asks PayPal for third-party Transaction Search and balance, coming back to the callback with our tracking id", () => {
        const body = banking.paypalReferralBody(
            "ab12",
            "https://polaris.example/api/finance/banking/paypal/callback"
        ) as Record<string, any>;
        expect(body.tracking_id).toBe("ab12");
        expect(body.partner_config_override).toEqual({
            return_url: "https://polaris.example/api/finance/banking/paypal/callback"
        });
        expect(body.operations).toEqual([
            {
                operation: "API_INTEGRATION",
                api_integration_preference: {
                    rest_api_integration: {
                        integration_method: "PAYPAL",
                        integration_type: "THIRD_PARTY",
                        third_party_details: {
                            features: ["ADVANCED_TRANSACTIONS_SEARCH", "PAYPAL_BALANCE"]
                        }
                    }
                }
            }
        ]);
        expect(banking.PAYPAL_PARTNER_CALLBACK_PATH).toBe("/api/finance/banking/paypal/callback");
    });

    it("sends the person only to PayPal's own consent page", () => {
        const links = (href: string, rel = "action_url") => ({
            links: [
                { rel: "self", href: "https://api-m.paypal.com/v2/customer/partner-referrals/x" },
                { rel, href }
            ]
        });
        expect(
            banking.paypalActionUrl(
                links("https://www.sandbox.paypal.com/bizsignup/partner/entry?referralToken=abc")
            )
        ).toBe("https://www.sandbox.paypal.com/bizsignup/partner/entry?referralToken=abc");
        expect(banking.paypalActionUrl(links("https://paypal.com.evil.example/x"))).toBeNull();
        expect(banking.paypalActionUrl(links("http://www.paypal.com/x"))).toBeNull();
        expect(banking.paypalActionUrl(links("https://www.paypal.com/x", "self"))).toBeNull();
        expect(banking.paypalActionUrl({})).toBeNull();
    });

    it("keeps a merchant only when its status shows Transaction Search granted to this partner", () => {
        const status = (partnerClientId: string, scopes: string[]) => ({
            merchant_id: "5VT3RDX64P5Z6",
            oauth_integrations: [
                {
                    oauth_third_party: [
                        { partner_client_id: partnerClientId, merchant_client_id: "m", scopes }
                    ]
                }
            ]
        });
        expect(banking.paypalMerchantId(status(client, []))).toBe("5VT3RDX64P5Z6");
        expect(banking.paypalMerchantId({ merchant_id: "not-a-payer-id" })).toBeNull();
        expect(
            banking.paypalGrantsSearch(
                status(client, ["https://uri.paypal.com/services/reporting/search/read"]),
                client
            )
        ).toBe(true);
        expect(
            banking.paypalGrantsSearch(
                status(client, ["https://uri.paypal.com/services/payments/refund"]),
                client
            )
        ).toBe(false);
        expect(
            banking.paypalGrantsSearch(
                status("another-partner", [
                    "https://uri.paypal.com/services/reporting/search/read"
                ]),
                client
            )
        ).toBe(false);
        expect(banking.paypalGrantsSearch(null, client)).toBe(false);
    });

    it("takes the partner credentials only in PayPal's shapes", () => {
        const good = {
            clientId: "AbC-123_xyz0",
            secret: "EFg-456_uvw9",
            partnerMerchantId: " 5vt3rdx64p5z6 "
        };
        expect(paypalPartnerInput.safeParse(good).data).toEqual({
            ...good,
            partnerMerchantId: "5VT3RDX64P5Z6",
            environment: "live",
            attributionId: ""
        });
        expect(
            paypalPartnerInput.safeParse({ ...good, partnerMerchantId: "TOO-LONG-AND-DASHED" })
                .success
        ).toBe(false);
        expect(paypalPartnerInput.safeParse({ ...good, attributionId: "bad code" }).success).toBe(
            false
        );
        expect(paypalPartnerStartInput.safeParse({}).data).toEqual({
            label: "",
            connectionId: null
        });
    });

    it("adds partner mode without touching a connection made with a person's own app", () => {
        const sql = readFileSync(
            join(__dirname, "../../../../finance/migrations/0012_finance_paypal_partner.sql"),
            "utf8"
        );
        expect(sql).toMatch(
            /ALTER TABLE bank_connection ADD COLUMN IF NOT EXISTS merchant_id text NOT NULL DEFAULT ''/
        );
        expect(sql).not.toMatch(/\bUPDATE\b|\bDELETE\s+FROM\b|\bDROP\b/i);
    });
});
