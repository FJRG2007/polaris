/**
 * Every write to an organization's provider keys is audited with the
 * organization, so its own history shows it; an account's and the
 * deployment's rows carry no organization, as before.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ audits: [] as Array<Record<string, unknown>> }));

vi.mock("@/lib/audit-service", () => ({
    recordAudit: async (entry: Record<string, unknown>) => void state.audits.push(entry)
}));
vi.mock("@/lib/agents/model-keys", () => ({
    setModelKeyEnabled: async () => true,
    deleteModelKey: async () => true,
    createModelKey: vi.fn(),
    heldModelKey: vi.fn(),
    isStorableProvider: vi.fn(),
    ownerHasModelKeyName: vi.fn(),
    ownerHasModelSecret: vi.fn(),
    providerOfModelKey: vi.fn(),
    reorderModelKeys: vi.fn(),
    updateModelKey: vi.fn()
}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/agents/provider-key-check", () => ({ checkProviderKey: vi.fn() }));
vi.mock("@/lib/i18n/reader-words", () => ({ readerWords: async () => (key: string) => key }));
vi.mock("@/lib/agents/agent-signins", () => ({ agentSignins: () => [] }));
vi.mock("@/lib/agents/machine-logins", () => ({ machineLoginOf: async () => null }));

const { toggleKey, removeKeys } = await import("@/lib/agents/model-key-actions");
const { orgKeyOwner } = await import("@/lib/agents/key-owner");

const ORG = "0190a000-0000-7000-8000-00000000000a";
const ID = "0190a3c2-7a3e-7000-8000-000000000001";
const base = { actorId: "u1", path: "/x" };
const org = { ...base, owner: orgKeyOwner(ORG), audit: "org" as const };
const account = { ...base, owner: "u1", audit: "account" as const };
const instance = { ...base, owner: null, audit: "instance" as const };

beforeEach(() => {
    state.audits = [];
});

describe("auditing key writes", () => {
    it("carries the organization on an organization's toggle and delete", async () => {
        await toggleKey(org, { id: ID, enabled: false });
        await removeKeys(org, { ids: [ID] });
        expect(state.audits).toHaveLength(2);
        for (const entry of state.audits)
            expect(entry).toMatchObject({ orgId: ORG, actorId: "u1" });
        expect(state.audits.map((entry) => entry.action)).toEqual([
            "org.ai-key.disabled",
            "org.ai-key.deleted"
        ]);
    });

    it("leaves an account's and the deployment's rows without an organization", async () => {
        await toggleKey(account, { id: ID, enabled: false });
        await toggleKey(instance, { id: ID, enabled: true });
        expect(state.audits).toHaveLength(2);
        for (const entry of state.audits) expect(entry).not.toHaveProperty("orgId");
    });
});
