/**
 * One MLS group's life through a real binding (napi or WebAssembly): Welcome,
 * messages, a self-update, an external join and a removal, with the refusals a
 * binding has to carry across intact (replay, a removed member, a bad suite).
 * The Rust suites (crates/polaris-core/tests) cover the protocol; this proves
 * the boundary converts every argument, result and error code.
 */

import { expect } from "vitest";

/** The hybrid ML-KEM-768 + X25519 suite and the RFC 9420 classic one (polaris_core::mls). */
export const SUITES = [0x004f, 0x0001] as const;

interface Commit {
    commit: Uint8Array;
    welcome?: Uint8Array | null;
    groupInfo?: Uint8Array | null;
}

interface Processed {
    kind: string;
    senderLeaf?: number | null;
    senderIdentity: Uint8Array;
    plaintext: Uint8Array;
    epoch: bigint;
    active: boolean;
}

export interface MlsMemberLike {
    signaturePublicKey(): Uint8Array;
    keyPackage(): Uint8Array;
    createGroup(groupId: Uint8Array): void;
    addMembers(groupId: Uint8Array, keyPackages: Uint8Array[]): Commit;
    removeMembers(groupId: Uint8Array, leaves: number[]): Commit;
    selfUpdate(groupId: Uint8Array): Commit;
    mergePendingCommit(groupId: Uint8Array): void;
    joinByWelcome(welcome: Uint8Array): Uint8Array;
    groupInfo(groupId: Uint8Array): Uint8Array;
    joinByExternalCommit(groupInfo: Uint8Array): { groupId: Uint8Array; commit: Uint8Array };
    encrypt(groupId: Uint8Array, plaintext: Uint8Array): Uint8Array;
    process(groupId: Uint8Array, message: Uint8Array): Processed;
    epoch(groupId: Uint8Array): bigint;
    epochAuthenticator(groupId: Uint8Array): Uint8Array;
    exportSecret(
        groupId: Uint8Array,
        label: string,
        context: Uint8Array,
        length: number
    ): Uint8Array;
    ownLeaf(groupId: Uint8Array): number;
    members(
        groupId: Uint8Array
    ): { leaf: number; identity: Uint8Array; signatureKey: Uint8Array }[];
    clearPendingCommit(groupId: Uint8Array): void;
    storeChanges(): { key: Uint8Array; value?: Uint8Array | null }[];
}

export type MlsMemberClass = (new (
    identity: Uint8Array,
    ciphersuite: number,
    seed: Uint8Array
) => MlsMemberLike) & {
    restore(
        identity: Uint8Array,
        ciphersuite: number,
        seed: Uint8Array,
        keys: Uint8Array[],
        values: Uint8Array[],
        signaturePublicKey: Uint8Array
    ): MlsMemberLike;
};

/**
 * Which binding plays each member: one class for a single-target run, or a
 * class per member for the cross-target matrix (E3) - a group created on one
 * binding must take members, commits and messages from the other.
 */
export type Cast =
    MlsMemberClass | { alice: MlsMemberClass; bob: MlsMemberClass; carol: MlsMemberClass };

const castOf = (cast: Cast) =>
    typeof cast === "function" ? { alice: cast, bob: cast, carol: cast } : cast;

const text = new TextEncoder();
const bytes = (value: Uint8Array | null | undefined) => Array.from(value ?? []);
const seed = () => crypto.getRandomValues(new Uint8Array(32));

/** The error a call threw, so its `code` can be asserted. */
function refusal(call: () => unknown): { code?: string; message: string } {
    try {
        call();
    } catch (error) {
        return error as { code?: string; message: string };
    }
    throw new Error("the call was expected to be refused");
}

export function runGroupLife(cast: Cast, suite: number) {
    const roles = castOf(cast);
    const groupId = text.encode(`group-${suite}`);
    const alice = new roles.alice(text.encode("alice"), suite, seed());
    const bob = new roles.bob(text.encode("bob"), suite, seed());
    const carol = new roles.carol(text.encode("carol"), suite, seed());
    expect(alice.signaturePublicKey()).toHaveLength(32);

    alice.createGroup(groupId);
    const added = alice.addMembers(groupId, [bob.keyPackage()]);
    expect(added.welcome).toBeTruthy();
    expect(added.groupInfo).toBeTruthy();
    alice.mergePendingCommit(groupId);
    expect(bytes(bob.joinByWelcome(added.welcome as Uint8Array))).toEqual(bytes(groupId));
    expect(alice.epoch(groupId)).toBe(1n);
    expect(bob.epoch(groupId)).toBe(1n);
    expect(bytes(bob.epochAuthenticator(groupId))).toEqual(
        bytes(alice.epochAuthenticator(groupId))
    );

    const sealed = alice.encrypt(groupId, text.encode("hello bob"));
    const opened = bob.process(groupId, sealed);
    expect(opened.kind).toBe("application");
    expect(opened.senderLeaf).toBe(0);
    expect(bytes(opened.senderIdentity)).toEqual(bytes(text.encode("alice")));
    expect(bytes(opened.plaintext)).toEqual(bytes(text.encode("hello bob")));
    expect(opened.epoch).toBe(1n);
    expect(opened.active).toBe(true);
    expect(refusal(() => bob.process(groupId, sealed)).code).toMatch(/^Mls/);

    const context = text.encode("ctx");
    expect(bytes(bob.exportSecret(groupId, "polaris test", context, 32))).toEqual(
        bytes(alice.exportSecret(groupId, "polaris test", context, 32))
    );

    const updated = bob.selfUpdate(groupId);
    bob.mergePendingCommit(groupId);
    expect(alice.process(groupId, updated.commit).kind).toBe("commit");
    expect(alice.epoch(groupId)).toBe(2n);

    const joined = carol.joinByExternalCommit(alice.groupInfo(groupId));
    expect(bytes(joined.groupId)).toEqual(bytes(groupId));
    const external = alice.process(groupId, joined.commit);
    expect(external.kind).toBe("commit");
    expect(external.senderLeaf ?? null).toBeNull();
    bob.process(groupId, joined.commit);
    expect(
        alice
            .members(groupId)
            .map((m) => new TextDecoder().decode(m.identity))
            .sort()
    ).toEqual(["alice", "bob", "carol"]);

    const removed = alice.removeMembers(groupId, [bob.ownLeaf(groupId)]);
    alice.mergePendingCommit(groupId);
    expect(bob.process(groupId, removed.commit).active).toBe(false);
    carol.process(groupId, removed.commit);
    const after = alice.encrypt(groupId, text.encode("bob is gone"));
    expect(bytes(carol.process(groupId, after).plaintext)).toEqual(
        bytes(text.encode("bob is gone"))
    );
    expect(refusal(() => bob.process(groupId, after)).code).toMatch(/^Mls/);
    expect(alice.members(groupId)).toHaveLength(2);
}

export function runRefusals(Member: MlsMemberClass) {
    expect(refusal(() => new Member(text.encode("x"), 0x9999, seed())).code).toBe(
        "MlsUnsupportedCiphersuite"
    );
    expect(refusal(() => new Member(text.encode("x"), 0x004f, new Uint8Array(31))).code).toBe(
        "MlsMalformed"
    );
    const member = new Member(text.encode("x"), 0x004f, seed());
    expect(refusal(() => member.epoch(text.encode("nope"))).code).toBe("MlsUnknownGroup");
    expect(refusal(() => member.joinByWelcome(new Uint8Array([1, 2, 3]))).code).toMatch(/^Mls/);
}

/** A host store (IndexedDB, the server's table) for one device: one transaction per persist. */
class Store {
    readonly entries = new Map<string, [Uint8Array, Uint8Array]>();
    persist(member: MlsMemberLike) {
        const changes = member.storeChanges();
        for (const { key, value } of changes) {
            const id = bytes(key).join(",");
            if (value) this.entries.set(id, [key, value]);
            else this.entries.delete(id);
        }
        return changes;
    }
    restore(Member: MlsMemberClass, name: string, suite: number, signaturePublicKey: Uint8Array) {
        const rows = [...this.entries.values()];
        return Member.restore(
            text.encode(name),
            suite,
            seed(),
            rows.map((r) => r[0]),
            rows.map((r) => r[1]),
            signaturePublicKey
        );
    }
}

/** Crash and restart around a commit through the binding's journal (E2). */
export function runRestarts(cast: Cast, suite: number) {
    const roles = castOf(cast);
    const groupId = text.encode("restart");
    const aliceStore = new Store();
    const bobStore = new Store();
    let alice = new roles.alice(text.encode("alice"), suite, seed());
    let bob = new roles.bob(text.encode("bob"), suite, seed());
    const alicePk = alice.signaturePublicKey();
    const bobPk = bob.signaturePublicKey();
    const keyPackage = bob.keyPackage();
    bobStore.persist(bob);
    alice.createGroup(groupId);
    const added = alice.addMembers(groupId, [keyPackage]);
    alice.mergePendingCommit(groupId);
    expect(aliceStore.persist(alice).length).toBeGreaterThan(0);
    bob.joinByWelcome(added.welcome as Uint8Array);
    bobStore.persist(bob);
    expect(alice.storeChanges()).toEqual([]);

    // alice dies before persisting her commit: it never happened.
    alice.selfUpdate(groupId);
    alice.mergePendingCommit(groupId);
    alice = aliceStore.restore(roles.alice, "alice", suite, alicePk);
    expect(alice.epoch(groupId)).toBe(1n);

    // bob dies before persisting a processed commit: it is delivered again.
    const update = alice.selfUpdate(groupId);
    alice.mergePendingCommit(groupId);
    aliceStore.persist(alice);
    bob.process(groupId, update.commit);
    bob = bobStore.restore(roles.bob, "bob", suite, bobPk);
    expect(bob.epoch(groupId)).toBe(1n);
    bob.process(groupId, update.commit);
    bobStore.persist(bob);

    // Both restart from their stores and carry on.
    alice = aliceStore.restore(roles.alice, "alice", suite, alicePk);
    bob = bobStore.restore(roles.bob, "bob", suite, bobPk);
    expect([alice.epoch(groupId), bob.epoch(groupId)]).toEqual([2n, 2n]);
    const sealed = alice.encrypt(groupId, text.encode("after restarts"));
    expect(bytes(bob.process(groupId, sealed).plaintext)).toEqual(
        bytes(text.encode("after restarts"))
    );

    expect(
        refusal(() =>
            roles.bob.restore(text.encode("bob"), suite, seed(), [new Uint8Array(1)], [], bobPk)
        ).code
    ).toBe("MlsMalformed");
    expect(
        refusal(() => roles.bob.restore(text.encode("bob"), suite, seed(), [], [], bobPk)).code
    ).toBe("MlsStorage");
}

/**
 * A device's journal written through one binding and restored through the
 * other: the stored key/value format is the crate's, not the binding's, so a
 * store never has to be rewritten when the code that reads it changes target.
 */
export function runStoreHandover(from: MlsMemberClass, to: MlsMemberClass, suite: number) {
    const groupId = text.encode("handover");
    const store = new Store();
    const alice = new from(text.encode("alice"), suite, seed());
    const bob = new to(text.encode("bob"), suite, seed());
    const alicePk = alice.signaturePublicKey();
    alice.createGroup(groupId);
    const added = alice.addMembers(groupId, [bob.keyPackage()]);
    alice.mergePendingCommit(groupId);
    store.persist(alice);
    bob.joinByWelcome(added.welcome as Uint8Array);

    const moved = store.restore(to, "alice", suite, alicePk);
    expect(moved.epoch(groupId)).toBe(1n);
    expect(bytes(moved.signaturePublicKey())).toEqual(bytes(alicePk));
    const sealed = moved.encrypt(groupId, text.encode("same state, other target"));
    expect(bytes(bob.process(groupId, sealed).plaintext)).toEqual(
        bytes(text.encode("same state, other target"))
    );
    const update = bob.selfUpdate(groupId);
    bob.mergePendingCommit(groupId);
    expect(moved.process(groupId, update.commit).kind).toBe("commit");
    expect(bytes(moved.epochAuthenticator(groupId))).toEqual(
        bytes(bob.epochAuthenticator(groupId))
    );
}

/** A seeded generator, so a failing draw replays from its seed. */
function draws(start: number) {
    let state = start >>> 0;
    const next = () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = Math.imul(state ^ (state >>> 15), state | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    return {
        int: (max: number) => Math.floor(next() * max),
        bytes: (length: number) => Uint8Array.from({ length }, () => Math.floor(next() * 256))
    };
}

/**
 * Whatever reaches a member from the delivery service - random bytes, a real
 * message cut, extended or with one bit flipped - is refused with an `Mls`
 * code and leaves the group as it was: a member never panics, never opens a
 * mutated message, and still opens the next real one.
 */
export function runJunk(Member: MlsMemberClass, suite: number, runs = 60) {
    const groupId = text.encode(`junk-${suite}`);
    const alice = new Member(text.encode("alice"), suite, seed());
    const bob = new Member(text.encode("bob"), suite, seed());
    alice.createGroup(groupId);
    const added = alice.addMembers(groupId, [bob.keyPackage()]);
    alice.mergePendingCommit(groupId);
    bob.joinByWelcome(added.welcome as Uint8Array);
    const gen = draws(0x5eed + suite);
    for (let run = 0; run < runs; run++) {
        const real = alice.encrypt(groupId, text.encode(`message ${run}`));
        const choice = run % 4;
        let junk: Uint8Array;
        if (choice === 0) junk = gen.bytes(gen.int(600));
        else if (choice === 1) junk = real.slice(0, gen.int(real.length));
        else if (choice === 2) {
            junk = new Uint8Array(real.length + 1 + gen.int(32));
            junk.set(real);
        } else {
            junk = real.slice();
            const flip = gen.int(junk.length);
            junk[flip] = (junk[flip] as number) ^ (1 << gen.int(8));
        }
        expect(refusal(() => bob.process(groupId, junk)).code, `run ${run}`).toMatch(/^Mls/);
        expect(refusal(() => bob.joinByWelcome(junk)).code, `welcome run ${run}`).toMatch(/^Mls/);
        expect(refusal(() => bob.joinByExternalCommit(junk)).code, `group info run ${run}`).toMatch(
            /^Mls/
        );
        expect(
            bytes(bob.process(groupId, real).plaintext),
            `the real message after junk, run ${run}`
        ).toEqual(bytes(text.encode(`message ${run}`)));
    }
    expect(bob.epoch(groupId)).toBe(alice.epoch(groupId));
}

/**
 * A device that was away while the group moved on many epochs - the others
 * updating and someone joining and leaving - catches up by processing every
 * commit it missed in order and reads what is sent after; a message from before
 * the last `MAX_PAST_EPOCHS` epochs is refused rather than opened (forward
 * secrecy), which is why history comes from the history keys, not MLS.
 */
export function runLongAbsence(Member: MlsMemberClass, suite: number, epochs = 40) {
    const groupId = text.encode(`away-${suite}`);
    const alice = new Member(text.encode("alice"), suite, seed());
    const away = new Member(text.encode("away"), suite, seed());
    alice.createGroup(groupId);
    const added = alice.addMembers(groupId, [away.keyPackage()]);
    alice.mergePendingCommit(groupId);
    away.joinByWelcome(added.welcome as Uint8Array);
    const old = alice.encrypt(groupId, text.encode("before leaving"));
    const missed: Uint8Array[] = [];
    for (let step = 0; step < epochs; step++) {
        if (step % 10 === 5) {
            const guest = new Member(text.encode(`guest-${step}`), suite, seed());
            const joined = alice.addMembers(groupId, [guest.keyPackage()]);
            alice.mergePendingCommit(groupId);
            missed.push(joined.commit);
            const leaf = alice
                .members(groupId)
                .find((m) => new TextDecoder().decode(m.identity) === `guest-${step}`)?.leaf;
            const left = alice.removeMembers(groupId, [leaf as number]);
            alice.mergePendingCommit(groupId);
            missed.push(left.commit);
        } else {
            missed.push(alice.selfUpdate(groupId).commit);
            alice.mergePendingCommit(groupId);
        }
    }
    for (const commit of missed) expect(away.process(groupId, commit).kind).toBe("commit");
    expect(away.epoch(groupId)).toBe(alice.epoch(groupId));
    expect(bytes(away.epochAuthenticator(groupId))).toEqual(
        bytes(alice.epochAuthenticator(groupId))
    );
    const fresh = alice.encrypt(groupId, text.encode("welcome back"));
    expect(bytes(away.process(groupId, fresh).plaintext)).toEqual(
        bytes(text.encode("welcome back"))
    );
    expect(refusal(() => away.process(groupId, old)).code).toMatch(/^Mls/);
}
