/** A visitor's errors: matched by what the site calls them, in the site's own reports
 *  only, and never told to somebody who may not open those reports. */

import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({
    manages: true,
    held: new Map<string, string>(),
    project: { id: "reports", ownerId: "ana" } as { id: string; ownerId: string } | null,
    asked: [] as unknown[],
    projectAsked: [] as unknown[]
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        application: {
            findUnique: async () => ({ environment: { projectId: "deploy-1" } })
        },
        telemetryProject: {
            findFirst: async (query: { where: unknown }) => {
                world.projectAsked.push(query.where);
                return world.project;
            }
        },
        analyticsSession: { findMany: async () => [{ distinctId: "7" }, { distinctId: "8" }] },
        telemetryIssueUser: {
            findMany: async (query: { where: unknown }) => {
                world.asked.push(query.where);
                return [
                    {
                        at: new Date("2026-01-02T03:04:05Z"),
                        issue: { id: "issue-1", title: "TypeError", status: "unresolved" }
                    }
                ];
            }
        }
    }
}));
vi.mock("@/lib/session", () => ({ sessionCan: async () => world.manages }));
vi.mock("@/lib/access/grants", () => ({ grantedSubjects: async () => world.held }));
vi.mock("@/lib/telemetry/store", () => ({
    userHash: (key: string) => createHash("sha256").update(key, "utf8").digest("hex")
}));

const { visitorErrors } = await import("@/lib/analytics-visitor-errors");

const hash = (key: string) => createHash("sha256").update(key, "utf8").digest("hex");
const site = { id: "site", scopeType: "application", scopeId: "app" };
const visitor = { id: "v", distinctId: "7", email: "Ana@Example.com" };
const read = (reader: object, of: object = site, who: object = visitor) =>
    visitorErrors(
        { id: "ana", isAdmin: false, ...reader } as never,
        of as never,
        who as never
    );

beforeEach(() => {
    world.manages = true;
    world.held = new Map();
    world.project = { id: "reports", ownerId: "ana" };
    world.asked = [];
    world.projectAsked = [];
});

describe("a visitor's errors", () => {
    it("are found by every id they had and by their email, in the site's own project", async () => {
        expect(await read({})).toEqual([
            {
                id: "issue-1",
                title: "TypeError",
                status: "unresolved",
                projectId: "reports",
                at: "2026-01-02T03:04:05.000Z"
            }
        ]);
        expect(world.projectAsked).toEqual([{ deployProjectId: "deploy-1" }]);
        expect(world.asked).toEqual([
            {
                userHash: { in: [hash("id:7"), hash("id:8"), hash("email:ana@example.com")] },
                issue: { projectId: "reports" }
            }
        ]);
    });

    it("are not told to a reader of the site who may not open its reports", async () => {
        expect(await read({ id: "bea" })).toBeNull();
        world.manages = false;
        expect(await read({})).toBeNull();
        expect(await read({ id: "bea", isAdmin: true })).toBeNull();
        expect(world.asked).toEqual([]);
        world.held = new Map([["reports", "view"]]);
        expect(await read({ id: "bea" })).toHaveLength(1);
    });

    it("are left out of a site Polaris does not run, or that reports none", async () => {
        expect(await read({}, { ...site, scopeType: "external" })).toBeNull();
        world.project = null;
        expect(await read({})).toBeNull();
        expect(world.asked).toEqual([]);
    });
});
