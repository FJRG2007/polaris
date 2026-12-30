/**
 * The account's terminal list (`listTerminals`, behind /account/terminals and
 * GET /api/terminal/instances).
 *
 * What this pins: a terminal shows up from its approved sign-in, not from its
 * first relay socket, so one whose socket never got through - including every
 * sign-in from before this rule - is listed, named from its sign-in, and says
 * why it is not connected; an ended or another account's sign-in is not.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const ME = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

interface Key {
    id: string;
    userId: string;
    kind: string;
    scopes: string;
    revokedAt: Date | null;
    enabled: boolean;
    expiresAt: Date | null;
    clientName: string | null;
    clientOs: string | null;
    clientVersion: string | null;
    lastUsedUserAgent?: string | null;
}

interface Instance {
    id: string;
    userId: string;
    apiKeyId: string;
    name: string | null;
    label: string | null;
    os: string | null;
    version: string | null;
    relayNode: string | null;
    lastSeenAt: Date | null;
    createdAt: Date;
}

let keys: Key[] = [];
let instances: Instance[] = [];
let granted: Record<string, string[]> = {};

function key(over: Partial<Key>): Key {
    return {
        id: `key-${keys.length + 1}`,
        userId: ME,
        kind: "terminal",
        scopes: JSON.stringify(["polar.use", "terminal.control"]),
        revokedAt: null,
        enabled: true,
        expiresAt: null,
        clientName: "fixture-desk",
        clientOs: "windows",
        clientVersion: "0.2026.11.30",
        ...over
    };
}

const keyLive = (row: Key) => row.revokedAt === null && row.enabled;

vi.mock("@polaris/db", () => ({
    prisma: {
        user: {
            findMany: async ({ where }: { where: { id: { in: string[] } } }) =>
                where.id.in.map((id) => ({ id, isAdmin: false }))
        },
        apiKey: {
            findMany: async ({ where, take }: { where: Record<string, unknown>; take: number }) => {
                const now = new Date();
                return keys
                    .filter(
                        (row) =>
                            row.userId === where["userId"] &&
                            row.kind === where["kind"] &&
                            keyLive(row) &&
                            (!row.expiresAt || row.expiresAt > now) &&
                            !instances.some((one) => one.apiKeyId === row.id)
                    )
                    .slice(0, take)
                    .map((row) => ({ id: row.id }));
            }
        },
        terminalInstance: {
            createMany: async ({
                data,
                skipDuplicates
            }: {
                data: { userId: string; apiKeyId: string }[];
                skipDuplicates: boolean;
            }) => {
                expect(skipDuplicates).toBe(true);
                for (const one of data) {
                    if (instances.some((row) => row.apiKeyId === one.apiKeyId)) continue;
                    instances.push({
                        id: `inst-${instances.length + 1}`,
                        name: null,
                        label: null,
                        os: null,
                        version: null,
                        relayNode: null,
                        lastSeenAt: null,
                        createdAt: new Date(),
                        ...one
                    });
                }
                return { count: data.length };
            },
            findMany: async ({ where }: { where: { userId?: string } }) =>
                instances
                    .filter((row) => row.userId === where.userId)
                    .map((row) => ({ row, apiKey: keys.find((one) => one.id === row.apiKeyId)! }))
                    .filter(({ apiKey }) => keyLive(apiKey))
                    .map(({ row, apiKey }) => ({
                        ...row,
                        user: { name: null },
                        apiKey: {
                            scopes: apiKey.scopes,
                            clientName: apiKey.clientName,
                            clientOs: apiKey.clientOs,
                            clientVersion: apiKey.clientVersion,
                            lastUsedUserAgent: apiKey.lastUsedUserAgent ?? null
                        }
                    }))
        }
    }
}));
vi.mock("@polaris/auth", () => ({
    revokeApiKey: async () => undefined,
    getUserPermissions: async (userId: string) => new Set(granted[userId] ?? [])
}));
vi.mock("@polaris/core", () => ({
    hasPermission: (held: Iterable<string>, required: string) => [...held].includes(required)
}));
vi.mock("@/lib/access/forget", () => ({ forgetSubject: async () => undefined }));
vi.mock("@/lib/access/grants", () => ({ grantedSubjects: async () => new Map() }));
vi.mock("@/lib/terminal/relay", () => ({
    TERMINAL_GRANT: "terminal.instance",
    TERMINAL_CONTROL_SCOPE: "terminal.control"
}));

const { listTerminals } = await import("@/lib/terminal/instances");

beforeEach(() => {
    keys = [];
    instances = [];
    granted = { [ME]: ["terminal.control"] };
});

describe("listTerminals", () => {
    it("lists a signed-in terminal whose relay socket never authenticated", async () => {
        keys.push(key({}));
        const { owned } = await listTerminals(ME);
        expect(owned).toHaveLength(1);
        expect(owned[0]).toMatchObject({
            name: "fixture-desk",
            os: "windows",
            version: "0.2026.11.30",
            online: false,
            reachable: true,
            controlWithheld: false,
            lastSeenAt: null,
            access: "owner"
        });
        expect(instances[0]?.apiKeyId).toBe("key-1");
    });

    it("names the version the terminal last presented, and says when that one cannot connect", async () => {
        keys.push(
            key({
                clientOs: "Unknown OS",
                clientVersion: "v0.2026.11.29.20.57.oss_00",
                lastUsedUserAgent: "polaris-terminal/v0.2026.12.03.19.55.oss_00 (windows; x86_64)"
            })
        );
        const { owned } = await listTerminals(ME);
        expect(owned[0]).toMatchObject({ os: "windows", version: "v0.2026.12.03.19.55.oss_00", outdated: true });
    });

    it("says a release from before updates worked has to be downloaded by hand", async () => {
        keys.push(key({ clientOs: "windows", clientVersion: "v0.2026.11.29.20.57.oss_00" }));
        const { owned } = await listTerminals(ME);
        expect(owned[0]).toMatchObject({ outdated: true, manualUpdate: true });
    });

    it("does not call a fixed release, or one that has connected before, outdated", async () => {
        keys.push(key({ lastUsedUserAgent: "polaris-terminal/v0.2026.12.24.10.00.oss_00 (linux; x86_64)" }), key({ id: "key-2" }));
        instances.push({
            id: "inst-seen",
            userId: ME,
            apiKeyId: "key-2",
            name: null,
            label: null,
            os: "linux",
            version: "v0.2026.12.03.19.55.oss_00",
            relayNode: null,
            lastSeenAt: new Date(),
            createdAt: new Date()
        });
        const { owned } = await listTerminals(ME);
        expect(owned.map((one) => one.outdated)).toEqual([false, false]);
    });

    it("adopts each sign-in once, however often the list is read", async () => {
        keys.push(key({}));
        await listTerminals(ME);
        await listTerminals(ME);
        expect(instances).toHaveLength(1);
    });

    it("keeps the row the relay already made, with what its hello reported", async () => {
        keys.push(key({}));
        instances.push({
            id: "inst-relay",
            userId: ME,
            apiKeyId: "key-1",
            name: "reported-name",
            label: null,
            os: "linux",
            version: "1.0.0",
            relayNode: "node-a",
            lastSeenAt: new Date(),
            createdAt: new Date()
        });
        const { owned } = await listTerminals(ME);
        expect(owned.map((one) => [one.id, one.name, one.online])).toEqual([
            ["inst-relay", "reported-name", true]
        ]);
        expect(instances).toHaveLength(1);
    });

    it("says a sign-in without terminal.control cannot be reached", async () => {
        keys.push(key({ scopes: JSON.stringify(["polar.use"]) }));
        const { owned } = await listTerminals(ME);
        expect(owned[0]).toMatchObject({ reachable: false, controlWithheld: false });
    });

    it("says the account lacks terminal access when its owner no longer holds terminal.control", async () => {
        keys.push(key({}));
        granted = {};
        const { owned } = await listTerminals(ME);
        expect(owned[0]).toMatchObject({ reachable: false, controlWithheld: true });
    });

    it("leaves out ended sign-ins, other kinds of key and other accounts", async () => {
        keys.push(
            key({ revokedAt: new Date() }),
            key({ enabled: false }),
            key({ expiresAt: new Date(Date.now() - 1000) }),
            key({ kind: "cli" }),
            key({ userId: OTHER })
        );
        const { owned } = await listTerminals(ME);
        expect(owned).toEqual([]);
        expect(instances).toEqual([]);
    });
});
