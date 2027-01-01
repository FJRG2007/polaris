/**
 * Sticky conversations and the route headers: a conversation remembers who
 * answered it, for as long as its window, read back from its thread's last
 * answer with the owner named when memory has none; the memory is bounded; an
 * API conversation is told by its header or by how it began; the handoff note
 * goes only to a model taking over an answered conversation; and the trail
 * headers name each refused hop, at most ten, in text a header can carry.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
    usage: [] as Array<{ where: Record<string, unknown> }>,
    row: null as null | { provider: string; model: string; createdAt: Date }
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        polarUsage: {
            findFirst: vi.fn(async (args: { where: Record<string, unknown> }) => {
                db.usage.push(args);
                return db.row;
            })
        }
    }
}));

const sticky = await import("@/lib/polar/router/sticky");
const headers = await import("@/lib/polar/router/headers");
const { withHandoff } = await import("@/lib/polar/router/chain");

const USER = "0190a3c2-7a3e-7000-8000-0000000000aa";
const THREAD = "0190a3c2-7a3e-7000-8000-0000000000bb";

beforeEach(() => {
    sticky.resetSticky();
    db.usage = [];
    db.row = null;
});

describe("sticky conversations", () => {
    it("remembers who answered, within the window only", async () => {
        const now = 1_000_000_000;
        sticky.noteSticky(USER, "api:x", { provider: "groq", model: "llama" }, now);
        expect(await sticky.lastAnswerer(USER, "api:x", 30 * 60_000, now + 60_000)).toMatchObject({
            model: "llama"
        });
        expect(await sticky.lastAnswerer(USER, "api:x", 30 * 60_000, now + 31 * 60_000)).toBeNull();
        // Nobody else's conversation of the same name.
        expect(await sticky.lastAnswerer("someone-else", "api:x", 30 * 60_000, now)).toBeNull();
        expect(
            sticky.stillSticky({ provider: "g", model: "l", at: now }, 30, now + 29 * 60_000)
        ).toBe(true);
        expect(sticky.stillSticky({ provider: "g", model: "l", at: now }, 0, now)).toBe(false);
    });

    it("reads a thread's last answer from its usage, naming the owner, when memory has none", async () => {
        const at = new Date(Date.now() - 5 * 60_000);
        db.row = { provider: "anthropic", model: "claude-a", createdAt: at };
        const found = await sticky.lastAnswerer(
            USER,
            sticky.threadConversation(THREAD),
            30 * 60_000
        );
        expect(found).toEqual({ provider: "anthropic", model: "claude-a", at: at.getTime() });
        expect(db.usage[0]!.where).toMatchObject({ userId: USER, threadId: THREAD });
        // Remembered now: no second read.
        await sticky.lastAnswerer(USER, sticky.threadConversation(THREAD), 30 * 60_000);
        expect(db.usage).toHaveLength(1);
        // An API conversation is never read from the table.
        await sticky.lastAnswerer(USER, "api:nothing", 30 * 60_000);
        expect(db.usage).toHaveLength(1);
        // A window of zero reads nothing at all.
        expect(await sticky.lastAnswerer(USER, sticky.threadConversation(THREAD), 0)).toBeNull();
    });

    it("keeps at most STICKY_MOST conversations, the least recent leaving first", () => {
        for (let index = 0; index < sticky.STICKY_MOST + 10; index++) {
            sticky.noteSticky(USER, `api:${index}`, { provider: "p", model: "m" });
        }
        expect(sticky.stickySize()).toBe(sticky.STICKY_MOST);
    });

    it("tells an API conversation by its header, else by how it began", () => {
        const opening = [
            { role: "system", content: "Be terse." },
            { role: "user", content: "Hello" }
        ];
        const later = [
            ...opening,
            { role: "assistant", content: "Hi" },
            { role: "user", content: "More" }
        ];
        const plain = sticky.apiConversation(new Headers(), opening);
        expect(plain).toMatch(/^api:[0-9a-f]{32}$/);
        expect(sticky.apiConversation(undefined, later)).toBe(plain);
        expect(sticky.apiConversation(undefined, [{ role: "user", content: "Other" }])).not.toBe(
            plain
        );
        const named = sticky.apiConversation(new Headers({ "X-Polar-Session": "abc" }), opening);
        expect(named).toMatch(/^api:h:/);
        expect(sticky.apiConversation(new Headers({ "x-session-id": "abc" }), later)).toBe(named);
        expect(sticky.apiConversation(undefined, [{ role: "system", content: "x" }])).toBeNull();
    });

    it("hands a note to a model taking over an answered conversation, after the system prompt", () => {
        const note = sticky.handoffNote({ provider: "groq", model: "llama" });
        expect(note).toContain("groq/llama");
        const prompt = [
            { role: "system", content: "rules" },
            { role: "user", content: [{ type: "text", text: "hi" }] },
            { role: "assistant", content: [{ type: "text", text: "hello" }] },
            { role: "user", content: [{ type: "text", text: "go on" }] }
        ] as never;
        const handed = withHandoff(prompt, note) as Array<{ role: string; content: unknown }>;
        expect(handed.map((message) => message.role)).toEqual([
            "system",
            "system",
            "user",
            "assistant",
            "user"
        ]);
        expect(handed[1]!.content).toBe(note);
        // A first message has nothing to take over.
        const first = [{ role: "user", content: [{ type: "text", text: "hi" }] }] as never;
        expect(withHandoff(first, note)).toBe(first);
    });
});

describe("route headers", () => {
    const hop = (
        index: number,
        patch: Partial<Parameters<typeof headers.fallbackTrail>[0][number]> = {}
    ) => ({
        provider: "groq",
        model: `llama-${index}`,
        kind: "rate" as const,
        keyId: "0190a3c2-7a3e-7000-8000-000000000001",
        keyName: "Work key",
        keySource: "own",
        latencyMs: 120,
        ...patch
    });

    it("names who answered and how many were refused", () => {
        expect(headers.routingHeaders({ provider: "anthropic", model: "claude-a" }, [])).toEqual({
            "x-routed-via": "anthropic/claude-a",
            "x-fallback-attempts": "0"
        });
        expect(
            headers.routingHeaders({ provider: "xai", model: "grok", window: 131_072 }, [])[
                "x-context-window"
            ]
        ).toBe("131072");
    });

    it("lists each hop with its key and refusal, the caller's key by name and a shared one by id", () => {
        const out = headers.routingHeaders({ provider: "anthropic", model: "claude-a" }, [
            hop(1),
            hop(2, { keySource: "instance", kind: "down" }),
            hop(3, { keyId: null, keyName: null, kind: "credit" })
        ]);
        expect(out["x-fallback-attempts"]).toBe("3");
        expect(out["x-fallback-trail"]).toBe(
            "groq/llama-1 key=Work_key=rate; groq/llama-2 key=0190a3c2=down; groq/llama-3 key=none=credit"
        );
        expect(out["x-fallback-detail"]).toBeUndefined();
    });

    it("lists at most ten hops, and the detail only when asked", () => {
        const many = Array.from({ length: 14 }, (_, index) => hop(index));
        const out = headers.routingHeaders(null, many, true);
        expect(out["x-fallback-attempts"]).toBe("14");
        expect(out["x-fallback-trail"]!.split("; ")).toHaveLength(headers.TRAIL_MOST);
        expect(out["x-fallback-detail"]!.split("; ")).toHaveLength(headers.TRAIL_MOST);
        expect(out["x-fallback-detail"]!.startsWith("1:groq/llama-0:rate:120ms")).toBe(true);
        expect(out["x-routed-via"]).toBeUndefined();
    });

    it("never lets a key name break the header or forge a hop", () => {
        const out = headers.fallbackTrail([
            hop(1, { keyName: "evil; groq/x key=y=ok\r\nX-Other: 1 ñ" })
        ]);
        expect(out).not.toMatch(/[\r\n]/);
        expect(out.split("; ")).toHaveLength(1);
        expect(out.split("=")).toHaveLength(3);
        for (const value of Object.values(
            headers.routingHeaders({ provider: "a", model: "b" }, [hop(1)], true)
        )) {
            expect(() => new Headers({ test: value })).not.toThrow();
        }
    });
});
