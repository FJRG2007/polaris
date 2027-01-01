/** Who may write the company rules, and that every change is audited. */

import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "11111111-1111-4111-8111-111111111111";
const TEAM = "22222222-2222-4222-8222-222222222222";
const OTHER = "33333333-3333-4333-8333-333333333333";

const state = { manages: true, audits: [] as { action: string }[], saved: [] as unknown[] };

vi.mock("@/lib/orgs/org-service", () => ({
    requireOrgPermission: async () => {
        if (!state.manages) throw new Error("no");
    },
    orgPeopleHolding: async () => []
}));
vi.mock("@/lib/audit-service", () => ({
    recordAudit: async (event: { action: string }) => void state.audits.push(event)
}));
vi.mock("@/lib/polar/company/db", () => ({
    companyDb: () => ({
        polarAccessPolicy: {
            upsert: async (args: unknown) => void state.saved.push(args),
            deleteMany: async () => ({ count: 1 })
        }
    })
}));
vi.mock("@polaris/db", () => ({
    prisma: {
        organization: { findUnique: async () => ({ name: "Acme" }) },
        team: { findMany: async () => [{ id: TEAM, name: "Marketing" }] },
        orgRole: { findMany: async () => [] }
    }
}));

const admin = await import("@/lib/polar/company/admin");

const user = { id: "u1", isAdmin: false, viewingAs: null, sessionId: "s" } as never;
const scope = { level: "org", ownerId: ORG };
const save = (scopeId: string) => ({ scopeType: "team", scopeId, policy: { features: ["chat"] } });

beforeEach(() => {
    state.manages = true;
    state.audits = [];
    state.saved = [];
});

describe("writing the company rules", () => {
    it("saves a team's rule and writes it to the audit log", async () => {
        await admin.savePolicy(user, scope, save(TEAM));
        expect(state.saved).toHaveLength(1);
        expect(state.audits.map((event) => event.action)).toEqual(["polar.access.saved"]);
    });

    it("refuses somebody without polar.manage", async () => {
        state.manages = false;
        await expect(admin.savePolicy(user, scope, save(TEAM))).rejects.toBeInstanceOf(admin.CompanyRefused);
        expect(state.saved).toEqual([]);
    });

    it("refuses a group of another organization", async () => {
        await expect(admin.savePolicy(user, scope, save(OTHER))).rejects.toBeInstanceOf(admin.CompanyRefused);
    });

    it("keeps the whole deployment's rules to administrators", async () => {
        await expect(admin.savePolicy(user, { level: "instance" }, save(TEAM))).rejects.toBeInstanceOf(
            admin.CompanyRefused
        );
    });
});
