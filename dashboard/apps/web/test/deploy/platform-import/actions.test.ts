/**
 * What the import form is told and may ask for: names and counts, never a value;
 * and only what the platform still has when it is asked again.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/app/(app)/apps/deploy/reply", () => ({
    reply: async (key: string) => key
}));
vi.mock("@/lib/session", () => ({
    requirePermission: async () => ({ id: "actor", isAdmin: false })
}));
const access = { limited: false, allowed: true };
vi.mock("@/lib/deploy-project-access", () => ({
    deployLimit: async () => access.limited,
    mayCreateProjectIn: async () => access.allowed
}));
vi.mock("@/lib/workspace-scope", () => ({ scopeOrgIdFor: async () => null }));
vi.mock("@/lib/host-service", () => ({ listHosts: async () => [{ id: "h1", name: "Second" }] }));
const getOrCreateHostTarget = vi.fn(async (_id: string, _user: string, _name: string) => ({ id: "remote" }));
vi.mock("@/lib/deploy-target-service", () => ({
    getOrCreateHostTarget,
    getOrCreateLocalTarget: async () => ({ id: "local" })
}));
vi.mock("@/lib/backups/sources/databases", () => ({ isDumpableEngine: () => true }));
const importPlatform = vi.fn(async (_input: unknown, _report: unknown) => ({}));
vi.mock("@/lib/deploy/platform-import/create", () => ({ importPlatform }));
class ImportBusy extends Error {}
const startImport = vi.fn(async (work: { run: (report: unknown) => Promise<unknown> }) => {
    await work.run(async () => undefined);
    return "import-id";
});
vi.mock("@/lib/deploy/panel-import/jobs", () => ({ ImportBusy, startImport }));

const service = {
    id: "s",
    name: "web",
    image: "nginx:1",
    code: null,
    port: 80,
    domains: ["a.example.com"],
    variables: [{ key: "TOKEN", value: "hidden-value" }],
    volumes: [],
    notes: [],
    problem: null
};
const database = {
    id: "d",
    name: "main",
    engine: "postgres",
    version: "16",
    password: "hidden-password",
    url: "postgres://a:hidden-password@203.0.113.9/a"
};
const plan = {
    needs: [] as { key: string; secret: boolean }[],
    valuesHidden: false,
    projects: [
        {
            id: "p",
            name: "Shop",
            environments: [{ name: "production", services: [service], databases: [database], left: [] }]
        }
    ]
};
const readPlatform = vi.fn(async (_access: unknown, _values: unknown, _who: unknown) => plan);
vi.mock("@/lib/deploy/platform-import/sources", () => ({ readPlatform }));

const { importPlatformAction, readPlatformAction } = await import(
    "@/app/(app)/apps/deploy/platform-actions"
);
const { PlatformRefusal } = await import("@/lib/deploy/platform-import/http");

const reach = { kind: "coolify", address: "https://panel.example.com", key: "k" };
const wanted = (more: Record<string, unknown> = {}) => ({
    access: reach,
    services: ["s"],
    databases: [{ id: "d" }],
    domains: true,
    ...more
});

beforeEach(() => {
    vi.clearAllMocks();
    Object.assign(access, { limited: false, allowed: true });
    plan.needs = [];
});

describe("reading another platform for the form", () => {
    it("sends names and counts, and no value or password", async () => {
        const read = await readPlatformAction({ access: reach });
        const environment = read.platform?.projects[0]?.environments[0];
        expect(environment?.services[0]).toMatchObject({ name: "web", variables: 1, port: 80 });
        expect(environment?.databases[0]).toMatchObject({ kind: "PostgreSQL 16", data: "found" });
        expect(JSON.stringify(read)).not.toContain("hidden-");
    });

    it("says what is wrong, and keeps what it does not know to itself", async () => {
        expect(await readPlatformAction({ access: { ...reach, address: "" } })).toEqual({
            error: "platform.field.address"
        });
        readPlatform.mockRejectedValueOnce(new PlatformRefusal("unauthorized"));
        expect(await readPlatformAction({ access: reach })).toEqual({ error: "platform.refusal.unauthorized" });
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        readPlatform.mockRejectedValueOnce(new Error("connect ECONNREFUSED 10.0.0.4"));
        expect(await readPlatformAction({ access: reach })).toEqual({ error: "platform.failed" });
    });
});

describe("importing what was chosen", () => {
    it("reads it again and makes only that, on the server chosen", async () => {
        const started = await importPlatformAction(wanted({ serverId: "h1" }));
        expect(started).toEqual({ id: "import-id" });
        expect(getOrCreateHostTarget).toHaveBeenCalledWith("h1", "actor", "Second");
        expect(importPlatform.mock.calls[0]?.[0]).toMatchObject({
            targetId: "remote",
            choice: { services: new Set(["s"]), databases: new Map([["d", null]]), domains: true }
        });
    });

    it.each([
        ["nothing ticked", { services: [], databases: [] }, "platform.none"],
        ["something no longer there", { services: ["gone"] }, "platform.changed"],
        ["a server of somebody else", { serverId: "h2" }, "service.serverNotFound"],
        ["another engine's address", { databases: [{ id: "d", copyFrom: "mysql://a:b@c/d" }] }, "platform.copyFrom"]
    ])("refuses %s", async (_what, more, error) => {
        expect(await importPlatformAction(wanted(more))).toEqual({ error });
        expect(startImport).not.toHaveBeenCalled();
    });

    it("refuses whoever may not make projects, before reaching the platform", async () => {
        access.allowed = false;
        expect(await importPlatformAction(wanted())).toEqual({ error: "platform.notAllowed" });
        Object.assign(access, { limited: true, allowed: true });
        expect(await importPlatformAction(wanted())).toEqual({ error: "common.accessLimit" });
        expect(readPlatform).not.toHaveBeenCalled();
    });

    it("waits for the values that are missing", async () => {
        plan.needs = [{ key: "TOKEN", secret: true }];
        expect(await importPlatformAction(wanted())).toEqual({ error: "platform.missing" });
    });
});
