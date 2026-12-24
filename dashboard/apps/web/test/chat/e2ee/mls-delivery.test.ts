/**
 * The chat MLS delivery service and its route: 404 with the flag off; commits
 * ordered by a compare-and-set on the epoch (two devices committing at once
 * never fork the group); a one-use key package handed out once, then the
 * last-resort one; a device reads the group log and only its own Welcomes;
 * and every op refused for an account outside the conversation, for a device
 * that is not the session's, and for an account named in it from outside.
 * The tables are an in-memory stand-in with the same semantics the service
 * relies on (unique keys, `updateMany` counts, all-or-nothing transactions).
 */

import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { existsSync, readdirSync } from "node:fs";

type Row = Record<string, unknown>;

const state = vi.hoisted(() => ({
    tables: {} as Record<string, Row[]>,
    user: { id: "11111111-1111-4111-8111-111111111111" } as { id: string } | null,
    members: new Set<string>(),
    seq: 0n,
    keepEditHistory: true,
    editWindowMinutes: null as number | null,
    deviceNotices: [] as string[],
    keylessNotices: [] as string[],
    limited: false,
    published: [] as {
        channelId: string;
        kind: string;
        actorId: string;
        audience?: readonly string[];
        wanted?: boolean;
    }[]
}));

// Each call's own session, as a real request has: two calls in flight at once
// (two devices committing) must not read each other's user from `state`.
const requestSession = await vi.hoisted(async () => {
    const { AsyncLocalStorage } = await import("node:async_hooks");
    return new AsyncLocalStorage<{ user: { id: string } | null }>();
});
vi.mock("@/lib/session", () => ({
    backgroundUser: async () => (requestSession.getStore() ?? state).user
}));
vi.mock("@/lib/rate-limit-service", () => ({
    rateLimit: async () => ({ ok: !state.limited, retryAfterMs: 1000 })
}));
// What the live channel is told, kept to be read (the "keys" frame of BUG-0103).
vi.mock("@/lib/chat/live", async (original) => ({
    ...(await original<typeof import("@/lib/chat/live")>()),
    publishChatChange: (change: (typeof state.published)[number]) =>
        void state.published.push(change)
}));
vi.mock("@/lib/notifications/security-events", () => ({
    notifySealedDeviceAdded: async (userId: string, holdsAccountKey: boolean) =>
        void (holdsAccountKey ? state.deviceNotices : state.keylessNotices).push(userId)
}));
// The ordinary send, reduced to the row it writes: what a sealed message adds to it is under test here.
vi.mock("@/lib/chat/messages", () => ({
    send: async (
        actor: { id: string },
        input: { channelId: string; body: string; clientKey?: string },
        ...rest: unknown[]
    ) => {
        const rows = (state.tables.chatMessage ??= []);
        const earlier = rows.find(
            (r) => r.authorId === actor.id && r.clientKey === input.clientKey
        );
        if (earlier) return earlier.id;
        const id = crypto.randomUUID();
        rows.push({
            id,
            channelId: input.channelId,
            authorId: actor.id,
            clientKey: input.clientKey,
            body: input.body,
            deletedAt: null,
            expiresAt: null,
            audience: [],
            createdAt: new Date(),
            editedAt: null,
            replyToId: (rest[1] as { messageId?: string } | null)?.messageId ?? null,
            ...(rest[5] as Row)
        });
        return id;
    },
    // The checks every edit makes, reduced to the ones a sealed edit is tested against here.
    requireRewritable: async (actor: { id: string }, messageId: string) => {
        const refuse = (key: string) =>
            Object.assign(new Error(key), { name: "ChatRuleError", textIn: () => key });
        const message = (state.tables.chatMessage ?? []).find((r) => r.id === messageId);
        if (!message) throw refuse("errors.messageGone");
        if (message.authorId !== actor.id) throw refuse("errors.editOwnOnly");
        if (message.deletedAt) throw refuse("errors.messageDeleted");
        if (
            state.editWindowMinutes !== null &&
            Date.now() - (message.createdAt as Date).getTime() > state.editWindowMinutes * 60_000
        )
            throw refuse("errors.editWindowPassed");
        return { message, rules: { keepEditHistory: state.keepEditHistory } };
    }
}));
vi.mock("@/lib/chat/access", () => ({
    channelAccess: async (actor: { id: string }, channelId: string) =>
        state.members.has(`${actor.id}:${channelId}`) ? { id: channelId } : null,
    conversationAudience: async (actor: { id: string }, channelId: string) =>
        state.members.has(`${actor.id}:${channelId}`)
            ? [...state.members]
                  .filter((m) => m.endsWith(`:${channelId}`))
                  .map((m) => m.slice(0, m.indexOf(":")))
            : null,
    conversationAudiencePage: async (
        actor: { id: string },
        channelId: string,
        after: string | null | undefined,
        take: number
    ) =>
        state.members.has(`${actor.id}:${channelId}`)
            ? [...state.members]
                  .filter((m) => m.endsWith(`:${channelId}`))
                  .map((m) => m.slice(0, m.indexOf(":")))
                  .filter((id) => !after || id > after)
                  .sort()
                  .slice(0, take)
            : null
}));

vi.mock("@polaris/db", async () => ({
    prisma: (await import("./support/mls-tables")).memoryPrisma(state),
    Prisma: { DbNull: null }
}));

const { handleMls } = await import("@/lib/chat/e2ee/mls-handler");
const { LEAVING_MS } = await import("@/lib/chat/e2ee/mls-delivery");
const { MlsDevice, MlsRequestError } = await import("@/lib/chat/e2ee/mls-client");
const accountKeys = await import("@polaris/chat-crypto/account-key");
const recoveryCrypto = await import("@polaris/chat-crypto/recovery");
const content = await import("@polaris/chat-crypto/message-content");
const { IndexedDbHistoryKeyStore } = await import("@/lib/chat/e2ee/mls-history-keys");
type MlsHistoryKeyStore = import("@/lib/chat/e2ee/mls-history-keys").MlsHistoryKeyStore;
type MlsDevice = import("@/lib/chat/e2ee/mls-client").MlsDevice;
type MlsDeviceStore = import("@/lib/chat/e2ee/mls-client").MlsDeviceStore;
type MlsMemberClass = import("@/lib/chat/e2ee/mls-client").MlsMemberClass;
type MlsTransport = import("@/lib/chat/e2ee/mls-client").MlsTransport;

const ALICE = "11111111-1111-4111-8111-111111111111";
const BOB = "22222222-2222-4222-8222-222222222222";
const EVE = "33333333-3333-4333-8333-333333333333";
const CHANNEL = "44444444-4444-4444-8444-444444444444";
const blob = (fill: number, length = 40) => Buffer.alloc(length, fill).toString("base64url");

/** TLS-encoded MLS pieces (RFC 9420 section 2.1), enough to build the headers the delivery service reads. */
const uint = (width: number, value: number | bigint) => {
    const out = Buffer.alloc(width);
    let rest = BigInt(value);
    for (let at = width - 1; at >= 0; at--, rest >>= 8n) out[at] = Number(rest & 0xffn);
    return out;
};
const vector = (bytes: Buffer) =>
    Buffer.concat([
        bytes.length < 64
            ? uint(1, bytes.length)
            : bytes.length < 16384
              ? uint(2, 0x4000 | bytes.length)
              : uint(4, 0x80000000 | bytes.length),
        bytes
    ]);
/** The group every test creates: `create-group` with `blob(1, 16)`. */
const GROUP_ID = Buffer.alloc(16, 1);
/** A handshake message (a PrivateMessage's header and a body) naming the group and the epoch it is made in. */
const mlsCommit = (epoch: number | bigint, fill = 10, groupId = GROUP_ID) =>
    Buffer.concat([
        uint(2, 1),
        uint(2, 2),
        vector(groupId),
        uint(8, epoch),
        Buffer.alloc(40, fill)
    ]).toString("base64url");
/** A whole GroupInfo naming the group, its suite and the epoch it describes. */
const mlsGroupInfo = (
    epoch: number | bigint,
    fill = 11,
    options: { groupId?: Buffer; suite?: number; trailing?: boolean } = {}
) =>
    Buffer.concat([
        uint(2, 1),
        uint(2, 4),
        uint(2, 1),
        uint(2, options.suite ?? 0x004f),
        vector(options.groupId ?? GROUP_ID),
        uint(8, epoch),
        vector(Buffer.alloc(32, fill)),
        vector(Buffer.alloc(32, fill)),
        vector(Buffer.alloc(0)),
        vector(Buffer.alloc(70, fill)),
        vector(Buffer.alloc(32, fill)),
        uint(4, 0),
        vector(Buffer.alloc(64, fill)),
        options.trailing ? Buffer.alloc(1) : Buffer.alloc(0)
    ]).toString("base64url");

async function call(body: unknown, as: string | null = ALICE, userAgent?: string) {
    state.user = as ? { id: as } : null;
    const headers: Record<string, string> = {
        "content-type": "application/json",
        ...(userAgent ? { "user-agent": userAgent } : {})
    };
    const user = state.user;
    const response = await requestSession.run({ user }, () =>
        handleMls(
            new Request("http://x/api/e2ee/mls", {
                method: "POST",
                headers,
                body: JSON.stringify(body)
            })
        )
    );
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

async function device(userId: string, name: string, holdsAccountKey?: boolean) {
    expect(
        (
            await call(
                {
                    op: "register-device",
                    device: name,
                    signatureKey: blob(7, 32),
                    e2eeVersion: 1,
                    ...(holdsAccountKey === undefined ? {} : { holdsAccountKey })
                },
                userId
            )
        ).status
    ).toBe(200);
}

beforeEach(() => {
    process.env.POLARIS_INTERNAL_CHAT_E2EE = "1";
    state.tables = {};
    state.seq = 0n;
    state.members = new Set([`${ALICE}:${CHANNEL}`, `${BOB}:${CHANNEL}`]);
    state.keepEditHistory = true;
    state.editWindowMinutes = null;
    state.deviceNotices = [];
    state.keylessNotices = [];
    state.limited = false;
    state.published = [];
});

describe("/api/e2ee/mls", () => {
    it("does not exist with the flag off, and needs a session and JSON", async () => {
        delete process.env.POLARIS_INTERNAL_CHAT_E2EE;
        expect((await call({ op: "group", channelId: CHANNEL })).status).toBe(404);
        process.env.POLARIS_INTERNAL_CHAT_E2EE = "1";
        expect((await call({ op: "group", channelId: CHANNEL }, null)).status).toBe(401);
        expect((await call({ op: "group", channelId: "not-a-uuid" })).status).toBe(400);
        const plain = await handleMls(
            new Request("http://x", {
                method: "POST",
                headers: { "content-type": "text/plain" },
                body: "{}"
            })
        );
        expect(plain.status).toBe(400);
    });

    it("held by the kill switch: no new group, and a sealed conversation keeps every op", async () => {
        await device(ALICE, "alice-laptop");
        process.env.POLARIS_INTERNAL_CHAT_E2EE = "0";
        expect((await call({ op: "group", channelId: CHANNEL })).body).toEqual({
            sealed: false,
            open: false,
            seals: true,
            group: null
        });
        const refused = await call({
            op: "create-group",
            channelId: CHANNEL,
            groupId: blob(1, 16),
            ciphersuite: 0x004f,
            groupInfo: blob(2)
        });
        expect(refused).toEqual({ status: 409, body: { error: "held" } });
        process.env.POLARIS_INTERNAL_CHAT_E2EE = "1";
        expect(
            (
                await call({
                    op: "create-group",
                    channelId: CHANNEL,
                    groupId: blob(1, 16),
                    ciphersuite: 0x004f,
                    groupInfo: blob(2)
                })
            ).status
        ).toBe(200);
        process.env.POLARIS_INTERNAL_CHAT_E2EE = "0";
        const group = await call({ op: "group", channelId: CHANNEL });
        expect(group.status).toBe(200);
        expect(group.body).toMatchObject({ sealed: true, group: { epoch: "0" } });
        expect(
            (await call({ op: "events", channelId: CHANNEL, device: "alice-laptop", after: "0" }))
                .status
        ).toBe(200);
    });

    it("held: a conversation the migration cut still gets its group", async () => {
        await device(ALICE, "alice-laptop");
        state.tables.chatMigration = [{ channelId: CHANNEL, state: "cut" }];
        process.env.POLARIS_INTERNAL_CHAT_E2EE = "0";
        expect((await call({ op: "group", channelId: CHANNEL })).body).toEqual({
            sealed: true,
            open: false,
            seals: true,
            group: null
        });
        expect(
            (
                await call({
                    op: "create-group",
                    channelId: CHANNEL,
                    groupId: blob(1, 16),
                    ciphersuite: 0x004f,
                    groupInfo: blob(2)
                })
            ).status
        ).toBe(200);
    });

    it("tells a Polaris app too old for sealed chat to update, and gives it no device", async () => {
        const oldAndroid =
            "Mozilla/5.0 (Linux; Android 14; wv) AppleWebKit/537.36 Chrome/130.0 Mobile Safari/537.36 PolarisMobile/0.1.14 (Android)";
        const refused = await call(
            {
                op: "register-device",
                device: "old-phone",
                signatureKey: blob(7, 32),
                e2eeVersion: 1
            },
            ALICE,
            oldAndroid
        );
        expect(refused).toEqual({
            status: 426,
            body: { error: "updateApp", app: "android", minimum: "0.1.15" }
        });
        expect(state.tables.mlsDevice ?? []).toHaveLength(0);
        const current = oldAndroid.replace("0.1.14", "0.1.15");
        expect(
            (
                await call(
                    {
                        op: "register-device",
                        device: "new-phone",
                        signatureKey: blob(7, 32),
                        e2eeVersion: 1
                    },
                    ALICE,
                    current
                )
            ).status
        ).toBe(200);
    });

    it("orders commits by epoch: the second commit for the same epoch is refused, not forked", async () => {
        await device(ALICE, "alice-laptop");
        await device(BOB, "bob-phone-1");
        expect(
            (
                await call({
                    op: "create-group",
                    channelId: CHANNEL,
                    groupId: blob(1, 16),
                    ciphersuite: 0x004f,
                    groupInfo: blob(2)
                })
            ).status
        ).toBe(200);
        expect(
            (
                await call({
                    op: "create-group",
                    channelId: CHANNEL,
                    groupId: blob(3, 16),
                    ciphersuite: 0x004f,
                    groupInfo: blob(2)
                })
            ).body.error
        ).toBe("groupExists");
        const commit = (as: string, name: string, payload: number) =>
            call(
                {
                    op: "commit",
                    channelId: CHANNEL,
                    device: name,
                    epoch: "0",
                    commit: mlsCommit(0, payload),
                    groupInfo: mlsGroupInfo(1, payload + 1)
                },
                as
            );
        const [first, second] = await Promise.all([
            commit(ALICE, "alice-laptop", 10),
            commit(BOB, "bob-phone-1", 20)
        ]);
        expect([first.status, second.status].sort()).toEqual([200, 409]);
        expect([first.body.error, second.body.error]).toContain("staleEpoch");
        const group = (await call({ op: "group", channelId: CHANNEL })).body.group as {
            epoch: string;
        };
        expect(group.epoch).toBe("1");
        expect(state.tables.mlsGroupEvent.filter((e) => e.kind === "commit")).toHaveLength(1);
    });

    it("hands a one-use key package out once, then the last-resort one", async () => {
        await device(BOB, "bob-phone-1");
        const publish = (keyPackages: string[], lastResort: boolean) =>
            call(
                {
                    op: "publish-key-packages",
                    device: "bob-phone-1",
                    ciphersuite: 0x004f,
                    keyPackages,
                    lastResort
                },
                BOB
            );
        expect((await publish([blob(5)], false)).status).toBe(200);
        expect((await publish([blob(6)], true)).status).toBe(200);
        const held = await call(
            {
                op: "register-device",
                device: "bob-phone-1",
                signatureKey: blob(7, 32),
                e2eeVersion: 1,
                ciphersuite: 0x004f
            },
            BOB
        );
        expect(held.body.heldKeyPackages).toBe(1);
        const claim = () =>
            call({
                op: "claim-key-packages",
                channelId: CHANNEL,
                userIds: [BOB],
                ciphersuite: 0x004f
            });
        const [one, two, three] = [await claim(), await claim(), await claim()];
        const first = (r: { body: Record<string, unknown> }) =>
            (r.body.keyPackages as { keyPackage: string; address: string }[])[0];
        expect(first(one)).toEqual({ address: `${BOB}/bob-phone-1`, keyPackage: blob(5) });
        expect(first(two).keyPackage).toBe(blob(6));
        expect(first(three).keyPackage).toBe(blob(6));
        expect(
            (
                await call(
                    {
                        op: "publish-key-packages",
                        device: "not-registered",
                        ciphersuite: 0x004f,
                        keyPackages: [blob(5)]
                    },
                    BOB
                )
            ).status
        ).toBe(409);
        expect(
            (
                await publish(
                    Array.from({ length: 100 }, () => blob(9)),
                    false
                )
            ).status
        ).toBe(200);
        expect((await publish([blob(9)], false)).body.error).toBe("tooManyKeyPackages");
    });

    it("keeps the last 256 epochs of a group's log and the GroupInfo to rejoin from", async () => {
        await device(ALICE, "alice-laptop");
        await call({
            op: "create-group",
            channelId: CHANNEL,
            groupId: blob(1, 16),
            ciphersuite: 0x004f,
            groupInfo: blob(2)
        });
        for (let epoch = 0; epoch < 320; epoch++) {
            const moved = await call({
                op: "commit",
                channelId: CHANNEL,
                device: "alice-laptop",
                epoch: String(epoch),
                commit: mlsCommit(epoch),
                groupInfo: mlsGroupInfo(epoch + 1)
            });
            expect(moved.status).toBe(200);
        }
        const epochs = state.tables.mlsGroupEvent.map((e) => e.epoch as bigint);
        // The group is at epoch 320, a multiple of 32: everything before 320 - 256 is gone.
        expect(epochs.reduce((a, b) => (a < b ? a : b))).toBe(64n);
        expect(epochs).toHaveLength(256);
        expect(
            (
                (await call({ op: "group", channelId: CHANNEL })).body.group as {
                    epoch: string;
                    groupInfo: string;
                }
            ).groupInfo
        ).toBe(mlsGroupInfo(320));
    });

    it("keeps a large group's tree in parts: staged before the commit, promoted by it, served, and pruned", async () => {
        await device(ALICE, "alice-laptop");
        await device(BOB, "bob-phone-1");
        await call({
            op: "create-group",
            channelId: CHANNEL,
            groupId: blob(1, 16),
            ciphersuite: 0x004f,
            groupInfo: blob(2)
        });
        const put = (
            epoch: string,
            part: number,
            parts: number,
            fill: number,
            as = ALICE,
            name = "alice-laptop"
        ) =>
            call(
                {
                    op: "put-tree-part",
                    channelId: CHANNEL,
                    device: name,
                    epoch,
                    part,
                    parts,
                    bytes: blob(fill, 64)
                },
                as
            );
        const commit = (epoch: string, treeParts?: number) =>
            call({
                op: "commit",
                channelId: CHANNEL,
                device: "alice-laptop",
                epoch,
                commit: mlsCommit(BigInt(epoch)),
                groupInfo: mlsGroupInfo(BigInt(epoch) + 1n),
                ...(treeParts ? { treeParts } : {})
            });
        const tree = (epoch: string, part = 0, as = ALICE) =>
            call({ op: "ratchet-tree", channelId: CHANNEL, epoch, part }, as);

        // Only for the epoch the next commit moves into, by the session's own device, with the part inside the count.
        expect((await put("0", 0, 2, 1)).body.error).toBe("staleEpoch");
        expect((await put("2", 0, 2, 1)).body.error).toBe("staleEpoch");
        expect((await put("1", 2, 2, 1)).body.error).toBe("treeMissing");
        expect((await put("1", 0, 2, 1, BOB, "alice-laptop")).status).toBe(403);
        expect(
            (
                await call({
                    op: "put-tree-part",
                    channelId: CHANNEL,
                    device: "alice-laptop",
                    epoch: "1",
                    part: 0,
                    parts: 65,
                    bytes: blob(1)
                })
            ).status
        ).toBe(400);

        // A commit naming more parts than were staged is refused whole: the epoch does not move.
        expect((await put("1", 0, 2, 1)).status).toBe(200);
        expect((await commit("0", 2)).body.error).toBe("treeMissing");
        expect(
            ((await call({ op: "group", channelId: CHANNEL })).body.group as { epoch: string })
                .epoch
        ).toBe("0");
        // Staged is not served.
        expect((await tree("1")).status).toBe(404);

        // A retry overwrites its own part; another device's staged copy is dropped by the commit that wins.
        expect((await put("1", 0, 2, 3)).status).toBe(200);
        expect((await put("1", 1, 2, 4)).status).toBe(200);
        expect((await put("1", 0, 1, 9, BOB, "bob-phone-1")).status).toBe(200);
        expect((await commit("0", 2)).status).toBe(200);
        expect(state.tables.mlsTreePart).toHaveLength(2);
        expect((await tree("1", 0)).body).toEqual({ parts: 2, bytes: blob(3, 64) });
        expect((await tree("1", 1, BOB)).body).toEqual({ parts: 2, bytes: blob(4, 64) });
        expect((await tree("1", 0, EVE)).status).toBe(403);
        const group = (await call({ op: "group", channelId: CHANNEL })).body.group as {
            epoch: string;
            treeParts: number | null;
        };
        expect(group).toMatchObject({ epoch: "1", treeParts: 2 });

        // A commit with the tree inline (a small group again, an older device) leaves the group's latest tree unnamed.
        expect((await commit("1")).status).toBe(200);
        expect(
            (
                (await call({ op: "group", channelId: CHANNEL })).body.group as {
                    treeParts: number | null;
                }
            ).treeParts
        ).toBeNull();
        // The tree a Welcome of epoch 1 needs is kept for a few epochs, then pruned.
        expect((await tree("1")).status).toBe(200);
        for (let epoch = 2; epoch < 5; epoch++)
            expect((await commit(String(epoch))).status).toBe(200);
        expect((await tree("1")).status).toBe(404);
        expect(state.tables.mlsTreePart).toHaveLength(0);
    });

    it("gives a device the group log and only its own Welcomes", async () => {
        await device(ALICE, "alice-laptop");
        await device(BOB, "bob-phone-1");
        await call({
            op: "create-group",
            channelId: CHANNEL,
            groupId: blob(1, 16),
            ciphersuite: 0x004f,
            groupInfo: blob(2)
        });
        const welcomes = [{ recipient: `${BOB}/bob-phone-1`, welcome: blob(30) }];
        expect(
            (
                await call({
                    op: "commit",
                    channelId: CHANNEL,
                    device: "alice-laptop",
                    epoch: "0",
                    commit: mlsCommit(0),
                    groupInfo: mlsGroupInfo(1),
                    welcomes
                })
            ).status
        ).toBe(200);
        await call({
            op: "application",
            channelId: CHANNEL,
            device: "alice-laptop",
            epoch: "1",
            payload: blob(40)
        });
        const read = async (as: string, name: string) =>
            (
                (await call({ op: "events", channelId: CHANNEL, device: name }, as)).body
                    .events as { kind: string }[]
            ).map((e) => e.kind);
        expect(await read(BOB, "bob-phone-1")).toEqual(["commit", "welcome", "application"]);
        expect(await read(ALICE, "alice-laptop")).toEqual(["commit", "application"]);
        expect(
            (
                await call({
                    op: "application",
                    channelId: CHANNEL,
                    device: "alice-laptop",
                    epoch: "9",
                    payload: blob(40)
                })
            ).body.error
        ).toBe("staleEpoch");
    });

    it("refuses accounts outside the conversation, devices that are not the session's, and outsiders named in an op", async () => {
        await device(ALICE, "alice-laptop");
        await device(EVE, "eve-laptop-1");
        await call({
            op: "create-group",
            channelId: CHANNEL,
            groupId: blob(1, 16),
            ciphersuite: 0x004f,
            groupInfo: blob(2)
        });
        expect((await call({ op: "group", channelId: CHANNEL }, EVE)).status).toBe(403);
        expect(
            (await call({ op: "events", channelId: CHANNEL, device: "eve-laptop-1" }, EVE)).status
        ).toBe(403);
        // Bob's session cannot use Alice's device.
        expect(
            (await call({ op: "events", channelId: CHANNEL, device: "alice-laptop" }, BOB)).status
        ).toBe(403);
        expect(
            (
                await call({
                    op: "claim-key-packages",
                    channelId: CHANNEL,
                    userIds: [EVE],
                    ciphersuite: 0x004f
                })
            ).status
        ).toBe(403);
        const welcomes = [{ recipient: `${EVE}/eve-laptop-1`, welcome: blob(30) }];
        expect(
            (
                await call({
                    op: "commit",
                    channelId: CHANNEL,
                    device: "alice-laptop",
                    epoch: "0",
                    commit: mlsCommit(0),
                    groupInfo: mlsGroupInfo(1),
                    welcomes
                })
            ).status
        ).toBe(403);
        expect(
            (
                await call({
                    op: "put-history-keys",
                    channelId: CHANNEL,
                    epoch: "1",
                    envelopes: [{ recipient: EVE, envelope: blob(8, 100) }]
                })
            ).status
        ).toBe(403);
        expect(state.tables.mlsGroupEvent ?? []).toHaveLength(0);
    });

    /** A device key pair registered for `userId`, and its signer as `sealSignedHistoryKey` takes it. */
    async function signingDevice(userId: string, name: string, register = true) {
        const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
            "sign",
            "verify"
        ])) as CryptoKeyPair;
        const signatureKey = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
        if (register)
            expect(
                (
                    await call(
                        {
                            op: "register-device",
                            device: name,
                            signatureKey: Buffer.from(signatureKey).toString("base64url"),
                            e2eeVersion: 1
                        },
                        userId
                    )
                ).status
            ).toBe(200);
        const label = new TextEncoder().encode("polaris/chat-e2ee/content-signature/v1\u0000");
        const sign = async (payload: Uint8Array) =>
            new Uint8Array(
                await crypto.subtle.sign(
                    { name: "Ed25519" },
                    pair.privateKey,
                    new Uint8Array([...label, ...payload])
                )
            );
        return { address: `${userId}/${name}`, signatureKey, sign };
    }

    const accountPublic = async () =>
        (await accountKeys.accountPublicKeys(accountKeys.generateAccountKey())).hpkePublicKey;
    const sealedFor = async (
        signer: Awaited<ReturnType<typeof signingDevice>>,
        recipient: string,
        epoch: bigint,
        publicKey: Uint8Array
    ) =>
        Buffer.from(
            await content.sealSignedHistoryKey(
                publicKey,
                content.newHistoryKey(),
                { recipient, conversationId: CHANNEL, epoch },
                signer
            )
        ).toString("base64url");

    it("stores history-key envelopes once and serves each account only its own", async () => {
        const alice = await signingDevice(ALICE, "alice-laptop");
        expect(
            (
                await call({
                    op: "create-group",
                    channelId: CHANNEL,
                    groupId: blob(1, 16),
                    ciphersuite: 0x004f,
                    groupInfo: blob(2)
                })
            ).status
        ).toBe(200);
        expect(
            (
                await call({
                    op: "commit",
                    channelId: CHANNEL,
                    device: "alice-laptop",
                    epoch: "0",
                    commit: mlsCommit(0),
                    groupInfo: mlsGroupInfo(1)
                })
            ).status
        ).toBe(200);
        const [aliceKey, bobKey] = [await accountPublic(), await accountPublic()];
        const envelopes = [
            { recipient: ALICE, envelope: await sealedFor(alice, ALICE, 1n, aliceKey) },
            { recipient: BOB, envelope: await sealedFor(alice, BOB, 1n, bobKey) }
        ];
        // A recipient that is neither an account nor a signed recovery key of the conversation is refused.
        expect(
            (
                await call({
                    op: "put-history-keys",
                    channelId: CHANNEL,
                    epoch: "1",
                    envelopes: [{ recipient: "org", envelope: blob(3, 100) }]
                })
            ).status
        ).toBe(400);
        expect(
            (await call({ op: "put-history-keys", channelId: CHANNEL, epoch: "1", envelopes }))
                .status
        ).toBe(200);
        await call({
            op: "put-history-keys",
            channelId: CHANNEL,
            epoch: "1",
            envelopes: [{ recipient: BOB, envelope: await sealedFor(alice, BOB, 1n, bobKey) }]
        });
        const mine = (await call({ op: "history-keys", channelId: CHANNEL }, BOB)).body.historyKeys;
        expect(mine).toEqual([{ epoch: "1", envelope: envelopes[1]!.envelope }]);
    });

    it("takes a history-key envelope only signed by the writer's own registered device, for an epoch it holds and not ahead of the group", async () => {
        const alice = await signingDevice(ALICE, "alice-laptop");
        const bob = await signingDevice(BOB, "bob-phone-1");
        expect(
            (
                await call({
                    op: "create-group",
                    channelId: CHANNEL,
                    groupId: blob(1, 16),
                    ciphersuite: 0x004f,
                    groupInfo: blob(2)
                })
            ).status
        ).toBe(200);
        expect(
            (
                await call({
                    op: "commit",
                    channelId: CHANNEL,
                    device: "alice-laptop",
                    epoch: "0",
                    commit: mlsCommit(0),
                    groupInfo: mlsGroupInfo(1)
                })
            ).status
        ).toBe(200);
        const [aliceKey, bobKey] = [await accountPublic(), await accountPublic()];
        const put = (
            epoch: bigint,
            envelopes: { recipient: string; envelope: string }[],
            as = ALICE
        ) =>
            call(
                { op: "put-history-keys", channelId: CHANNEL, epoch: epoch.toString(), envelopes },
                as
            );
        const refused = { status: 409, body: { error: "historyKeyRefused" } };

        // The unsigned format is no longer taken from a device.
        const unsigned = Buffer.from(
            await content.sealHistoryKey(bobKey, content.newHistoryKey(), {
                recipient: BOB,
                conversationId: CHANNEL,
                epoch: 1n
            })
        ).toString("base64url");
        expect(await put(1n, [{ recipient: BOB, envelope: unsigned }])).toEqual(refused);
        // Nothing for an epoch the group has not reached.
        expect(
            await put(2n, [{ recipient: BOB, envelope: await sealedFor(alice, BOB, 2n, bobKey) }])
        ).toEqual(refused);
        // Signed for another epoch than the one it is stored under.
        expect(
            await put(1n, [{ recipient: BOB, envelope: await sealedFor(alice, BOB, 0n, bobKey) }])
        ).toEqual(refused);
        // Signed by a key that is not the one registered for the device it names.
        const stranger = { ...(await signingDevice(ALICE, "alice-laptop", false)) };
        expect(
            await put(1n, [
                { recipient: BOB, envelope: await sealedFor(stranger, BOB, 1n, bobKey) }
            ])
        ).toEqual(refused);
        // Signed by another account's device.
        expect(
            await put(
                1n,
                [{ recipient: ALICE, envelope: await sealedFor(alice, ALICE, 1n, aliceKey) }],
                BOB
            )
        ).toEqual(refused);
        // A device that holds nothing of the epoch writes only its own account's copy, and only of the current epoch.
        expect(
            await put(
                1n,
                [{ recipient: ALICE, envelope: await sealedFor(bob, ALICE, 1n, aliceKey) }],
                BOB
            )
        ).toEqual(refused);
        expect(
            (
                await put(
                    1n,
                    [{ recipient: BOB, envelope: await sealedFor(bob, BOB, 1n, bobKey) }],
                    BOB
                )
            ).status
        ).toBe(200);
        // Holding an envelope of the epoch, it may pass the key on.
        expect(
            (
                await put(
                    1n,
                    [{ recipient: ALICE, envelope: await sealedFor(bob, ALICE, 1n, aliceKey) }],
                    BOB
                )
            ).status
        ).toBe(200);
        // The committer of the epoch may seal it to anybody.
        expect(
            (
                await call({
                    op: "commit",
                    channelId: CHANNEL,
                    device: "alice-laptop",
                    epoch: "1",
                    commit: mlsCommit(1),
                    groupInfo: mlsGroupInfo(2)
                })
            ).status
        ).toBe(200);
        expect(
            (await put(2n, [{ recipient: BOB, envelope: await sealedFor(alice, BOB, 2n, bobKey) }]))
                .status
        ).toBe(200);
        // Bob's own copy of an epoch the group has left, holding nothing of it: refused.
        expect(
            (
                await call({
                    op: "commit",
                    channelId: CHANNEL,
                    device: "alice-laptop",
                    epoch: "2",
                    commit: mlsCommit(2),
                    groupInfo: mlsGroupInfo(3)
                })
            ).status
        ).toBe(200);
        state.tables.chatHistoryKey = (state.tables.chatHistoryKey ?? []).filter(
            (row) => !(row.recipient === BOB && row.epoch === 2n)
        );
        expect(
            await put(
                2n,
                [{ recipient: BOB, envelope: await sealedFor(bob, BOB, 2n, bobKey) }],
                BOB
            )
        ).toEqual(refused);
        // More than a hundred in one request is not a request this route takes.
        const many = Array.from({ length: 101 }, () => ({ recipient: BOB, envelope: unsigned }));
        expect((await put(3n, many)).status).toBe(400);
    });

    it("stores a sealed message only under the group's current epoch", async () => {
        const alice = await signingDevice(ALICE, "alice-laptop");
        expect(
            (
                await call({
                    op: "create-group",
                    channelId: CHANNEL,
                    groupId: blob(1, 16),
                    ciphersuite: 0x004f,
                    groupInfo: blob(2)
                })
            ).status
        ).toBe(200);
        for (const epoch of [0, 1])
            expect(
                (
                    await call({
                        op: "commit",
                        channelId: CHANNEL,
                        device: "alice-laptop",
                        epoch: String(epoch),
                        commit: mlsCommit(epoch),
                        groupInfo: mlsGroupInfo(epoch + 1)
                    })
                ).status
            ).toBe(200);
        const send = async (epoch: bigint) => {
            const clientKey = crypto.randomUUID();
            const binding = { conversationId: CHANNEL, epoch, messageId: clientKey, senderLeaf: 0 };
            const ciphertext = await content.sealMessage(
                content.newHistoryKey(),
                binding,
                new TextEncoder().encode("words")
            );
            const signature = await alice.sign(
                await content.messageSignaturePayload(binding, ciphertext)
            );
            const text = (value: Uint8Array) => Buffer.from(value).toString("base64url");
            return call({
                op: "send-sealed",
                channelId: CHANNEL,
                device: "alice-laptop",
                clientKey,
                epoch: epoch.toString(),
                senderLeaf: 0,
                ciphertext: text(ciphertext),
                signature: text(signature)
            });
        };
        expect(await send(1n)).toEqual({ status: 409, body: { error: "olderEpoch" } });
        expect(await send(3n)).toEqual({ status: 409, body: { error: "futureEpoch" } });
        expect((await send(2n)).status).toBe(200);
    });

    it("says the epoch has to move when somebody who left holds its key with no leaf", async () => {
        await device(ALICE, "alice-laptop");
        expect(
            (
                await call({
                    op: "create-group",
                    channelId: CHANNEL,
                    groupId: blob(1, 16),
                    ciphersuite: 0x004f,
                    groupInfo: blob(2)
                })
            ).status
        ).toBe(200);
        expect(
            (
                await call({
                    op: "commit",
                    channelId: CHANNEL,
                    device: "alice-laptop",
                    epoch: "0",
                    commit: mlsCommit(0),
                    groupInfo: mlsGroupInfo(1)
                })
            ).status
        ).toBe(200);
        const roster = () =>
            call({
                op: "roster",
                channelId: CHANNEL,
                accounts: [ALICE],
                devices: [],
                ciphersuite: 0x004f
            });
        // Bob is in the conversation with an envelope of the current epoch and no leaf: nothing to do.
        state.tables.chatHistoryKey = [
            { channelId: CHANNEL, epoch: 1n, recipient: BOB, envelope: Buffer.alloc(8) }
        ];
        expect((await roster()).body).toMatchObject({ departed: [], rekey: false });
        // Bob leaves: he still holds the current epoch's key.
        state.members.delete(`${BOB}:${CHANNEL}`);
        expect((await roster()).body).toMatchObject({ departed: [], rekey: true });
        // An envelope of an earlier epoch is no reason to move: what is sealed next is not under it.
        state.tables.chatHistoryKey = [
            { channelId: CHANNEL, epoch: 0n, recipient: BOB, envelope: Buffer.alloc(8) }
        ];
        expect((await roster()).body).toMatchObject({ rekey: false });
    });

    it("refuses a commit or GroupInfo that does not fit the group, and keeps the GroupInfo it had", async () => {
        await device(ALICE, "alice-laptop");
        expect(
            (
                await call({
                    op: "create-group",
                    channelId: CHANNEL,
                    groupId: blob(1, 16),
                    ciphersuite: 0x004f,
                    groupInfo: blob(2)
                })
            ).status
        ).toBe(200);
        expect(
            (
                await call({
                    op: "commit",
                    channelId: CHANNEL,
                    device: "alice-laptop",
                    epoch: "0",
                    commit: mlsCommit(0),
                    groupInfo: mlsGroupInfo(1)
                })
            ).status
        ).toBe(200);
        const commit = (commitBytes: string, groupInfo: string) =>
            call({
                op: "commit",
                channelId: CHANNEL,
                device: "alice-laptop",
                epoch: "1",
                commit: commitBytes,
                groupInfo
            });
        const malformed = { status: 409, body: { error: "malformedCommit" } };
        for (const [commitBytes, groupInfo] of [
            [blob(10), mlsGroupInfo(2)],
            [mlsCommit(1), blob(11)],
            [mlsCommit(0), mlsGroupInfo(2)],
            [mlsCommit(1, 10, Buffer.alloc(16, 9)), mlsGroupInfo(2)],
            [mlsCommit(1), mlsGroupInfo(1)],
            [mlsCommit(1), mlsGroupInfo(3)],
            [mlsCommit(1), mlsGroupInfo(2, 11, { groupId: Buffer.alloc(16, 9) })],
            [mlsCommit(1), mlsGroupInfo(2, 11, { suite: 0x0001 })],
            [mlsCommit(1), mlsGroupInfo(2, 11, { trailing: true })],
            [mlsCommit(1), mlsGroupInfo(2).slice(0, -8)]
        ] as const)
            expect(await commit(commitBytes, groupInfo)).toEqual(malformed);
        const group = (await call({ op: "group", channelId: CHANNEL })).body.group as {
            epoch: string;
            groupInfo: string;
        };
        expect(group).toMatchObject({ epoch: "1", groupInfo: mlsGroupInfo(1) });
        expect(state.tables.mlsGroupEvent.filter((e) => e.kind === "commit")).toHaveLength(1);
        expect((await commit(mlsCommit(1), mlsGroupInfo(2))).status).toBe(200);
    });

    it("serves the public account keys of members only, and answers an outsider like a member with no key", async () => {
        const keyless = "77777777-7777-4777-8777-777777777777";
        state.members.add(`${keyless}:${CHANNEL}`);
        const key = (userId: string, fill: number) => ({
            userId,
            akVersion: 1,
            signPublicKey: Buffer.alloc(32, fill),
            hpkePublicKey: Buffer.alloc(1216, fill + 1)
        });
        state.tables.chatAccountKey = [key(ALICE, 1), key(BOB, 3), key(EVE, 5)];
        const ask = (userIds: string[], as = ALICE) =>
            call({ op: "account-keys", channelId: CHANNEL, userIds }, as);
        const bob = {
            userId: BOB,
            akVersion: 1,
            signPublicKey: blob(3, 32),
            hpkePublicKey: blob(4, 1216)
        };
        expect((await ask([BOB, BOB])).body).toEqual({ accountKeys: [bob] });
        // Eve has a key but is outside the conversation; the keyless member has none. Same answer.
        expect((await ask([EVE])).body).toEqual({ accountKeys: [] });
        expect((await ask([keyless])).body).toEqual({ accountKeys: [] });
        expect((await ask([BOB, EVE, keyless])).body).toEqual({ accountKeys: [bob] });
        // An outsider asking learns nothing at all.
        expect((await ask([BOB], EVE)).status).toBe(403);
        expect((await ask([])).status).toBe(400);
    });

    it("lists the sealed conversations the caller is in, a page at a time, and nobody else's", async () => {
        const other = "77777777-7777-4777-8777-777777777777";
        state.members = new Set([`${ALICE}:${CHANNEL}`, `${ALICE}:${other}`, `${BOB}:${CHANNEL}`]);
        state.tables.chatChannelMember = [
            { channelId: CHANNEL, userId: ALICE },
            { channelId: other, userId: ALICE },
            { channelId: CHANNEL, userId: BOB }
        ];
        // Only the one with an MLS group is sealed.
        state.tables.mlsGroup = [
            { channelId: CHANNEL, groupId: Buffer.alloc(16, 1), ciphersuite: 0x004f, epoch: 0n }
        ];
        expect((await call({ op: "my-groups" })).body).toEqual({
            channelIds: [CHANNEL],
            next: null
        });
        expect((await call({ op: "my-groups" }, BOB)).body).toEqual({
            channelIds: [CHANNEL],
            next: null
        });
        expect((await call({ op: "my-groups" }, EVE)).body).toEqual({ channelIds: [], next: null });
        expect((await call({ op: "my-groups", after: "not-a-uuid" })).status).toBe(400);
    });

    it("tells every other screen of the account when a device leaves, and nobody else", async () => {
        await device(ALICE, "alice-laptop");
        await device(ALICE, "alice-phone");
        state.published = [];
        expect((await call({ op: "retire-device", device: "alice-phone" })).status).toBe(200);
        expect(state.published).toEqual([{ kind: "devices", actorId: ALICE, audience: [ALICE] }]);
    });

    it("counts the account's other devices in use when it asks what signing out would cost", async () => {
        await device(ALICE, "alice-laptop");
        const risk = () => call({ op: "sign-out-risk", device: "alice-laptop" });
        state.tables.chatChannelMember = [{ channelId: CHANNEL, userId: ALICE }];
        state.tables.mlsGroup = [
            { channelId: CHANNEL, groupId: Buffer.alloc(16, 1), ciphersuite: 0x004f, epoch: 0n }
        ];
        // Alone: this browser holds the only copy.
        expect((await risk()).body).toEqual({ otherDevices: 0, sealedGroups: true });
        // Another device in use holds it too; one unseen past the limit does not; somebody else's does not count.
        await device(ALICE, "alice-phone", true);
        await device(ALICE, "alice-old-pc", true);
        await device(BOB, "bob-phone-1", true);
        // Signed in but never given the account key: it keeps nothing.
        await device(ALICE, "alice-keyless");
        state.tables.mlsDevice!.find((d) => d.device === "alice-old-pc")!.lastSeenAt = new Date(
            Date.now() - 40 * 86_400_000
        );
        expect((await risk()).body).toEqual({ otherDevices: 1, sealedGroups: true });
        // No sealed conversation: nothing to lose either way.
        state.tables.mlsGroup = [];
        expect((await risk()).body).toEqual({ otherDevices: 1, sealedGroups: false });
        expect((await call({ op: "sign-out-risk", device: "x" })).status).toBe(400);
    });

    it("does not tell two devices signing out at once that the other one keeps the history", async () => {
        await device(ALICE, "alice-laptop", true);
        await device(ALICE, "alice-phone", true);
        const risk = async (name: string) =>
            (await call({ op: "sign-out-risk", device: name })).body as { otherDevices: number };
        const answers = [await risk("alice-laptop"), await risk("alice-phone")];
        expect(answers.map((a) => a.otherDevices)).toEqual([1, 0]);
        // One that stayed after all counts again once the question has had its time.
        for (const row of state.tables.mlsDevice!) row.leavingAt = new Date(Date.now() - LEAVING_MS - 1);
        expect((await risk("alice-laptop")).otherDevices).toBe(1);
    });

    it("counts history cut over to sealed before any group exists", async () => {
        await device(ALICE, "alice-laptop", true);
        state.tables.chatChannelMember = [{ channelId: CHANNEL, userId: ALICE }];
        state.tables.mlsGroup = [];
        state.tables.chatMigration = [{ channelId: CHANNEL, state: "cut" }];
        expect((await call({ op: "sign-out-risk", device: "alice-laptop" })).body).toEqual({
            otherDevices: 0,
            sealedGroups: true
        });
    });
});

// A device driven by `MlsDevice` against this route, with the real MLS member
// (the Node binding). Skipped where the binding is not built: the protocol
// itself is covered by packages/core-rs, this covers the client's ordering.
const nativeDir = join(
    dirname(fileURLToPath(import.meta.url)),
    "../../../../../packages/core-rs/native"
);
const nativeFile = existsSync(nativeDir)
    ? readdirSync(nativeDir).find((f) =>
          f.startsWith(`polaris-core.${process.platform}-${process.arch}`)
      )
    : undefined;
// CI's MLS job builds the binding and sets this, so a binding that failed to
// land there fails the run instead of skipping the suite.
if (process.env.POLARIS_REQUIRE_CORE_RS_NATIVE && !nativeFile)
    throw new Error(
        `no Node binding of @polaris/core-rs for ${process.platform}-${process.arch} in ${nativeDir}`
    );
const CAROL = "55555555-5555-4555-8555-555555555555";
const DAVE = "66666666-6666-4666-8666-666666666666";

class MemoryStore implements MlsDeviceStore {
    state = new Map<string, Uint8Array>();
    outbox: { id: number; message: Uint8Array }[] = [];
    private next = 1;
    async load() {
        const keys = [...this.state.keys()];
        return {
            keys: keys.map((k) => new Uint8Array(Buffer.from(k, "hex"))),
            values: keys.map((k) => this.state.get(k) as Uint8Array),
            outbox: [...this.outbox]
        };
    }
    async commit(
        changes: readonly { key: Uint8Array; value?: Uint8Array | null }[],
        messages: readonly Uint8Array[] = []
    ) {
        for (const { key, value } of changes) {
            const id = Buffer.from(key).toString("hex");
            if (value) this.state.set(id, new Uint8Array(value));
            else this.state.delete(id);
        }
        return messages.map((message) => {
            const id = this.next++;
            this.outbox.push({ id, message });
            return id;
        });
    }
    async sent(id: number) {
        this.outbox = this.outbox.filter((entry) => entry.id !== id);
    }
}

describe.skipIf(!nativeFile)("a device against the route", () => {
    const { MlsMember } = (
        nativeFile ? createRequire(import.meta.url)(join(nativeDir, nativeFile)) : {}
    ) as { MlsMember: MlsMemberClass };
    const through =
        (userId: string, lose: { afterCommit?: boolean } = {}): MlsTransport =>
        async (body) => {
            const answer = await call(body, userId);
            if (lose.afterCommit && body.op === "commit") {
                lose.afterCommit = false;
                throw new TypeError("network error");
            }
            if (answer.status !== 200)
                throw new MlsRequestError(answer.status, String(answer.body.error));
            return answer.body;
        };
    type Account = {
        hpkePublicKey: Uint8Array;
        hpkePrivateKey: CryptoKey;
        previousPrivateKeys?: CryptoKey[];
    };
    const open = (
        userId: string,
        device: string,
        store = new MemoryStore(),
        notes = new Map<string, string>(),
        transport = through(userId),
        account?: Account,
        historyKeys?: MlsHistoryKeyStore
    ) =>
        MlsDevice.open({
            userId,
            device,
            MlsMember,
            store,
            transport,
            account,
            historyKeys,
            notes: { getItem: (k) => notes.get(k) ?? null, setItem: (k, v) => void notes.set(k, v) }
        });
    const say = (device: MlsDevice, text: string) =>
        device.sendApplication(CHANNEL, new TextEncoder().encode(text));
    const heard = async (device: MlsDevice) =>
        (await device.sync(CHANNEL)).map(
            (m) => `${m.sender.split("/")[1]}: ${new TextDecoder().decode(m.plaintext)}`
        );

    beforeEach(() => {
        for (const user of [CAROL, DAVE]) state.members.add(`${user}:${CHANNEL}`);
    });

    it("creates the group, adds an account by its key packages, and carries messages both ways", async () => {
        const alice = await open(ALICE, "alice-laptop");
        const bob = await open(BOB, "bob-phone-1");
        await alice.register();
        await bob.register();
        expect(state.tables.mlsKeyPackage?.filter((r) => r.userId === BOB)).toHaveLength(20);
        await bob.register();
        expect(state.tables.mlsKeyPackage?.filter((r) => r.userId === BOB)).toHaveLength(20);
        const groupId = await alice.ensureGroup(CHANNEL);
        expect(await alice.ensureGroup(CHANNEL)).toEqual(groupId);
        expect(await alice.addAccounts(CHANNEL, [BOB])).toEqual([`${BOB}/bob-phone-1`]);
        expect(await heard(bob)).toEqual([]);
        expect(bob.groupOf(CHANNEL)).toEqual(alice.groupOf(CHANNEL));
        await say(alice, "hello bob");
        expect(await heard(bob)).toEqual(["alice-laptop: hello bob"]);
        await say(bob, "hi alice");
        expect(await heard(alice)).toEqual(["bob-phone-1: hi alice"]);
        expect(await heard(alice)).toEqual([]);
    });

    it("loses a commit race without forking: drops its commit, reads the winner's and adds again", async () => {
        const alice = await open(ALICE, "alice-laptop");
        const bob = await open(BOB, "bob-phone-1");
        const carol = await open(CAROL, "carol-desk-1");
        const dave = await open(DAVE, "dave-desk-1");
        for (const device of [alice, bob, carol, dave]) await device.register();
        await alice.ensureGroup(CHANNEL);
        await alice.addAccounts(CHANNEL, [BOB]);
        await bob.sync(CHANNEL);
        await bob.addAccounts(CHANNEL, [CAROL]);
        // alice has not read bob's commit: her add for epoch 1 loses, and the retry is for epoch 2.
        expect(await alice.addAccounts(CHANNEL, [DAVE])).toEqual([`${DAVE}/dave-desk-1`]);
        for (const device of [bob, carol, dave]) await device.sync(CHANNEL);
        await say(dave, "made it");
        expect(await heard(alice)).toEqual(["dave-desk-1: made it"]);
        expect(await heard(carol)).toEqual(["dave-desk-1: made it"]);
        expect(
            ((await call({ op: "group", channelId: CHANNEL })).body.group as { epoch: string })
                .epoch
        ).toBe("3");
    });

    it("finishes a commit the server took after a restart that never heard the answer", async () => {
        const store = new MemoryStore();
        const notes = new Map<string, string>();
        const lose = { afterCommit: true };
        const alice = await open(ALICE, "alice-laptop", store, notes, through(ALICE, lose));
        const bob = await open(BOB, "bob-phone-1");
        await alice.register();
        await bob.register();
        await alice.ensureGroup(CHANNEL);
        await expect(alice.addAccounts(CHANNEL, [BOB])).rejects.toThrow("network error");
        expect(store.outbox).toHaveLength(1);
        const restarted = await open(ALICE, "alice-laptop", store, notes);
        expect(store.outbox).toHaveLength(0);
        await bob.sync(CHANNEL);
        await say(restarted, "after the restart");
        expect(await heard(bob)).toEqual(["alice-laptop: after the restart"]);
    });

    it("joins again from the GroupInfo when the device lost its store, and two creators end in one group", async () => {
        const notes = new Map<string, string>();
        const alice = await open(ALICE, "alice-laptop");
        const bob = await open(BOB, "bob-phone-1", new MemoryStore(), notes);
        await Promise.all([alice.register(), bob.register()]);
        const [mine, theirs] = await Promise.all([
            alice.ensureGroup(CHANNEL),
            bob.ensureGroup(CHANNEL)
        ]);
        expect(theirs).toEqual(mine);
        await say(bob, "joined by myself");
        expect(await heard(alice)).toEqual(["bob-phone-1: joined by myself"]);

        const fresh = await open(BOB, "bob-phone-1", new MemoryStore(), notes);
        await fresh.register();
        expect(await fresh.ensureGroup(CHANNEL)).toEqual(mine);
        await say(alice, "still here");
        expect(await heard(fresh)).toEqual(["alice-laptop: still here"]);
        await say(fresh, "back again");
        expect(await heard(alice)).toEqual(["bob-phone-1: back again"]);
    });
    const epochNow = async () =>
        ((await call({ op: "group", channelId: CHANNEL })).body.group as { epoch: string }).epoch;

    it("a new device of an account in the group joins when it opens the conversation, once, and hears what follows (BUG-0232)", async () => {
        const alice = await open(ALICE, "alice-laptop");
        const phone = await open(BOB, "bob-phone-1");
        await Promise.all([alice.register(), phone.register()]);
        // Opening a conversation nobody sealed yet makes no group.
        expect(await alice.joinOnOpen(CHANNEL)).toBe(false);
        expect((await call({ op: "group", channelId: CHANNEL })).body.group).toBeNull();
        await alice.ensureGroup(CHANNEL);
        await alice.addAccounts(CHANNEL, [BOB]);
        await phone.sync(CHANNEL);
        // An account not in the group yet waits to be added by the next sender instead
        // of racing the creator's add: nothing is sent, and the epoch stays.
        const carol = await open(CAROL, "carol-desk-1");
        await carol.register();
        const untouched = await epochNow();
        expect(await carol.joinOnOpen(CHANNEL)).toBe(false);
        expect(carol.groupOf(CHANNEL)).toBeNull();
        expect(await epochNow()).toBe(untouched);

        // Bob signs in on a second device, which nobody adds: his account is in the group already.
        const store = new MemoryStore();
        const notes = new Map<string, string>();
        const tablet = await open(BOB, "bob-tablet-1", store, notes);
        await tablet.register();
        await say(alice, "before the tablet opened it");
        expect(await heard(tablet)).toEqual([]);
        expect(tablet.groupOf(CHANNEL)).toBeNull();
        expect(await heard(phone)).toEqual(["alice-laptop: before the tablet opened it"]);
        const before = await epochNow();
        expect(await tablet.joinOnOpen(CHANNEL)).toBe(true);
        expect(await epochNow()).toBe(String(BigInt(before) + 1n));
        // Opened again, here or in another tab of the same browser (the same store): no new epoch.
        expect(await tablet.joinOnOpen(CHANNEL)).toBe(false);
        const otherTab = await open(BOB, "bob-tablet-1", store, notes);
        expect(await otherTab.joinOnOpen(CHANNEL)).toBe(false);
        expect(await epochNow()).toBe(String(BigInt(before) + 1n));

        await say(alice, "after the tablet opened it");
        expect(await heard(tablet)).toEqual(["alice-laptop: after the tablet opened it"]);
        expect(await heard(phone)).toEqual(["alice-laptop: after the tablet opened it"]);
    });

    it("a send right after another device joined never waits for that device's history key (BUG-0232)", async () => {
        const alice = await open(ALICE, "alice-laptop");
        const phone = await open(BOB, "bob-phone-1");
        await Promise.all([alice.register(), phone.register()]);
        await alice.ensureGroup(CHANNEL);
        await alice.addAccounts(CHANNEL, [BOB]);
        await phone.sync(CHANNEL);
        // Bob's tablet joins, and its new epoch's history key is not out yet when Alice
        // reads the log: its first message after the commit does not reach the server.
        let held = false;
        const late: MlsTransport = async (body) => {
            if (body.op === "application" && !held) {
                held = true;
                throw new TypeError("network error");
            }
            return through(BOB)(body);
        };
        const tablet = await open(BOB, "bob-tablet-1", new MemoryStore(), new Map(), late);
        await tablet.register();
        expect(await tablet.joinOnOpen(CHANNEL)).toBe(true);
        expect(held).toBe(true);
        const joined = BigInt(await epochNow());

        // Before: "this device holds no history key for the conversation's current epoch",
        // and the outbox tried again a minute later. Now Alice moves the group on herself.
        const id = await alice.sendSealed(CHANNEL, new TextEncoder().encode("sent at once"));
        expect(BigInt(await epochNow())).toBe(joined + 1n);
        for (const reader of [phone, tablet]) {
            await reader.sync(CHANNEL);
            expect(
                new TextDecoder().decode((await reader.readSealed(CHANNEL, [id]))[0]!.opened!)
            ).toBe("sent at once");
        }
    });

    it("two new devices opening at once both join, the loser retrying from the newer GroupInfo (BUG-0232)", async () => {
        const alice = await open(ALICE, "alice-laptop");
        const phone = await open(BOB, "bob-phone-1");
        await Promise.all([alice.register(), phone.register()]);
        await alice.ensureGroup(CHANNEL);
        await alice.addAccounts(CHANNEL, [BOB]);
        const first = await open(BOB, "bob-tablet-1");
        const second = await open(BOB, "bob-laptop-2");
        await Promise.all([first.register(), second.register()]);
        const before = BigInt(await epochNow());
        expect(await Promise.all([first.joinOnOpen(CHANNEL), second.joinOnOpen(CHANNEL)])).toEqual([
            true,
            true
        ]);
        expect(BigInt(await epochNow())).toBe(before + 2n);
        await say(alice, "both of you");
        expect(await heard(first)).toEqual(["alice-laptop: both of you"]);
        expect(await heard(second)).toEqual(["alice-laptop: both of you"]);
    });

    it("a device that joined before another opens what is sealed after it, with no account key and no sync first (BUG-0232)", async () => {
        const alice = await open(ALICE, "alice-laptop");
        const phone = await open(BOB, "bob-phone-1");
        await Promise.all([alice.register(), phone.register()]);
        await alice.ensureGroup(CHANNEL);
        await alice.addAccounts(CHANNEL, [BOB]);
        await phone.sync(CHANNEL);
        const first = await open(BOB, "bob-tablet-1");
        const second = await open(BOB, "bob-laptop-2");
        await Promise.all([first.register(), second.register()]);
        expect(await first.joinOnOpen(CHANNEL)).toBe(true);
        expect(await second.joinOnOpen(CHANNEL)).toBe(true);
        const id = await alice.sendSealed(CHANNEL, new TextEncoder().encode("after both joined"));
        // Before: the first joiner was an epoch behind, held no account key to ask
        // the server with, and never read the log for the second join - waiting for good.
        for (const reader of [first, second, phone]) {
            const [row] = await reader.readSealed(CHANNEL, [id]);
            expect(new TextDecoder().decode(row!.opened!)).toBe("after both joined");
        }
    });

    it("a device without the account key that moves the group on seals the epoch to its own account, so the account's other devices open it (BUG-0259)", async () => {
        // What the key log holds for each account (the device's `vouch` compares the served keys with it).
        const logged = new Map<string, Uint8Array>();
        const vouch = async (
            _channelId: string,
            served: ReadonlyArray<{ userId: string; hpkePublicKey: Uint8Array }>
        ) =>
            new Set(
                served
                    .filter(
                        (key) =>
                            logged.has(key.userId) &&
                            Buffer.from(logged.get(key.userId)!).equals(
                                Buffer.from(key.hpkePublicKey)
                            )
                    )
                    .map((key) => key.userId)
            );
        const publish = async (userId: string, inLog: boolean): Promise<Account> => {
            const ak = accountKeys.generateAccountKey();
            const keys = await accountKeys.accountPublicKeys(ak);
            (state.tables.chatAccountKey ??= []).push({
                userId,
                akVersion: 1,
                signPublicKey: Buffer.from(keys.signPublicKey),
                hpkePublicKey: Buffer.from(keys.hpkePublicKey)
            });
            if (inLog) logged.set(userId, keys.hpkePublicKey);
            return {
                hpkePublicKey: keys.hpkePublicKey,
                hpkePrivateKey: (await accountKeys.accountHpkeKeyPair(ak)).privateKey
            };
        };
        const device = (userId: string, name: string, account?: Account) => {
            const notes = new Map<string, string>();
            return MlsDevice.open({
                userId,
                device: name,
                MlsMember,
                store: new MemoryStore(),
                transport: through(userId),
                ...(account ? { account } : {}),
                vouch,
                notes: {
                    getItem: (k) => notes.get(k) ?? null,
                    setItem: (k, v) => void notes.set(k, v)
                }
            });
        };
        const envelopesOf = (userId: string) =>
            (state.tables.chatHistoryKey ?? [])
                .filter((r) => r.recipient === userId)
                .map((r) => r.epoch as bigint);

        const alice = await device(ALICE, "alice-laptop", await publish(ALICE, true));
        const bobKey = await publish(BOB, true);
        // Two phones signed in before Bob's account had a chat key, and his computer that has it, outside the group.
        const phone = await device(BOB, "bob-phone-1");
        for (const one of [alice, phone]) await one.register();
        await alice.ensureGroup(CHANNEL);
        await alice.addAccounts(CHANNEL, [BOB]);
        await phone.sync(CHANNEL);
        // Signed in after Bob's account was added: nobody adds it, it joins when it opens the conversation.
        const tablet = await device(BOB, "bob-tablet-1");
        await tablet.register();
        state.published = [];
        // The tablet joins on opening: the group moves on an epoch that only it made the key of.
        expect(await tablet.joinOnOpen(CHANNEL)).toBe(true);
        const epoch = BigInt(await epochNow());
        // Before: sealed to Alice alone; Bob's account, whose device made it, had no envelope of it.
        expect(envelopesOf(BOB)).toContain(epoch);
        expect(envelopesOf(ALICE)).toContain(epoch);
        // Bob's other screens are told, as anybody given a key is.
        expect(state.published).toContainEqual(
            expect.objectContaining({
                kind: "keys",
                actorId: BOB,
                audience: expect.arrayContaining([BOB, ALICE])
            })
        );

        const id = await alice.sendSealed(
            CHANNEL,
            new TextEncoder().encode("after the tablet joined")
        );
        const computer = await device(BOB, "bob-desk-1", bobKey);
        const [row] = await computer.readSealed(CHANNEL, [id]);
        expect(row!.waiting).toBeUndefined();
        expect(new TextDecoder().decode(row!.opened!)).toBe("after the tablet joined");
    });

    it("never seals to its own account under a key the server hands out that the key log does not hold (BUG-0259)", async () => {
        const vouch = async (_channelId: string, served: ReadonlyArray<{ userId: string }>) =>
            new Set(served.map((key) => key.userId).filter((userId) => userId !== BOB));
        const ak = accountKeys.generateAccountKey();
        const keys = await accountKeys.accountPublicKeys(ak);
        // A key for Bob that only the server holds: the log never vouched for it. Alice's it does.
        const aliceKeys = await accountKeys.accountPublicKeys(accountKeys.generateAccountKey());
        (state.tables.chatAccountKey ??= []).push(
            {
                userId: BOB,
                akVersion: 1,
                signPublicKey: Buffer.from(keys.signPublicKey),
                hpkePublicKey: Buffer.from(keys.hpkePublicKey)
            },
            {
                userId: ALICE,
                akVersion: 1,
                signPublicKey: Buffer.from(aliceKeys.signPublicKey),
                hpkePublicKey: Buffer.from(aliceKeys.hpkePublicKey)
            }
        );
        const alice = await open(ALICE, "alice-laptop");
        const phone = await open(BOB, "bob-phone-1");
        const notes = new Map<string, string>();
        const tablet = await MlsDevice.open({
            userId: BOB,
            device: "bob-tablet-1",
            MlsMember,
            store: new MemoryStore(),
            transport: through(BOB),
            vouch,
            notes: { getItem: (k) => notes.get(k) ?? null, setItem: (k, v) => void notes.set(k, v) }
        });
        for (const one of [alice, phone]) await one.register();
        await alice.ensureGroup(CHANNEL);
        await alice.addAccounts(CHANNEL, [BOB]);
        await tablet.register();
        expect(await tablet.joinOnOpen(CHANNEL)).toBe(true);
        // The epoch the tablet made: sealed to Alice, never to Bob under the key only the server holds.
        const made = BigInt(await epochNow());
        const recipients = (state.tables.chatHistoryKey ?? [])
            .filter((r) => r.epoch === made)
            .map((r) => r.recipient);
        expect(recipients).toEqual([ALICE]);
    });

    it("rejoins after losing the store it joined by Welcome with, and removes its old leaf", async () => {
        const alice = await open(ALICE, "alice-laptop");
        const lost = await open(BOB, "bob-phone-1");
        await Promise.all([alice.register(), lost.register()]);
        await alice.ensureGroup(CHANNEL);
        await alice.addAccounts(CHANNEL, [BOB]);
        await say(alice, "before");
        expect(await heard(lost)).toEqual(["alice-laptop: before"]);

        // Same address, new key: the Welcome in the log is for a key it no longer holds.
        const fresh = await open(BOB, "bob-phone-1");
        await fresh.register();
        expect(await fresh.ensureGroup(CHANNEL)).toEqual(alice.groupOf(CHANNEL));
        // create 0, add 1, external join 2, removal of the old leaf 3.
        expect(await epochNow()).toBe("3");
        await say(alice, "after");
        expect(await heard(fresh)).toEqual(["alice-laptop: after"]);
        await say(fresh, "back");
        expect(await heard(alice)).toEqual(["bob-phone-1: back"]);
        // The old copy reads its own removal and lets the group go.
        expect(await heard(lost)).toEqual([]);
        expect(lost.groupOf(CHANNEL)).toBeNull();
    });

    it("removes every device of an account that left; the removed device forgets the group and cannot rejoin", async () => {
        const alice = await open(ALICE, "alice-laptop");
        const bob = await open(BOB, "bob-phone-1");
        const carol = await open(CAROL, "carol-desk-1");
        for (const device of [alice, bob, carol]) await device.register();
        await alice.ensureGroup(CHANNEL);
        await alice.addAccounts(CHANNEL, [BOB, CAROL]);
        await Promise.all([bob.sync(CHANNEL), carol.sync(CHANNEL)]);
        expect(await alice.removeAccounts(CHANNEL, [BOB])).toEqual([`${BOB}/bob-phone-1`]);
        expect(await alice.removeAccounts(CHANNEL, [BOB])).toEqual([]);
        state.members.delete(`${BOB}:${CHANNEL}`);
        await say(alice, "bob is gone");
        expect(await heard(carol)).toEqual(["alice-laptop: bob is gone"]);
        state.members.add(`${BOB}:${CHANNEL}`);
        expect(await heard(bob)).toEqual([]);
        expect(bob.groupOf(CHANNEL)).toBeNull();
        state.members.delete(`${BOB}:${CHANNEL}`);
        await expect(bob.ensureGroup(CHANNEL)).rejects.toMatchObject({ status: 403 });
    });

    it("forgets an external join that lost the epoch race and joins again from the newer GroupInfo", async () => {
        const alice = await open(ALICE, "alice-laptop");
        const bob = await open(BOB, "bob-phone-1");
        const dave = await open(DAVE, "dave-desk-1");
        for (const device of [alice, bob, dave]) await device.register();
        await alice.ensureGroup(CHANNEL);
        await alice.addAccounts(CHANNEL, [BOB]);
        let raced = 0;
        const racing: MlsTransport = async (body) => {
            // alice commits epoch 1 while carol's external commit for it is on the way.
            if (body.op === "commit" && raced++ === 0) await alice.addAccounts(CHANNEL, [DAVE]);
            return through(CAROL)(body);
        };
        const carol = await open(CAROL, "carol-desk-1", new MemoryStore(), new Map(), racing);
        await carol.register();
        expect(await carol.ensureGroup(CHANNEL)).toEqual(alice.groupOf(CHANNEL));
        expect(raced).toBe(2);
        expect(await epochNow()).toBe("3");
        await say(carol, "in after a lost race");
        for (const device of [alice, bob, dave])
            expect(await heard(device)).toEqual(["carol-desk-1: in after a lost race"]);
    });

    it("gives each new epoch a history key: in the group, and sealed to the accounts for their next device", async () => {
        // An account key published for alice and bob (as account-keys serves it), none for carol.
        const unlocked = async (userId: string): Promise<Account> => {
            const ak = accountKeys.generateAccountKey();
            const { signPublicKey, hpkePublicKey } = await accountKeys.accountPublicKeys(ak);
            (state.tables.chatAccountKey ??= []).push({
                userId,
                akVersion: 1,
                signPublicKey: Buffer.from(signPublicKey),
                hpkePublicKey: Buffer.from(hpkePublicKey)
            });
            return {
                hpkePublicKey,
                hpkePrivateKey: (await accountKeys.accountHpkeKeyPair(ak)).privateKey
            };
        };
        const [aliceKey, bobKey] = [await unlocked(ALICE), await unlocked(BOB)];
        const alice = await open(
            ALICE,
            "alice-laptop",
            new MemoryStore(),
            new Map(),
            through(ALICE),
            aliceKey
        );
        // bob's phone has not unlocked the account key: it reads the key in the group, seals nothing.
        const bob = await open(BOB, "bob-phone-1");
        const carol = await open(CAROL, "carol-desk-1");
        for (const device of [alice, bob, carol]) await device.register();
        await alice.ensureGroup(CHANNEL);
        await alice.addAccounts(CHANNEL, [BOB, CAROL]);
        await say(alice, "keyed");
        expect(await heard(bob)).toEqual(["alice-laptop: keyed"]);
        await carol.sync(CHANNEL);
        const epochOne = await alice.historyKey(CHANNEL, 1n);
        expect(epochOne).toHaveLength(32);
        expect(await bob.historyKey(CHANNEL, 1n)).toEqual(epochOne);
        expect(await carol.historyKey(CHANNEL, 1n)).toEqual(epochOne);
        expect(await alice.historyKey(CHANNEL, 0n)).not.toEqual(epochOne);
        const sealed = (state.tables.chatHistoryKey ?? []).map(
            (r) =>
                `${r.epoch}:${r.recipient === ALICE ? "alice" : r.recipient === BOB ? "bob" : "other"}`
        );
        // Carol has no account key, so nothing is sealed to her; the organization key is not built.
        // Bob, a member before he had a device in the group, gets epoch 0 as well.
        expect(sealed.sort()).toEqual(["0:alice", "0:bob", "1:alice", "1:bob"]);

        // bob's next device, account key unlocked, opens epoch 1 from the envelope.
        const laptop = await open(
            BOB,
            "bob-laptop",
            new MemoryStore(),
            new Map(),
            through(BOB),
            bobKey
        );
        expect(await laptop.historyKey(CHANNEL, 1n)).toEqual(epochOne);
        // Epoch 0 was sealed to bob as a member before his first device joined.
        expect(await laptop.historyKey(CHANNEL, 0n)).toEqual(await alice.historyKey(CHANNEL, 0n));
        const stranger = await open(
            BOB,
            "bob-tablet",
            new MemoryStore(),
            new Map(),
            through(BOB),
            await unlocked(EVE)
        );
        await expect(stranger.historyKey(CHANNEL, 1n)).rejects.toThrow();

        // After bob rotates his account key (VULN-0058), a device holding only the new generation
        // opens epoch 1 - sealed to the old one - through the generation chain's older HPKE keys.
        const rotatedAk = accountKeys.generateAccountKey();
        const rotated = {
            hpkePublicKey: (await accountKeys.accountPublicKeys(rotatedAk)).hpkePublicKey,
            hpkePrivateKey: (await accountKeys.accountHpkeKeyPair(rotatedAk)).privateKey
        };
        const onlyNew = await open(
            BOB,
            "bob-desk",
            new MemoryStore(),
            new Map(),
            through(BOB),
            rotated
        );
        await expect(onlyNew.historyKey(CHANNEL, 1n)).rejects.toThrow();
        const chained = await open(BOB, "bob-desk-2", new MemoryStore(), new Map(), through(BOB), {
            ...rotated,
            previousPrivateKeys: [bobKey.hpkePrivateKey]
        });
        expect(await chained.historyKey(CHANNEL, 1n)).toEqual(epochOne);
    });
    it("passes an epoch's key to a member whose account key came after it was sealed, and to nobody let in later (BUG-0103)", async () => {
        const unlocked = async (userId: string): Promise<Account> => {
            const ak = accountKeys.generateAccountKey();
            const { signPublicKey, hpkePublicKey } = await accountKeys.accountPublicKeys(ak);
            (state.tables.chatAccountKey ??= []).push({
                userId,
                akVersion: 1,
                signPublicKey: Buffer.from(signPublicKey),
                hpkePublicKey: Buffer.from(hpkePublicKey)
            });
            return {
                hpkePublicKey,
                hpkePrivateKey: (await accountKeys.accountHpkeKeyPair(ak)).privateKey
            };
        };
        const alice = await open(
            ALICE,
            "alice-laptop",
            new MemoryStore(),
            new Map(),
            through(ALICE),
            await unlocked(ALICE)
        );
        const carol = await open(CAROL, "carol-desk-1");
        for (const device of [alice, carol]) await device.register();
        await alice.ensureGroup(CHANNEL);
        await alice.addAccounts(CHANNEL, [CAROL]);
        await carol.sync(CHANNEL);
        const epochOne = await alice.historyKey(CHANNEL, 1n);
        // Carol was in the conversation when the message was sealed; Dave was let in after it.
        (state.tables.chatChannelMember ??= []).push(
            { channelId: CHANNEL, userId: CAROL, createdAt: new Date(Date.now() - 60_000) },
            { channelId: CHANNEL, userId: DAVE, createdAt: new Date(Date.now() + 60_000) }
        );
        (state.tables.chatMessage ??= []).push({
            id: crypto.randomUUID(),
            channelId: CHANNEL,
            authorId: ALICE,
            e2eeEpoch: 1n,
            deletedAt: null,
            createdAt: new Date()
        });
        // Their account keys only now: nothing was sealed to either of them.
        const carolKey = await unlocked(CAROL);
        await unlocked(DAVE);
        const recipients = (epoch: bigint) =>
            (state.tables.chatHistoryKey ?? [])
                .filter((r) => r.epoch === epoch)
                .map((r) => r.recipient);
        expect(recipients(1n)).not.toContain(CAROL);

        // The holder is named who lacks it; somebody holding nothing, or outside the conversation, is named nobody.
        const gaps = await call({ op: "history-key-gaps", channelId: CHANNEL });
        expect(gaps).toEqual({
            status: 200,
            body: {
                epochs: [
                    {
                        epoch: "1",
                        accountKeys: [
                            {
                                userId: CAROL,
                                hpkePublicKey: Buffer.from(carolKey.hpkePublicKey).toString(
                                    "base64url"
                                )
                            }
                        ]
                    }
                ]
            }
        });
        expect((await call({ op: "history-key-gaps", channelId: CHANNEL }, CAROL)).body).toEqual({
            epochs: []
        });
        expect((await call({ op: "history-key-gaps", channelId: CHANNEL }, EVE)).status).toBe(403);

        // Carol's device asks: the people holding it are told live. An outsider asking tells nobody.
        expect(
            (await call({ op: "request-history-keys", channelId: CHANNEL, epochs: ["1"] }, CAROL))
                .body
        ).toEqual({ ok: true });
        expect(state.published).toContainEqual(
            expect.objectContaining({
                kind: "keys",
                actorId: CAROL,
                wanted: true,
                audience: expect.arrayContaining([ALICE])
            })
        );
        state.published = [];
        await call({ op: "request-history-keys", channelId: CHANNEL, epochs: ["1"] }, EVE);
        expect(state.published).toEqual([]);

        // Alice's device seals it over, once; Carol's screens are told; Dave never gets it.
        expect(await alice.shareEpochKeys(CHANNEL, true)).toBe(1);
        expect(recipients(1n)).toContain(CAROL);
        expect(recipients(1n)).not.toContain(DAVE);
        expect(state.published).toContainEqual(
            expect.objectContaining({ kind: "keys", actorId: ALICE, audience: [CAROL] })
        );
        expect(await alice.shareEpochKeys(CHANNEL, true)).toBe(0);
        // Carol's next device opens the earlier messages with it.
        const laptop = await open(
            CAROL,
            "carol-laptop",
            new MemoryStore(),
            new Map(),
            through(CAROL),
            carolKey
        );
        expect(await laptop.historyKey(CHANNEL, 1n)).toEqual(epochOne);
    });

    it("keeps the history keys it read across a restart, with its account key locked", async () => {
        const alice = await open(ALICE, "alice-laptop");
        const [store, notes] = [new MemoryStore(), new Map<string, string>()];
        const bob = await open(
            BOB,
            "bob-phone-1",
            store,
            notes,
            through(BOB),
            undefined,
            await IndexedDbHistoryKeyStore.open("bob-phone-1")
        );
        for (const device of [alice, bob]) await device.register();
        await alice.ensureGroup(CHANNEL);
        await alice.addAccounts(CHANNEL, [BOB]);
        await bob.sync(CHANNEL);
        const epochOne = await alice.historyKey(CHANNEL, 1n);
        expect(await bob.historyKey(CHANNEL, 1n)).toEqual(epochOne);
        // Restarted: a new run over the same store, no account key, nothing held in memory.
        const restarted = await open(
            BOB,
            "bob-phone-1",
            store,
            notes,
            through(BOB),
            undefined,
            await IndexedDbHistoryKeyStore.open("bob-phone-1")
        );
        expect(await restarted.historyKey(CHANNEL, 1n)).toEqual(epochOne);
        // Without the store the restart has lost it (no account key to open an envelope with).
        const forgetful = await open(BOB, "bob-phone-1", store, notes, through(BOB));
        expect(await forgetful.historyKey(CHANNEL, 1n)).toBeNull();
    });

    it("seals a key it held before its account key came to its own account, so the account's next device opens it (BUG-0232)", async () => {
        const unlocked = async (userId: string): Promise<Account> => {
            const ak = accountKeys.generateAccountKey();
            const { signPublicKey, hpkePublicKey } = await accountKeys.accountPublicKeys(ak);
            (state.tables.chatAccountKey ??= []).push({
                userId,
                akVersion: 1,
                signPublicKey: Buffer.from(signPublicKey),
                hpkePublicKey: Buffer.from(hpkePublicKey)
            });
            return {
                hpkePublicKey,
                hpkePrivateKey: (await accountKeys.accountHpkeKeyPair(ak)).privateKey
            };
        };
        // Alice's device opened, made the group and its first key, all before her account had a key.
        const alice = await open(ALICE, "alice-laptop");
        expect(alice.holdsAccountKey).toBe(false);
        await alice.register();
        await alice.ensureGroup(CHANNEL);
        const epoch = BigInt(
            state.tables.mlsGroup!.find((g) => g.channelId === CHANNEL)!.epoch as bigint
        );
        const made = await alice.historyKey(CHANNEL, epoch);
        expect(made).not.toBeNull();
        const own = () =>
            (state.tables.chatHistoryKey ?? []).filter(
                (r) => r.recipient === ALICE && r.epoch === epoch
            );
        expect(own()).toEqual([]);

        // Her account key reaches the open page: the device takes it and, the next time it reads the key, seals her a copy.
        const account = await unlocked(ALICE);
        alice.adoptAccount(account);
        expect(alice.holdsAccountKey).toBe(true);
        expect(await alice.historyKey(CHANNEL, epoch)).toEqual(made);
        await vi.waitFor(() => expect(own()).toHaveLength(1));
        // Once is enough: reading it again asks nothing more.
        await alice.historyKey(CHANNEL, epoch);
        expect(own()).toHaveLength(1);

        // Her new phone, which was never in the group, opens it from that envelope.
        const phone = await open(
            ALICE,
            "alice-phone",
            new MemoryStore(),
            new Map(),
            through(ALICE),
            account
        );
        expect(await phone.historyKey(CHANNEL, epoch)).toEqual(made);
    });

    it("a history key looked up while the account key arrives opens from the account's envelope, not from what the lookup began with", async () => {
        const ak = accountKeys.generateAccountKey();
        const { signPublicKey, hpkePublicKey } = await accountKeys.accountPublicKeys(ak);
        (state.tables.chatAccountKey ??= []).push({
            userId: ALICE,
            akVersion: 1,
            signPublicKey: Buffer.from(signPublicKey),
            hpkePublicKey: Buffer.from(hpkePublicKey)
        });
        const account: Account = {
            hpkePublicKey,
            hpkePrivateKey: (await accountKeys.accountHpkeKeyPair(ak)).privateKey
        };
        const laptop = await open(
            ALICE,
            "alice-laptop",
            new MemoryStore(),
            new Map(),
            through(ALICE),
            account
        );
        const bob = await open(BOB, "bob-phone-1");
        // A new phone of hers, opened before its hand-over landed, that joins as the chat opens.
        let arrives = false;
        const ops: string[] = [];
        const viaPhone = through(ALICE);
        const phone: MlsDevice = await open(
            ALICE,
            "alice-phone",
            new MemoryStore(),
            new Map(),
            async (body) => {
                ops.push(body.op);
                // The hand-over is kept while the phone reads the log for the key; the log has none for it.
                if (arrives && body.op === "events") {
                    arrives = false;
                    phone.adoptAccount(account);
                    return { events: [] };
                }
                return viaPhone(body);
            }
        );
        for (const device of [laptop, bob, phone]) await device.register();
        await laptop.ensureGroup(CHANNEL);
        expect(await phone.joinOnOpen(CHANNEL)).toBe(true);
        await laptop.sync(CHANNEL);
        await laptop.addAccounts(CHANNEL, [BOB]);
        const epoch = BigInt(
            state.tables.mlsGroup!.find((g) => g.channelId === CHANNEL)!.epoch as bigint
        );
        const made = await laptop.historyKey(CHANNEL, epoch);
        expect(made).not.toBeNull();

        expect(phone.holdsAccountKey).toBe(false);
        arrives = true;
        ops.length = 0;
        expect(await phone.historyKey(CHANNEL, epoch)).toEqual(made);
        expect(phone.holdsAccountKey).toBe(true);
        expect(ops).toContain("history-keys");
    });

    it("seals a message under the epoch's history key, signed by the device, and only a member opens it", async () => {
        const alice = await open(ALICE, "alice-laptop");
        const bob = await open(BOB, "bob-phone-1");
        for (const device of [alice, bob]) await device.register();
        await alice.ensureGroup(CHANNEL);
        await alice.addAccounts(CHANNEL, [BOB]);
        await bob.sync(CHANNEL);
        const clientKey = crypto.randomUUID();
        const id = await alice.sendSealed(CHANNEL, new TextEncoder().encode("only for us"), {
            clientKey
        });
        // A retry of the same send is the same message.
        expect(
            await alice.sendSealed(CHANNEL, new TextEncoder().encode("only for us"), { clientKey })
        ).toBe(id);
        const row = state.tables.chatMessage!.find((r) => r.id === id)!;
        expect(row.body).toBe("");
        expect(
            Buffer.from(row.e2eeCiphertext as Uint8Array).includes(Buffer.from("only for us"))
        ).toBe(false);
        expect(Buffer.from(row.e2eeSignatureKey as Uint8Array)).toEqual(
            Buffer.from(
                state.tables.mlsDevice!.find((d) => d.userId === ALICE)!.signatureKey as Uint8Array
            )
        );
        const [read] = await bob.readSealed(CHANNEL, [id]);
        expect(new TextDecoder().decode(read!.opened!)).toBe("only for us");
        expect(read!.sender).toBe(`${ALICE}/alice-laptop`);
        // An answer keeps who it answers as metadata, the way a plain reply does.
        const answer = await bob.sendSealed(CHANNEL, new TextEncoder().encode("same here"), {
            replyToId: id
        });
        expect(state.tables.chatMessage!.find((r) => r.id === answer)).toMatchObject({
            body: "",
            replyToId: id,
            authorId: BOB
        });

        // Changed at rest: the signature no longer covers it, and nothing is opened.
        const ciphertext = new Uint8Array(row.e2eeCiphertext as Uint8Array);
        ciphertext[5] ^= 1;
        row.e2eeCiphertext = ciphertext;
        expect((await bob.readSealed(CHANNEL, [id]))[0]!.opened).toBeNull();

        // A device without the history key gets nothing; a deleted message is not served.
        const late = await open(CAROL, "carol-desk-1");
        state.members.add(`${CAROL}:${CHANNEL}`);
        expect((await late.readSealed(CHANNEL, [id]))[0]!.opened).toBeNull();
        row.deletedAt = new Date();
        expect(await bob.readSealed(CHANNEL, [id])).toEqual([]);
    });

    it("opens a sealed message in one row only: a copy the server stores under another id is refused", async () => {
        const alice = await open(ALICE, "alice-laptop");
        const bob = await open(BOB, "bob-phone-1");
        for (const device of [alice, bob]) await device.register();
        await alice.ensureGroup(CHANNEL);
        await alice.addAccounts(CHANNEL, [BOB]);
        await bob.sync(CHANNEL);
        const id = await alice.sendSealed(CHANNEL, new TextEncoder().encode("say it once"));
        const row = state.tables.chatMessage!.find((r) => r.id === id)!;
        const copy = crypto.randomUUID();
        state.tables.chatMessage!.push({
            ...row,
            id: copy,
            createdAt: new Date(Date.now() + 1000)
        });
        const read = await bob.readSealed(CHANNEL, [id, copy]);
        const opened = read.filter((entry) => entry.opened);
        expect(opened).toHaveLength(1);
        expect(new TextDecoder().decode(opened[0]!.opened!)).toBe("say it once");
        // The row it opened as keeps opening.
        const again = await bob.readSealed(CHANNEL, [opened[0]!.id]);
        expect(new TextDecoder().decode(again[0]!.opened!)).toBe("say it once");
    });

    it("adds at most one claim's worth of newcomers per send, however many the roster answers", async () => {
        // A large channel: the roster's pages together name more joinable accounts than one claim takes.
        const many = Array.from(
            { length: 150 },
            (_, i) => `66666666-6666-4666-8666-${String(i).padStart(12, "0")}`
        );
        const claims: number[] = [];
        const wide: MlsTransport = async (body) => {
            if (body.op === "claim-key-packages") claims.push(body.userIds.length);
            const answer = await through(ALICE)(body);
            return body.op === "roster"
                ? { ...answer, joinable: [...(answer.joinable as string[]), ...many] }
                : answer;
        };
        const alice = await open(ALICE, "alice-laptop", undefined, undefined, wide);
        const carol = await open(CAROL, "carol-desk-1");
        for (const device of [alice, carol]) await device.register();
        await alice.ensureGroup(CHANNEL);
        state.members.add(`${CAROL}:${CHANNEL}`);
        // Members of the conversation, with no device yet: the claim answers no packages for them.
        for (const id of many) state.members.add(`${id}:${CHANNEL}`);

        await alice.sendSealed(CHANNEL, new TextEncoder().encode("to a big room"));
        expect(claims.length).toBeGreaterThan(0);
        expect(Math.max(...claims)).toBeLessThanOrEqual(100);
        // Carol was in the batch, so she reads it without having opened the conversation.
        await carol.sync(CHANNEL);
        expect(carol.groupOf(CHANNEL)).toEqual(alice.groupOf(CHANNEL));
    });

    it("takes out a crowd that left in several small commits, all of them before the message is sealed", async () => {
        const crowd = Array.from(
            { length: 5 },
            (_, i) => `77777777-7777-4777-8777-${String(i).padStart(12, "0")}`
        );
        const sizes: number[] = [];
        const measured: MlsTransport = async (body) => {
            if (body.op === "commit") sizes.push(Buffer.from(body.commit, "base64url").length);
            return through(ALICE)(body);
        };
        const notes = new Map<string, string>();
        const alice = await MlsDevice.open({
            userId: ALICE,
            device: "alice-laptop",
            MlsMember,
            store: new MemoryStore(),
            transport: measured,
            batch: { remove: 2 },
            notes: { getItem: (k) => notes.get(k) ?? null, setItem: (k, v) => void notes.set(k, v) }
        });
        const others = await Promise.all(crowd.map((id, i) => open(id, `crowd-device-${i}`)));
        for (const device of [alice, ...others]) await device.register();
        for (const id of crowd) state.members.add(`${id}:${CHANNEL}`);
        await alice.ensureGroup(CHANNEL);
        await alice.addAccounts(CHANNEL, crowd);
        for (const device of others) await device.sync(CHANNEL);

        // The whole crowd leaves at once; a batch of two takes three commits.
        for (const id of crowd) state.members.delete(`${id}:${CHANNEL}`);
        sizes.length = 0;
        const id = await alice.sendSealed(
            CHANNEL,
            new TextEncoder().encode("after the crowd left")
        );
        expect(sizes).toHaveLength(3);
        for (const size of sizes) expect(size).toBeLessThan(64 * 1024);
        expect(alice.groupOf(CHANNEL)).not.toBeNull();

        // None of them opens what was sealed after they left, even served the row.
        for (const [i, device] of others.entries()) {
            state.members.add(`${crowd[i]}:${CHANNEL}`);
            await device.sync(CHANNEL);
            expect(device.groupOf(CHANNEL)).toBeNull();
            expect((await device.readSealed(CHANNEL, [id]))[0]!.opened).toBeNull();
            state.members.delete(`${crowd[i]}:${CHANNEL}`);
        }
    });

    it("fills a joiner's blank path with one commit of its own, once, and the group reads on", async () => {
        const filling = (userId: string, device: string) => {
            const notes = new Map<string, string>();
            return MlsDevice.open({
                userId,
                device,
                MlsMember,
                store: new MemoryStore(),
                transport: through(userId),
                fill: { minMembers: 2, spreadMs: 0 },
                notes: {
                    getItem: (k) => notes.get(k) ?? null,
                    setItem: (k, v) => void notes.set(k, v)
                }
            });
        };
        const alice = await filling(ALICE, "alice-laptop");
        const bob = await filling(BOB, "bob-phone-1");
        const carol = await filling(CAROL, "carol-desk-1");
        const dave = await filling(DAVE, "dave-desk-1");
        for (const device of [alice, bob, carol, dave]) await device.register();
        await alice.ensureGroup(CHANNEL);
        await alice.addAccounts(CHANNEL, [BOB, CAROL, DAVE]);
        const commitsBy = (address: string) =>
            state.tables.mlsGroupEvent!.filter((e) => e.kind === "commit" && e.sender === address)
                .length;

        // Leaves 0-3: the joiner beside Alice shares every ancestor with her,
        // whose add commit carried her path; the parent of leaves 2 and 3 is
        // blank, and the first of those two to sync fills it for both.
        const joiners = [bob, carol, dave];
        const fills = () => joiners.reduce((sum, device) => sum + commitsBy(device.address), 0);
        for (const device of joiners) await device.sync(CHANNEL);
        expect(fills()).toBe(1);
        // Filled: nobody commits for it again.
        for (const device of joiners) await device.sync(CHANNEL);
        expect(fills()).toBe(1);
        const filler = joiners.find((device) => commitsBy(device.address) === 1)!;

        await alice.sync(CHANNEL);
        await say(filler, "after filling");
        for (const device of [alice, ...joiners.filter((d) => d !== filler)])
            expect(await heard(device)).toEqual([`${filler.address.split("/")[1]}: after filling`]);
    });

    it("adds no more newcomers than the tree's headroom; the one left out joins by its own commit on open", async () => {
        // The Node member, with the headroom a tree of never-opened members leaves (`add_headroom`) cut to one.
        const room = { left: 1 };
        const wrap = (member: ReturnType<MlsMemberClass["restore"]>) =>
            new Proxy(member, {
                get(target, key) {
                    if (key === "addHeadroom")
                        return (groupId: Uint8Array) =>
                            Math.min(room.left, target.addHeadroom!(groupId));
                    const value = Reflect.get(target, key, target) as unknown;
                    return typeof value === "function"
                        ? (value as (...args: unknown[]) => unknown).bind(target)
                        : value;
                }
            });
        const Bounded = Object.assign(
            function (identity: Uint8Array, suite: number, seed: Uint8Array) {
                return wrap(new MlsMember(identity, suite, seed));
            },
            {
                restore: (...args: Parameters<MlsMemberClass["restore"]>) =>
                    wrap(MlsMember.restore(...args))
            }
        ) as unknown as MlsMemberClass;
        const notes = new Map<string, string>();
        const alice = await MlsDevice.open({
            userId: ALICE,
            device: "alice-laptop",
            MlsMember: Bounded,
            store: new MemoryStore(),
            transport: through(ALICE),
            notes: { getItem: (k) => notes.get(k) ?? null, setItem: (k, v) => void notes.set(k, v) }
        });
        const carol = await open(CAROL, "carol-desk-1");
        const dave = await open(DAVE, "dave-phone");
        for (const device of [alice, carol, dave]) await device.register();
        await alice.ensureGroup(CHANNEL);
        const welcomed = async () => {
            for (const device of [carol, dave]) await device.sync(CHANNEL).catch(() => []);
            return [carol, dave].filter((device) => device.hasGroup(CHANNEL)).length;
        };

        await alice.sendSealed(CHANNEL, new TextEncoder().encode("first"));
        // One of the two was added; the other was left out, not refused.
        expect(await welcomed()).toBe(1);
        room.left = 0;
        await alice.sendSealed(CHANNEL, new TextEncoder().encode("second"));
        expect(await welcomed()).toBe(1);
        // Whoever was left out opens the conversation and joins on its own, filling its path.
        for (const device of [carol, dave]) await device.ensureGroup(CHANNEL);
        expect(await welcomed()).toBe(2);
        await alice.sync(CHANNEL);
        await say(alice, "everyone");
        expect(await heard(carol)).toContain("alice-laptop: everyone");
        expect(await heard(dave)).toContain("alice-laptop: everyone");
    });

    it("splits a removal the route would refuse, and holds the send for later when one leaf is still too large", async () => {
        const crowd = Array.from(
            { length: 3 },
            (_, i) => `88888888-8888-4888-8888-${String(i).padStart(12, "0")}`
        );
        // The Node member, refusing removals of more than `most` leaves as the Rust one does past 1 MiB.
        const limit = { most: 1 };
        const tooLarge = () =>
            Object.assign(new Error("MlsCommitTooLarge: past the limit"), {
                code: "MlsCommitTooLarge"
            });
        const wrap = (member: ReturnType<MlsMemberClass["restore"]>) =>
            new Proxy(member, {
                get(target, key) {
                    if (key === "removeMembers")
                        return (groupId: Uint8Array, leaves: number[]) => {
                            if (leaves.length > limit.most) throw tooLarge();
                            return target.removeMembers(groupId, leaves);
                        };
                    const value = Reflect.get(target, key, target) as unknown;
                    return typeof value === "function"
                        ? (value as (...args: unknown[]) => unknown).bind(target)
                        : value;
                }
            });
        const Limited = Object.assign(
            function (identity: Uint8Array, suite: number, seed: Uint8Array) {
                return wrap(new MlsMember(identity, suite, seed));
            },
            {
                restore: (...args: Parameters<MlsMemberClass["restore"]>) =>
                    wrap(MlsMember.restore(...args))
            }
        ) as unknown as MlsMemberClass;
        const commits: number[] = [];
        const counted: MlsTransport = async (body) => {
            if (body.op === "commit") commits.push(1);
            return through(ALICE)(body);
        };
        const notes = new Map<string, string>();
        const alice = await MlsDevice.open({
            userId: ALICE,
            device: "alice-laptop",
            MlsMember: Limited,
            store: new MemoryStore(),
            transport: counted,
            notes: { getItem: (k) => notes.get(k) ?? null, setItem: (k, v) => void notes.set(k, v) }
        });
        const others = await Promise.all(crowd.map((id, i) => open(id, `split-device-${i}`)));
        for (const device of [alice, ...others]) await device.register();
        for (const id of crowd) state.members.add(`${id}:${CHANNEL}`);
        await alice.ensureGroup(CHANNEL);
        await alice.addAccounts(CHANNEL, crowd);

        // Two leave: the batch of two is refused and goes as two commits of one.
        for (const id of crowd.slice(0, 2)) state.members.delete(`${id}:${CHANNEL}`);
        commits.length = 0;
        await alice.sendSealed(CHANNEL, new TextEncoder().encode("after two left"));
        expect(commits).toHaveLength(2);

        // The last one cannot go even alone: the send fails as not delivered yet, never sealed past the removal.
        limit.most = 0;
        state.members.delete(`${crowd[2]}:${CHANNEL}`);
        commits.length = 0;
        const failed = await alice
            .sendSealed(CHANNEL, new TextEncoder().encode("still there"))
            .catch((caught: unknown) => caught);
        expect(failed).toBeInstanceOf(MlsRequestError);
        expect(failed).toMatchObject({ status: 503, reason: "commitTooLarge" });
        expect(commits).toHaveLength(0);

        // Once it fits (the tree filled), the same send goes.
        limit.most = 1;
        await alice.sendSealed(CHANNEL, new TextEncoder().encode("now it goes"));
        expect(commits).toHaveLength(1);
    });

    it("before sealing, takes out the devices of who left and adds the people who joined", async () => {
        const alice = await open(ALICE, "alice-laptop");
        const bob = await open(BOB, "bob-phone-1");
        const carol = await open(CAROL, "carol-desk-1");
        for (const device of [alice, bob, carol]) await device.register();
        await alice.ensureGroup(CHANNEL);
        await alice.addAccounts(CHANNEL, [BOB]);
        await bob.sync(CHANNEL);
        const commits = () => state.tables.mlsGroupEvent!.filter((e) => e.kind === "commit").length;

        // Bob leaves; Carol, with a device, is in the conversation but holds no leaf.
        state.members.delete(`${BOB}:${CHANNEL}`);
        const before = commits();
        const id = await alice.sendSealed(CHANNEL, new TextEncoder().encode("after bob left"));
        expect(commits()).toBe(before + 2);

        // Carol reads it without ever having opened the conversation herself.
        expect(carol.groupOf(CHANNEL)).toBeNull();
        await carol.sync(CHANNEL);
        expect(carol.groupOf(CHANNEL)).toEqual(alice.groupOf(CHANNEL));
        const [read] = await carol.readSealed(CHANNEL, [id]);
        expect(new TextDecoder().decode(read!.opened!)).toBe("after bob left");

        // Bob's device was taken out before the message was sealed: even served the row, it cannot open it.
        state.members.add(`${BOB}:${CHANNEL}`);
        expect(await heard(bob)).toEqual([]);
        expect(bob.groupOf(CHANNEL)).toBeNull();
        expect((await bob.readSealed(CHANNEL, [id]))[0]!.opened).toBeNull();
        state.members.delete(`${BOB}:${CHANNEL}`);

        // Nothing changed since: the next message commits nothing.
        const settled = commits();
        await alice.sendSealed(CHANNEL, new TextEncoder().encode("again"));
        expect(commits()).toBe(settled);
    });

    it("before sealing, takes out the leaves of retired devices, the account's own other browsers included", async () => {
        const alice = await open(ALICE, "alice-laptop");
        const aliceOld = await open(ALICE, "alice-old-pc");
        const bob = await open(BOB, "bob-phone-1");
        const bobLost = await open(BOB, "bob-phone-2");
        for (const device of [alice, aliceOld, bob, bobLost]) await device.register();
        await alice.ensureGroup(CHANNEL);
        await alice.addAccounts(CHANNEL, [BOB]);
        for (const device of [bob, bobLost]) await device.sync(CHANNEL);
        await aliceOld.ensureGroup(CHANNEL);
        for (const device of [alice, bob, bobLost]) await device.sync(CHANNEL);
        expect(bobLost.groupOf(CHANNEL)).toEqual(alice.groupOf(CHANNEL));
        expect(aliceOld.groupOf(CHANNEL)).toEqual(alice.groupOf(CHANNEL));

        // Bob signs his lost phone out from it; Alice's old PC has not been seen for 31 days.
        await bobLost.retire();
        state.tables.mlsDevice!.find((d) => d.device === "alice-old-pc")!.lastSeenAt = new Date(
            Date.now() - 31 * 86_400_000
        );
        const id = await alice.sendSealed(CHANNEL, new TextEncoder().encode("after the cleanup"));

        // Bob's other phone opens it.
        await bob.sync(CHANNEL);
        expect(new TextDecoder().decode((await bob.readSealed(CHANNEL, [id]))[0]!.opened!)).toBe(
            "after the cleanup"
        );
        // The old PC, served the log and the row, reads its own removal and cannot open it.
        state.tables.mlsDevice!.find((d) => d.device === "alice-old-pc")!.lastSeenAt = new Date();
        await aliceOld.sync(CHANNEL);
        expect(aliceOld.groupOf(CHANNEL)).toBeNull();

        // Nothing changed since: the next message commits nothing.
        const commits = () => state.tables.mlsGroupEvent!.filter((e) => e.kind === "commit").length;
        const settled = commits();
        await alice.sendSealed(CHANNEL, new TextEncoder().encode("again"));
        expect(commits()).toBe(settled);

        // The old PC is back in use: it rejoins on its own.
        await aliceOld.register();
        await aliceOld.ensureGroup(CHANNEL);
        expect(aliceOld.groupOf(CHANNEL)).toEqual(alice.groupOf(CHANNEL));
    });

    it("takes a removed device out of every sealed group at once, with nobody sending: the epoch moves and it reads nothing after", async () => {
        const alice = await open(ALICE, "alice-laptop");
        const bob = await open(BOB, "bob-phone-1");
        const bobLost = await open(BOB, "bob-phone-2");
        for (const device of [alice, bob, bobLost]) await device.register();
        await alice.ensureGroup(CHANNEL);
        await alice.addAccounts(CHANNEL, [BOB]);
        for (const device of [bob, bobLost]) await device.sync(CHANNEL);
        state.tables.chatChannelMember = [{ channelId: CHANNEL, userId: ALICE }];
        const epoch = () =>
            state.tables.mlsGroup!.find((g) => g.channelId === CHANNEL)!.epoch as bigint;
        const before = epoch();

        // Bob removes his lost phone from Security (or signs out of it): the server retires it.
        await bobLost.retire();
        expect(await alice.sweepRemovals()).toEqual({ rotated: [CHANNEL], failed: [] });
        expect(epoch()).toBeGreaterThan(before);

        // Nobody sent a thing, yet the lost phone is out and cannot read what is said next.
        await say(alice, "after the removal");
        expect(await heard(bob)).toEqual(["alice-laptop: after the removal"]);
        // The server no longer serves the retired phone the log at all.
        await expect(bobLost.sync(CHANNEL)).rejects.toMatchObject({
            status: 403,
            reason: "refused"
        });

        // Nothing left to take out: a second sweep commits nothing.
        const settled = epoch();
        expect(await alice.sweepRemovals()).toEqual({ rotated: [], failed: [] });
        expect(epoch()).toBe(settled);

        // Served the log again, the phone reads its own removal and opens nothing said after it.
        await bobLost.register();
        expect(await heard(bobLost)).toEqual([]);
        expect(bobLost.groupOf(CHANNEL)).toBeNull();
    });

    it("takes a removed member out of a sealed group and moves its keys on, so the person reads nothing sent after", async () => {
        const alice = await open(ALICE, "alice-laptop");
        const bob = await open(BOB, "bob-phone-1");
        const carol = await open(CAROL, "carol-desk-1");
        for (const device of [alice, bob, carol]) await device.register();
        await alice.ensureGroup(CHANNEL);
        await alice.addAccounts(CHANNEL, [BOB, CAROL]);
        await Promise.all([bob.sync(CHANNEL), carol.sync(CHANNEL)]);
        const epoch = () =>
            state.tables.mlsGroup!.find((g) => g.channelId === CHANNEL)!.epoch as bigint;
        const before = epoch();

        // The group's owner removes Bob: the server forgets the membership, the owner's device rotates the keys.
        state.members.delete(`${BOB}:${CHANNEL}`);
        expect(await alice.sweepRemovals([CHANNEL])).toEqual({ rotated: [CHANNEL], failed: [] });
        expect(epoch()).toBeGreaterThan(before);

        await say(alice, "bob is out");
        expect(await heard(carol)).toEqual(["alice-laptop: bob is out"]);
        // Bob, were he allowed to read the log again, finds his leaf gone and nothing sealed to him.
        state.members.add(`${BOB}:${CHANNEL}`);
        expect(await heard(bob)).toEqual([]);
        expect(bob.groupOf(CHANNEL)).toBeNull();
    });

    it("edits a sealed message: it opens to the new words, and the old version is kept sealed", async () => {
        const alice = await open(ALICE, "alice-laptop");
        const bob = await open(BOB, "bob-phone-1");
        for (const device of [alice, bob]) await device.register();
        await alice.ensureGroup(CHANNEL);
        await alice.addAccounts(CHANNEL, [BOB]);
        await bob.sync(CHANNEL);
        const id = await alice.sendSealed(CHANNEL, new TextEncoder().encode("first words"));
        const row = state.tables.chatMessage!.find((r) => r.id === id)!;
        const firstCiphertext = Buffer.from(row.e2eeCiphertext as Uint8Array);

        const editedAt = await alice.editSealed(
            CHANNEL,
            id,
            new TextEncoder().encode("second words")
        );
        expect((row.editedAt as Date).toISOString()).toBe(editedAt);
        expect(row.body).toBe("");
        expect(
            Buffer.from(row.e2eeCiphertext as Uint8Array).includes(Buffer.from("second words"))
        ).toBe(false);
        const [read] = await bob.readSealed(CHANNEL, [id]);
        expect(new TextDecoder().decode(read!.opened!)).toBe("second words");
        expect(read!.sender).toBe(`${ALICE}/alice-laptop`);

        // The version replaced is kept as it was stored, and opens on a member's device.
        const [kept] = state.tables.chatMessageEdit!;
        expect(kept).toMatchObject({ messageId: id, body: "" });
        expect(Buffer.from(kept!.e2eeCiphertext as Uint8Array)).toEqual(firstCiphertext);
        const text = (value: unknown) => Buffer.from(value as Uint8Array).toString("base64url");
        const version = {
            clientKey: row.clientKey as string,
            device: kept!.e2eeDevice as string,
            epoch: String(kept!.e2eeEpoch),
            senderLeaf: kept!.e2eeSenderLeaf as number,
            revision: (kept!.e2eeRevision as number | null) ?? 0,
            ciphertext: text(kept!.e2eeCiphertext),
            signature: text(kept!.e2eeSignature),
            signatureKey: text(kept!.e2eeSignatureKey)
        };
        expect(version.revision).toBe(0);
        expect(row.e2eeRevision).toBe(1);
        expect(
            (await bob.openVersions(CHANNEL, id, [version])).map(
                (v) => v && new TextDecoder().decode(v)
            )
        ).toEqual(["first words"]);
        // Taken out of its place, it does not open as another message or as another revision.
        expect(
            await bob.openVersions(CHANNEL, id, [{ ...version, clientKey: crypto.randomUUID() }])
        ).toEqual([null]);
        expect(await bob.openVersions(CHANNEL, id, [{ ...version, revision: 1 }])).toEqual([null]);

        // Where history is not kept, nothing earlier is written.
        state.keepEditHistory = false;
        await alice.editSealed(CHANNEL, id, new TextEncoder().encode("third words"));
        expect(state.tables.chatMessageEdit).toHaveLength(1);
        expect(new TextDecoder().decode((await bob.readSealed(CHANNEL, [id]))[0]!.opened!)).toBe(
            "third words"
        );
    });

    it("never shows an earlier version as the latest: the revision is signed, and a device keeps the highest it saw", async () => {
        const alice = await open(ALICE, "alice-laptop");
        const bob = await open(BOB, "bob-phone-1");
        for (const device of [alice, bob]) await device.register();
        await alice.ensureGroup(CHANNEL);
        await alice.addAccounts(CHANNEL, [BOB]);
        await bob.sync(CHANNEL);
        const id = await alice.sendSealed(CHANNEL, new TextEncoder().encode("v0"));
        await alice.editSealed(CHANNEL, id, new TextEncoder().encode("v1"));
        await alice.editSealed(CHANNEL, id, new TextEncoder().encode("v2"));
        const row = state.tables.chatMessage!.find((r) => r.id === id)!;
        expect(row.e2eeRevision).toBe(2);
        const columns = [
            "e2eeCiphertext",
            "e2eeEpoch",
            "e2eeSenderLeaf",
            "e2eeDevice",
            "e2eeSignature",
            "e2eeSignatureKey",
            "e2eeRevision"
        ] as const;
        const latest = Object.fromEntries(columns.map((c) => [c, row[c]]));
        const opened = async (device: typeof bob) => {
            const [read] = await device.readSealed(CHANNEL, [id]);
            return read!.opened && new TextDecoder().decode(read!.opened);
        };

        // The latest version relabelled as an earlier revision does not verify, even for a device that saw nothing yet.
        row.e2eeRevision = 1;
        expect(await opened(bob)).toBeNull();
        Object.assign(row, latest);
        expect(await opened(bob)).toBe("v2");

        // The server swaps in the version before it, as it was signed: both devices refuse it.
        const [, previous] = state.tables.chatMessageEdit!;
        expect(previous!.e2eeRevision).toBe(1);
        Object.assign(row, Object.fromEntries(columns.map((c) => [c, previous![c]])));
        expect(await opened(bob)).toBeNull();
        expect(await opened(alice)).toBeNull();
        expect((await bob.readSealed(CHANNEL, [id]))[0]!.revision).toBe(1);
        // Nor does the author edit over it.
        await expect(
            alice.editSealed(CHANNEL, id, new TextEncoder().encode("over old"))
        ).rejects.toMatchObject({ reason: "staleRevision" });
        Object.assign(row, latest);
        expect(await opened(bob)).toBe("v2");

        // Two edits racing: one lands, the other is sealed again over it as the next revision.
        await Promise.all([
            alice.editSealed(CHANNEL, id, new TextEncoder().encode("left")),
            alice.editSealed(CHANNEL, id, new TextEncoder().encode("right"))
        ]);
        // A refused transaction puts back a copy of the tables, so the row is looked up again.
        expect(state.tables.chatMessage!.find((r) => r.id === id)!.e2eeRevision).toBe(4);
        expect(["left", "right"]).toContain(await opened(bob));
        expect(state.tables.chatMessageEdit!.map((r) => r.e2eeRevision ?? 0)).toEqual([0, 1, 2, 3]);
    });

    it("refuses a sealed edit of somebody else's message, with another device's signature, under an older epoch, or past the window", async () => {
        const alice = await open(ALICE, "alice-laptop");
        const bob = await open(BOB, "bob-phone-1");
        for (const device of [alice, bob]) await device.register();
        await alice.ensureGroup(CHANNEL);
        await alice.addAccounts(CHANNEL, [BOB]);
        await bob.sync(CHANNEL);
        const id = await alice.sendSealed(CHANNEL, new TextEncoder().encode("mine"));
        const row = state.tables.chatMessage!.find((r) => r.id === id)!;
        const stored = {
            ciphertext: Buffer.from(row.e2eeCiphertext as Uint8Array),
            epoch: row.e2eeEpoch
        };
        const edit = (overrides: Record<string, unknown>, as = ALICE) =>
            call(
                {
                    op: "edit-sealed",
                    channelId: CHANNEL,
                    device: "alice-laptop",
                    messageId: id,
                    epoch: String(row.e2eeEpoch),
                    senderLeaf: 0,
                    revision: 1,
                    ciphertext: Buffer.alloc(40, 1).toString("base64url"),
                    signature: Buffer.alloc(64, 2).toString("base64url"),
                    ...overrides
                },
                as
            );

        await expect(
            bob.editSealed(CHANNEL, id, new TextEncoder().encode("not yours"))
        ).rejects.toMatchObject({ status: 409 });
        expect(await edit({ device: "bob-phone-1" }, BOB)).toMatchObject({
            status: 409,
            body: { error: "refused", text: "errors.editOwnOnly" }
        });
        expect(await edit({})).toMatchObject({ status: 409, body: { error: "badSignature" } });
        expect(await edit({ epoch: "0" })).toMatchObject({
            status: 409,
            body: { error: "olderEpoch" }
        });
        expect(await edit({ epoch: "99" })).toMatchObject({
            status: 409,
            body: { error: "futureEpoch" }
        });
        // Only the next revision: not the one it has, not one past it, and never none.
        expect(await edit({ revision: 2 })).toMatchObject({
            status: 409,
            body: { error: "staleRevision" }
        });
        expect(await edit({ revision: 0 })).toMatchObject({ status: 400 });
        expect(await edit({ revision: undefined })).toMatchObject({ status: 400 });
        // A plain message is not edited sealed.
        state.tables.chatMessage!.push({
            id: crypto.randomUUID(),
            channelId: CHANNEL,
            authorId: ALICE,
            clientKey: crypto.randomUUID(),
            body: "plain",
            deletedAt: null,
            createdAt: new Date(),
            e2eeEpoch: null
        });
        expect(await edit({ messageId: state.tables.chatMessage!.at(-1)!.id })).toMatchObject({
            status: 409,
            body: { error: "notSealed" }
        });
        // Past the scope's edit window.
        state.editWindowMinutes = 5;
        row.createdAt = new Date(Date.now() - 10 * 60_000);
        await expect(
            alice.editSealed(CHANNEL, id, new TextEncoder().encode("too late"))
        ).rejects.toMatchObject({ status: 409 });
        expect(await edit({})).toMatchObject({
            status: 409,
            body: { text: "errors.editWindowPassed" }
        });

        // Nothing of it landed.
        expect(Buffer.from(row.e2eeCiphertext as Uint8Array)).toEqual(stored.ciphertext);
        expect(row.e2eeEpoch).toBe(stored.epoch);
        expect(row.editedAt).toBeNull();
        expect(state.tables.chatMessageEdit ?? []).toEqual([]);
    });

    it("answers who left and who has no leaf to a member only", async () => {
        await device(CAROL, "carol-desk-1");
        await call(
            {
                op: "publish-key-packages",
                device: "carol-desk-1",
                ciphersuite: 0x004f,
                keyPackages: [blob(5)]
            },
            CAROL
        );
        state.members.delete(`${BOB}:${CHANNEL}`);
        const roster = (accounts: string[], as = ALICE) =>
            call({ op: "roster", channelId: CHANNEL, accounts, ciphersuite: 0x004f }, as);
        // Dave is in the conversation with no device, so there is nothing to add him by.
        expect((await roster([ALICE, BOB])).body).toEqual({
            departed: [BOB],
            joinable: [CAROL],
            retired: [],
            rekey: false
        });
        expect((await roster([ALICE, CAROL])).body).toEqual({
            departed: [],
            joinable: [],
            retired: [],
            rekey: false
        });
        expect((await roster([ALICE], BOB)).status).toBe(403);
    });

    it("names the retired devices among a group's leaves: signed out, unseen past the limit, or never known", async () => {
        await device(ALICE, "alice-laptop");
        await device(BOB, "bob-phone-1");
        await device(BOB, "bob-phone-2");
        await device(BOB, "bob-tablet");
        await call(
            {
                op: "publish-key-packages",
                device: "bob-tablet",
                ciphersuite: 0x004f,
                keyPackages: [blob(5)]
            },
            BOB
        );
        const devices = [
            `${BOB}/bob-phone-1`,
            `${BOB}/bob-phone-2`,
            `${BOB}/bob-tablet`,
            `${BOB}/bob-gone-00`,
            `${EVE}/eve-laptop`
        ];
        const roster = (as = ALICE) =>
            call(
                {
                    op: "roster",
                    channelId: CHANNEL,
                    accounts: [ALICE, BOB],
                    devices,
                    ciphersuite: 0x004f
                },
                as
            );

        // Bob signs one phone out: the server forgets it and its packages, idempotently.
        expect((await call({ op: "retire-device", device: "bob-phone-2" }, BOB)).body).toEqual({
            ok: true
        });
        expect((await call({ op: "retire-device", device: "bob-phone-2" }, BOB)).body).toEqual({
            ok: true
        });
        expect(state.tables.mlsDevice!.some((d) => d.device === "bob-phone-2")).toBe(false);
        // Bob's tablet has not been seen for 31 days (the default limit is 30).
        const tablet = state.tables.mlsDevice!.find((d) => d.device === "bob-tablet")!;
        tablet.lastSeenAt = new Date(Date.now() - 31 * 86_400_000);
        // Eve is not named, so nothing is said about her devices.
        expect((await roster()).body.retired).toEqual([
            `${BOB}/bob-phone-2`,
            `${BOB}/bob-tablet`,
            `${BOB}/bob-gone-00`
        ]);

        // The tablet is added to nothing new, and its packages go; it publishes fresh ones when it is back.
        expect(
            (
                await call({
                    op: "claim-key-packages",
                    channelId: CHANNEL,
                    userIds: [BOB],
                    ciphersuite: 0x004f
                })
            ).body.keyPackages
        ).toEqual([]);
        expect(state.tables.mlsKeyPackage!.filter((k) => k.device === "bob-tablet")).toEqual([]);

        // An administrator's limit of 90 days keeps it; one out of range is clamped to 7-90.
        state.tables.setting = [{ key: "chat.e2ee.inactiveDeviceDays", value: "90" }];
        expect((await roster()).body.retired).toEqual([`${BOB}/bob-phone-2`, `${BOB}/bob-gone-00`]);
        state.tables.setting = [{ key: "chat.e2ee.inactiveDeviceDays", value: "1000" }];
        expect((await roster()).body.retired).toEqual([`${BOB}/bob-phone-2`, `${BOB}/bob-gone-00`]);
        state.tables.setting = [{ key: "chat.e2ee.inactiveDeviceDays", value: "1" }];
        tablet.lastSeenAt = new Date(Date.now() - 6 * 86_400_000);
        expect((await roster()).body.retired).toEqual([`${BOB}/bob-phone-2`, `${BOB}/bob-gone-00`]);

        // Coming back registers it again: it is in use from then on.
        state.tables.setting = [];
        tablet.lastSeenAt = new Date(Date.now() - 31 * 86_400_000);
        await device(BOB, "bob-tablet");
        expect((await roster()).body.retired).toEqual([`${BOB}/bob-phone-2`, `${BOB}/bob-gone-00`]);

        // A member the server runs is never retired for being quiet; an older caller that names no devices gets none.
        const polar = "00000000-0000-0000-0000-000000000001";
        const quiet = await call({
            op: "roster",
            channelId: CHANNEL,
            accounts: [ALICE, BOB, polar],
            devices: [`${polar}/polar-service`],
            ciphersuite: 0x004f
        });
        expect(quiet.body.retired).toEqual([]);
        expect(
            (
                await call({
                    op: "roster",
                    channelId: CHANNEL,
                    accounts: [ALICE, BOB],
                    ciphersuite: 0x004f
                })
            ).body.retired
        ).toEqual([]);
        // Retiring needs a session, and takes only the session's own devices.
        expect((await call({ op: "retire-device", device: "alice-laptop" }, null)).status).toBe(
            401
        );
        await call({ op: "retire-device", device: "alice-laptop" }, BOB);
        expect(state.tables.mlsDevice!.some((d) => d.device === "alice-laptop")).toBe(true);
    });

    it("raises no notice of its own for a device joining, new or back again: its sign-in alert told the account (BUG-0318)", async () => {
        await device(ALICE, "alice-laptop");
        await device(ALICE, "alice-phone-1");
        await call({ op: "retire-device", device: "alice-phone-1" });
        await device(ALICE, "alice-phone-1");
        expect(state.deviceNotices).toEqual([]);
        expect(state.keylessNotices).toEqual([]);
    });

    it("an organization only shortens the device limit, and an account gets the strictest of its organizations", async () => {
        const delivery = await import("@/lib/chat/e2ee/mls-delivery");
        expect(delivery.strictestDays(30, [])).toBe(30);
        expect(delivery.strictestDays(30, [null, 14, 60])).toBe(14);
        expect(delivery.strictestDays(30, [90])).toBe(30);
        expect(delivery.strictestDays(30, [1])).toBe(7);

        await device(BOB, "bob-phone-1");
        await device(BOB, "bob-tablet");
        const tablet = state.tables.mlsDevice!.find((d) => d.device === "bob-tablet")!;
        tablet.lastSeenAt = new Date(Date.now() - 10 * 86_400_000);
        const devices = [`${BOB}/bob-phone-1`, `${BOB}/bob-tablet`];
        const retired = async () =>
            (
                await call({
                    op: "roster",
                    channelId: CHANNEL,
                    accounts: [ALICE, BOB],
                    devices,
                    ciphersuite: 0x004f
                })
            ).body.retired;
        await device(ALICE, "alice-laptop");
        expect(await retired()).toEqual([]);

        // Bob is on a roster with a 7-day limit: ten days unused is past it.
        state.tables.organization = [{ id: "org-a", ownerId: EVE, sealedDeviceDays: 7 }];
        state.tables.organizationMember = [{ orgId: "org-a", userId: BOB }];
        expect(await retired()).toEqual([`${BOB}/bob-tablet`]);
        // Owning one counts the same; a longer one never loosens the instance's 30.
        state.tables.organization = [
            { id: "org-b", ownerId: BOB, sealedDeviceDays: 7 },
            { id: "org-c", ownerId: EVE, sealedDeviceDays: 90 }
        ];
        state.tables.organizationMember = [{ orgId: "org-c", userId: BOB }];
        expect(await retired()).toEqual([`${BOB}/bob-tablet`]);
        state.tables.organization = [
            { id: "org-c", ownerId: EVE, sealedDeviceDays: 90 },
            { id: "org-d", ownerId: EVE, sealedDeviceDays: null }
        ];
        state.tables.organizationMember = [
            { orgId: "org-c", userId: BOB },
            { orgId: "org-d", userId: BOB }
        ];
        expect(await retired()).toEqual([]);
        tablet.lastSeenAt = new Date(Date.now() - 31 * 86_400_000);
        expect(await retired()).toEqual([`${BOB}/bob-tablet`]);

        // The claim reads the same per-account cutoff: Alice's limit does not reach Bob.
        tablet.lastSeenAt = new Date(Date.now() - 10 * 86_400_000);
        state.tables.organization = [{ id: "org-a", ownerId: EVE, sealedDeviceDays: 7 }];
        state.tables.organizationMember = [{ orgId: "org-a", userId: ALICE }];
        await call(
            {
                op: "publish-key-packages",
                device: "bob-tablet",
                ciphersuite: 0x004f,
                keyPackages: [blob(5)]
            },
            BOB
        );
        const claimed = await call({
            op: "claim-key-packages",
            channelId: CHANNEL,
            userIds: [BOB],
            ciphersuite: 0x004f
        });
        expect((claimed.body.keyPackages as { address: string }[]).map((k) => k.address)).toEqual([
            `${BOB}/bob-tablet`
        ]);
        state.tables.organizationMember = [{ orgId: "org-a", userId: BOB }];
        await call(
            {
                op: "publish-key-packages",
                device: "bob-tablet",
                ciphersuite: 0x004f,
                keyPackages: [blob(6)]
            },
            BOB
        );
        expect(
            (
                await call({
                    op: "claim-key-packages",
                    channelId: CHANNEL,
                    userIds: [BOB],
                    ciphersuite: 0x004f
                })
            ).body.keyPackages
        ).toEqual([]);
    });

    it("notes a device's use at most once an hour, so an open tab never counts as inactive", async () => {
        await device(ALICE, "alice-laptop");
        const row = state.tables.mlsDevice!.find((d) => d.device === "alice-laptop")!;
        const longAgo = new Date(Date.now() - 40 * 86_400_000);
        row.lastSeenAt = longAgo;
        await call({ op: "events", channelId: CHANNEL, device: "alice-laptop", after: "0" });
        const seen = row.lastSeenAt as Date;
        expect(seen.getTime()).toBeGreaterThan(longAgo.getTime());
        await call({ op: "events", channelId: CHANNEL, device: "alice-laptop", after: "0" });
        expect(row.lastSeenAt).toBe(seen);
    });

    it("refuses a sealed message with another device's signature, from a future epoch, or from a device not its own", async () => {
        const alice = await open(ALICE, "alice-laptop");
        await alice.register();
        await alice.ensureGroup(CHANNEL);
        const send = (overrides: Record<string, unknown>, as = ALICE) =>
            call(
                {
                    op: "send-sealed",
                    channelId: CHANNEL,
                    device: "alice-laptop",
                    clientKey: crypto.randomUUID(),
                    epoch: "0",
                    senderLeaf: 0,
                    ciphertext: Buffer.alloc(40, 1).toString("base64url"),
                    signature: Buffer.alloc(64, 2).toString("base64url"),
                    ...overrides
                },
                as
            );
        expect(await send({})).toMatchObject({ status: 409, body: { error: "badSignature" } });
        expect(await send({ epoch: "9" })).toMatchObject({
            status: 409,
            body: { error: "futureEpoch" }
        });
        expect(await send({}, BOB)).toMatchObject({
            status: 409,
            body: { error: "unknownDevice" }
        });
        // Only the line saying the chat is now encrypted, which creating the group posts: no sealed message.
        expect((state.tables.chatMessage ?? []).filter((row) => row.kind !== "system")).toEqual([]);
    });

    it("seals each epoch's history key to dormant members too, and to nobody outside the conversation", async () => {
        const unlocked = async (userId: string): Promise<Account> => {
            const ak = accountKeys.generateAccountKey();
            const { signPublicKey, hpkePublicKey } = await accountKeys.accountPublicKeys(ak);
            (state.tables.chatAccountKey ??= []).push({
                userId,
                akVersion: 1,
                signPublicKey: Buffer.from(signPublicKey),
                hpkePublicKey: Buffer.from(hpkePublicKey)
            });
            return {
                hpkePublicKey,
                hpkePrivateKey: (await accountKeys.accountHpkeKeyPair(ak)).privateKey
            };
        };
        const [aliceKey, daveKey] = [await unlocked(ALICE), await unlocked(DAVE)];
        await unlocked(EVE);
        const alice = await open(
            ALICE,
            "alice-laptop",
            new MemoryStore(),
            new Map(),
            through(ALICE),
            aliceKey
        );
        const bob = await open(BOB, "bob-phone-1");
        for (const device of [alice, bob]) await device.register();
        await alice.ensureGroup(CHANNEL);
        await alice.addAccounts(CHANNEL, [BOB]);
        const epochOne = await alice.historyKey(CHANNEL, 1n);
        const recipients = (state.tables.chatHistoryKey ?? [])
            .filter((r) => r.epoch === 1n)
            .map((r) => r.recipient);
        // Dave is in the conversation with no device anywhere; Eve has a key but is not in it.
        expect(recipients).toContain(DAVE);
        expect(recipients).not.toContain(EVE);
        // Dave's first device opens the epoch from his envelope.
        const daveFirst = await open(
            DAVE,
            "dave-desk-1",
            new MemoryStore(),
            new Map(),
            through(DAVE),
            daveKey
        );
        expect(await daveFirst.historyKey(CHANNEL, 1n)).toEqual(epochOne);
    });

    it("never seals a history key to an organization recovery key, even one its creator signed, and drops an `ork:` envelope an older tab sends", async () => {
        // What the key log holds for each account (the device's `vouch` compares the served keys with it).
        const logged = new Map<string, { signPublicKey: Uint8Array; hpkePublicKey: Uint8Array }>();
        const same = (a: Uint8Array, b: Uint8Array) => Buffer.from(a).equals(Buffer.from(b));
        const vouch = async (
            _channelId: string,
            served: ReadonlyArray<{
                userId: string;
                hpkePublicKey: Uint8Array;
                signPublicKey?: Uint8Array;
            }>
        ) =>
            new Set(
                served
                    .filter((key) => {
                        const entry = logged.get(key.userId);
                        return (
                            !!entry &&
                            same(entry.hpkePublicKey, key.hpkePublicKey) &&
                            (!key.signPublicKey || same(entry.signPublicKey, key.signPublicKey))
                        );
                    })
                    .map((key) => key.userId)
            );
        const accountOf = async (userId: string, inLog = true) => {
            const ak = accountKeys.generateAccountKey();
            const keys = await accountKeys.accountPublicKeys(ak);
            state.tables.chatAccountKey = (state.tables.chatAccountKey ?? []).filter(
                (row) => row.userId !== userId
            );
            state.tables.chatAccountKey.push({
                userId,
                akVersion: 1,
                signPublicKey: Buffer.from(keys.signPublicKey),
                hpkePublicKey: Buffer.from(keys.hpkePublicKey)
            });
            if (inLog) logged.set(userId, keys);
            return {
                ak,
                keys,
                signing: (await accountKeys.accountSigningKeyPair(ak)).privateKey,
                hpkePrivateKey: (await accountKeys.accountHpkeKeyPair(ak)).privateKey
            };
        };
        const alice = await accountOf(ALICE);
        const ork = await recoveryCrypto.recoveryKeyPair(
            crypto.getRandomValues(new Uint8Array(32))
        );
        const keyId = "77777777-7777-4777-8777-777777777777";
        const statement = (signing: CryptoKey, threshold = 2) =>
            recoveryCrypto.signRecoveryKey(signing, keyId, "instance", ork.publicKey, threshold);
        // Created before statements existed: no signature.
        state.tables.chatRecoveryKey = [
            {
                id: keyId,
                scope: "instance",
                hpkePublicKey: Buffer.from(ork.publicKey),
                threshold: 2,
                signature: null,
                createdById: ALICE,
                retiredAt: null,
                createdAt: new Date()
            }
        ];
        const row = state.tables.chatRecoveryKey[0]!;
        const recipient = `ork:${keyId}`;
        const orkEpochs = () =>
            (state.tables.chatHistoryKey ?? [])
                .filter((r) => r.recipient === recipient)
                .map((r) => r.epoch);

        const notes = new Map<string, string>();
        const aliceDevice = await MlsDevice.open({
            userId: ALICE,
            device: "alice-laptop",
            MlsMember,
            store: new MemoryStore(),
            transport: through(ALICE),
            account: {
                hpkePublicKey: alice.keys.hpkePublicKey,
                hpkePrivateKey: alice.hpkePrivateKey
            },
            vouch,
            notes: { getItem: (k) => notes.get(k) ?? null, setItem: (k, v) => void notes.set(k, v) }
        });
        const others = [
            await open(BOB, "bob-phone-1"),
            await open(CAROL, "carol-desk-1"),
            await open(DAVE, "dave-desk-1")
        ];
        for (const device of [aliceDevice, ...others]) await device.register();
        await aliceDevice.ensureGroup(CHANNEL);
        expect(orkEpochs()).toEqual([]);

        // Alice's own valid statement, as the escrow used to require: still nothing (VULN-0056).
        Object.assign(row, {
            signature: Buffer.from(await statement(alice.signing)),
            createdById: ALICE
        });
        await aliceDevice.addAccounts(CHANNEL, [BOB, CAROL, DAVE]);
        expect(orkEpochs()).toEqual([]);
        expect((await call({ op: "recovery-keys", channelId: CHANNEL })).body).toEqual({
            recoveryKeys: []
        });

        // An older tab's `ork:` envelope is dropped, never stored.
        const alone = await call({
            op: "put-history-keys",
            channelId: CHANNEL,
            epoch: "9",
            envelopes: [{ recipient, envelope: blob(5, 64) }]
        });
        expect(alone.status).toBe(200);
        expect(orkEpochs()).toEqual([]);
        // Beside it, a member's copy that no device of the caller's signed is refused, and neither is stored.
        const unsigned = await call({
            op: "put-history-keys",
            channelId: CHANNEL,
            epoch: "9",
            envelopes: [
                { recipient, envelope: blob(5, 64) },
                { recipient: ALICE, envelope: blob(6, 64) }
            ]
        });
        expect(unsigned.status).toBe(409);
        expect(orkEpochs()).toEqual([]);
        expect(
            (state.tables.chatHistoryKey ?? []).some((r) => r.recipient === ALICE && r.epoch === 9n)
        ).toBe(false);
    });

    it("names who is missing each key the server sealed and forgot, to a holder only, a page of epochs at a time", async () => {
        const { LEGACY_EPOCH, SWEEP_EPOCH_TOP } = await import("@/lib/chat/e2ee/mls-history-keys");
        const hold = (recipient: string, epoch: bigint) =>
            (state.tables.chatHistoryKey ??= []).push({
                channelId: CHANNEL,
                epoch,
                recipient,
                envelope: Buffer.alloc(8, 1)
            });
        (state.tables.chatAccountKey ??= []).push({
            userId: BOB,
            akVersion: 1,
            signPublicKey: Buffer.alloc(32, 2),
            hpkePublicKey: Buffer.alloc(32, 3)
        });
        hold(ALICE, LEGACY_EPOCH);
        // Ten sweeps Alice holds; Bob came after all but the last, which he already holds; an MLS epoch is not the server's.
        for (let at = 0n; at < 10n; at++) hold(ALICE, SWEEP_EPOCH_TOP - at);
        hold(BOB, SWEEP_EPOCH_TOP - 9n);
        hold(ALICE, 3n);
        const first = await call({ op: "legacy-key-gaps", channelId: CHANNEL });
        expect(first.status).toBe(200);
        const named = (body: Record<string, unknown>) =>
            (body.epochs as { epoch: string; accountKeys: { userId: string }[] }[]).map((entry) => [
                entry.epoch,
                entry.accountKeys.map((k) => k.userId)
            ]);
        expect(named(first.body)).toEqual([
            [LEGACY_EPOCH.toString(), [BOB]],
            ...Array.from({ length: 7 }, (_, at) => [
                (SWEEP_EPOCH_TOP - BigInt(at)).toString(),
                [BOB]
            ])
        ]);
        // What an older browser reads: the migrated history's gaps alone.
        expect((first.body.accountKeys as { userId: string }[]).map((k) => k.userId)).toEqual([
            BOB
        ]);
        expect(first.body.next).toBe((SWEEP_EPOCH_TOP - 7n).toString());
        const second = await call({
            op: "legacy-key-gaps",
            channelId: CHANNEL,
            upTo: first.body.next
        });
        expect(named(second.body)).toEqual([
            [(SWEEP_EPOCH_TOP - 7n).toString(), [BOB]],
            [(SWEEP_EPOCH_TOP - 8n).toString(), [BOB]]
        ]);
        expect(second.body.accountKeys).toEqual([]);
        expect(second.body.next).toBeNull();
        // Somebody in the conversation holding none of those keys learns nothing at all.
        state.members.add(`${EVE}:${CHANNEL}`);
        expect((await call({ op: "legacy-key-gaps", channelId: CHANNEL }, EVE)).body).toEqual({
            accountKeys: [],
            epochs: [],
            next: null
        });
        expect((await call({ op: "legacy-key-gaps", channelId: CHANNEL, upTo: "x" })).status).toBe(
            400
        );
    });
    /**
     * A transport that notes, for every request, its op and its round: one
     * more than the latest round finished when it started. Requests in flight
     * together share a round, so the last round is how many round trips in a
     * row the caller waited on.
     *
     * "Finished before it started" stands in for "waited on", and two things
     * break that stand-in unless the network is made to keep them apart
     * (BUG-0225):
     *
     * - A request passed on beside the message (`beside`: started and never
     *   awaited) can finish while the device is still sealing, before the
     *   message goes. The message then counted as one round later than it
     *   waited, whenever sealing took longer than that answer - on a busy
     *   runner, now and then. So a `beside` answer is held until the next
     *   request starts, or until `reset`: whatever goes next was never waiting
     *   on it. A device that waited on one again would never send anything
     *   else, and the test would time out on it - that is the regression.
     * - A request from before `reset` that finishes after it would raise the
     *   rounds of the next measure. `reset` waits for every request in flight
     *   to settle, and an answer from an older measure never counts in a newer
     *   one.
     */
    const rounds = (inner: MlsTransport, beside: readonly string[] = []) => {
        const seen: { op: string; round: number }[] = [];
        let finished = 0;
        let generation = 0;
        const inFlight = new Set<Promise<unknown>>();
        let held: (() => void)[] = [];
        const release = () => {
            const waiting = held;
            held = [];
            for (const go of waiting) go();
        };
        const transport: MlsTransport = (body) => {
            const round = finished + 1;
            const mine = generation;
            seen.push({ op: body.op, round });
            if (!beside.includes(body.op)) release();
            const answer = (async () => {
                // A real network: every answer takes a turn of the event loop or more.
                await new Promise((resolve) => setTimeout(resolve, 5));
                try {
                    const reply = await inner(body);
                    if (beside.includes(body.op))
                        await new Promise<void>((resolve) => held.push(resolve));
                    return reply;
                } finally {
                    if (mine === generation) finished = Math.max(finished, round);
                }
            })();
            inFlight.add(answer);
            void answer.then(
                () => inFlight.delete(answer),
                () => inFlight.delete(answer)
            );
            return answer;
        };
        const reset = async () => {
            release();
            while (inFlight.size) {
                await Promise.allSettled([...inFlight]);
                release();
            }
            generation += 1;
            seen.length = 0;
            finished = 0;
        };
        return {
            seen,
            transport,
            reset,
            depth: () => Math.max(0, ...seen.map((entry) => entry.round))
        };
    };

    it("sends a sealed message in two round trips the first time (the log and the roster together, then the message) and one after", async () => {
        const beside = ["legacy-key-gaps", "history-key-gaps"];
        const measured = rounds(through(ALICE), beside);
        const alice = await open(
            ALICE,
            "alice-laptop",
            new MemoryStore(),
            new Map(),
            measured.transport
        );
        const bob = await open(BOB, "bob-phone-1");
        for (const device of [alice, bob]) await device.register();
        await alice.ensureGroup(CHANNEL);
        await alice.addAccounts(CHANNEL, [BOB]);
        await bob.sync(CHANNEL);

        // The first send of a run also passes the migrated history on, beside the message, never ahead of it.
        await measured.reset();
        const first = await alice.sendSealed(CHANNEL, new TextEncoder().encode("first"));
        const firstOps = measured.seen.filter((entry) => !beside.includes(entry.op));
        expect(firstOps.map((entry) => `${entry.round}:${entry.op}`).sort()).toEqual([
            "1:events",
            "1:roster",
            "2:send-sealed"
        ]);
        for (const op of beside)
            expect(measured.seen.find((entry) => entry.op === op)?.round).toBe(2);

        // Every later one, while nothing changed: one round trip - the message, the server checking
        // what the catch-up would have found (BUG-0224) - and nothing else.
        await measured.reset();
        const second = await alice.sendSealed(CHANNEL, new TextEncoder().encode("second"), {
            clientKey: crypto.randomUUID()
        });
        expect(measured.seen.map((entry) => `${entry.round}:${entry.op}`)).toEqual([
            "1:send-sealed"
        ]);
        expect(measured.depth()).toBe(1);

        // The content may still be on its way (a link card): sealed when it lands.
        await measured.reset();
        let hand: (bytes: Uint8Array) => void = () => undefined;
        const later = new Promise<Uint8Array>((resolve) => (hand = resolve));
        const sending = alice.sendSealed(CHANNEL, later);
        setTimeout(() => hand(new TextEncoder().encode("with its card")), 20);
        const third = await sending;
        expect(measured.depth()).toBe(1);

        const read = await bob.readSealed(CHANNEL, [first, second, third]);
        expect(read.map((entry) => new TextDecoder().decode(entry.opened!))).toEqual([
            "first",
            "second",
            "with its card"
        ]);
    });

    it("asks the roster again when the catch-up moved the group, so a newcomer reads what is sealed next", async () => {
        const measured = rounds(through(ALICE));
        const alice = await open(
            ALICE,
            "alice-laptop",
            new MemoryStore(),
            new Map(),
            measured.transport
        );
        const bob = await open(BOB, "bob-phone-1");
        for (const device of [alice, bob]) await device.register();
        await alice.ensureGroup(CHANNEL);
        await alice.addAccounts(CHANNEL, [BOB]);
        await bob.sync(CHANNEL);
        await alice.sendSealed(CHANNEL, new TextEncoder().encode("warm up"));
        // Carol's device comes after Alice last looked: her next catch-up finds Bob's commit adding it.
        const carol = await open(CAROL, "carol-desk");
        await carol.register();

        // Bob moves the group on (he adds Carol) while Alice is not looking.
        await bob.addAccounts(CHANNEL, [CAROL]);
        await carol.sync(CHANNEL);
        await measured.reset();
        const id = await alice.sendSealed(CHANNEL, new TextEncoder().encode("after carol came"));
        // Sealed at once over the old epoch and refused, then caught up the long way.
        expect(measured.seen[0]).toEqual({ op: "send-sealed", round: 1 });
        const rosters = measured.seen.filter((entry) => entry.op === "roster");
        // One asked beside the log over the old epoch, one over the epoch the log moved it to.
        expect(rosters.map((entry) => entry.round)).toEqual([2, 3]);
        const [read] = await carol.readSealed(CHANNEL, [id]);
        expect(new TextDecoder().decode(read!.opened!)).toBe("after carol came");
    });

    it("refuses a send that skipped the catch-up once somebody left, and seals it again without them", async () => {
        const alice = await open(ALICE, "alice-laptop");
        const bob = await open(BOB, "bob-phone-1");
        for (const device of [alice, bob]) await device.register();
        await alice.ensureGroup(CHANNEL);
        await alice.addAccounts(CHANNEL, [BOB]);
        await bob.sync(CHANNEL);
        // Caught up with nothing to do: the next send skips the catch-up.
        await alice.sendSealed(CHANNEL, new TextEncoder().encode("warm up"));
        const groupEpoch = () =>
            BigInt(
                state.tables.mlsGroup!.find((group) => group.channelId === CHANNEL)!.epoch as bigint
            );
        const epoch = groupEpoch();

        // Bob leaves, and nobody has taken his device out yet: the group has not moved.
        state.members.delete(`${BOB}:${CHANNEL}`);
        const refused = await call(
            {
                op: "send-sealed",
                channelId: CHANNEL,
                device: "alice-laptop",
                clientKey: crypto.randomUUID(),
                epoch: String(epoch),
                senderLeaf: 0,
                ciphertext: Buffer.alloc(32, 1).toString("base64url"),
                signature: Buffer.alloc(64, 1).toString("base64url"),
                current: {
                    accounts: [ALICE, BOB],
                    devices: [`${BOB}/bob-phone-1`],
                    ciphersuite: 0x004f
                }
            },
            ALICE
        );
        expect(refused.status).toBe(409);
        expect(refused.body.error).toBe("rosterChanged");

        const id = await alice.sendSealed(CHANNEL, new TextEncoder().encode("after bob left"));
        expect(groupEpoch()).toBeGreaterThan(epoch);
        // Even served the row, his device cannot open it.
        state.members.add(`${BOB}:${CHANNEL}`);
        expect((await bob.readSealed(CHANNEL, [id]))[0]!.opened).toBeNull();
    });
});

describe("keys for a member whose account key came late (BUG-0103)", () => {
    const hpke = (fill: number) => Buffer.alloc(32, fill);

    beforeEach(() => {
        for (const user of [CAROL, DAVE]) state.members.add(`${user}:${CHANNEL}`);
        // Alice holds epoch 1's key and epoch 2's; a sealed message was said in epoch 1 only.
        state.tables.chatHistoryKey = [1n, 2n].map((epoch) => ({
            channelId: CHANNEL,
            epoch,
            recipient: ALICE,
            envelope: Buffer.alloc(8, 1)
        }));
        state.tables.chatMessage = [
            {
                id: crypto.randomUUID(),
                channelId: CHANNEL,
                authorId: ALICE,
                e2eeEpoch: 1n,
                deletedAt: null,
                createdAt: new Date()
            }
        ];
        // Carol was here before it, Dave was let in after it, Bob has no account key.
        state.tables.chatChannelMember = [
            { channelId: CHANNEL, userId: BOB, createdAt: new Date(Date.now() - 60_000) },
            { channelId: CHANNEL, userId: CAROL, createdAt: new Date(Date.now() - 60_000) },
            { channelId: CHANNEL, userId: DAVE, createdAt: new Date(Date.now() + 60_000) }
        ];
        state.tables.chatAccountKey = [CAROL, DAVE].map((userId, at) => ({
            userId,
            akVersion: 1,
            signPublicKey: hpke(9),
            hpkePublicKey: hpke(at + 1)
        }));
    });

    it("names to the holder only who lacks a key to messages said while they were here", async () => {
        const gaps = await call({ op: "history-key-gaps", channelId: CHANNEL });
        expect(gaps).toEqual({
            status: 200,
            body: {
                epochs: [
                    {
                        epoch: "1",
                        accountKeys: [
                            { userId: CAROL, hpkePublicKey: hpke(1).toString("base64url") }
                        ]
                    }
                ]
            }
        });
        // Once she holds it she is not named again.
        state.tables.chatHistoryKey!.push({
            channelId: CHANNEL,
            epoch: 1n,
            recipient: CAROL,
            envelope: Buffer.alloc(8, 2)
        });
        expect((await call({ op: "history-key-gaps", channelId: CHANNEL })).body).toEqual({
            epochs: []
        });
        // Somebody holding nothing is named nobody; somebody outside the conversation is refused.
        expect((await call({ op: "history-key-gaps", channelId: CHANNEL }, BOB)).body).toEqual({
            epochs: []
        });
        expect(await call({ op: "history-key-gaps", channelId: CHANNEL }, EVE)).toEqual({
            status: 403,
            body: { error: "refused" }
        });
    });

    it("counts an epoch its author sealed messages in as held, envelope or not (BUG-0232)", async () => {
        // Alice sealed her messages before her own account key existed: no envelope of hers anywhere.
        state.tables.chatHistoryKey = [];
        const gaps = await call({ op: "history-key-gaps", channelId: CHANNEL });
        expect(gaps).toEqual({
            status: 200,
            body: {
                epochs: [
                    {
                        epoch: "1",
                        accountKeys: [
                            { userId: CAROL, hpkePublicKey: hpke(1).toString("base64url") }
                        ]
                    }
                ]
            }
        });
        // Somebody who neither holds an envelope nor said anything sealed is still named nobody.
        expect((await call({ op: "history-key-gaps", channelId: CHANNEL }, BOB)).body).toEqual({
            epochs: []
        });
    });

    it("tells the people holding a key that somebody waits for it, and nothing for one already held", async () => {
        expect(
            (await call({ op: "request-history-keys", channelId: CHANNEL, epochs: ["1"] }, CAROL))
                .body
        ).toEqual({ ok: true });
        expect(state.published).toEqual([
            expect.objectContaining({
                channelId: CHANNEL,
                kind: "keys",
                actorId: CAROL,
                wanted: true,
                audience: expect.arrayContaining([ALICE, BOB, DAVE])
            })
        ]);
        expect(state.published[0]!.audience).not.toContain(CAROL);
        state.published = [];
        // Alice holds epoch 1: asking says nothing. An outsider asking tells nobody.
        await call({ op: "request-history-keys", channelId: CHANNEL, epochs: ["1"] }, ALICE);
        await call({ op: "request-history-keys", channelId: CHANNEL, epochs: ["1"] }, EVE);
        expect(state.published).toEqual([]);
    });

    it("validates both new ops, needs a session, and holds back past the rate limit", async () => {
        const ask = (body: Record<string, unknown>, as: string | null = CAROL) =>
            call({ channelId: CHANNEL, ...body }, as).then((answer) => answer.status);
        expect(await ask({ op: "request-history-keys", epochs: [] })).toBe(400);
        expect(
            await ask({
                op: "request-history-keys",
                epochs: Array.from({ length: 21 }, (_, at) => String(at))
            })
        ).toBe(400);
        expect(await ask({ op: "request-history-keys", epochs: ["not-a-number"] })).toBe(400);
        expect(await ask({ op: "history-key-gaps", channelId: "not-a-uuid" })).toBe(400);
        expect(await ask({ op: "history-key-gaps" }, null)).toBe(401);
        expect(await ask({ op: "request-history-keys", epochs: ["1"] }, null)).toBe(401);
        state.limited = true;
        expect(await ask({ op: "history-key-gaps" })).toBe(429);
        expect(await ask({ op: "request-history-keys", epochs: ["1"] })).toBe(429);
        expect(state.published).toEqual([]);
    });
});

describe("a device with sealed messages stuck on it (BUG-0232)", () => {
    const report = (body: Record<string, unknown>, as: string | null = ALICE) =>
        call(
            {
                op: "report-stuck",
                channelId: CHANNEL,
                device: "alice-phone-9",
                rows: 3,
                holdsAccountKey: false,
                ...body
            },
            as
        );

    it("logs the account, conversation and device once an hour per pair, with no content and no key", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const lines = () =>
            warn.mock.calls
                .map((args) => String(args[0]))
                .filter((line) => line.includes("stuck on a device"));
        expect(await report({})).toEqual({ status: 200, body: { ok: true } });
        expect(lines()).toEqual([
            `polaris: sealed messages stuck on a device: account=${ALICE} conversation=${CHANNEL} device=alice-phone-9 rows=3 holdsAccountKey=false reports=1`
        ]);
        // Counted again, not logged again, within the hour.
        expect((await report({ rows: 4 })).status).toBe(200);
        expect(lines()).toHaveLength(1);
        const delivery = await import("@/lib/chat/e2ee/mls-delivery");
        expect(
            delivery.noteStuckDevice(
                ALICE,
                "alice-phone-9",
                CHANNEL,
                5,
                true,
                Date.now() + delivery.STUCK_LOG_EVERY_MS
            )
        ).toBe(3);
        expect(lines()[1]).toContain("rows=5 holdsAccountKey=true reports=3");
        warn.mockRestore();
    });

    it("refuses an outsider and a malformed report, and logs neither", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        expect((await report({}, EVE)).status).toBe(403);
        expect((await report({ rows: 0 })).status).toBe(400);
        expect((await report({ device: "../etc" })).status).toBe(400);
        expect((await report({ holdsAccountKey: "no" })).status).toBe(400);
        expect((await report({}, null)).status).toBe(401);
        expect(
            warn.mock.calls.filter((args) => String(args[0]).includes("stuck on a device"))
        ).toEqual([]);
        warn.mockRestore();
    });
});
