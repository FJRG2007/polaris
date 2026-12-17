/**
 * Finance as an installable app: its migrations pass the host's rules for an
 * app's own schema, its rail sections and its route table agree, and the two
 * decisions on an organization's shelf (Polaris permission and the role
 * there) both have to allow a write.
 */

import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { combine, orgAbilities } from "@polaris-app/finance/src/lib/access";
import { migrationRefusal, splitStatements } from "@/lib/app-bundles/migrations";
import { accountInput, contactInput, movementInput } from "@polaris-app/finance/src/model/schemas";
import {
    FINANCE_SCREENS,
    financeHref,
    financeScreen
} from "@polaris-app/finance/src/screens/sections";
import { readAppPackage } from "../../../../../scripts/app-package.mjs";

const app = join(__dirname, "../../../../finance");
const manifest = readAppPackage(join(app, "package.json"));

describe("finance migrations", () => {
    const files = readdirSync(join(app, "migrations")).filter((name) => name.endsWith(".sql"));

    it("ships its tables as forward-only migrations the host accepts", () => {
        expect(manifest.polaris.assets.migrations).toBe("migrations");
        expect(files.length).toBeGreaterThan(0);
        for (const file of files) {
            expect(file).toMatch(/^\d{4}_[a-z0-9_]{1,60}\.sql$/);
            const sql = readFileSync(join(app, "migrations", file), "utf8");
            expect(migrationRefusal("finance", sql)).toBeNull();
            // Every statement can run twice: an interrupted first install retries cleanly. Data is only
            // carried forward - an insert that skips what is there, an update that fills what is empty -
            // and never deleted.
            for (const statement of splitStatements(sql)) {
                const code = statement.replace(/--[^\n]*\n/g, "").trim();
                if (!code) continue;
                if (code.startsWith("INSERT"))
                    expect(code, file).toMatch(/ON CONFLICT \([^)]*\) DO NOTHING$/);
                else if (code.startsWith("UPDATE")) expect(code, file).toMatch(/IS NULL$/);
                else
                    expect(code, file).toMatch(
                        /^(CREATE (TABLE|UNIQUE INDEX|INDEX) IF NOT EXISTS|ALTER TABLE \S+ ADD COLUMN IF NOT EXISTS)/
                    );
                expect(code, file).not.toMatch(/\bDELETE\s+FROM\b/i);
            }
        }
    });
});

describe("finance screens", () => {
    it("serves every section the manifest puts in the rail", () => {
        for (const section of manifest.polaris.catalog.sections) {
            const path = (section.path as string).split("?")[0]!.replace(/^\/finance\/?/, "");
            expect(financeScreen(path ? [path] : []), section.path).not.toBeNull();
        }
        expect(FINANCE_SCREENS.map(financeHref)).toEqual(
            expect.arrayContaining(["/finance", "/finance/transactions", "/finance/settings"])
        );
        expect(financeScreen(["nope"])).toBeNull();
        expect(financeScreen(["accounts", "x"])).toBeNull();
    });

    it("keeps the manager-only screens behind finance.manage in the rail too", () => {
        const manager = new Set(
            FINANCE_SCREENS.filter((screen) => screen.manager).map(financeHref)
        );
        for (const section of manifest.polaris.catalog.sections) {
            if (manager.has(section.path)) expect(section.permission).toBe("finance.manage");
        }
    });
});

describe("finance access", () => {
    const everything = { view: true, manage: true, purchases: true };

    it("lets an organization member read, and only a role holding finance.manage write", () => {
        expect(orgAbilities(["org.read"])).toEqual({ view: true, manage: false, purchases: false });
        expect(orgAbilities(["finance.manage"])).toEqual(everything);
        expect(orgAbilities(["finance.purchases"])).toEqual({
            view: true,
            manage: false,
            purchases: true
        });
        expect(orgAbilities(["*"])).toEqual(everything);
        expect(orgAbilities([])).toEqual({ view: false, manage: false, purchases: false });
    });

    it("needs both the Polaris permission and the role to write", () => {
        expect(combine({ view: true, manage: false, purchases: false }, everything)).toEqual({
            view: true,
            manage: false,
            purchases: false
        });
        expect(combine(everything, orgAbilities(["org.read"]))).toEqual({
            view: true,
            manage: false,
            purchases: false
        });
        expect(
            combine(
                { view: true, manage: true, purchases: false },
                orgAbilities(["finance.manage"])
            )
        ).toEqual(everything);
    });
});

describe("finance inputs", () => {
    it("normalizes before it validates", () => {
        const account = accountInput.parse({
            name: "  Main  ",
            kind: "checking",
            iban: "es91 2100 0418 4502 0005 1332",
            currency: "eur"
        });
        expect(account).toMatchObject({
            name: "Main",
            iban: "ES9121000418450200051332",
            currency: "EUR",
            openingBalanceCents: 0
        });
        expect(
            accountInput.safeParse({
                name: "x",
                kind: "checking",
                iban: "not an iban",
                currency: "EUR"
            }).success
        ).toBe(false);
        expect(
            contactInput.parse({ name: "Acme", taxId: "b-12.345.678", email: " Ana@Example.COM " })
        ).toMatchObject({ taxId: "B12345678", email: "ana@example.com" });
    });

    it("keeps money as positive integer cents with a real day", () => {
        const base = {
            accountId: null,
            type: "expense",
            currency: "EUR",
            date: "2026-02-03",
            concept: "Coffee"
        };
        expect(movementInput.safeParse({ ...base, amountCents: 250 }).success).toBe(true);
        expect(movementInput.safeParse({ ...base, amountCents: 2.5 }).success).toBe(false);
        expect(movementInput.safeParse({ ...base, amountCents: -250 }).success).toBe(false);
        expect(
            movementInput.safeParse({ ...base, amountCents: 250, date: "2026-13-40" }).success
        ).toBe(false);
    });
});
