/**
 * What a device takes as a conversation's history key, and when it seals:
 *
 * - a key opened from an envelope is trusted when it is the epoch's
 *   exporter-derived key, or signed by a device holding a leaf in this copy of
 *   the group under that key; anything else opens what was sealed under it and
 *   nothing more - never sealed under, kept, or passed on;
 * - a new message is sealed only under a key checked against the device's own
 *   MLS state; without one the device moves the group on and seals under the
 *   key it derives for the new epoch;
 * - an epoch key sent inside the group is taken only from the member that
 *   moved the group into that epoch (or when it is the exporter's), and the
 *   first one taken stays;
 * - a send refused for an epoch the group has left is sealed again, not failed;
 * - a read outside the cross-tab lock catches the group up through the lock;
 * - a group that cannot be rejoined is not tried again on every read.
 *
 * The MLS member is a stand-in that scripts what each log event processes to;
 * the history-key envelopes and their signatures are the real ones.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHash, generateKeyPairSync, sign as signWith } from "node:crypto";
import type { MlsBody } from "@/lib/chat/e2ee/schemas";

const content = await import("@polaris/chat-crypto/message-content");
const accountKeys = await import("@polaris/chat-crypto/account-key");
const { MlsDevice, MlsRequestError } = await import("@/lib/chat/e2ee/mls-client");
type MlsProcessedOut = import("@/lib/chat/e2ee/mls-client").MlsProcessedOut;

const ME = "0190f0a0-0000-7000-8000-0000000000a1";
const OTHER = "0190f0a0-0000-7000-8000-0000000000b2";
const CHANNEL = "0190f0a0-0000-7000-8000-0000000000c3";
const MY_DEVICE = `${ME}/device-mine-01`;
const COMMITTER = `${OTHER}/device-other-01`;
const BYSTANDER = `${OTHER}/device-other-02`;
const encoder = new TextEncoder();
const toText = (value: Uint8Array) => Buffer.from(value).toString("base64url");
const fromText = (value: string) => new Uint8Array(Buffer.from(value, "base64url"));
const hex = (value: Uint8Array) => Buffer.from(value).toString("hex");

/** The stand-in's exporter: a fixed function of label, context and epoch, as every member of the epoch derives it. */
const exported = (label: string, context: Uint8Array, epoch: bigint) => new Uint8Array(createHash("sha256").update(label).update(context).update(epoch.toString()).digest());
const exportedKey = (epoch: bigint) => exported("polaris/chat-e2ee/history-key/v2", encoder.encode(CHANNEL), epoch);

interface World {
    epoch: bigint;
    exporter: boolean;
    /** Other leaves of the group, beside this device's own. */
    leaves: { leaf: number; identity: Uint8Array; signatureKey: Uint8Array }[];
    /** What each log payload (by its text) processes to. */
    processed: Map<string, Omit<MlsProcessedOut, "epoch">>;
    events: { seq: string; epoch: string; kind: string; sender: string; payload: string }[];
    envelopes: { epoch: string; envelope: string }[];
    sent: MlsBody[];
    /** Refusals the next `send-sealed` calls answer, in order. */
    refuseSends: string[];
    joinFails: boolean;
    groupInfo: string | null;
    /** The group's id, as its creator made it. */
    groupId: Uint8Array;
    /** What `roster` answers of somebody who left holding the current key with no leaf. */
    rekey: boolean;
}

let world: World;

/** The device's MLS signature pair: Ed25519, signing synchronously as the binding's `signContent` does. */
const devicePair = generateKeyPairSync("ed25519");
const deviceSignatureKey = new Uint8Array(Buffer.from(devicePair.publicKey.export({ format: "jwk" }).x!, "base64url"));
const CONTENT_SIGNATURE_LABEL = encoder.encode("polaris/chat-e2ee/content-signature/v1\u0000");

function memberClass() {
    class FakeMember {
        private group: string | null = null;
        constructor(private readonly identity: Uint8Array) {}
        static restore(identity: Uint8Array) {
            return new FakeMember(identity);
        }
        signaturePublicKey() {
            return deviceSignatureKey;
        }
        keyPackage() {
            return new Uint8Array(8);
        }
        createGroup(groupId: Uint8Array) {
            this.group = hex(groupId);
            world.groupId = groupId;
            world.epoch = 0n;
        }
        epoch(groupId: Uint8Array) {
            if (hex(groupId) !== this.group) throw new Error("no such group");
            return world.epoch;
        }
        members() {
            return [{ leaf: 0, identity: this.identity, signatureKey: this.signaturePublicKey() }, ...world.leaves];
        }
        ownLeaf() {
            return 0;
        }
        signContent(payload: Uint8Array) {
            return new Uint8Array(signWith(null, Buffer.concat([CONTENT_SIGNATURE_LABEL, payload]), devicePair.privateKey));
        }
        groupInfo() {
            return new Uint8Array(4);
        }
        groupInfoParts() {
            return { groupInfo: new Uint8Array(4) };
        }
        encrypt(_groupId: Uint8Array, plaintext: Uint8Array) {
            return plaintext;
        }
        process(_groupId: Uint8Array, message: Uint8Array): MlsProcessedOut {
            const out = world.processed.get(new TextDecoder().decode(message));
            if (!out) throw new Error("this message does not apply");
            if (out.kind === "commit") world.epoch += 1n;
            return { ...out, epoch: world.epoch };
        }
        get exportSecret() {
            return world.exporter ? (_groupId: Uint8Array, label: string, context: Uint8Array) => exported(label, context, world.epoch) : undefined;
        }
        selfUpdate() {
            return { commit: new Uint8Array([9]), groupInfo: new Uint8Array(4) };
        }
        mergePendingCommit() {
            world.epoch += 1n;
        }
        clearPendingCommit() {}
        blankPath() {
            return 0;
        }
        storeChanges() {
            return [];
        }
        forgetGroup() {
            this.group = null;
        }
        joinByExternalCommit() {
            if (world.joinFails) throw new Error("this GroupInfo does not join");
            this.group = hex(world.groupId);
            return { groupId: world.groupId, commit: new Uint8Array([8]) };
        }
    }
    return FakeMember;
}

async function respond(body: MlsBody): Promise<Record<string, unknown>> {
    world.sent.push(body);
    switch (body.op) {
        case "group":
            return { group: world.groupInfo ? { groupId: toText(world.groupId), epoch: world.epoch.toString(), groupInfo: world.groupInfo } : null };
        case "events": {
            const after = BigInt(body.after);
            return { events: world.events.filter((event) => BigInt(event.seq) > after) };
        }
        case "history-keys":
            return { historyKeys: world.envelopes.filter((entry) => BigInt(entry.epoch) >= BigInt(body.from)) };
        case "roster":
            return { departed: [], joinable: [], retired: [], rekey: world.rekey };
        case "legacy-key-gaps":
            return { epochs: [], next: null };
        case "history-key-gaps":
            return { epochs: [] };
        case "account-keys":
        case "member-account-keys":
            return { accountKeys: [], next: null };
        case "send-sealed": {
            const refusal = world.refuseSends.shift();
            if (refusal) throw new MlsRequestError(409, refusal);
            return { id: "0190f0a0-0000-7000-8000-00000000d001" };
        }
        default:
            return { ok: true };
    }
}

async function account() {
    const ak = accountKeys.generateAccountKey();
    const [{ hpkePublicKey }, { privateKey }] = await Promise.all([accountKeys.accountPublicKeys(ak), accountKeys.accountHpkeKeyPair(ak)]);
    return { hpkePublicKey, hpkePrivateKey: privateKey };
}

async function openDevice(options: { account?: Awaited<ReturnType<typeof account>> } = {}) {
    const notes = new Map<string, string>();
    const kept = new Map<string, Uint8Array>();
    const device = await MlsDevice.open({
        userId: ME,
        device: "device-mine-01",
        MlsMember: memberClass() as never,
        store: { load: async () => ({ keys: [], values: [], outbox: [] }), commit: async () => [], sent: async () => undefined },
        notes: { getItem: (key) => notes.get(key) ?? null, setItem: (key, value) => void notes.set(key, value) },
        transport: respond,
        historyKeys: {
            get: async (channelId, epoch) => kept.get(`${channelId}/${epoch}`) ?? null,
            put: async (channelId, epoch, key) => void (kept.has(`${channelId}/${epoch}`) || kept.set(`${channelId}/${epoch}`, key))
        },
        ...(options.account ? { account: options.account } : {})
    });
    // Nobody created the group yet: this device does, at epoch 0, with its own key.
    await device.ensureGroup(CHANNEL);
    return { device, kept, notes };
}

/** A signing device, as `sealSignedHistoryKey` takes it (the binding's label in front of the payload). */
async function signer(address: string) {
    const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const signatureKey = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
    const label = encoder.encode("polaris/chat-e2ee/content-signature/v1\u0000");
    const sign = async (payload: Uint8Array) => new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, pair.privateKey, new Uint8Array([...label, ...payload])));
    return { address, signatureKey, sign };
}

let seq = 0;
/** A commit by `sender` into the next epoch, in the log and in what the member processes it to. */
function commitBy(sender: string) {
    const payload = `commit-${++seq}`;
    world.processed.set(payload, { kind: "commit", senderIdentity: encoder.encode(sender), plaintext: new Uint8Array(0), active: true });
    world.events.push({ seq: String(seq), epoch: world.epoch.toString(), kind: "commit", sender, payload: toText(encoder.encode(payload)) });
}

/** An epoch key sent to the group by `sender` at the epoch the group will be at. */
function epochKeyBy(sender: string, key: Uint8Array, epoch: bigint) {
    const payload = `key-${++seq}`;
    world.processed.set(payload, { kind: "application", senderIdentity: encoder.encode(sender), plaintext: new Uint8Array([1, ...key]), active: true });
    world.events.push({ seq: String(seq), epoch: epoch.toString(), kind: "application", sender, payload: toText(encoder.encode(payload)) });
}

const sentOps = (op: string) => world.sent.filter((body) => body.op === op);

beforeEach(() => {
    world = { epoch: 0n, exporter: true, leaves: [], processed: new Map(), events: [], envelopes: [], sent: [], refuseSends: [], joinFails: false, groupInfo: null, groupId: new Uint8Array(16), rekey: false };
    seq = 0;
});

describe("history keys a device takes", () => {
    it("makes each epoch's key from the group's exporter and signs the envelopes it seals", async () => {
        const mine = await account();
        const { device } = await openDevice({ account: mine });
        expect(hex((await device.historyKey(CHANNEL, 0n))!)).toBe(hex(exportedKey(0n)));
        const [put] = sentOps("put-history-keys") as Extract<MlsBody, { op: "put-history-keys" }>[];
        const envelope = fromText(put!.envelopes[0]!.envelope);
        expect(envelope[0]).toBe(content.SIGNED_HISTORY_ENVELOPE);
        const opened = await content.openHistoryKeyEnvelope(mine.hpkePrivateKey, envelope, { recipient: ME, conversationId: CHANNEL, epoch: 0n });
        expect(opened.signer?.address).toBe(MY_DEVICE);
        expect(hex(opened.key)).toBe(hex(exportedKey(0n)));
    });

    it("reads with an envelope it cannot check, but never seals under it: it moves the group on instead", async () => {
        const mine = await account();
        const { device, kept } = await openDevice({ account: mine });
        commitBy(COMMITTER);
        await device.sync(CHANNEL);
        expect(device.currentEpoch(CHANNEL)).toBe(1n);
        // An unsigned envelope of a key that is not the epoch's.
        const served = content.newHistoryKey();
        world.envelopes = [{ epoch: "1", envelope: toText(await content.sealHistoryKey(mine.hpkePublicKey, served, { recipient: ME, conversationId: CHANNEL, epoch: 1n })) }];
        expect(hex((await device.historyKey(CHANNEL, 1n))!)).toBe(hex(served));
        expect(kept.has(`${CHANNEL}/1`)).toBe(false);

        await device.sendSealed(CHANNEL, encoder.encode("hello"));
        // Moved on by its own commit, and sealed under the key of the epoch it made.
        expect(sentOps("commit")).toHaveLength(1);
        const [stored] = sentOps("send-sealed") as Extract<MlsBody, { op: "send-sealed" }>[];
        expect(stored!.epoch).toBe("2");
        const binding = { conversationId: CHANNEL, epoch: 2n, messageId: stored!.clientKey, senderLeaf: 0 };
        expect(new TextDecoder().decode(await content.openMessage(exportedKey(2n), binding, fromText(stored!.ciphertext)))).toBe("hello");
        await expect(content.openMessage(served, binding, fromText(stored!.ciphertext))).rejects.toThrow();
    });

    it("seals under an envelope's key when it is the epoch's exporter key", async () => {
        const mine = await account();
        const { device } = await openDevice({ account: mine });
        commitBy(COMMITTER);
        await device.sync(CHANNEL);
        world.envelopes = [{ epoch: "1", envelope: toText(await content.sealHistoryKey(mine.hpkePublicKey, exportedKey(1n), { recipient: ME, conversationId: CHANNEL, epoch: 1n })) }];
        await device.sendSealed(CHANNEL, encoder.encode("hello"));
        expect(sentOps("commit")).toHaveLength(0);
        expect((sentOps("send-sealed")[0] as Extract<MlsBody, { op: "send-sealed" }>).epoch).toBe("1");
    });

    it("trusts a signed envelope whose signer holds a leaf under that key, and keeps the rest for reading only", async () => {
        const mine = await account();
        const { device, kept } = await openDevice({ account: mine });
        world.exporter = false;
        const inGroup = await signer(COMMITTER);
        const gone = await signer(BYSTANDER);
        world.leaves = [{ leaf: 1, identity: encoder.encode(COMMITTER), signatureKey: inGroup.signatureKey }];
        const [trusted, unchecked] = [content.newHistoryKey(), content.newHistoryKey()];
        world.envelopes = [
            { epoch: "5", envelope: toText(await content.sealSignedHistoryKey(mine.hpkePublicKey, trusted, { recipient: ME, conversationId: CHANNEL, epoch: 5n }, inGroup)) },
            { epoch: "6", envelope: toText(await content.sealSignedHistoryKey(mine.hpkePublicKey, unchecked, { recipient: ME, conversationId: CHANNEL, epoch: 6n }, gone)) }
        ];
        expect(hex((await device.historyKey(CHANNEL, 5n))!)).toBe(hex(trusted));
        expect(hex((await device.historyKey(CHANNEL, 6n))!)).toBe(hex(unchecked));
        expect(kept.has(`${CHANNEL}/5`)).toBe(true);
        expect(kept.has(`${CHANNEL}/6`)).toBe(false);
        // A signer whose leaf here holds another key is not the one that signed.
        world.leaves = [{ leaf: 1, identity: encoder.encode(BYSTANDER), signatureKey: inGroup.signatureKey }];
        world.envelopes = [
            { epoch: "7", envelope: toText(await content.sealSignedHistoryKey(mine.hpkePublicKey, content.newHistoryKey(), { recipient: ME, conversationId: CHANNEL, epoch: 7n }, gone)) }
        ];
        await device.historyKey(CHANNEL, 7n);
        expect(kept.has(`${CHANNEL}/7`)).toBe(false);
    });

    it("takes an epoch key sent in the group only from the epoch's committer, and keeps the first", async () => {
        const { device } = await openDevice();
        world.exporter = false;
        commitBy(COMMITTER);
        const [forged, real, later] = [content.newHistoryKey(), content.newHistoryKey(), content.newHistoryKey()];
        epochKeyBy(BYSTANDER, forged, 1n);
        await device.sync(CHANNEL);
        expect(await device.historyKey(CHANNEL, 1n)).toBeNull();
        epochKeyBy(COMMITTER, real, 1n);
        epochKeyBy(COMMITTER, later, 1n);
        await device.sync(CHANNEL);
        expect(hex((await device.historyKey(CHANNEL, 1n))!)).toBe(hex(real));
        // Sealed under the committer's key, with no commit of its own.
        await device.sendSealed(CHANNEL, encoder.encode("hi"));
        expect(sentOps("commit")).toHaveLength(0);
        expect((sentOps("send-sealed")[0] as Extract<MlsBody, { op: "send-sealed" }>).epoch).toBe("1");
    });

    it("derives the key of the epoch it is at when the message carrying it has not been read", async () => {
        const { device } = await openDevice();
        commitBy(COMMITTER);
        await device.sync(CHANNEL);
        expect(hex((await device.historyKey(CHANNEL, 1n))!)).toBe(hex(exportedKey(1n)));
    });

    it("takes the epoch's exporter key from any member of the epoch", async () => {
        const { device } = await openDevice();
        commitBy(COMMITTER);
        epochKeyBy(BYSTANDER, exportedKey(1n), 1n);
        await device.sync(CHANNEL);
        expect(hex((await device.historyKey(CHANNEL, 1n))!)).toBe(hex(exportedKey(1n)));
    });
});

describe("sealing under the group's current epoch", () => {
    it("seals a send again when the server says the group moved on, instead of failing it", async () => {
        const { device } = await openDevice();
        world.refuseSends = ["olderEpoch", "staleEpoch"];
        expect(await device.sendSealed(CHANNEL, encoder.encode("again"))).toBe("0190f0a0-0000-7000-8000-00000000d001");
        const sends = sentOps("send-sealed") as Extract<MlsBody, { op: "send-sealed" }>[];
        expect(sends).toHaveLength(3);
        expect(new Set(sends.map((send) => send.clientKey)).size).toBe(1);
        // Every attempt is its own seal: the same message id never seals twice under one salt.
        expect(new Set(sends.map((send) => send.ciphertext)).size).toBe(3);
    });

    it("gives up after its attempts, and fails any other refusal at once", async () => {
        const { device } = await openDevice();
        world.refuseSends = ["olderEpoch", "olderEpoch", "olderEpoch"];
        await expect(device.sendSealed(CHANNEL, encoder.encode("x"))).rejects.toMatchObject({ reason: "olderEpoch" });
        world.sent = [];
        world.refuseSends = ["badSignature"];
        await expect(device.sendSealed(CHANNEL, encoder.encode("x"))).rejects.toMatchObject({ reason: "badSignature" });
        expect(sentOps("send-sealed")).toHaveLength(1);
    });
});

describe("somebody who left with the current key and no leaf", () => {
    it("moves the epoch before anything is sealed, and seals under the new epoch's key", async () => {
        const { device } = await openDevice();
        world.rekey = true;
        world.sent = [];
        await device.sendSealed(CHANNEL, encoder.encode("after they left"));
        expect(sentOps("commit")).toHaveLength(1);
        const [stored] = sentOps("send-sealed") as Extract<MlsBody, { op: "send-sealed" }>[];
        expect(stored!.epoch).toBe("1");
        const binding = { conversationId: CHANNEL, epoch: 1n, messageId: stored!.clientKey, senderLeaf: 0 };
        expect(new TextDecoder().decode(await content.openMessage(exportedKey(1n), binding, fromText(stored!.ciphertext)))).toBe("after they left");
    });
});

describe("reading outside the cross-tab lock", () => {
    it("catches the group up for a key through the lock, never directly", async () => {
        const { device } = await openDevice();
        const key = content.newHistoryKey();
        const caughtUp = vi.fn(async () => key);
        device.useLockedCatchUp(caughtUp);
        world.sent = [];
        const row = {
            id: "0190f0a0-0000-7000-8000-00000000e001",
            authorId: OTHER,
            clientKey: "0190f0a0-0000-7000-9000-00000000e001",
            device: "device-other-01",
            epoch: "3",
            senderLeaf: 1,
            revision: 0,
            ciphertext: toText(new Uint8Array(40)),
            signature: toText(new Uint8Array(64)),
            signatureKey: toText(new Uint8Array(32))
        };
        await device.readSealed(CHANNEL, [row.id], [row]);
        expect(caughtUp).toHaveBeenCalledWith(CHANNEL, 3n);
        expect(sentOps("events")).toHaveLength(0);
        // Under the lock the same lookup reads the log itself.
        caughtUp.mockClear();
        await device.keyFromLogHeld(CHANNEL, 4n);
        expect(caughtUp).not.toHaveBeenCalled();
        expect(sentOps("events").length).toBeGreaterThan(0);
    });
});

describe("a group this device cannot rejoin", () => {
    it("waits before each next try, doubling, instead of trying on every read or send", async () => {
        vi.useFakeTimers({ now: new Date("2026-12-01T00:00:00Z") });
        try {
            const { device } = await openDevice();
            world.groupInfo = toText(new Uint8Array(4));
            world.joinFails = true;
            // A message of an epoch ahead of this copy: the device has to rejoin to read on.
            world.events.push({ seq: "50", epoch: "9", kind: "application", sender: COMMITTER, payload: toText(encoder.encode("ahead")) });
            await expect(device.sync(CHANNEL)).rejects.toThrow("this GroupInfo does not join");
            // Out of the group it forgot, rather than pointing at a copy it no longer holds.
            expect(device.hasGroup(CHANNEL)).toBe(false);
            const asked = () => sentOps("group").length;
            const first = asked();
            await expect(device.rejoin(CHANNEL)).rejects.toMatchObject({ reason: "groupUnavailable" });
            expect(asked()).toBe(first);
            vi.advanceTimersByTime(5_001);
            await expect(device.rejoin(CHANNEL)).rejects.toThrow("this GroupInfo does not join");
            expect(asked()).toBeGreaterThan(first);
            const second = asked();
            // Twice as long now.
            vi.advanceTimersByTime(5_001);
            await expect(device.rejoin(CHANNEL)).rejects.toMatchObject({ reason: "groupUnavailable" });
            expect(asked()).toBe(second);
            vi.advanceTimersByTime(5_000);
            world.joinFails = false;
            await device.rejoin(CHANNEL);
            expect(device.hasGroup(CHANNEL)).toBe(true);
            // A success clears the wait: the next failure starts from the first wait again.
            world.joinFails = true;
            await expect(device.rejoin(CHANNEL)).rejects.toThrow("this GroupInfo does not join");
            vi.advanceTimersByTime(5_001);
            await expect(device.rejoin(CHANNEL)).rejects.toThrow("this GroupInfo does not join");
        } finally {
            vi.useRealTimers();
        }
    });
});
