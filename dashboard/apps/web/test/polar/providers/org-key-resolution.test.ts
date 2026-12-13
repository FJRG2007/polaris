/**
 * Organization provider keys and "Available to", end to end through key
 * resolution: a call spends the person's own keys, then the organization's it
 * acts for, then the deployment's; one organization never sees another's keys,
 * nor does the deployment's list; and a restricted deployment or organization
 * key reaches only the people its audience names.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

interface Row {
    id: string;
    userId: string | null;
    orgId: string | null;
    provider: string;
    audience: string;
    enabled: boolean;
    expiresAt: Date | null;
    priority: number;
}

const state = vi.hoisted(() => ({
    rows: [] as Row[],
    settings: new Map<string, string>(),
    groups: new Map<string, string[]>(),
    roles: new Map<string, string[]>(),
    teams: new Map<string, string[]>(),
    members: [] as Array<{
        userId: string;
        orgId: string;
        role: string;
        restricted: boolean;
        suspendedAt: Date | null;
    }>,
    owners: new Map<string, string>()
}));

/** The where clauses model-keys writes: owner columns, enabled, expiry. */
function matches(row: Row, where: Record<string, unknown> = {}): boolean {
    if ("userId" in where && where.userId !== row.userId) return false;
    if ("orgId" in where && where.orgId !== row.orgId) return false;
    if ("enabled" in where && where.enabled !== row.enabled) return false;
    if (where.id !== undefined && where.id !== row.id) return false;
    if (Array.isArray(where.OR)) {
        const now = Date.now();
        const live = (where.OR as Array<Record<string, unknown>>).some((clause) =>
            "expiresAt" in clause
                ? clause.expiresAt === null
                    ? row.expiresAt === null
                    : row.expiresAt !== null && row.expiresAt.getTime() > now
                : matches(row, clause)
        );
        if (!live) return false;
    }
    return true;
}

const view = (row: Row) => ({
    ...row,
    name: row.id,
    config: "{}",
    limits: "{}",
    coolingUntil: null,
    coolingReason: null,
    lastUsedAt: null,
    updatedAt: new Date(0),
    keyHint: "",
    probeState: "unknown",
    probedAt: null,
    probeQuota: null,
    encryptedSecret: Buffer.from(row.id),
    secretNonce: Buffer.from("n"),
    secretKeyId: "k"
});

vi.mock("@polaris/db", () => ({
    prisma: {
        userModelKey: {
            findMany: vi.fn(async ({ where }: { where?: Record<string, unknown> } = {}) =>
                state.rows
                    .filter((row) => matches(row, where))
                    .sort((a, b) => a.priority - b.priority)
                    .map(view)
            ),
            updateMany: vi.fn(async () => ({ count: 0 }))
        },
        modelKeyStrategy: { findMany: vi.fn(async () => []) },
        polarUsage: { groupBy: vi.fn(async () => []) },
        groupMember: {
            findMany: vi.fn(async ({ where }: { where: { userId: string } }) =>
                (state.groups.get(where.userId) ?? []).map((groupId) => ({ groupId }))
            )
        },
        userRole: {
            findMany: vi.fn(async ({ where }: { where: { userId: string } }) =>
                (state.roles.get(where.userId) ?? []).map((roleId) => ({ roleId }))
            )
        },
        teamMember: {
            findMany: vi.fn(async ({ where }: { where: { userId: string } }) =>
                (state.teams.get(where.userId) ?? []).map((teamId) => ({ teamId }))
            )
        },
        organizationMember: {
            findMany: vi.fn(async ({ where }: { where: { userId: string } }) =>
                state.members.filter((member) => member.userId === where.userId)
            )
        },
        organization: {
            findMany: vi.fn(async ({ where }: { where: { ownerId: string } }) =>
                [...state.owners]
                    .filter(([, owner]) => owner === where.ownerId)
                    .map(([id]) => ({ id }))
            )
        }
    }
}));
vi.mock("@polaris/config", () => ({ loadEnv: () => ({ POLARIS_MASTER_KEY: "test" }) }));
vi.mock("@polaris/storage", () => ({
    encryptSecret: (value: string) => ({
        ciphertext: Buffer.from(value),
        nonce: Buffer.from("n"),
        keyId: "k"
    }),
    decryptSecret: (blob: { ciphertext: Buffer }) => `secret-of-${blob.ciphertext.toString()}`,
    CredentialDecryptError: class extends Error {},
    secretFingerprint: (value: string) => `fp-${value}`
}));
vi.mock("@/lib/setting-store", () => ({
    getSetting: async (key: string) => state.settings.get(key) ?? null,
    setSetting: async () => undefined
}));

const keys = await import("@/lib/agents/model-keys");
const strategy = await import("@/lib/agents/key-strategy");
const keyless = await import("@/lib/polar/keyless");

const ORG_A = "0190a000-0000-7000-8000-00000000000a";
const ORG_B = "0190a000-0000-7000-8000-00000000000b";
const GROUP = "0190a000-0000-7000-8000-0000000000f1";
const TEAM_A = "0190a000-0000-7000-8000-0000000000e1";

let order = 0;
function key(
    id: string,
    owner: { userId?: string; orgId?: string },
    extra: Partial<Row> = {}
): Row {
    return {
        id,
        userId: owner.userId ?? null,
        orgId: owner.orgId ?? null,
        provider: "groq",
        audience: "",
        enabled: true,
        expiresAt: null,
        priority: order++,
        ...extra
    };
}

const ids = (found: Array<{ keyId?: string }>) => found.map((one) => one.keyId);

beforeEach(() => {
    order = 0;
    state.rows = [
        key("own", { userId: "u1" }),
        key("org-a", { orgId: ORG_A }),
        key("org-b", { orgId: ORG_B }),
        key("instance", {})
    ];
    state.settings = new Map();
    state.groups = new Map();
    state.roles = new Map();
    state.teams = new Map();
    state.members = [
        { userId: "u1", orgId: ORG_A, role: "member", restricted: false, suspendedAt: null },
        { userId: "u2", orgId: ORG_A, role: "member", restricted: false, suspendedAt: null }
    ];
    state.owners = new Map([[ORG_A, "owner-a"]]);
    strategy.resetKeyStrategies();
    keyless.resetKeyless();
});

describe("key source order", () => {
    it("is the person's own, then the organization's, then the deployment's", async () => {
        expect(
            ids(await keys.chatCredentialsFor("u1", "groq", null, Infinity, { orgId: ORG_A }))
        ).toEqual(["own", "org-a", "instance"]);
    });

    it("leaves the organization out when the call acts for none", async () => {
        expect(ids(await keys.chatCredentialsFor("u1", "groq"))).toEqual(["own", "instance"]);
    });

    it("bills an organization key as not the deployment's, and names its organization", async () => {
        const found = await keys.chatCredentialsFor("u2", "groq", null, Infinity, { orgId: ORG_A });
        expect(ids(found)).toEqual(["org-a", "instance"]);
        expect(found[0]).toMatchObject({ source: "own", orgId: ORG_A });
        expect(found[1]).toMatchObject({ source: "instance" });
        expect(found[1]?.orgId).toBeUndefined();
    });

    it("keeps the organization's keys for a person not allowed the deployment's", async () => {
        expect(
            ids(
                await keys.chatCredentialsFor("u2", "groq", null, Infinity, {
                    orgId: ORG_A,
                    instance: false
                })
            )
        ).toEqual(["org-a"]);
        expect(
            ids(await keys.chatCredentialsFor("u2", "groq", "instance", Infinity, { orgId: ORG_A }))
        ).toEqual(["instance"]);
    });

    it("says where each provider comes from, the organization's counting as not the deployment's", async () => {
        state.rows = [key("org-a", { orgId: ORG_A }), key("instance-x", {}, { provider: "xai" })];
        const sources = await keys.keySourcesFor("u2", ORG_A);
        expect(sources.get("groq")).toBe("own");
        expect(sources.get("xai")).toBe("instance");
        expect((await keys.keySourcesFor("u2")).has("groq")).toBe(false);
    });
});

describe("one owner's keys alone, for a providers table's Test", () => {
    it("reads only the organization's keys, never the tester's own or the deployment's", async () => {
        expect(
            ids(
                await keys.chatCredentialsFor("u1", "groq", "own", Infinity, {
                    orgId: ORG_A,
                    only: "org"
                })
            )
        ).toEqual(["org-a"]);
    });

    it("reads only the person's own keys, never the organization's they work from", async () => {
        expect(
            ids(
                await keys.chatCredentialsFor("u1", "groq", "own", Infinity, {
                    orgId: ORG_A,
                    only: "account"
                })
            )
        ).toEqual(["own"]);
        state.rows = [key("org-a", { orgId: ORG_A }), key("instance", {})];
        expect(
            ids(
                await keys.chatCredentialsFor("u1", "groq", null, Infinity, {
                    orgId: ORG_A,
                    only: "account"
                })
            )
        ).toEqual([]);
    });

    it("finds nothing for an organization test without the organization", async () => {
        expect(
            ids(await keys.chatCredentialsFor("u1", "groq", null, Infinity, { only: "org" }))
        ).toEqual([]);
    });
});

describe("which providers a Test reaches", () => {
    it("is the person's own only on their own table", async () => {
        expect([...(await keys.providersReachedFrom("u1", "u1"))]).toEqual(["groq"]);
        expect([...(await keys.providersReachedFrom("u2", "u1"))]).toEqual([]);
    });

    it("follows an organization key's audience", async () => {
        state.rows = [
            key("org-a", { orgId: ORG_A }, { audience: JSON.stringify({ teams: [TEAM_A] }) })
        ];
        state.teams.set("u1", [TEAM_A]);
        expect([...(await keys.providersReachedFrom("u1", keys.orgKeyOwner(ORG_A)))]).toEqual([
            "groq"
        ]);
        expect([...(await keys.providersReachedFrom("u2", keys.orgKeyOwner(ORG_A)))]).toEqual([]);
    });

    it("follows a deployment key's audience, and whether the deployment shares its keys", async () => {
        state.rows = [key("instance", {}, { audience: JSON.stringify({ groups: [GROUP] }) })];
        state.groups.set("u1", [GROUP]);
        expect([...(await keys.providersReachedFrom("u1", keys.INSTANCE))]).toEqual(["groq"]);
        expect([...(await keys.providersReachedFrom("u2", keys.INSTANCE))]).toEqual([]);
        state.settings.set("agents.keys.shareInstance", "off");
        expect([...(await keys.providersReachedFrom("u1", keys.INSTANCE))]).toEqual([]);
    });
});

describe("isolation between organizations", () => {
    it("never hands one organization's key to a call acting for another", async () => {
        const found = await keys.chatCredentialsFor("u1", "groq", null, Infinity, { orgId: ORG_B });
        expect(ids(found)).not.toContain("org-a");
        expect(ids(found)).toContain("org-b");
        expect(
            ids(await keys.chatCredentialsFor("u1", "groq", null, Infinity, { orgId: ORG_A }))
        ).not.toContain("org-b");
    });

    it("lists each owner's own rows only", async () => {
        expect((await keys.listModelKeys(keys.INSTANCE)).map((row) => row.id)).toEqual([
            "instance"
        ]);
        expect((await keys.listModelKeys(keys.orgKeyOwner(ORG_A))).map((row) => row.id)).toEqual([
            "org-a"
        ]);
        expect((await keys.listModelKeys(keys.orgKeyOwner(ORG_B))).map((row) => row.id)).toEqual([
            "org-b"
        ]);
        expect((await keys.listModelKeys("u1")).map((row) => row.id)).toEqual(["own"]);
    });

    it("keeps organization keys out of a deployment-only run", async () => {
        const secrets = await keys.runSecretsFor("u2");
        expect(Object.values(secrets ?? {})).not.toContain("secret-of-org-a");
        expect(Object.values(secrets ?? {})).toContain("secret-of-instance");
    });
});

describe("available to", () => {
    it("lets a restricted deployment key reach only the groups it names", async () => {
        state.rows = [key("instance", {}, { audience: JSON.stringify({ groups: [GROUP] }) })];
        state.groups.set("u1", [GROUP]);
        expect(ids(await keys.chatCredentialsFor("u1", "groq"))).toEqual(["instance"]);
        expect(ids(await keys.chatCredentialsFor("u2", "groq"))).toEqual([]);
        expect((await keys.keySourcesFor("u2")).has("groq")).toBe(false);
        expect((await keys.keySourcesFor("u1")).get("groq")).toBe("instance");
        expect(Object.values((await keys.runSecretsFor("u2")) ?? {})).not.toContain(
            "secret-of-instance"
        );
    });

    it("lets a restricted organization key reach only its listed teams, and always its owner", async () => {
        state.rows = [
            key("org-a", { orgId: ORG_A }, { audience: JSON.stringify({ teams: [TEAM_A] }) })
        ];
        state.teams.set("u1", [TEAM_A]);
        state.members.push({
            userId: "owner-a",
            orgId: ORG_A,
            role: "admin",
            restricted: false,
            suspendedAt: null
        });
        expect(
            ids(await keys.chatCredentialsFor("u1", "groq", null, Infinity, { orgId: ORG_A }))
        ).toEqual(["org-a"]);
        expect(
            ids(await keys.chatCredentialsFor("u2", "groq", null, Infinity, { orgId: ORG_A }))
        ).toEqual([]);
        expect(
            ids(await keys.chatCredentialsFor("owner-a", "groq", null, Infinity, { orgId: ORG_A }))
        ).toEqual(["org-a"]);
    });

    it("keeps a restricted or suspended member out of an organization key open to everyone", async () => {
        state.rows = [key("org-a", { orgId: ORG_A })];
        state.members = [
            { userId: "u2", orgId: ORG_A, role: "guest", restricted: true, suspendedAt: null }
        ];
        expect(
            ids(await keys.chatCredentialsFor("u2", "groq", null, Infinity, { orgId: ORG_A }))
        ).toEqual([]);
        state.rows = [
            key("org-a", { orgId: ORG_A }, { audience: JSON.stringify({ orgRoles: ["guest"] }) })
        ];
        expect(
            ids(await keys.chatCredentialsFor("u2", "groq", null, Infinity, { orgId: ORG_A }))
        ).toEqual(["org-a"]);
    });

    it("admits nobody when a stored audience no longer reads", async () => {
        state.rows = [key("instance", {}, { audience: "{not json" })];
        expect(ids(await keys.chatCredentialsFor("u1", "groq"))).toEqual([]);
    });

    it("does not narrow the deployment asking about its own keys", async () => {
        state.rows = [key("instance", {}, { audience: JSON.stringify({ groups: [GROUP] }) })];
        expect(ids(await keys.chatCredentialsFor(keys.INSTANCE, "groq"))).toEqual(["instance"]);
    });
});
