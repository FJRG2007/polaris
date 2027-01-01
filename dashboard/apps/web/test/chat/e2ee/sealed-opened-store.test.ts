/**
 * What this device opened draws again without opening it again: kept sealed at
 * rest, bounded, never for a locked conversation, and gone at sign-out.
 */

import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({ opens: 0, reads: 0 }));
vi.mock("@/lib/chat/e2ee/mls-browser", async () => {
    const { encodeSealedContent } = await import("@/lib/chat/e2ee/sealed-chat");
    return {
        existingBrowserDeviceId: () => "device-kept",
        browserDeviceId: () => "device-kept",
        openBrowserDevice: async () => {
            fake.opens += 1;
            return {
                holdsAccountKey: true,
                readSealed: async (_channelId: string, ids: readonly string[]) => {
                    fake.reads += 1;
                    return ids.map((id) => ({ id, epoch: 1n, opened: encodeSealedContent({ body: "the launch is on" }) }));
                }
            };
        }
    };
});
vi.mock("@/lib/chat/e2ee/account-key-client", () => ({ deviceAccountHpke: async () => null, setUpAccountKey: async () => false, onAccountKeyKept: () => () => undefined }));

const sealed = await import("@/lib/chat/e2ee/sealed-chat");
const { SealedOpenedStore, KEPT_PER_CONVERSATION } = await import("@/lib/chat/e2ee/sealed-opened-store");

const id = (n: number) => `0190b000-0000-7000-8000-${n.toString().padStart(12, "0")}`;
const bytes = (text: string) => new TextEncoder().encode(text);

/** Leave the page and come back: nothing in memory is left. */
const reopen = () => {
    sealed.configureSealedChat(null);
    sealed.configureSealedChat("iris");
};

const keptHere = async (channelId: string, ids: string[]) => {
    const store = await SealedOpenedStore.open("device-kept");
    const found = await store.read(channelId, ids.map((one) => ({ id: one })));
    store.close();
    return found.size;
};

describe("opened messages kept on the device", () => {
    beforeEach(reopen);

    it("draws a reopened row from the device, with no device loaded and nothing decrypted", async () => {
        await sealed.openSealed("c1", [id(1)]);
        sealed.keepOpenedRows([{ id: id(1), channelId: "c1" }]);
        await vi.waitFor(async () => expect(await keptHere("c1", [id(1)])).toBe(1));
        const before = { ...fake };
        reopen();
        expect(sealed.openedContent(id(1))).toBeUndefined();
        const found = await sealed.openSealed("c1", [id(1)]);
        expect(found.get(id(1))?.body).toBe("the launch is on");
        expect(fake).toEqual(before);
    });

    it("keeps nothing of a locked conversation and reads nothing back for it", async () => {
        await sealed.openSealed("locked", [id(2)]);
        sealed.keepOpenedRows([{ id: id(2), channelId: "locked" }]);
        await vi.waitFor(async () => expect(await keptHere("locked", [id(2)])).toBe(1));
        sealed.setConversationKept("locked", false);
        await vi.waitFor(async () => expect(await keptHere("locked", [id(2)])).toBe(0));
        sealed.keepOpenedRows([{ id: id(2), channelId: "locked" }]);
        reopen();
        const reads = fake.reads;
        await sealed.openSealed("locked", [id(2)]);
        expect(fake.reads).toBe(reads + 1);
        expect(await keptHere("locked", [id(2)])).toBe(0);
    });

    it("seals at rest, answers only the version and conversation kept, and drops what disappeared", async () => {
        const store = await SealedOpenedStore.open("device-b");
        await store.keep("c1", [
            { id: id(1), content: bytes("secret words") },
            { id: id(2), content: bytes("gone"), expiresAt: new Date(Date.now() - 1000).toISOString() }
        ]);
        expect((await store.read("c1", [{ id: id(1) }, { id: id(2) }])).size).toBe(1);
        expect((await store.read("c2", [{ id: id(1) }])).size).toBe(0);
        expect((await store.read("c1", [{ id: id(1), editedAt: "2027-01-01T00:00:00.000Z" }])).size).toBe(0);
        const request = indexedDB.open("polaris-mls-opened/device-b");
        const db = await new Promise<IDBDatabase>((resolve) => (request.onsuccess = () => resolve(request.result)));
        const all = db.transaction("entries", "readonly").objectStore("entries").getAll();
        const rows = await new Promise<{ sealed: Uint8Array }[]>((resolve) => (all.onsuccess = () => resolve(all.result)));
        expect(new TextDecoder().decode(rows[0]!.sealed)).not.toContain("secret");
        db.close();
        store.close();
    });

    it("keeps only the newest of a conversation", async () => {
        const store = await SealedOpenedStore.open("device-c");
        const many = Array.from({ length: KEPT_PER_CONVERSATION + 3 }, (_, n) => ({ id: id(n), content: bytes("x") }));
        await store.keep("c1", many);
        const found = await store.read("c1", many);
        expect(found.size).toBe(KEPT_PER_CONVERSATION);
        expect(found.has(id(2))).toBe(false);
        expect(found.has(id(3))).toBe(true);
        store.close();
    });

    it("is deleted at sign-out, for one account and for every one", async () => {
        const browser = await vi.importActual<typeof import("@/lib/chat/e2ee/mls-browser")>("@/lib/chat/e2ee/mls-browser");
        const kept = new Map([["polaris-mls/device/iris", "out-1"]]);
        vi.stubGlobal("localStorage", {
            get length() {
                return kept.size;
            },
            key: (at: number) => [...kept.keys()][at] ?? null,
            getItem: (key: string) => kept.get(key) ?? null,
            removeItem: (key: string) => void kept.delete(key)
        });
        const names = async () => (await indexedDB.databases()).map((one) => one.name);
        (await SealedOpenedStore.open("out-1")).close();
        await browser.forgetBrowserDevice("iris");
        expect(await names()).not.toContain("polaris-mls-opened/out-1");
        (await SealedOpenedStore.open("out-2")).close();
        await browser.forgetEveryBrowserDevice();
        expect((await names()).filter((name) => name?.startsWith("polaris-mls-opened/"))).toEqual([]);
        vi.unstubAllGlobals();
    });
});
