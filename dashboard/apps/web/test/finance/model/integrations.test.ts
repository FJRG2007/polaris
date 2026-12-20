/**
 * How other apps reach Finance through the manifests: the automation step its
 * manifest declares parses as the host reads it, and the amount it books is
 * the step's own or the trigger's field it names - a closed till's counted
 * cash from Hospitality, in cents.
 */

import { join } from "node:path";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { appStepConfigSchema } from "@polaris/core";
import { stepAmount } from "@polaris-app/finance/src/model/step-amount";
import { readAppPackage } from "../../../../../scripts/app-package.mjs";

const manifest = readAppPackage(join(__dirname, "../../../../finance/package.json"));
const hospitality = readAppPackage(join(__dirname, "../../../../hospitality/package.json"));

describe("the record-a-movement step", () => {
    const step = manifest.polaris.catalog.automationSteps.find(
        (one: { type: string }) => one.type === "finance.action.recordMovement"
    );
    const flat = {
        fields: step.fields.map((field: { label: Record<string, string> }) => ({
            ...field,
            label: field.label["en-US"]
        }))
    };

    it("is declared behind Manage finances, with a typed answer", () => {
        expect(step.permission).toBe("finance.manage");
        expect(step.output).toEqual({ movementId: "id", amountCents: "number" });
        const schema = appStepConfigSchema(flat);
        expect(
            schema.safeParse({ accountId: "a", type: "income", amountFrom: "counted" }).success
        ).toBe(true);
        expect(schema.safeParse({ accountId: "a", type: "gift" }).success).toBe(false);
        expect(schema.safeParse({ type: "income" }).success).toBe(false);
    });

    it("books a till's counted cash from Hospitality's Z report", () => {
        const closed = hospitality.polaris.catalog.events.find(
            (one: { name: string }) => one.name === "hospitality.shift-closed"
        );
        expect(closed.fields.counted).toBe("number");
        expect(
            stepAmount(
                { amountFrom: "counted" },
                { venueId: "v", zNumber: 7, counted: 45_230, expected: 45_000, difference: 230 }
            )
        ).toBe(45_230);
        expect(stepAmount({ amountFrom: "due" }, { due: "1250" })).toBe(1250);
    });

    it("prefers its own amount and refuses none, zero or nonsense", () => {
        expect(stepAmount({ amount: 999, amountFrom: "counted" }, { counted: 5 })).toBe(999);
        expect(stepAmount({ amountFrom: "difference" }, { difference: -230 })).toBe(230);
        expect(stepAmount({}, { counted: 5 })).toBeNull();
        expect(stepAmount({ amountFrom: "counted" }, { counted: 0 })).toBeNull();
        expect(stepAmount({ amountFrom: "counted" }, { counted: "abc" })).toBeNull();
        expect(stepAmount({ amountFrom: "missing" }, {})).toBeNull();
    });
});

describe("the price-rise bell", () => {
    it("is a declared notification kind that opens Supplier prices", () => {
        const kind = manifest.polaris.catalog.notificationKinds.find(
            (one: { id: string }) => one.id === "finance.price-rise"
        );
        expect(kind.target).toBe("/finance/prices");
        expect(
            manifest.polaris.catalog.sections.some(
                (section: { path: string }) => section.path === "/finance/prices"
            )
        ).toBe(true);
    });
});

describe("what the manifest declares for the rest of Polaris", () => {
    it("declares every bell it sends and its Home card", () => {
        const kinds = manifest.polaris.catalog.notificationKinds.map(
            (one: { id: string }) => one.id
        );
        expect(kinds).toEqual(
            expect.arrayContaining([
                "finance.price-rise",
                "finance.import-finished",
                "finance.budget-over"
            ])
        );
        expect(manifest.polaris.catalog.provides.overviewCards).toEqual(["money"]);
    });

    it("mounts its API routes and Venues screen", () => {
        const app = join(__dirname, "../../../../finance/src/routes");
        for (const file of ["accounts", "movements", "budgets", "prices", "venues"].map(
            (name) => `api/finance/v1/${name}/route.ts`
        ))
            expect(readFileSync(join(app, file), "utf8")).toContain("apiRoute(");
        expect(
            readFileSync(join(__dirname, "../../../src/app/api/finance/[...path]/route.ts"), "utf8")
        ).toContain("appRouteHandler");
        expect(
            manifest.polaris.catalog.sections.some(
                (section: { path: string }) => section.path === "/finance/venues"
            )
        ).toBe(true);
    });

    it("serves the calendar feed by its token only, rate limited, without a session", () => {
        const route = readFileSync(
            join(__dirname, "../../../../finance/src/routes/api/finance/calendar/[token]/route.ts"),
            "utf8"
        );
        expect(route).toContain("rateLimitService.rateLimit(");
        expect(route).not.toContain("requireUser");
        const feed = readFileSync(
            join(__dirname, "../../../../finance/src/lib/calendar.ts"),
            "utf8"
        );
        // Only the token's hash is stored, and the feed reads as its maker so it stops with their access.
        expect(feed).toContain('createHash("sha256")');
        expect(feed).toContain("actorOnShelf(");
    });
});
