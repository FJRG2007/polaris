/**
 * Two tabs of one browser share its MLS device: operations never overlap
 * across tabs, and a tab opens the device again from the store only when
 * another tab wrote to it since its own last operation.
 */

import { describe, expect, it } from "vitest";
import type { MlsDevice, MlsDeviceStore } from "@/lib/chat/e2ee/mls-client";
import { deviceAcrossTabs, type TabsEnvironment } from "@/lib/chat/e2ee/device-across-tabs";

/** A Web Locks stand-in: one holder per name, the rest queued in order. */
function fakeLocks(): NonNullable<TabsEnvironment["locks"]> {
    const tails = new Map<string, Promise<unknown>>();
    return {
        request: ((name: string, _options: unknown, work: () => Promise<unknown>) => {
            const before = tails.get(name) ?? Promise.resolve();
            const run = before.then(work, work);
            tails.set(name, run.catch(() => undefined));
            return run;
        }) as unknown as LockManager["request"]
    };
}

function memoryNotes(): TabsEnvironment["notes"] {
    const values = new Map<string, string>();
    return { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => void values.set(key, value) };
}

function memoryStore(): MlsDeviceStore {
    return { load: async () => ({ keys: [], values: [], outbox: [] }), commit: async () => [], sent: async () => undefined };
}

const pause = () => new Promise((resolve) => setTimeout(resolve, 5));

/** A device whose `write` commits to the store and `read` does not; both record overlap. */
function tab(name: string, opens: string[], log: { active: number; most: number }) {
    return async (store: MlsDeviceStore) => {
        opens.push(name);
        const step = async <T>(answer: T, write: boolean) => {
            log.active += 1;
            log.most = Math.max(log.most, log.active);
            await pause();
            if (write) await store.commit([{ key: new Uint8Array([1]), value: new Uint8Array([2]) }]);
            log.active -= 1;
            return answer;
        };
        return {
            hasGroup: () => true,
            write: () => step(`${name} wrote`, true),
            read: () => step(`${name} read`, false)
        } as unknown as MlsDevice;
    };
}

type Probe = MlsDevice & { write(): Promise<string>; read(): Promise<string> };

describe("one device across tabs", () => {
    it("never runs two tabs' operations at once", async () => {
        const locks = fakeLocks(), notes = memoryNotes(), log = { active: 0, most: 0 }, opens: string[] = [];
        const one = (await deviceAcrossTabs("d", memoryStore(), tab("one", opens, log), { locks, notes })) as Probe;
        const two = (await deviceAcrossTabs("d", memoryStore(), tab("two", opens, log), { locks, notes })) as Probe;
        await Promise.all([one.write(), two.write(), one.write(), two.read()]);
        expect(log.most).toBe(1);
    });

    it("opens the store again only after another tab wrote to it", async () => {
        const locks = fakeLocks(), notes = memoryNotes(), log = { active: 0, most: 0 }, opens: string[] = [];
        const one = (await deviceAcrossTabs("d", memoryStore(), tab("one", opens, log), { locks, notes })) as Probe;
        const two = (await deviceAcrossTabs("d", memoryStore(), tab("two", opens, log), { locks, notes })) as Probe;
        expect(opens).toEqual(["one", "two"]);
        await two.read();
        await one.read();
        // Reads move nothing: neither tab opened again.
        expect(opens).toEqual(["one", "two"]);
        await one.write();
        await one.write();
        // Its own writes do not make a tab reload.
        expect(opens).toEqual(["one", "two"]);
        await two.read();
        expect(opens).toEqual(["one", "two", "two"]);
        await two.read();
        expect(opens).toEqual(["one", "two", "two"]);
    });

    it("keeps one tab's operations in turn without the Web Locks API", async () => {
        const notes = memoryNotes(), log = { active: 0, most: 0 }, opens: string[] = [];
        const one = (await deviceAcrossTabs("d", memoryStore(), tab("one", opens, log), { locks: null, notes })) as Probe;
        const answers = await Promise.all([one.write(), one.read(), one.write()]);
        expect(answers).toEqual(["one wrote", "one read", "one wrote"]);
        expect(log.most).toBe(1);
    });

    it("answers what is noted at once, and runs the first preparation under the lock", async () => {
        const locks = fakeLocks(), notes = memoryNotes(), log = { active: 0, most: 0 }, opens: string[] = [];
        const prepared: string[] = [];
        const one = (await deviceAcrossTabs("d", memoryStore(), tab("one", opens, log), { locks, notes }, async () => void prepared.push("one"))) as Probe;
        expect(one.hasGroup("c")).toBe(true);
        expect(prepared).toEqual(["one"]);
    });

    it("answers the search segments' synchronous calls with their values, not promises", async () => {
        const open = async () =>
            ({ currentEpoch: () => 7n, memberSignatureKey: () => new Uint8Array([1]), signSearchSegment: () => new Uint8Array([2]) }) as unknown as MlsDevice;
        const one = await deviceAcrossTabs("d", memoryStore(), open, { locks: fakeLocks(), notes: memoryNotes() });
        expect(one.currentEpoch("c")).toBe(7n);
        expect(one.memberSignatureKey("c", "a/b")).toEqual(new Uint8Array([1]));
        expect(one.signSearchSegment(new Uint8Array())).toEqual(new Uint8Array([2]));
    });

    it("reads sealed messages without waiting behind another tab's operation", async () => {
        const locks = fakeLocks(), notes = memoryNotes();
        let release: () => void = () => undefined;
        const blocked = new Promise<void>((resolve) => (release = resolve));
        const device = (await deviceAcrossTabs("d", memoryStore(), async () => ({
            hold: () => blocked,
            readSealed: async () => ["opened"]
        }) as unknown as MlsDevice, { locks, notes })) as MlsDevice & { hold(): Promise<void> };
        const holding = device.hold();
        await expect(device.readSealed("c", ["m"])).resolves.toEqual(["opened"]);
        release();
        await holding;
    });

    it("runs the catch-up a read needs under the lock, behind another tab's operation, on the newest copy", async () => {
        const locks = fakeLocks(), notes = memoryNotes();
        let release: () => void = () => undefined;
        const blocked = new Promise<void>((resolve) => (release = resolve));
        const order: string[] = [];
        let copies = 0;
        const open = async (store: MlsDeviceStore) => {
            const copy = ++copies;
            let catchUp: ((channelId: string, epoch: bigint) => Promise<Uint8Array | null>) | null = null;
            return {
                useLockedCatchUp: (through: typeof catchUp) => void (catchUp = through),
                keyFromLogHeld: async () => {
                    order.push(`caught up on copy ${copy}`);
                    return new Uint8Array([copy]);
                },
                hold: async () => {
                    await blocked;
                    order.push("held");
                },
                write: () => store.commit([{ key: new Uint8Array([1]), value: new Uint8Array([2]) }]),
                // A read that needs the group caught up for a key asks through the hook, as `MlsDevice.readSealed` does.
                readSealed: async () => {
                    order.push("read started");
                    return [await catchUp!("c", 3n)];
                }
            } as unknown as MlsDevice;
        };
        type Held = MlsDevice & { hold(): Promise<void>; write(): Promise<void> };
        const one = (await deviceAcrossTabs("d", memoryStore(), open, { locks, notes })) as Held;
        const two = (await deviceAcrossTabs("d", memoryStore(), open, { locks, notes })) as Held;
        // The other tab writes: this tab's next operation opens a new copy first.
        await two.write();
        const holding = two.hold();
        const reading = one.readSealed("c", ["m"]);
        await pause();
        // The read itself started at once; its catch-up waits for the lock.
        expect(order).toEqual(["read started"]);
        release();
        await holding;
        expect(await reading).toEqual([new Uint8Array([3])]);
        expect(order).toEqual(["read started", "held", "caught up on copy 3"]);
    });

    it("takes an account key at once, even behind another operation, and keeps it when it opens the store again", async () => {
        const locks = fakeLocks(), notes = memoryNotes();
        let release: () => void = () => undefined;
        const blocked = new Promise<void>((resolve) => (release = resolve));
        const opened: { account: unknown }[] = [];
        const open = async (store: MlsDeviceStore) => {
            const copy = { account: null as unknown };
            opened.push(copy);
            return {
                get holdsAccountKey() {
                    return copy.account !== null;
                },
                adoptAccount: (account: unknown) => void (copy.account ??= account),
                hold: () => blocked,
                write: () => store.commit([{ key: new Uint8Array([1]), value: new Uint8Array([2]) }])
            } as unknown as MlsDevice;
        };
        type Held = MlsDevice & { hold(): Promise<void>; write(): Promise<void> };
        const one = (await deviceAcrossTabs("d", memoryStore(), open, { locks, notes })) as Held;
        const two = (await deviceAcrossTabs("d", memoryStore(), open, { locks, notes })) as Held;
        const holding = one.hold();
        const account = { hpkePublicKey: new Uint8Array(1) } as unknown as Parameters<MlsDevice["adoptAccount"]>[0];
        one.adoptAccount(account);
        // Held while the join still has the lock: the rows read next open with it.
        expect(one.holdsAccountKey).toBe(true);
        release();
        await holding;
        // The other tab writes; this one opens a new copy from the store, which keeps the key.
        await two.write();
        await one.hold();
        expect(opened).toHaveLength(3);
        expect(opened[2]!.account).toBe(account);
        expect(one.holdsAccountKey).toBe(true);
    });

    it("passes a failure on and keeps serving after it", async () => {
        const locks = fakeLocks(), notes = memoryNotes();
        let fail = true;
        const device = (await deviceAcrossTabs("d", memoryStore(), async () => ({
            act: async () => {
                if (fail) throw new Error("refused");
                return "ok";
            }
        }) as unknown as MlsDevice, { locks, notes })) as MlsDevice & { act(): Promise<string> };
        await expect(device.act()).rejects.toThrow("refused");
        fail = false;
        await expect(device.act()).resolves.toBe("ok");
    });
});
