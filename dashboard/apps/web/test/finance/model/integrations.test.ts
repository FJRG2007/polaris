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

const manifest = JSON.parse(readFileSync(join(__dirname, "../../../../finance/package.json"), "utf8"));
const hospitality = JSON.parse(readFileSync(join(__dirname, "../../../../hospitality/package.json"), "utf8"));

describe("the record-a-movement step", () => {
    const step = manifest.polaris.catalog.automationSteps.find((one: { type: string }) => one.type === "finance.action.recordMovement");
    const flat = { fields: step.fields.map((field: { label: Record<string, string> }) => ({ ...field, label: field.label["en-US"] })) };

    it("is declared behind Manage finances, with a typed answer", () => {
        expect(step.permission).toBe("finance.manage");
        expect(step.output).toEqual({ movementId: "id", amountCents: "number" });
        const schema = appStepConfigSchema(flat);
        expect(schema.safeParse({ accountId: "a", type: "income", amountFrom: "counted" }).success).toBe(true);
        expect(schema.safeParse({ accountId: "a", type: "gift" }).success).toBe(false);
        expect(schema.safeParse({ type: "income" }).success).toBe(false);
    });

    it("books a till's counted cash from Hospitality's Z report", () => {
        const closed = hospitality.polaris.catalog.events.find((one: { name: string }) => one.name === "hospitality.shift-closed");
        expect(closed.fields.counted).toBe("number");
        expect(stepAmount({ amountFrom: "counted" }, { venueId: "v", zNumber: 7, counted: 45_230, expected: 45_000, difference: 230 })).toBe(45_230);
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
        const kind = manifest.polaris.catalog.notificationKinds.find((one: { id: string }) => one.id === "finance.price-rise");
        expect(kind.target).toBe("/finance/prices");
        expect(manifest.polaris.catalog.sections.some((section: { path: string }) => section.path === "/finance/prices")).toBe(true);
    });
});
