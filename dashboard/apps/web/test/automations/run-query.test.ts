/**
 * The run history's question: what the route accepts, and how each filter and
 * the cursor reach the database.
 */

import { describe, expect, it, vi } from "vitest";
import { runPageQuerySchema } from "@/lib/automations/run-query";

vi.mock("@polaris/db", () => ({ prisma: {} }));
vi.mock("@/lib/automations/secrets", () => ({ readSecretForRun: async () => "" }));
vi.mock("@/lib/notifications/dispatch", () => ({ notify: async () => ({ inapp: "sent" }) }));
vi.mock("@/lib/audit-service", () => ({ recordAudit: async () => undefined }));
vi.mock("@/lib/app-extensions/registry", () => ({
    appAutomationNodes: async () => [],
    appAutomationHistory: async () => []
}));
vi.mock("@/lib/automations/runner", () => ({
    mayReadShelf: async () => false,
    mayEditShelf: async () => false
}));

const { listRuns, runWhere } = await import("@/lib/automations/history");

const shelf = { orgId: null, userId: "u1" };
const ID = "0190a0b0-0000-7000-8000-000000000001";
const AT = "2026-10-01T10:00:00.000Z";
const where = (input: object, canEdit = true) =>
    runWhere(shelf, runPageQuerySchema.parse(input), canEdit);

describe("run history query", () => {
    it("defaults to live runs of the shelf and nothing else", () => {
        expect(where({})).toEqual({
            automation: { userId: "u1", orgId: null },
            AND: [{ test: false }]
        });
    });

    it("puts every filter into the database query", () => {
        expect(
            where({
                automationId: ID,
                status: "cancelled",
                mode: "all",
                trigger: "core.schedule",
                from: AT,
                to: "2026-10-02T10:00:00.000Z"
            }).AND
        ).toEqual([
            { automationId: ID },
            { status: "cancelled" },
            { triggerType: "core.schedule" },
            { queuedAt: { gte: new Date(AT) } },
            { queuedAt: { lt: new Date("2026-10-02T10:00:00.000Z") } }
        ]);
    });

    it("groups failures and active runs", () => {
        expect(where({ status: "failures", mode: "all" }).AND).toEqual([
            { status: { in: ["failed", "refused", "timedOut"] } }
        ]);
        expect(where({ status: "active", mode: "all" }).AND).toEqual([
            { status: { in: ["queued", "running", "waiting"] } }
        ]);
    });

    it("searches the name, the error and the trigger, translated names included", () => {
        const like = { contains: "horario", mode: "insensitive" };
        expect(
            where({ search: " horario ", searchTriggers: "core.schedule", mode: "all" }).AND
        ).toEqual([
            {
                OR: [
                    { automation: { name: like } },
                    { error: like },
                    { triggerType: like },
                    { triggerType: { in: ["core.schedule"] } }
                ]
            }
        ]);
    });

    it("continues after the cursor by queue time and id, and ignores a broken one", () => {
        expect(where({ cursor: `${AT}|${ID}`, mode: "all" }).AND).toEqual([
            { OR: [{ queuedAt: { lt: new Date(AT) } }, { queuedAt: new Date(AT), id: { lt: ID } }] }
        ]);
        expect(where({ cursor: "nonsense", mode: "all" }).AND).toEqual([]);
    });

    it("never lists test runs to somebody who may not edit", () => {
        expect(where({ mode: "test" }, false).AND).toEqual([{ test: false }]);
        expect(where({ mode: "test" }).AND).toEqual([{ test: true }]);
    });

    it("answers nothing to somebody who may not read the shelf", async () => {
        await expect(listRuns({ id: "u2", isAdmin: false }, shelf)).resolves.toEqual({
            rows: [],
            next: null,
            canSeeTests: false
        });
    });

    it("refuses what the route must not accept", () => {
        for (const bad of [
            { status: "done" },
            { mode: "dry" },
            { automationId: "1" },
            { from: "yesterday" },
            { trigger: "a b" },
            { searchTriggers: "a;b" },
            { search: "x".repeat(121) },
            { extra: "1" }
        ])
            expect(runPageQuerySchema.safeParse(bad).success).toBe(false);
        expect(runPageQuerySchema.safeParse({ status: "timedOut", to: "" }).success).toBe(true);
    });
});
