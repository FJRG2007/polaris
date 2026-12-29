/**
 * Code environments on the server, with the database replaced by a store the
 * test reads: secrets sealed with the master key and opened only for a boot,
 * never in a view; a person's own and the organization's, the latter changed
 * only by somebody who may keep them; delete refused while a session runs in
 * one; the environment a start lands on, and a boot's own in one query that
 * refuses rather than starting without what it says.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";

const MASTER = randomBytes(32).toString("base64");
const ME = "00000000-0000-4000-8000-00000000aa01";
const OTHER = "00000000-0000-4000-8000-00000000aa02";
const SESSION = "00000000-0000-4000-8000-00000000aa03";

type Row = Record<string, unknown> & { id: string };
const db = {
    environments: [] as Row[],
    memberOf: [] as string[],
    defaults: [] as { userId: string; environmentId: string }[],
    sessions: [] as Row[],
    connectors: [] as Row[],
    repos: [] as Row[],
    calls: [] as { model: string; op: string; args: unknown }[],
    seq: 0
};

function test(row: Row, where: Record<string, unknown> | undefined): boolean {
    if (!where) return true;
    return Object.entries(where).every(([key, wanted]) => {
        if (key === "OR") return (wanted as Record<string, unknown>[]).some((part) => test(row, part));
        if (key === "AND") return (wanted as Record<string, unknown>[]).every((part) => test(row, part));
        const value = row[key];
        if (wanted && typeof wanted === "object" && !Array.isArray(wanted)) {
            const condition = wanted as Record<string, unknown>;
            if ("equals" in condition)
                return condition.mode === "insensitive"
                    ? String(value).toLowerCase() === String(condition.equals).toLowerCase()
                    : value === condition.equals;
            if ("not" in condition) return value !== condition.not;
            if ("has" in condition) return Array.isArray(value) && value.includes(condition.has);
            if ("notIn" in condition) return !(condition.notIn as unknown[]).includes(value);
            if ("in" in condition) return (condition.in as unknown[]).includes(value);
            if ("some" in condition) {
                const userId = (condition.some as { userId: string }).userId;
                return db.defaults.some((entry) => entry.environmentId === row.id && entry.userId === userId);
            }
        }
        return value === wanted;
    });
}

function pick(row: Row, select?: Record<string, unknown>): Record<string, unknown> {
    if (!select) return { ...row };
    const out: Record<string, unknown> = {};
    for (const [key, wanted] of Object.entries(select)) {
        if (key === "defaults") {
            const userId = ((wanted as { where: { userId: string } }).where).userId;
            out.defaults = db.defaults.filter((entry) => entry.environmentId === row.id && entry.userId === userId);
        } else if (key === "environment") {
            const found = db.environments.find((entry) => entry.id === row.environmentId);
            out.environment = found ? pick(found, (wanted as { select: Record<string, unknown> }).select) : null;
        } else out[key] = row[key];
    }
    return out;
}

const table = (name: string, rows: () => Row[]) => ({
    findMany: async (args: { where?: Record<string, unknown>; select?: Record<string, unknown>; take?: number }) => {
        db.calls.push({ model: name, op: "findMany", args });
        return rows()
            .filter((row) => test(row, args.where))
            .slice(0, args.take ?? Infinity)
            .map((row) => pick(row, args.select));
    },
    findFirst: async (args: { where?: Record<string, unknown>; select?: Record<string, unknown> }) => {
        db.calls.push({ model: name, op: "findFirst", args });
        const row = rows().find((entry) => test(entry, args.where));
        return row ? pick(row, args.select) : null;
    },
    findUnique: async (args: { where: Record<string, unknown>; select?: Record<string, unknown> }) => {
        db.calls.push({ model: name, op: "findUnique", args });
        const row = rows().find((entry) => test(entry, args.where));
        return row ? pick(row, args.select) : null;
    },
    count: async (args: { where?: Record<string, unknown> }) => {
        db.calls.push({ model: name, op: "count", args });
        return rows().filter((row) => test(row, args.where)).length;
    }
});

vi.mock("@polaris/config", async (original) => ({
    ...(await original<typeof import("@polaris/config")>()),
    loadEnv: () => ({ POLARIS_MASTER_KEY: MASTER })
}));

vi.mock("@/lib/workspace-host", () => ({ orgAccess: async () => ({ role: "member", permissions: [] }) }));

vi.mock("@polaris/db", () => {
    class PrismaClientKnownRequestError extends Error {
        code: string;
        constructor(message: string, code: string) {
            super(message);
            this.code = code;
        }
    }
    const environments = table("agentEnvironment", () => db.environments);
    return {
        Prisma: { PrismaClientKnownRequestError },
        prisma: {
            agentEnvironment: {
                ...environments,
                create: async (args: { data: Record<string, unknown>; select?: Record<string, unknown> }) => {
                    db.calls.push({ model: "agentEnvironment", op: "create", args });
                    db.seq += 1;
                    const row: Row = {
                        id: `00000000-0000-4000-8000-${String(db.seq).padStart(12, "0")}`,
                        createdAt: new Date(db.seq * 1000),
                        updatedAt: new Date(),
                        ...args.data
                    };
                    db.environments.push(row);
                    return pick(row, args.select);
                },
                update: async (args: { where: { id: string }; data: Record<string, unknown>; select?: Record<string, unknown> }) => {
                    db.calls.push({ model: "agentEnvironment", op: "update", args });
                    const row = db.environments.find((entry) => entry.id === args.where.id)!;
                    Object.assign(row, args.data, { updatedAt: new Date() });
                    return pick(row, args.select);
                },
                delete: async (args: { where: { id: string } }) => {
                    db.calls.push({ model: "agentEnvironment", op: "delete", args });
                    db.environments = db.environments.filter((entry) => entry.id !== args.where.id);
                    for (const session of db.sessions) if (session.environmentId === args.where.id) session.environmentId = null;
                }
            },
            organization: {
                findMany: async () => db.memberOf.map((id) => ({ id }))
            },
            user: { findUnique: async () => ({ isAdmin: false }) },
            agentEnvironmentDefault: {
                findUnique: async (args: { where: { userId: string } }) =>
                    db.defaults.find((entry) => entry.userId === args.where.userId) ?? null,
                upsert: async (args: { where: { userId: string }; create: { userId: string; environmentId: string } }) => {
                    db.defaults = db.defaults.filter((entry) => entry.userId !== args.where.userId);
                    db.defaults.push(args.create);
                },
                deleteMany: async (args: { where: { userId: string } }) => {
                    db.defaults = db.defaults.filter((entry) => entry.userId !== args.where.userId);
                }
            },
            agentSession: {
                ...table("agentSession", () => db.sessions),
                update: async (args: { where: { id: string }; data: Record<string, unknown> }) => {
                    db.calls.push({ model: "agentSession", op: "update", args });
                    Object.assign(db.sessions.find((entry) => entry.id === args.where.id)!, args.data);
                }
            },
            polarConnector: table("polarConnector", () => db.connectors),
            agentRepo: table("agentRepo", () => db.repos)
        }
    };
});

const store = await import("@/lib/agents/environments/store");

const mine = { userId: ME, manageOrganization: false };
const admin = { userId: OTHER, manageOrganization: true };
const valid = (over: Record<string, unknown> = {}) => ({
    name: "Backend",
    networkAccess: "limited",
    allowedHosts: ["api.example.com"],
    variables: "NODE_ENV=development",
    secrets: { set: { API_TOKEN: "tok-very-secret-1", PEM: "line1\nline2" }, remove: [] },
    setupScript: "echo hi",
    repositories: ["acme/app"],
    ...over
});

beforeEach(() => {
    db.environments = [];
    db.memberOf = [];
    db.defaults = [];
    db.repos = [];
    db.sessions = [];
    db.connectors = [];
    db.calls = [];
    db.seq = 0;
});

async function created(actor = mine, over: Record<string, unknown> = {}) {
    const result = await store.createEnvironment(actor, valid(over));
    if ("problem" in result) throw new Error(result.problem);
    return result.view;
}

describe("secrets", () => {
    it("are sealed at rest, named in views, and never returned", async () => {
        const view = await created();
        const row = db.environments[0]!;
        expect(row.secretNames).toEqual(["API_TOKEN", "PEM"]);
        expect(row.encryptedSecrets).toBeInstanceOf(Uint8Array);
        expect(Buffer.from(row.encryptedSecrets as Uint8Array).toString("utf8")).not.toContain("tok-very-secret-1");
        expect(JSON.stringify(view)).not.toContain("tok-very-secret-1");
        expect(view.secretNames).toEqual(["API_TOKEN", "PEM"]);
        const listed = await store.listEnvironments(mine);
        expect(JSON.stringify(listed)).not.toContain("tok-very-secret-1");
        expect(JSON.stringify(await store.getEnvironment(mine, view.id))).not.toContain("tok-very-secret-1");
    });

    it("round-trip through the envelope, and change only as changes", async () => {
        const view = await created();
        expect(store.openSecrets(db.environments[0] as never)).toEqual({ API_TOKEN: "tok-very-secret-1", PEM: "line1\nline2" });
        // A save that names no secret leaves them sealed as they were.
        const before = db.environments[0]!.encryptedSecrets;
        await store.updateEnvironment(mine, view.id, valid({ secrets: { set: {}, remove: [] } }));
        expect(db.environments[0]!.encryptedSecrets).toBe(before);
        await store.updateEnvironment(mine, view.id, valid({ secrets: { set: { NEW: "n" }, remove: ["PEM"] } }));
        expect(store.openSecrets(db.environments[0] as never)).toEqual({ API_TOKEN: "tok-very-secret-1", NEW: "n" });
        expect(db.environments[0]!.secretNames).toEqual(["API_TOKEN", "NEW"]);
    });

    it("that cannot be opened stop a boot rather than start it without them", async () => {
        const view = await created();
        db.environments[0]!.secretsKeyId = "another-key";
        db.sessions.push({ id: SESSION, environmentId: view.id, startedById: ME, place: "local", state: "starting" });
        await expect(store.environmentForBoot(SESSION, ME)).rejects.toThrow(/could not be opened/);
        expect(await store.updateEnvironment(mine, view.id, valid({ secrets: { set: { X: "y" }, remove: [] } }))).toEqual({
            problem: "secretsUnreadable"
        });
    });
});

describe("who may do what", () => {
    it("keeps a person to their own, and the organization's to whoever keeps them", async () => {
        expect(await store.createEnvironment(mine, valid({ scope: "organization" }))).toEqual({ problem: "forbidden" });
        const shared = await created(admin, { scope: "organization", name: "Shared" });
        expect(db.environments.find((row) => row.id === shared.id)!.ownerId).toBeNull();
        const own = await created();

        // Both visible to me; only mine editable by me.
        const listed = await store.listEnvironments(mine);
        // Ordered by the database (own first); the stand-in here does not sort.
        expect(listed.map((view) => [view.name, view.canEdit]).sort()).toEqual([
            ["Backend", true],
            ["Shared", false]
        ]);
        expect(await store.updateEnvironment(mine, shared.id, valid({ name: "Mine now" }))).toEqual({ problem: "forbidden" });
        expect(await store.deleteEnvironment(mine, shared.id)).toEqual({ problem: "forbidden" });

        // Another person's is not even there for me.
        const theirs = await created({ userId: OTHER, manageOrganization: false }, { name: "Theirs" });
        expect(await store.getEnvironment(mine, theirs.id)).toBeNull();
        expect(await store.updateEnvironment(mine, theirs.id, valid())).toEqual({ problem: "notFound" });
        expect(await store.setDefaultEnvironment(mine, theirs.id)).toEqual({ problem: "notFound" });
        expect(own.scope).toBe("personal");
    });

    it("keeps another organization's out of a key's reach, and its role over changing its own", async () => {
        const theirs = await created({ userId: OTHER, manageOrganization: true, orgId: "org-b" }, { scope: "organization", name: "Theirs" });
        const key = { userId: ME, manageOrganization: true };
        expect(await store.listEnvironments(key)).toEqual([]);
        expect(await store.getEnvironment(key, theirs.id)).toBeNull();
        expect(await store.updateEnvironment(key, theirs.id, valid({ name: "Mine" }))).toEqual({ problem: "notFound" });
        expect(await store.deleteEnvironment(key, theirs.id)).toEqual({ problem: "notFound" });
        expect(await store.environmentForStart(ME, { explicit: theirs.id, repository: null })).toEqual({ problem: "notFound" });

        // A member whose role there does not manage agents reads it and no more.
        db.memberOf = ["org-b"];
        expect((await store.listEnvironments(key)).map((view) => [view.name, view.canEdit])).toEqual([["Theirs", false]]);
        expect(await store.deleteEnvironment(key, theirs.id)).toEqual({ problem: "forbidden" });
    });

    it("names its owner in every query, and bounds every list", async () => {
        await created();
        await store.listEnvironments(mine);
        const reads = db.calls.filter((call) => call.model === "agentEnvironment" && call.op !== "create");
        for (const call of reads) expect(JSON.stringify(call.args)).toContain(ME);
        const lists = db.calls.filter((call) => call.op === "findMany");
        for (const call of lists) expect((call.args as { take?: number }).take).toBeGreaterThan(0);
    });

    it("refuses a second name in the same place, whatever the case", async () => {
        await created();
        expect(await store.createEnvironment(mine, valid({ name: "BACKEND" }))).toEqual({ problem: "nameTaken" });
        // Somebody else may have their own Backend.
        expect("view" in (await store.createEnvironment({ userId: OTHER, manageOrganization: false }, valid()))).toBe(true);
    });

    it("refuses invalid input before anything is read", async () => {
        const refused = await store.createEnvironment(mine, valid({ allowedHosts: ["*.evil.com"] }));
        expect(refused).toEqual({ problem: "issues", issues: [{ field: "allowedHosts", at: "*.evil.com", problem: "hostWildcard" }] });
        expect(db.calls).toEqual([]);
    });
});

describe("deleting and copying", () => {
    it("refuses while a session that has not ended runs in it", async () => {
        const view = await created();
        db.sessions.push({ id: SESSION, environmentId: view.id, state: "idle", startedById: ME });
        expect(await store.deleteEnvironment(mine, view.id)).toEqual({ problem: "inUse", count: 1 });
        db.sessions[0]!.state = "stopped";
        expect(await store.deleteEnvironment(mine, view.id)).toEqual({ deleted: true });
        expect(db.environments).toEqual([]);
    });

    it("copies the organization's into a personal one without its secrets", async () => {
        const shared = await created(admin, { scope: "organization", name: "Shared" });
        const copy = await store.duplicateEnvironment(mine, shared.id);
        if ("problem" in copy) throw new Error(copy.problem);
        expect(copy.view.name).toBe("Shared (copy)");
        expect(copy.view.scope).toBe("personal");
        expect(copy.view.secretNames).toEqual([]);
        expect(copy.view.allowedHosts).toEqual(["api.example.com"]);
        const own = await created();
        const mineCopy = await store.duplicateEnvironment(mine, own.id);
        if ("problem" in mineCopy) throw new Error(mineCopy.problem);
        expect(mineCopy.view.secretNames).toEqual(["API_TOKEN", "PEM"]);
        expect(store.copyName("Backend", ["Backend (copy)"])).toBe("Backend (copy 2)");
    });
});

describe("where a start lands", () => {
    it("takes the named one, then the repository's (own first), then the default, else none", async () => {
        const shared = await created(admin, { scope: "organization", name: "Shared", repositories: ["acme/app", "acme/web"] });
        const own = await created(mine, { name: "Own", repositories: ["acme/app"] });
        const plain = await created(mine, { name: "Plain", repositories: [] });
        await store.setDefaultEnvironment(mine, plain.id);

        expect(await store.environmentForStart(ME, { explicit: null, repository: "Acme/App" })).toEqual({ id: own.id });
        expect(await store.environmentForStart(ME, { explicit: null, repository: "acme/web" })).toEqual({ id: shared.id });
        expect(await store.environmentForStart(ME, { explicit: null, repository: "acme/other" })).toEqual({ id: plain.id });
        expect(await store.environmentForStart(ME, { explicit: "shared", repository: "acme/app" })).toEqual({ id: shared.id });
        expect(await store.environmentForStart(ME, { explicit: plain.id, repository: null })).toEqual({ id: plain.id });
        expect(await store.environmentForStart(ME, { explicit: "nope", repository: null })).toEqual({ problem: "notFound" });

        await store.setDefaultEnvironment(mine, null);
        expect(await store.environmentForStart(ME, { explicit: null, repository: null })).toEqual({ id: null });

        // Somebody else's is never landed on, by name or by id.
        const theirs = await created({ userId: OTHER, manageOrganization: false }, { name: "Theirs" });
        expect(await store.environmentForStart(ME, { explicit: theirs.id, repository: null })).toEqual({ problem: "notFound" });
        // One read per resolution.
        db.calls = [];
        await store.environmentForStart(ME, { explicit: null, repository: "acme/app" });
        expect(db.calls.filter((call) => call.model === "agentEnvironment")).toHaveLength(1);
    });
});

describe("a start that names no environment", () => {
    const REPO = "00000000-0000-4000-8000-00000000bb01";

    it("runs in the person's environment for the repository, else their default", async () => {
        db.repos = [{ id: REPO, repoFullName: "acme/app" }];
        const own = await created(mine, { name: "Own", repositories: ["acme/app"] });
        const plain = await created(mine, { name: "Plain", repositories: [] });
        await store.setDefaultEnvironment(mine, plain.id);
        expect(await store.defaultEnvironmentFor({ startedById: ME, repoId: REPO, place: "local" })).toBe(own.id);
        expect(await store.defaultEnvironmentFor({ startedById: ME, repoId: null, place: "local" })).toBe(plain.id);
    });

    it("runs a session started from another in its parent's, never a wider one", async () => {
        const sealed = await created(mine, { name: "Sealed", networkAccess: "none", repositories: [] });
        const open = await created(mine, { name: "Open", networkAccess: "unrestricted", repositories: [] });
        await store.setDefaultEnvironment(mine, open.id);
        db.sessions.push({ id: SESSION, environmentId: sealed.id, startedById: ME, place: "local", state: "running" });
        expect(await store.defaultEnvironmentFor({ startedById: ME, repoId: null, place: "local", parentId: SESSION })).toBe(
            sealed.id
        );
        db.sessions[0]!.environmentId = null;
        expect(await store.defaultEnvironmentFor({ startedById: ME, repoId: null, place: "local", parentId: SESSION })).toBeNull();
    });

    it("keeps what the start named, none included, and gives a server or computer session none", async () => {
        const plain = await created(mine, { name: "Plain", repositories: [] });
        await store.setDefaultEnvironment(mine, plain.id);
        expect(await store.defaultEnvironmentFor({ startedById: ME, repoId: null, place: "local", environmentId: null })).toBeNull();
        expect(
            await store.defaultEnvironmentFor({ startedById: ME, repoId: null, place: "local", environmentId: plain.id })
        ).toBe(plain.id);
        expect(await store.defaultEnvironmentFor({ startedById: ME, repoId: null, place: "host" })).toBeNull();
        expect(await store.defaultEnvironmentFor({ startedById: ME, repoId: null, place: "computer" })).toBeNull();
    });

    it("starts in none, not at all, when environments cannot be read", async () => {
        const original = db.environments;
        Object.defineProperty(db, "environments", {
            configurable: true,
            get: () => {
                throw new Error("database down");
            }
        });
        try {
            expect(await store.defaultEnvironmentFor({ startedById: ME, repoId: null, place: "local" })).toBeNull();
        } finally {
            Object.defineProperty(db, "environments", { configurable: true, writable: true, value: original });
        }
    });
});

describe("a session's boot", () => {
    it("reads its environment in one query, secrets opened", async () => {
        const view = await created(mine, { networkAccess: "limited", allowMcpServers: false });
        db.sessions.push({ id: SESSION, environmentId: view.id, startedById: ME, place: "local", state: "starting" });
        db.calls = [];
        const boot = await store.environmentForBoot(SESSION, ME);
        expect(boot).toEqual(
            expect.objectContaining({
                name: "Backend",
                networkAccess: "limited",
                allowedHosts: ["api.example.com"],
                variables: { NODE_ENV: "development" },
                secrets: { API_TOKEN: "tok-very-secret-1", PEM: "line1\nline2" },
                setupScript: "echo hi",
                mcpUrls: []
            })
        );
        expect(db.calls).toHaveLength(1);
    });

    it("reads the person's MCP servers only when they can matter", async () => {
        const view = await created(mine, { allowMcpServers: true });
        db.sessions.push({ id: SESSION, environmentId: view.id, startedById: ME, place: "local", state: "starting" });
        db.connectors.push({ id: "c1", ownerId: ME, enabled: true, url: "https://mcp.example.com" });
        db.connectors.push({ id: "c2", ownerId: OTHER, enabled: true, url: "https://theirs.example.com" });
        expect((await store.environmentForBoot(SESSION, ME))?.mcpUrls).toEqual(["https://mcp.example.com"]);
    });

    it("is none without an environment, and refuses one that is no longer the owner's", async () => {
        db.sessions.push({ id: SESSION, environmentId: null, startedById: ME, place: "local", state: "starting" });
        expect(await store.environmentForBoot(SESSION, ME)).toBeNull();
        const theirs = await created({ userId: OTHER, manageOrganization: false });
        db.sessions[0]!.environmentId = theirs.id;
        await expect(store.environmentForBoot(SESSION, ME)).rejects.toBeInstanceOf(store.EnvironmentRefusal);
        db.sessions[0]!.environmentId = "00000000-0000-4000-8000-00000000dead";
        await expect(store.environmentForBoot(SESSION, ME)).rejects.toThrow(/deleted/);
    });

    it("moves a session to another environment only for its own starter, and only a container", async () => {
        const view = await created();
        db.sessions.push({ id: SESSION, environmentId: null, startedById: ME, place: "local", state: "idle" });
        expect(await store.setSessionEnvironment(OTHER, SESSION, view.id)).toEqual({ problem: "notFound" });
        expect(await store.setSessionEnvironment(ME, SESSION, view.id)).toEqual({ ok: true });
        expect(db.sessions[0]!.environmentId).toBe(view.id);
        db.sessions[0]!.place = "host";
        expect(await store.setSessionEnvironment(ME, SESSION, view.id)).toEqual({ problem: "notContainer" });
        expect(await store.setSessionEnvironment(ME, SESSION, null)).toEqual({ ok: true });
    });
});

describe("network secrets", () => {
    const stripe = { name: "Stripe", host: "api.example.com", header: "Authorization", prefix: "Bearer", value: "sk_live_network_1" };

    it("are sealed apart, and a view names their host and header, never their value", async () => {
        const view = await created(mine, { networkSecrets: { set: [stripe], remove: [] } });
        expect(view.networkSecrets).toEqual([{ name: "Stripe", host: "api.example.com", header: "Authorization", prefix: "Bearer" }]);
        expect(JSON.stringify(view)).not.toContain("sk_live_network_1");
        const row = db.environments[0]!;
        expect(row.encryptedNetworkSecrets).toBeInstanceOf(Uint8Array);
        expect(JSON.stringify(row.networkSecrets)).not.toContain("sk_live_network_1");
        expect(Buffer.from(row.encryptedNetworkSecrets as Uint8Array).toString("utf8")).not.toContain("sk_live_network_1");
        for (const listed of await store.listEnvironments(mine)) expect(JSON.stringify(listed)).not.toContain("sk_live_network_1");
        expect(JSON.stringify(await store.getEnvironment(mine, view.id))).not.toContain("sk_live_network_1");
    });

    it("keep the stored value when a change sends none, and need one when new", async () => {
        const view = await created(mine, { networkSecrets: { set: [stripe], remove: [] } });
        const { value: _value, ...withoutValue } = stripe;
        const moved = await store.updateEnvironment(mine, view.id, valid({ networkSecrets: { set: [{ ...withoutValue, header: "X-Api-Key", prefix: "" }], remove: [] } }));
        expect("view" in moved && moved.view.networkSecrets[0]).toEqual({ name: "Stripe", host: "api.example.com", header: "X-Api-Key", prefix: "" });
        db.sessions.push({ id: SESSION, environmentId: view.id, startedById: ME, place: "local", state: "starting" });
        expect((await store.environmentForBoot(SESSION, ME))?.networkSecrets).toEqual([
            { name: "Stripe", host: "api.example.com", header: "X-Api-Key", prefix: "", value: "sk_live_network_1" }
        ]);
        const fresh = await store.updateEnvironment(mine, view.id, valid({ networkSecrets: { set: [{ ...withoutValue, name: "Other" }], remove: [] } }));
        expect(fresh).toEqual({ problem: "issues", issues: [{ field: "networkSecrets", at: "Other", problem: "required" }] });
    });

    it("are removed by name, and every other field's change leaves them alone", async () => {
        const view = await created(mine, { networkSecrets: { set: [stripe], remove: [] } });
        const sealed = db.environments[0]!.encryptedNetworkSecrets;
        const renamed = await store.updateEnvironment(mine, view.id, valid({ name: "Renamed" }));
        expect("view" in renamed && renamed.view.networkSecrets).toHaveLength(1);
        expect(db.environments[0]!.encryptedNetworkSecrets).toBe(sealed);
        const removed = await store.updateEnvironment(mine, view.id, valid({ networkSecrets: { set: [], remove: ["stripe"] } }));
        expect("view" in removed && removed.view.networkSecrets).toEqual([]);
        expect(db.environments[0]!.encryptedNetworkSecrets).toBeNull();
    });

    it("are refused for a host the environment never reaches, now or after its network narrows", async () => {
        const refused = await store.createEnvironment(mine, valid({ networkSecrets: { set: [{ ...stripe, host: "api.other.com" }], remove: [] } }));
        expect(refused).toEqual({ problem: "issues", issues: [{ field: "networkSecrets", at: "Stripe", problem: "hostNotAllowed" }] });
        const view = await created(mine, { networkSecrets: { set: [stripe], remove: [] } });
        const narrowed = await store.updateEnvironment(mine, view.id, valid({ allowedHosts: [] }));
        expect(narrowed).toEqual({ problem: "issues", issues: [{ field: "networkSecrets", at: "Stripe", problem: "hostNotAllowed" }] });
        // Full access reaches any host.
        expect("view" in (await store.updateEnvironment(mine, view.id, valid({ networkAccess: "unrestricted", allowedHosts: [] })))).toBe(true);
    });

    it("refuse two bound to the same header of one host", async () => {
        const refused = await store.createEnvironment(
            mine,
            valid({ networkSecrets: { set: [stripe, { ...stripe, name: "Second", header: "authorization" }], remove: [] } })
        );
        expect(refused).toEqual({
            problem: "issues",
            issues: [{ field: "networkSecrets", at: expect.any(String), problem: "duplicate" }]
        });
    });

    it("come along in a copy only from an environment the person may edit", async () => {
        const theirs = await created(admin, { scope: "organization", networkSecrets: { set: [stripe], remove: [] } });
        const copy = await store.duplicateEnvironment(mine, theirs.id);
        expect("view" in copy && copy.view.networkSecrets).toEqual([]);
        const own = await created(mine, { name: "Mine", networkSecrets: { set: [stripe], remove: [] } });
        const mineCopy = await store.duplicateEnvironment(mine, own.id);
        expect("view" in mineCopy && mineCopy.view.networkSecrets).toHaveLength(1);
    });

    it("stop a boot rather than start without them when they cannot be opened", async () => {
        const view = await created(mine, { networkSecrets: { set: [stripe], remove: [] } });
        db.environments[0]!.encryptedNetworkSecrets = new Uint8Array(randomBytes(48));
        db.sessions.push({ id: SESSION, environmentId: view.id, startedById: ME, place: "local", state: "starting" });
        await expect(store.environmentForBoot(SESSION, ME)).rejects.toBeInstanceOf(store.EnvironmentRefusal);
        expect(await store.updateEnvironment(mine, view.id, valid({ networkSecrets: { set: [], remove: ["Stripe"] } }))).toEqual({
            problem: "secretsUnreadable"
        });
    });

    it("are read for an environment saved before they existed as none", async () => {
        const view = await created();
        delete db.environments[0]!.networkSecrets;
        delete db.environments[0]!.encryptedNetworkSecrets;
        expect((await store.getEnvironment(mine, view.id))?.networkSecrets).toEqual([]);
        db.sessions.push({ id: SESSION, environmentId: view.id, startedById: ME, place: "local", state: "starting" });
        expect((await store.environmentForBoot(SESSION, ME))?.networkSecrets).toEqual([]);
    });
});
