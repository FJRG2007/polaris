/**
 * A browser asks the account's other devices for its key only when it truly
 * has none (BUG-0313): a device lock store that did not answer - Safari on iOS
 * losing its IndexedDB connection after the page was in the background - is
 * not "no key here", and asking then meant a fresh seed, a new device id, and
 * the account told of a new device that was the same phone.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    failing: new Set<string>(),
    reads: [] as string[],
    created: [] as string[]
}));

vi.mock("@/lib/chat/e2ee/account-key-client", () => ({
    keyState: async () => ({ userId: "user-1", accountKey: { akVersion: 1, signPublicKey: "AAAA", hpkePublicKey: "AAAA" } }),
    publishedDeviceKey: async () => null,
    acceptKeyDelivery: async () => true,
    deviceStore: () => ({
        read: async (name: string) => {
            state.reads.push(name);
            if (state.failing.has(name)) throw new Error("Connection to Indexed Database server lost. Refresh the page to try again.");
            return null;
        },
        write: async () => undefined,
        forget: async () => undefined
    })
}));

vi.mock("@polaris/chat-crypto/device-lock", () => ({
    openDeviceLock: async () => null,
    createDeviceLock: async (_store: unknown, name: string) => void state.created.push(name),
    forgetDeviceLock: async () => undefined
}));

const fetchMock = vi.fn(async () => new Response(JSON.stringify({ requestId: "request-1", otherSessions: 1, trust: null }), { status: 200 }));
vi.stubGlobal("fetch", fetchMock);

const client = await import("@/lib/chat/e2ee/device-handover-client");

beforeEach(() => {
    state.failing.clear();
    state.reads = [];
    state.created = [];
    fetchMock.mockClear();
});

describe("asking for the account key", () => {
    it("asks nothing while its own key store does not answer", async () => {
        state.failing.add("user-1");
        expect(await client.requestKey()).toBeNull();
        expect(fetchMock).not.toHaveBeenCalled();
        expect(state.created).toEqual([]);
    });

    it("never writes a fresh seed over one it could not read", async () => {
        state.failing.add(client.handoverSlot("user-1"));
        await expect(client.requestKey()).rejects.toThrow();
        expect(fetchMock).not.toHaveBeenCalled();
        expect(state.created).toEqual([]);
    });

    it("asks once its store answers and holds no key", async () => {
        const asked = await client.requestKey();
        expect(asked?.requestId).toBe("request-1");
        expect(state.created).toEqual([client.handoverSlot("user-1")]);
        const body = JSON.parse(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body)) as { op: string };
        expect(body.op).toBe("handover-request");
    });

    it("keeps It's mine on the server, not in this browser", async () => {
        fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }));
        expect(await client.keep("request-1")).toBe(true);
        const body = JSON.parse(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body)) as { op: string; requestId: string };
        expect(body).toEqual({ op: "handover-keep", requestId: "request-1" });
    });
});
