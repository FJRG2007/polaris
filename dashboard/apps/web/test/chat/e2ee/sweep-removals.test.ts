/**
 * Decisions 1 and 3: a device that is gone, or a member an owner removed, is
 * taken out of the sealed groups now - one removal commit per group, which moves
 * it to a new epoch - rather than at somebody's next send.
 *
 * The MLS member is a stand-in that keeps a leaf list and moves its epoch on a
 * merged commit; the real binding runs the same sweep in mls-delivery.test.ts
 * ("a device against the route"), where it is built.
 */

import type { MlsBody } from "@/lib/chat/e2ee/schemas";
import { beforeEach, describe, expect, it } from "vitest";
import { generateKeyPairSync, sign as signWith } from "node:crypto";

const { MlsDevice, MlsRequestError } = await import("@/lib/chat/e2ee/mls-client");

const ME = "0190f0a0-0000-7000-8000-0000000000a1";
const BOB = "0190f0a0-0000-7000-8000-0000000000b2";
const ONE = "0190f0a0-0000-7000-8000-0000000000c1";
const TWO = "0190f0a0-0000-7000-8000-0000000000c2";
const THREE = "0190f0a0-0000-7000-8000-0000000000c3";
const MINE = `${ME}/device-mine-01`;
const BOB_PHONE = `${BOB}/bob-phone-01`;
const BOB_LOST = `${BOB}/bob-lost-01`;
const encoder = new TextEncoder();
const hex = (value: Uint8Array) => Buffer.from(value).toString("hex");
const toText = (value: Uint8Array) => Buffer.from(value).toString("base64url");

interface Leaf {
    leaf: number;
    identity: Uint8Array;
    signatureKey: Uint8Array;
}

interface Group {
    epoch: bigint;
    leaves: Leaf[];
}

interface World {
    /** One group per conversation, by its group id (hex). */
    groups: Map<string, Group>;
    /** Which conversation each group id belongs to. */
    channelOf: Map<string, string>;
    /** The conversations `my-groups` answers, in pages of `pageSize`. */
    mine: string[];
    pageSize: number;
    /** What `roster` answers per conversation. */
    retired: Map<string, string[]>;
    departed: Map<string, string[]>;
    sent: MlsBody[];
    /** Conversations whose removal commit the server refuses. */
    refuse: Set<string>;
}

let world: World;
const devicePair = generateKeyPairSync("ed25519");
const signatureKey = new Uint8Array(
    Buffer.from(devicePair.publicKey.export({ format: "jwk" }).x!, "base64url")
);

function leaf(index: number, address: string): Leaf {
    return { leaf: index, identity: encoder.encode(address), signatureKey };
}

function memberClass() {
    class FakeMember {
        private held = new Set<string>();
        pending = new Map<string, number[]>();
        constructor(private readonly identity: Uint8Array) {}
        static restore(identity: Uint8Array) {
            return new FakeMember(identity);
        }
        join(groupId: Uint8Array) {
            this.held.add(hex(groupId));
        }
        joinByExternalCommit() {
            const [groupKey] = world.groups.keys();
            const groupId = new Uint8Array(Buffer.from(groupKey!, "hex"));
            this.held.add(groupKey!);
            this.pending.set(groupKey!, []);
            return { commit: new Uint8Array([9]), groupId };
        }
        groupInfoParts() {
            return { groupInfo: new Uint8Array(4) };
        }
        signaturePublicKey() {
            return signatureKey;
        }
        keyPackage() {
            return new Uint8Array(8);
        }
        createGroup() {}
        private groupOf(groupId: Uint8Array) {
            const group = world.groups.get(hex(groupId));
            if (!group || !this.held.has(hex(groupId))) throw new Error("no such group");
            return group;
        }
        epoch(groupId: Uint8Array) {
            return this.groupOf(groupId).epoch;
        }
        members(groupId: Uint8Array) {
            return this.groupOf(groupId).leaves;
        }
        ownLeaf(groupId: Uint8Array) {
            return this.groupOf(groupId).leaves.find((l) => hex(l.identity) === hex(this.identity))!
                .leaf;
        }
        removeMembers(groupId: Uint8Array, leaves: number[]) {
            this.groupOf(groupId);
            this.pending.set(hex(groupId), leaves);
            return { commit: new Uint8Array([7]), groupInfo: new Uint8Array(4) };
        }
        mergePendingCommit(groupId: Uint8Array) {
            const group = world.groups.get(hex(groupId))!;
            const remove = this.pending.get(hex(groupId)) ?? [];
            group.leaves = group.leaves.filter((l) => !remove.includes(l.leaf));
            group.epoch += 1n;
            this.pending.delete(hex(groupId));
        }
        clearPendingCommit(groupId: Uint8Array) {
            this.pending.delete(hex(groupId));
        }
        encrypt(_groupId: Uint8Array, plaintext: Uint8Array) {
            return plaintext;
        }
        forgetGroup(groupId: Uint8Array) {
            this.held.delete(hex(groupId));
        }
        blankPath() {
            return 0;
        }
        storeChanges() {
            return [];
        }
        signContent(payload: Uint8Array) {
            return new Uint8Array(signWith(null, Buffer.from(payload), devicePair.privateKey));
        }
        get exportSecret() {
            return undefined;
        }
    }
    return FakeMember;
}

/** A test's own answer to a request, before the usual ones; null to leave it to them. */
let answering: ((body: MlsBody) => Record<string, unknown> | null) | null = null;

async function respond(body: MlsBody): Promise<Record<string, unknown>> {
    world.sent.push(body);
    const own = answering?.(body);
    if (own) return own;
    switch (body.op) {
        case "my-groups": {
            const from = body.after ? world.mine.findIndex((id) => id > body.after!) : 0;
            const page = world.mine.slice(from, from + world.pageSize);
            return {
                channelIds: page,
                next: from + world.pageSize < world.mine.length ? page[page.length - 1] : null
            };
        }
        case "events":
            return { events: [] };
        case "roster":
            return {
                departed: world.departed.get(body.channelId) ?? [],
                joinable: [],
                retired: world.retired.get(body.channelId) ?? [],
                rekey: false
            };
        case "commit":
            if (world.refuse.has(body.channelId)) throw new MlsRequestError(500, "boom");
            return { ok: true };
        case "history-key-gaps":
            return { epochs: [] };
        case "account-keys":
        case "member-account-keys":
            return { accountKeys: [], next: null };
        default:
            return { ok: true };
    }
}

/** A group of this device and Bob's two devices, held by a device that already read it. */
async function openIn(channels: string[]) {
    const notes = new Map<string, string>();
    const device = await MlsDevice.open({
        userId: ME,
        device: "device-mine-01",
        MlsMember: memberClass() as never,
        store: {
            load: async () => ({ keys: [], values: [], outbox: [] }),
            commit: async () => [],
            sent: async () => undefined
        },
        notes: {
            getItem: (key) => notes.get(key) ?? null,
            setItem: (key, value) => void notes.set(key, value)
        },
        transport: respond,
        historyKeys: { get: async () => null, put: async () => undefined }
    });
    for (const [at, channelId] of channels.entries()) {
        const groupId = new Uint8Array(16).fill(at + 1);
        world.groups.set(hex(groupId), {
            epoch: 4n,
            leaves: [leaf(0, MINE), leaf(1, BOB_PHONE), leaf(2, BOB_LOST)]
        });
        world.channelOf.set(hex(groupId), channelId);
        notes.set(
            `polaris-mls/device-mine-01/${toText(signatureKey).slice(0, 16)}/group/${channelId}`,
            toText(groupId)
        );
        (device as unknown as { member: { join(g: Uint8Array): void } }).member.join(groupId);
    }
    return device;
}

const epochOf = (index: number) => world.groups.get(hex(new Uint8Array(16).fill(index + 1)))!.epoch;
const identities = (index: number) =>
    world.groups
        .get(hex(new Uint8Array(16).fill(index + 1)))!
        .leaves.map((l) => new TextDecoder().decode(l.identity));
const commits = () => world.sent.filter((body) => body.op === "commit");

beforeEach(() => {
    world = {
        groups: new Map(),
        channelOf: new Map(),
        mine: [ONE, TWO, THREE],
        pageSize: 500,
        retired: new Map(),
        departed: new Map(),
        sent: [],
        refuse: new Set()
    };
});

describe("sweeping the groups for what should no longer be in them", () => {
    it("takes a removed device out of every sealed group, one commit and one new epoch each, with nobody sending", async () => {
        const device = await openIn([ONE, TWO, THREE]);
        for (const channelId of [ONE, TWO, THREE]) world.retired.set(channelId, [BOB_LOST]);
        const swept = await device.sweepRemovals();
        expect(swept.failed).toEqual([]);
        expect([...swept.rotated].sort()).toEqual([ONE, TWO, THREE]);
        for (const index of [0, 1, 2]) {
            expect(epochOf(index)).toBe(5n);
            expect(identities(index)).toEqual([MINE, BOB_PHONE]);
        }
        expect(commits()).toHaveLength(3);
    });

    it("removes the leaves of an account that left, and only those, when an owner took somebody out of one group", async () => {
        const device = await openIn([ONE, TWO]);
        world.departed.set(ONE, [BOB]);
        const swept = await device.sweepRemovals([ONE]);
        expect(swept).toEqual({ rotated: [ONE], failed: [] });
        // Both of Bob's devices go in one commit; the other group is not touched.
        expect(identities(0)).toEqual([MINE]);
        expect(epochOf(0)).toBe(5n);
        expect(commits()).toHaveLength(1);
        expect(identities(1)).toEqual([MINE, BOB_PHONE, BOB_LOST]);
        expect(epochOf(1)).toBe(4n);
    });

    it("commits nothing when nobody needs to go, and leaves a conversation this device holds no group for alone", async () => {
        const device = await openIn([ONE]);
        expect(await device.sweepRemovals([ONE, TWO])).toEqual({ rotated: [], failed: [] });
        expect(commits()).toHaveLength(0);
        expect(epochOf(0)).toBe(4n);
    });

    it("carries on past a group that cannot be moved, and says which", async () => {
        const device = await openIn([ONE, TWO, THREE]);
        for (const channelId of [ONE, TWO, THREE]) world.retired.set(channelId, [BOB_LOST]);
        world.refuse.add(TWO);
        const swept = await device.sweepRemovals();
        expect(swept.failed).toEqual([TWO]);
        expect([...swept.rotated].sort()).toEqual([ONE, THREE]);
        expect(epochOf(1)).toBe(4n);
    });

    it("walks every page of the account's conversations, and stops at the limit it was given", async () => {
        world.pageSize = 1;
        const device = await openIn([ONE, TWO, THREE]);
        for (const channelId of [ONE, TWO, THREE]) world.retired.set(channelId, [BOB_LOST]);
        const limited = await device.sweepRemovals(undefined, 2);
        expect(limited.rotated).toHaveLength(2);
        expect(world.sent.filter((body) => body.op === "my-groups")).toHaveLength(3);
        expect(epochOf(2)).toBe(4n);
    });
});

describe("a device that rejoins while it reads the log", () => {
    it("removes its old leaf after the read, even when that loses the epoch, instead of waiting on itself", async () => {
        const channel = "0190f0a0-0000-7000-8000-0000000000e1";
        const device = await openIn([channel]);
        const groupId = new Uint8Array(16).fill(1);
        const group = world.groups.get(hex(groupId))!;
        // Somebody moved the group past this device, and its old store left a second leaf of its own.
        group.epoch = 6n;
        group.leaves.push(leaf(3, MINE));
        let removalsRefused = 0;
        answering = (body) => {
            if (body.op === "events" && body.after === "0")
                return {
                    events: [
                        { seq: "1", epoch: "6", kind: "commit", payload: "AA", sender: BOB_PHONE }
                    ]
                };
            if (body.op === "group")
                return { group: { groupId: toText(groupId), epoch: "6", groupInfo: "AAAA" } };
            // The join commits first; the removal that follows loses the epoch once.
            if (
                body.op === "commit" &&
                world.sent.filter((s) => s.op === "commit").length === 2 &&
                !removalsRefused
            ) {
                removalsRefused += 1;
                throw new MlsRequestError(409, "staleEpoch");
            }
            return null;
        };

        await device.sync(channel);

        expect(removalsRefused).toBe(1);
        expect(identities(0).filter((address) => address === MINE)).toHaveLength(1);
    }, 10_000);
});
