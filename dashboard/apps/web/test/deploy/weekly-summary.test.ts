/** The Monday summary: which week it is about, and when there is nothing to say. */

import { describe, expect, it, vi } from "vitest";

vi.mock("@polaris/db", () => ({ prisma: {}, Prisma: {} }));

const { mondayOf, weekOf } = await import("@/lib/deploy/weekly-summary");

const service = (name: string, more: object = {}) => ({
    ownerId: "ana",
    name,
    deploys: 0,
    failed: 0,
    before: 0,
    crashes: 0,
    jobs: 0,
    ...more
});

describe("the week", () => {
    it("starts on Monday, whichever day it is asked", () => {
        for (const day of ["2026-12-28", "2026-12-30", "2027-01-03"])
            expect(mondayOf(new Date(`${day}T13:00:00Z`)).toISOString()).toBe(
                "2026-12-28T00:00:00.000Z"
            );
    });

    it("adds an owner's services up and names the ones with most trouble first", () => {
        expect(
            weekOf([
                service("api", { deploys: 4, failed: 1, before: 2 }),
                service("web", { deploys: 1, crashes: 3 }),
                service("docs", { deploys: 2 })
            ])
        ).toEqual({ deploys: 7, failed: 1, before: 2, crashes: 3, jobs: 0, worst: ["web", "api"] });
    });

    it("is not worth sending when only the week before had anything", () => {
        expect(weekOf([service("api", { before: 5 })])).toBeNull();
        expect(weekOf([])).toBeNull();
    });
});
