/** Adding a watch, and what it hears: its own key, and plain words out of a chat stream. */

import { describe, expect, it, vi } from "vitest";
import { wristOrder, wristState } from "@/lib/polar/wrist/shapes";

const rows = new Map<string, Record<string, unknown>>();
const minted: { input: { scopes: string[] }; options: { kind: string } }[] = [];
const pinned: unknown[] = [];

vi.mock("@polaris/db", () => ({
    prisma: {
        cliAuthorization: {
            deleteMany: async ({ where }: { where: { id?: string } }) => {
                let count = 0;
                for (const [key, row] of rows) if (where.id && row.id === where.id) count += rows.delete(key) ? 1 : 0;
                return { count };
            },
            create: async ({ data }: { data: Record<string, unknown> }) =>
                void rows.set(String(data.codeHash), { id: "row", createdAt: new Date(), ...data }),
            updateMany: async ({ data }: { data: Record<string, unknown> }) => {
                for (const row of rows.values()) Object.assign(row, data);
                return { count: rows.size };
            },
            findUnique: async ({ where }: { where: { codeHash: string } }) => rows.get(where.codeHash) ?? null
        },
        user: { findUnique: async () => ({ id: "me", name: "Ada", email: "ada@example.com", isAdmin: false }) },
        apiKey: { update: async (args: unknown) => void pinned.push(args) }
    }
}));
vi.mock("@polaris/auth", () => ({
    scopesAvailableTo: async () => ["agents.read", "agents.manage"],
    createApiKey: async (_user: string, input: never, options: never) => {
        minted.push({ input, options });
        return { secret: "plk_new.secret", id: "key-1" };
    }
}));
vi.mock("@/lib/device-sessions/device-key", () => ({ deviceKeyFor: () => null, isDeviceBlocked: async () => false }));
vi.mock("@/lib/device-sessions/sessions", () => ({ revokeDeviceSession: async () => true }));
vi.mock("@/lib/polar/turn-plan", () => ({ lastPolarChoice: async () => ({}) }));
vi.mock("@/lib/polar/quick-ask-service", () => ({ streamQuickAnswer: async () => "no_model" }));
vi.mock("@/lib/polar/wrist/auth", () => ({ WristRefusal: Error }));

const signIn = await import("@/lib/cli/sign-in");
const { textOfStream } = await import("@/lib/polar/wrist/talk");

describe("a code handed from the phone to its watch", () => {
    it("becomes the watch's own key, with no scope, once", async () => {
        const code = await signIn.approvedWatchSignIn(
            "me",
            "Apple Watch",
            { ip: null, host: null, userAgent: null },
            (size) => new Uint8Array(size)
        );
        expect(code).toBeTruthy();
        const claim = await signIn.claimCliSignIn(code!);
        expect(claim).toMatchObject({ status: "approved", token: "plk_new.secret", scopes: [] });
        expect(minted[0]!.options.kind).toBe("watch");
        expect(minted[0]!.input.scopes).toEqual([]);
        expect(pinned).toHaveLength(1);
        expect((await signIn.claimCliSignIn(code!)).status).toBe("expired");
    });
});

describe("what the wrist lists and hears", () => {
    it("puts the ones waiting first", () => {
        const order = wristOrder([
            { state: wristState("idle", false, false), at: "3" },
            { state: wristState("working", false, true), at: "1" },
            { state: wristState("working", false, false), at: "2" }
        ]);
        expect(order.map((row) => row.state)).toEqual(["waiting", "working", "done"]);
    });

    it("takes the words out of a stream cut anywhere", async () => {
        const events = 'data: {"type":"start"}\n\ndata: {"type":"text-delta","delta":"Hello "}\n\ndata: {"type":"text-delta","delta":"there."}\n\ndata: [DONE]\n\n';
        const source = new ReadableStream<Uint8Array>({
            start(controller) {
                for (let at = 0; at < events.length; at += 7)
                    controller.enqueue(new TextEncoder().encode(events.slice(at, at + 7)));
                controller.close();
            }
        });
        expect(await new Response(source.pipeThrough(textOfStream())).text()).toBe("Hello there.");
    });
});
