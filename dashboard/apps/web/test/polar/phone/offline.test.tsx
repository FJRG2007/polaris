// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const claims = new Map<string, { done: boolean; age: number }>();
vi.mock("@polaris/db", () => ({
    prisma: {
        $executeRaw: async (sql: TemplateStringsArray, ...values: unknown[]) => {
            const text = sql.join("?");
            const key = String(values[1]);
            if (text.startsWith("INSERT")) {
                if (claims.has(key)) return 0;
                claims.set(key, { done: false, age: 0 });
            } else if (text.startsWith("UPDATE")) claims.get(key)!.done = true;
            else if (text.includes('"key" =')) claims.delete(key);
            return 1;
        },
        $queryRaw: async (_sql: TemplateStringsArray, _user: string, key: string) =>
            claims.has(key) ? [claims.get(key)] : []
    }
}));

const kept = new Map<string, unknown>();
const deliveries = new Map<string, (entry: never) => Promise<unknown>>();
vi.mock("@/lib/offline/app-writes", () => ({
    offlineStore: {
        read: async (_kind: string, id: string) => kept.get(id) ?? null,
        write: async (_kind: string, id: string, value: unknown) => (kept.set(id, value), true)
    },
    appWrites: { enqueue: async () => true, flush: () => undefined },
    registerWriteKind: (kind: string, deliver: (entry: never) => Promise<unknown>) =>
        deliveries.set(kind, deliver)
}));

const { sendOnce } = await import("@/lib/polar/sent-once");
const { keptFetch } = await import("@/lib/polar/phone/kept");
const { PROMPT_KIND } = await import("@/lib/polar/phone/offline-sends");

const answering = (value: unknown, status = 200) =>
    vi.fn(async () => new Response(JSON.stringify({ value }), { status }));
const offline = () => vi.fn(async () => Promise.reject(new TypeError("offline")));
const phone = (matches: boolean) =>
    vi.stubGlobal("matchMedia", () => ({ matches }) as MediaQueryList);

beforeEach(() => {
    claims.clear();
    kept.clear();
    vi.unstubAllGlobals();
});

describe("a message with an id", () => {
    it("is sent once, however often it is asked for", async () => {
        const send = vi.fn(async () => ({}));
        expect(await sendOnce("u", "k", send)).toEqual({ sent: {} });
        expect(await sendOnce("u", "k", send)).toEqual({ claimed: "sent" });
        expect(send).toHaveBeenCalledTimes(1);
    });

    it("may be asked for again after a refusal or a failure", async () => {
        await sendOnce("u", "k", async () => ({ error: "no" }));
        await expect(
            sendOnce("u", "k", async () => Promise.reject(new Error("down")))
        ).rejects.toThrow("down");
        expect(await sendOnce("u", "k", async () => ({}))).toEqual({ sent: {} });
    });

    it("is not sent again while unfinished", async () => {
        claims.set("k", { done: false, age: 0 });
        const send = vi.fn(async () => ({}));
        expect(await sendOnce("u", "k", send)).toEqual({ claimed: "busy" });
        claims.set("k", { done: false, age: 3 * 60_000 });
        expect(await sendOnce("u", "k", send)).toEqual({ claimed: "unsure" });
        expect(send).not.toHaveBeenCalled();
    });
});

describe("a reply that waited on the device", () => {
    const deliver = () =>
        deliveries.get(PROMPT_KIND)!({
            key: "id-1",
            payload: { sessionId: "s", text: "hi", attachments: [] }
        } as never);

    it("goes with its own id and says it waited", async () => {
        const fetch = answering({});
        vi.stubGlobal("fetch", fetch);
        expect(await deliver()).toEqual({ sent: "s" });
        const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
        expect(JSON.parse(String(init.body))).toMatchObject({ clientKey: "id-1", later: true });
    });

    it("stays while there is no server or the server holds it, and stops on a refusal", async () => {
        vi.stubGlobal("fetch", offline());
        expect(await deliver()).toBe("unreachable");
        vi.stubGlobal("fetch", answering({}, 503));
        expect(await deliver()).toBe("unreachable");
        vi.stubGlobal("fetch", answering({ held: true }));
        expect(await deliver()).toBe("held");
        vi.stubGlobal("fetch", answering({ error: "ended" }));
        expect(await deliver()).toEqual({ refused: "ended" });
    });
});

describe("what a phone last read", () => {
    it("answers again with no network, on a phone only", async () => {
        phone(true);
        vi.stubGlobal("fetch", answering({ n: 1 }));
        await keptFetch("/api/a");
        await vi.waitFor(() => expect(kept.size).toBe(1));
        vi.stubGlobal("fetch", offline());
        expect(await (await keptFetch("/api/a")).json()).toEqual({ value: { n: 1 } });
        await expect(keptFetch("/api/other")).rejects.toThrow("offline");
        phone(false);
        await expect(keptFetch("/api/a")).rejects.toThrow("offline");
    });
});
