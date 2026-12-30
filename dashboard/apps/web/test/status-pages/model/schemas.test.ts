/**
 * The input schemas: normalized first, then held to a rule that can fail.
 */

import { describe, expect, it } from "vitest";
import {
    incidentUpdateInput,
    maintenanceInput,
    normalizeSlug,
    pageInput
} from "@polaris-app/status-pages/src/model/schemas";

const pageId = "0190f1a0-0000-7000-8000-000000000002";

describe("pageInput", () => {
    it("normalizes the slug and trims the title", () => {
        const parsed = pageInput.parse({ title: "  Acme status ", slug: " Acme Status " });
        expect(parsed).toEqual({
            title: "Acme status",
            slug: "acme-status",
            description: "",
            published: false,
            subscribersEnabled: true,
            historyDays: 90,
            autoIncidents: false,
            remindHours: 24
        });
        expect(normalizeSlug("My__Page  Two")).toBe("my-page-two");
    });

    it("refuses a slug that cannot be an address, and an empty title", () => {
        expect(pageInput.safeParse({ title: "A", slug: "-bad-" }).success).toBe(false);
        expect(pageInput.safeParse({ title: "A", slug: "a/b" }).success).toBe(false);
        expect(pageInput.safeParse({ title: "   ", slug: "ok" }).success).toBe(false);
    });
});

describe("incident and maintenance inputs", () => {
    it("needs a message on every update", () => {
        expect(
            incidentUpdateInput.safeParse({ incidentId: pageId, state: "resolved", body: "  " })
                .success
        ).toBe(false);
        expect(
            incidentUpdateInput.safeParse({ incidentId: pageId, state: "fixed", body: "Done" })
                .success
        ).toBe(false);
    });

    it("refuses a window that ends before it starts", () => {
        const base = { pageId, title: "Upgrade", startsAt: "2026-03-10T10:00:00Z" };
        expect(
            maintenanceInput.safeParse({ ...base, endsAt: "2026-03-10T09:00:00Z" }).success
        ).toBe(false);
        expect(
            maintenanceInput.safeParse({ ...base, endsAt: "2026-03-10T11:00:00Z" }).success
        ).toBe(true);
    });
});
