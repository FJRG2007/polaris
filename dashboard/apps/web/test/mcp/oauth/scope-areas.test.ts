/**
 * Every scope a connection can be offered is on its page under a named area:
 * the areas an API key's permissions are filed under, the database scopes
 * on their own, nothing under "Other". And what the MCP server's tools and
 * search use is exactly what is offered, so no area that has tools is missing.
 */

import { describe, expect, it, vi } from "vitest";

vi.mock("@polaris/db", () => ({ prisma: {} }));
vi.mock("@/lib/deploy/api/surface", () => ({}));

const { MCP_SCOPES } = await import("@/lib/mcp/scope-table");
const { mcpScopeAreas } = await import("@/lib/mcp/scope-areas");
const { MCP_SEARCH_PROVIDERS, MCP_TOOLS } = await import("@/lib/mcp/tools");
const { scopesOf } = await import("@/lib/mcp/catalog");
const { toolScopes } = await import("@/lib/mcp/protocol");
const { SCOPE_GROUPS } = await import("@/lib/api-key-scopes");
const { PERMISSIONS, PERMISSION_META } = await import("@polaris/core");

describe("the areas of a connection's permissions", () => {
    it("files every scope there is under a named area, none under Other", () => {
        const areas = mcpScopeAreas(MCP_SCOPES, "Other");
        expect(areas.find((area) => area.title === "Other")).toBeUndefined();
        const filed = areas.flatMap((area) => area.scopes);
        expect(new Set(filed).size).toBe(filed.length);
        expect([...filed].sort()).toEqual([...MCP_SCOPES].sort());
    });

    it("gives Tasks its own area, with none, read, and read and write", () => {
        const tasks = mcpScopeAreas(MCP_SCOPES, "Other").find((area) => area.title === "Tasks");
        expect(tasks?.scopes).toEqual(["tasks.read", "tasks.manage"]);
        expect(tasks?.levels).toEqual({ read: ["tasks.read"], write: ["tasks.read", "tasks.manage"] });
    });

    it("puts a finer scope with the app it stands on, and databases on their own", () => {
        const areas = mcpScopeAreas(MCP_SCOPES, "Other");
        const of = (scope: string) => areas.find((area) => area.scopes.includes(scope as never))?.title;
        expect(of("mail.send")).toBe("Mail");
        expect(of("places.cameras")).toBe("Home");
        expect(of("gameservers.moderate")).toBe("Game servers");
        expect(of("agents.coordinate")).toBe("Agents");
        expect(of("databases.write")).toBe("Databases");
        expect(of("deploy.read")).toBe("Deployments");
    });

    it("keeps every level to scopes of its own area, write covering read", () => {
        for (const area of mcpScopeAreas(MCP_SCOPES, "Other")) {
            if (!area.levels) continue;
            for (const scope of area.levels.write) expect(area.scopes).toContain(scope);
            for (const scope of area.levels.read) expect(area.levels.write).toContain(scope);
        }
    });

    it("offers every scope core's search asks for, since its tools ask for it too", () => {
        const offered = new Set(scopesOf(MCP_TOOLS));
        for (const provider of MCP_SEARCH_PROVIDERS)
            for (const scope of toolScopes(provider)) expect(offered).toContain(scope);
        // The areas core's tools reach, by name, so one dropped from the page fails here.
        const titles = new Set(mcpScopeAreas([...offered], "Other").map((area) => area.title));
        for (const title of ["Tasks", "Notes", "Automations", "Drive", "Chat", "Mail", "Deployments", "Databases", "Agents"])
            expect(titles).toContain(title);
    });

    it("files every built-in permission in exactly one area, so none is left out of a picker", () => {
        const filed = SCOPE_GROUPS.flatMap((group) => group.scopes);
        expect(new Set(filed).size).toBe(filed.length);
        expect([...filed].sort()).toEqual([...PERMISSIONS].sort());
    });

    it("keeps all of Drive in one area: files, storage, sharing, drop points and snippets", () => {
        const drive = PERMISSIONS.filter((permission) => PERMISSION_META[permission].area === "Drive");
        const areas = mcpScopeAreas(MCP_SCOPES, "Other");
        expect(areas.find((area) => area.title === "Drive")?.scopes).toEqual(drive);
        expect(SCOPE_GROUPS.find((group) => group.title === "Drive")?.scopes).toEqual(drive);
        for (const gone of ["Storage", "Sharing", "Snippets", "Files"])
            expect(areas.map((area) => area.title)).not.toContain(gone);
    });
});
