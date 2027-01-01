/** The addresses applications send through: who is let in, and how a refusal is said. */

import { beforeEach, describe, expect, it, vi } from "vitest";

const send = vi.fn(async () => ({ id: "m", status: "sent", skipped: [] }));
const seen = vi.fn(async () => undefined);
let principal: { userId: string; scopes: string[]; projectId: string | null } | null;
let installed: boolean;

vi.mock("@polaris/config", () => ({ loadEnv: () => ({ POLARIS_MASTER_KEY: "test-master-key" }) }));
vi.mock("@/lib/api-key-auth", () => ({ authenticateApiKey: async () => principal }));
vi.mock("@/lib/api-usage/recorder", () => ({ withKeyUsage: (handler: unknown) => handler }));
vi.mock("@/lib/domain-service", () => ({ appBaseUrl: async () => "https://p.test" }));
vi.mock("@/lib/mcp/acting-user", () => ({
    actingUser: async (id: string) => (id === "gone" ? null : { id, isAdmin: false })
}));
vi.mock("@/lib/rate-limit-service", () => ({ rateLimit: async () => ({ ok: true, retryAfterMs: 0 }) }));
vi.mock("@/lib/mail-server/access", () => ({ MailServerAccessError: class extends Error {} }));
vi.mock("@/lib/mail-server/app-install", () => ({ mailServerAppInstalled: async () => installed }));
vi.mock("@/lib/mail-server/app-mail/senders", () => ({
    callerWithKey: async (key: string) => (key === "pme_good" ? { kind: "project", sender: { id: "s" }, server: {} } : null)
}));
vi.mock("@/lib/mail-server/app-mail/records", () => ({ noteSeen: seen }));
vi.mock("@/lib/mail-server/app-mail/send", () => ({
    sendFromApp: send,
    callerId: () => "caller",
    serversOf: async () => [],
    MailAppRefusal: class extends Error {
        constructor(
            readonly status: number,
            message: string
        ) {
            super(message);
        }
    }
}));

const { POST } = await import("@/app/api/v1/email/route");
const click = await import("@/app/api/email/c/[id]/route");
const { clickPath } = await import("@/lib/mail-server/app-mail/keys");

const mail = { to: "ana@example.com", subject: "Hi", text: "x" };
const post = (token: string | null, body: unknown = mail, headers: Record<string, string> = {}) =>
    POST(
        new Request("https://p.test/api/v1/email", {
            method: "POST",
            headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
            body: typeof body === "string" ? body : JSON.stringify(body)
        }),
        { params: Promise.resolve({}) }
    );

beforeEach(() => {
    send.mockClear();
    seen.mockClear();
    installed = true;
    principal = { userId: "u", scopes: ["mailserver.send"], projectId: null };
});

describe("sending an email", () => {
    it("lets in a project's key and an account's key that may send", async () => {
        expect((await post("pme_good", mail, { "idempotency-key": " order-1 " })).status).toBe(202);
        expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ kind: "project" }), expect.anything(), "order-1");
        expect((await post("plk_x")).status).toBe(202);
        expect(send).toHaveBeenLastCalledWith({ kind: "account", userId: "u", isAdmin: false }, expect.anything(), null);
    });

    it("turns away everybody else", async () => {
        expect((await post("pme_bad")).status).toBe(401);
        principal = { userId: "u", scopes: ["mail.use"], projectId: null };
        expect((await post("plk_x")).status).toBe(403);
        principal = { userId: "u", scopes: ["mailserver.send"], projectId: "p" };
        expect((await post("plk_x")).status).toBe(403);
        principal = { userId: "gone", scopes: ["mailserver.send"], projectId: null };
        expect((await post("plk_x")).status).toBe(401);
        principal = null;
        expect((await post(null)).status).toBe(401);
        installed = false;
        expect((await post("pme_good")).status).toBe(404);
        expect(send).not.toHaveBeenCalled();
    });

    it("says what is wrong with a request, and nothing about a failure inside", async () => {
        const wrong = await post("pme_good", { ...mail, to: "nobody" });
        expect([wrong.status, (await wrong.json()).error]).toEqual([400, "to: Not an email address"]);
        expect((await post("pme_good", "{")).status).toBe(400);
        const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
        send.mockRejectedValueOnce(new Error("connect ECONNREFUSED 10.0.0.4"));
        const failed = await post("pme_good");
        expect(failed.status).toBe(500);
        expect((await failed.json()).error).not.toContain("10.0.0.4");
        quiet.mockRestore();
    });
});

describe("a counted link", () => {
    const id = "01a2c8c7-b390-76a0-ab1e-ce795717f8c4";
    const follow = (path: string, method = "GET") =>
        click.GET(new Request(`https://p.test${path}`, { method }), {
            params: Promise.resolve({ id: id.replaceAll("-", "") })
        });

    it("goes where the email said, and only there", async () => {
        const path = clickPath(id, "https://a.test/?a=1&b=2");
        const went = await follow(path);
        expect([went.status, went.headers.get("location")]).toEqual([302, "https://a.test/?a=1&b=2"]);
        expect(seen).toHaveBeenCalledWith(id, "click");
        expect((await follow(path.replace("a.test", "evil.test"))).status).toBe(404);
        expect((await follow(clickPath(id, "javascript:alert(1)"))).status).toBe(404);
    });

    it("still goes there when it cannot be counted, and a scanner is not a click", async () => {
        const path = clickPath(id, "https://a.test/");
        seen.mockRejectedValueOnce(new Error("database"));
        expect((await follow(path)).status).toBe(302);
        seen.mockClear();
        expect((await follow(path, "HEAD")).status).toBe(302);
        expect(seen).not.toHaveBeenCalled();
    });
});
