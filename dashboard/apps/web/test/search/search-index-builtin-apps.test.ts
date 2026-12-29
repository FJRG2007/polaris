/**
 * Searching "calendar" showed Calendar twice: once as the app's page, and once
 * more under Apps as "Installed app - running", because a builtin app's install
 * record - which only notes that this Polaris has it - was listed as a
 * resource too. The index now leaves builtin installs out.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const installs = vi.hoisted(() => ({ list: [] as Array<{ id: string; catalogId: string; name: string; status: string }> }));

vi.mock("@/lib/api-session", () => ({ apiUser: async () => ({ id: "user-1" }) }));
vi.mock("@/lib/session", () => ({ userHasManage: async (_user: unknown, permission: string) => permission === "deploy.read" }));
vi.mock("@/lib/deploy-service", () => ({ listProjects: async () => [] }));
vi.mock("@/lib/workspace-scope", () => ({ scopeOrgIdFor: async () => null }));
vi.mock("@/lib/host-service", () => ({ listHosts: async () => [] }));
vi.mock("@/lib/runners/runner-service", () => ({ listRunnerPools: async () => [] }));
vi.mock("@/lib/snippet-service", () => ({ listSnippetsForOwner: async () => [] }));
vi.mock("@/lib/apps/install-service", () => ({ listInstalledApps: async () => installs.list }));
vi.mock("@/lib/apps/catalog", () => ({
    findApp: (id: string) => (id === "calendar" ? { id, installMethod: "builtin" } : { id, installMethod: "compose-template" }),
    installedAppHref: (app: { id: string }) => `/apps/installed/${app.id}`
}));

import { GET } from "@/app/api/search/route";

describe("the search index", () => {
    beforeEach(() => {
        installs.list = [
            { id: "install-calendar", catalogId: "calendar", name: "Calendar", status: "running" },
            { id: "install-wiki", catalogId: "wiki", name: "Wiki", status: "running" }
        ];
    });

    it("lists an app that runs something, and not a builtin app's install", async () => {
        const body = (await (await GET()).json()) as { resources?: Array<{ id: string }> } | Array<{ id: string }>;
        const resources = Array.isArray(body) ? body : (body.resources ?? []);
        const ids = resources.map((resource) => resource.id);
        expect(ids).toContain("install-wiki");
        expect(ids).not.toContain("install-calendar");
    });
});
