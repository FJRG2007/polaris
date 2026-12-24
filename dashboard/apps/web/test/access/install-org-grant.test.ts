/**
 * An install on an organization's shelf is reachable through membership of that
 * organization, checked live: a member reads it, a member whose role manages
 * deployments runs it, and somebody removed from the organization loses it.
 */

import * as core from "@polaris/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "00000000-0000-4000-8000-000000000001";

const installs = new Map<string, { ownerId: string; orgId: string | null }>();
vi.mock("@polaris/db", () => ({
    prisma: {
        installedApp: {
            findFirst: vi.fn(async ({ where }: { where: { id: string } }) => installs.get(where.id) ?? null)
        }
    }
}));
vi.mock("react", async (original) => ({
    ...(await original<typeof import("react")>()),
    cache: <T>(fn: T) => fn
}));

let membership: { permissions: string[] } | null = null;
vi.mock("@/lib/orgs/org-service", () => ({
    resolveOrgAccess: vi.fn(async () => membership),
    orgCan: (access: { permissions: string[] } | null, permission: core.OrgPermission) =>
        access !== null && core.hasOrgPermission(access.permissions, permission)
}));
vi.mock("@/lib/effective-access", () => ({
    effectiveIsAdmin: vi.fn(async () => false),
    effectiveCanOn: vi.fn(async () => false),
    effectiveCan: vi.fn(async () => true)
}));
vi.mock("@/lib/session", () => ({ requireUser: vi.fn() }));

const { resourceAccess } = await import("@/lib/resource-access");

const member = { id: "member", isAdmin: false } as never;
const ref = (id: string): core.ResourceRef => ({ kind: "install", id });

beforeEach(() => {
    installs.clear();
    installs.set("org-server", { ownerId: "creator", orgId: ORG });
    installs.set("legacy-server", { ownerId: "creator", orgId: null });
    membership = null;
});

describe("an install on an organization's shelf", () => {
    it("is readable by a member of the organization", async () => {
        membership = { permissions: ["org.read"] };
        expect(await resourceAccess(member, ref("org-server"), "games.read" as core.Permission)).not.toBeNull();
    });

    it("is not run by a member whose role does not manage deployments", async () => {
        membership = { permissions: ["org.read"] };
        expect(await resourceAccess(member, ref("org-server"), "games.manage" as core.Permission)).toBeNull();
    });

    it("is run by a member whose role manages deployments", async () => {
        membership = { permissions: ["org.read", "deploy.manage"] };
        expect(await resourceAccess(member, ref("org-server"), "games.manage" as core.Permission)).not.toBeNull();
    });

    it("is refused to somebody who is not, or no longer, a member", async () => {
        membership = null;
        expect(await resourceAccess(member, ref("org-server"), "games.read" as core.Permission)).toBeNull();
    });
});

describe("a personal install", () => {
    it("grants nothing through any organization", async () => {
        membership = { permissions: ["org.read", "deploy.manage"] };
        expect(await resourceAccess(member, ref("legacy-server"), "games.read" as core.Permission)).toBeNull();
    });
});
