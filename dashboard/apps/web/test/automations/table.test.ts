/**
 * The automations table: what a query may ask, how it becomes a database
 * filter and a keyset page, and a bulk action reporting what it was refused.
 */

import * as core from "@polaris/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
    current: null as Awaited<
        ReturnType<(typeof import("./fixtures/fake-prisma"))["createFakeDb"]>
    > | null
}));
const access = vi.hoisted(() => ({ edit: true }));

vi.mock("@polaris/db", async () => {
    const { createFakeDb: make } = await import("./fixtures/fake-prisma");
    db.current = make();
    return { prisma: db.current.prisma };
});
vi.mock("@/lib/automations/runner", () => ({
    automationRunner: async () => ({ id: "u1", isAdmin: false }),
    mayReadShelf: async () => true,
    mayEditShelf: async () => access.edit,
    mayAllowLocalNetwork: async () => false
}));
vi.mock("@/lib/audit-service", () => ({ recordAudit: async () => undefined }));
vi.mock("@/lib/app-extensions/registry", () => ({ appAutomationNodes: async () => [] }));
vi.mock("@polaris/config", () => ({ loadEnv: () => ({ POLARIS_MASTER_KEY: "k".repeat(64) }) }));

const list = await import("@/lib/automations/list");
const { runBulk } = await import("@/lib/automations/bulk");

const fake = () => db.current!;
const actor = { id: "u1", isAdmin: false };
const ID = "01890000-0000-7000-8000-000000000001";

const query = (patch: object = {}) => core.automationPageQuerySchema.parse(patch);

beforeEach(() => {
    fake().reset();
    access.edit = true;
});

describe("the page query", () => {
    it("fills defaults and refuses what the server does not sort or filter by", () => {
        expect(query()).toMatchObject({ sort: "updated", direction: "desc", state: "all" });
        for (const bad of [{ sort: "draft" }, { limit: 1000 }, { trigger: "x y" }, { extra: 1 }])
            expect(core.automationPageQuerySchema.safeParse(bad).success).toBe(false);
    });

    it("turns each filter into a database condition", () => {
        expect(list.filterWhere(query())).toEqual([]);
        expect(
            list.filterWhere(
                query({ search: "inv", state: "draft", result: "failed", folder: "none", tag: "a" })
            )
        ).toEqual([
            { name: { contains: "inv", mode: "insensitive" } },
            { publishedVersionId: null },
            { lastStatus: { in: ["failed", "timedOut"] } },
            { folderId: null },
            { tags: { has: "a" } }
        ]);
        expect(list.filterWhere(query({ trigger: "core.schedule" }))).toEqual([
            { draft: { path: ["nodes"], array_contains: [{ type: "core.schedule" }] } }
        ]);
    });

    it("finds an app's automations by who made them and by the nodes they use", () => {
        core.registerAppNodes("home", "Places", {
            nodes: [{ type: "home.action.device", kind: "action", label: "Device" }],
            originRefs: {},
            runErrors: {}
        } as never);
        expect(list.filterWhere(query({ app: "home" }))).toEqual([
            {
                OR: [
                    { origin: "home" },
                    { draft: { path: ["nodes"], array_contains: [{ type: "home.action.device" }] } }
                ]
            }
        ]);
        core.retainAppNodes([]);
        expect(core.automationPageQuerySchema.safeParse({ app: "x y" }).success).toBe(false);
    });

    it("reads back only its own cursor", () => {
        const cursor = { value: "2026-01-01T00:00:00.000Z", id: ID };
        expect(list.decodeCursor(list.encodeCursor(cursor), "updated")).toEqual(cursor);
        expect(list.decodeCursor("garbage", "updated")).toBeNull();
        expect(list.decodeCursor(list.encodeCursor({ value: "x", id: ID }), "updated")).toBeNull();
        expect(list.decodeCursor(list.encodeCursor({ value: null, id: ID }), "name")).toBeNull();
    });

    it("keeps the never-run ones last while paging by last run", () => {
        const at = "2026-01-01T00:00:00.000Z";
        expect(list.afterCursor("lastRun", "desc", { value: at, id: ID })).toEqual({
            OR: [
                { lastRunAt: { lt: new Date(at) } },
                { lastRunAt: new Date(at), id: { lt: ID } },
                { lastRunAt: null }
            ]
        });
        expect(list.afterCursor("lastRun", "asc", { value: null, id: ID })).toEqual({
            lastRunAt: null,
            id: { gt: ID }
        });
    });
});

describe("bulk actions", () => {
    async function seed(userId: string) {
        const row = await fake().prisma.automation.create({
            data: {
                name: "Test",
                draft: core.emptyGraph("UTC"),
                enabled: false,
                userId,
                mode: "single",
                updatedAt: new Date()
            }
        });
        return row.id as string;
    }

    it("does what it may and says why the rest was refused", async () => {
        const unpublished = await seed("u1");
        const outcome = await runBulk(
            actor,
            { op: "enable", ids: [unpublished, ID] },
            (name) => name
        );
        expect(outcome.done).toEqual([]);
        expect(outcome.failed.map((one) => one.code)).toEqual(["notPublished", "notFound"]);
    });

    it("changes nothing for a reader", async () => {
        const id = await seed("u1");
        access.edit = false;
        const outcome = await runBulk(actor, { op: "disable", ids: [id] }, (name) => name);
        expect(outcome.failed).toEqual([{ id, code: "forbidden" }]);
    });
});
