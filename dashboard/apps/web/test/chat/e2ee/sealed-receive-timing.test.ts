/**
 * How long a sealed message takes to appear, step by step, against a plain one
 * (the owner's rule: a sealed chat is as fast as a plain one, plus the decrypt).
 *
 * Every step is a fake with a fixed cost on fake timers, so the numbers are the
 * shape of the path, not of this machine: a round trip is `RTT`, checking a
 * signature `VERIFY`, opening a message `OPEN`. The real device's `readSealed`
 * runs on them; only the crypto and the network are stood in for.
 *
 *   plain:  stream event -> page read (RTT) -> rendered
 *   sealed: stream event -> page read with the sealed rows (RTT)
 *           -> signature check and key lookup at once -> open -> rendered
 *
 * Before this change the sealed path asked for the rows again (`read-sealed`,
 * a second RTT) and looked the key up only after the signature check, so a
 * message of a new epoch waited on both in a row.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const RTT = 50;
const VERIFY = 3;
const OPEN = 1;
const CHANNEL = "0190f0a0-0000-7000-8000-0000000000c1";

const later = <T>(ms: number, value: T) => new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));

vi.mock("@polaris/chat-crypto/message-content", async (original) => ({
    ...(await original<typeof import("@polaris/chat-crypto/message-content")>()),
    verifyMessageSignature: () => later(VERIFY, true),
    openMessage: () => later(OPEN, new Uint8Array([1]))
}));

const { MlsDevice } = await import("@/lib/chat/e2ee/mls-client");
type SealedWire = import("@/lib/chat/e2ee/mls-client").SealedWire;

class FakeMember {
    signaturePublicKey(): Uint8Array {
        return new Uint8Array(32);
    }
    storeChanges() {
        return { keys: [], values: [] };
    }
}

const b64 = (length: number) => Buffer.from(new Uint8Array(length).fill(7)).toString("base64url");

function wire(count: number, epoch = "1"): SealedWire[] {
    return Array.from({ length: count }, (_, at) => ({
        id: `0190f0a0-0000-7000-8000-${String(at).padStart(12, "0")}`,
        authorId: "0190f0a0-0000-7000-8000-0000000000aa",
        signer: "0190f0a0-0000-7000-8000-0000000000aa",
        clientKey: `0190f0a0-0000-7000-9000-${String(at).padStart(12, "0")}`,
        device: "device-a",
        epoch,
        senderLeaf: 0,
        revision: 0,
        ciphertext: b64(64),
        signature: b64(64),
        signatureKey: b64(32)
    }));
}

let requests: string[] = [];

async function device(rows: SealedWire[]) {
    const notes = new Map<string, string>();
    return MlsDevice.open({
        userId: "0190f0a0-0000-7000-8000-0000000000bb",
        device: "device-b",
        MlsMember: FakeMember as never,
        store: { load: async () => ({ keys: [], values: [], outbox: [] }), commit: async () => undefined, sent: async () => undefined } as never,
        notes: { getItem: (key: string) => notes.get(key) ?? null, setItem: (key: string, value: string) => void notes.set(key, value), removeItem: (key: string) => void notes.delete(key) } as never,
        // Every request is one round trip.
        transport: async (body) => {
            requests.push(body.op);
            const asked = body.op === "read-sealed" ? new Set(body.messageIds) : new Set<string>();
            return later(RTT, { messages: rows.filter((row) => asked.has(row.id)) });
        },
        // A history key not held yet is one round trip away.
        historyKeys: { get: () => later(RTT, new Uint8Array(32)), put: async () => undefined }
    });
}

/** Run `step` to the end on fake timers and answer how long it took. */
async function timed(step: () => Promise<unknown>): Promise<number> {
    const start = Date.now();
    const running = step();
    await vi.runAllTimersAsync();
    await running;
    return Date.now() - start;
}

beforeEach(() => {
    vi.useFakeTimers();
    requests = [];
});
afterEach(() => {
    vi.useRealTimers();
});

describe("sealed receive path, step by step", () => {
    it("renders a sealed message no later than a plain one plus the decrypt", async () => {
        const rows = wire(1);
        const mls = await device(rows);
        await timed(() => mls.historyKey(CHANNEL, 1n)); // the conversation's key is held, as it is once open
        requests = [];

        const plain = await timed(() => later(RTT, "page"));
        const handed = await timed(async () => mls.readSealed(CHANNEL, [rows[0]!.id], await later(RTT, rows)));
        const asked = await timed(async () => {
            await later(RTT, "page");
            return mls.readSealed(CHANNEL, [rows[0]!.id]);
        });
        console.info(`[timing] plain ${plain} ms | sealed, rows with the page ${handed} ms | sealed, asked again ${asked} ms`);

        expect(plain).toBe(RTT);
        expect(handed).toBe(RTT + VERIFY + OPEN);
        // Asking again is the extra round trip the page now saves.
        expect(asked).toBe(2 * RTT + VERIFY + OPEN);
        expect(requests).toEqual(["read-sealed"]);
    });

    it("opens a page of messages in about one check, not one per row", async () => {
        const rows = wire(40);
        const mls = await device(rows);
        await timed(() => mls.historyKey(CHANNEL, 1n));
        const page = await timed(() => mls.readSealed(CHANNEL, rows.map((row) => row.id), rows));
        console.info(`[timing] 40 sealed rows opened in ${page} ms`);
        expect(page).toBe(VERIFY + OPEN);
    });

    it("looks the key of a new epoch up while the signature is checked", async () => {
        const rows = wire(1, "2");
        const mls = await device(rows);
        const cold = await timed(() => mls.readSealed(CHANNEL, [rows[0]!.id], rows));
        console.info(`[timing] first message of a new epoch ${cold} ms`);
        expect(cold).toBe(Math.max(RTT, VERIFY) + OPEN);
        let opened: Awaited<ReturnType<typeof mls.readSealed>> = [];
        await timed(async () => (opened = await mls.readSealed(CHANNEL, [rows[0]!.id], rows)));
        expect(opened[0]?.opened).toBeInstanceOf(Uint8Array);
    });
});
