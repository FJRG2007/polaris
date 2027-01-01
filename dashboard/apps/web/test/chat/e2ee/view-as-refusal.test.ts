/**
 * An administrator viewing as somebody (VULN-0067): no end-to-end encryption
 * route answers in that account's name, and the page opens no device for it.
 * The account's own session is answered as before.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { mlsBody } from "@/lib/chat/e2ee/schemas";

const fake = vi.hoisted(() => ({
    user: null as null | { id: string; sessionId: string; viewingAs?: object },
    registered: [] as string[],
    opened: [] as string[]
}));

vi.mock("@/lib/session", () => ({ backgroundUser: async () => fake.user }));
// Reached by the key routes' imports only; it reads the deployment's environment.
vi.mock("@/lib/auth", () => ({}));
vi.mock("@/lib/rate-limit-service", () => ({ rateLimit: async () => ({ ok: true }) }));
vi.mock("@/lib/chat/e2ee/flag", () => ({ sealedChatServed: async () => true, chatE2eeState: async () => "on", sealingAllowed: async () => true, passwordLockEnabled: () => true }));
vi.mock("@/lib/chat/e2ee/mls-delivery", () => ({
    registerDevice: async (userId: string) => void fake.registered.push(userId),
    heldKeyPackages: async () => 0,
    MlsDeliveryRefusal: class extends Error {}
}));
vi.mock("@/lib/drive/e2ee/service", () => ({ accountKeysServed: async () => true, driveE2eeServed: async () => "on" }));
vi.mock("@/lib/chat/e2ee/mls-browser", () => ({
    openBrowserDevice: async (userId: string) => {
        fake.opened.push(userId);
        throw new Error("no device in this test");
    }
}));

const { handleMls } = await import("@/lib/chat/e2ee/mls-handler");
const { handleKeys } = await import("@/lib/chat/e2ee/handlers");
const { handleKeyLog } = await import("@/lib/chat/e2ee/key-log-handler");
const sealedLasts = await import("@/app/api/chat/sealed-lasts/route");
const sealedMentions = await import("@/app/api/chat/sealed-mentions/route");
const sealedChat = await import("@/lib/chat/e2ee/sealed-chat");

const ALICE = "11111111-1111-4111-8111-111111111111";
const post = (handle: (request: Request) => Promise<Response>, body: unknown) =>
    handle(new Request("http://x/api", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));

const register = { op: "register-device", device: "device-a", signatureKey: Buffer.alloc(32, 7).toString("base64url"), e2eeVersion: 1, ciphersuite: 0x004f };

beforeEach(() => {
    fake.user = { id: ALICE, sessionId: "session-a" };
    fake.registered = [];
    fake.opened = [];
    vi.unstubAllGlobals();
});

describe("a view as another account", () => {
    beforeEach(() => void (fake.user = { id: ALICE, sessionId: "admin-session", viewingAs: { mode: "user" } }));

    it("is refused every MLS op", async () => {
        const ops = mlsBody.options.map((option) => option.shape.op.value);
        expect(ops.length).toBeGreaterThan(20);
        for (const op of ops) expect((await post(handleMls, { ...register, op })).status, op).toBe(403);
        expect(fake.registered).toEqual([]);
    });

    it("is refused the account keys, the key log and the sealed routes", async () => {
        for (const op of ["state", "create-account-key", "put-recovery-code", "recovery-code-envelope", "generations", "handover-pending"])
            expect((await post(handleKeys, { op })).status, op).toBe(403);
        expect((await post(handleKeyLog, { op: "own" })).status).toBe(403);
        expect((await post(sealedLasts.POST, { lasts: [] })).status).toBe(403);
        expect((await post(sealedMentions.POST, {})).status).toBe(403);
    });

    it("opens no device in the page", async () => {
        vi.stubGlobal("document", { querySelector: () => ({}) });
        sealedChat.configureSealedChat(ALICE);
        sealedChat.prepareSealedDevice();
        await sealedChat.joinSealedOnOpen("22222222-2222-4222-8222-222222222222");
        expect(sealedChat.sealedChatActive()).toBe(false);
        expect(fake.opened).toEqual([]);
    });
});

describe("the account's own session", () => {
    it("registers its device", async () => {
        expect((await post(handleMls, register)).status).toBe(200);
        expect(fake.registered).toEqual([ALICE]);
    });

    it("has sealed chat on in its page", () => {
        vi.stubGlobal("document", { querySelector: () => null });
        sealedChat.configureSealedChat(ALICE);
        expect(sealedChat.sealedChatActive()).toBe(true);
        sealedChat.configureSealedChat(null);
    });
});
