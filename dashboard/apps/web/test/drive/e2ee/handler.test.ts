/**
 * `/api/drive/e2ee` (`lib/drive/e2ee/handler.ts`). Pinned: 404 while the
 * feature is not served, before anything else is read; only JSON bodies that
 * pass the schema; an administrator viewing as somebody else cannot turn
 * their encryption on or approve an agent for them; and approval is checked
 * against the session the request arrived on.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({
    served: "on" as "on" | "held" | "off",
    user: null as null | { id: string; sessionId: string; viewingAs?: object },
    approvals: [] as Array<{ userId: string; deviceId: string }>
}));

vi.mock("@/lib/audit-service", () => ({ recordAudit: async () => undefined }));
vi.mock("@/lib/session", () => ({ backgroundUser: async () => fake.user }));
vi.mock("@/lib/drive/e2ee/service", () => ({
    driveE2eeServed: async () => fake.served,
    turnOn: async () => null,
    approveGrant: async (approver: { userId: string; deviceId: string }) => {
        fake.approvals.push(approver);
        return "same-device";
    }
}));

const { handleDriveE2ee } = await import("@/lib/drive/e2ee/handler");

const call = (body: unknown, type = "application/json") =>
    handleDriveE2ee(new Request("http://localhost/api/drive/e2ee", { method: "POST", headers: { "content-type": type }, body: JSON.stringify(body) }));

beforeEach(() => {
    fake.served = "on";
    fake.user = { id: "u1", sessionId: "session-a" };
    fake.approvals = [];
});

describe("the encrypted Drive route", () => {
    it("answers 404 while not served, even signed out", async () => {
        fake.served = "off";
        fake.user = null;
        expect((await call({ op: "state" })).status).toBe(404);
    });

    it("refuses a signed-out caller, a body that is not JSON, and an unknown operation", async () => {
        fake.user = null;
        expect((await call({ op: "turn-on" })).status).toBe(401);
        fake.user = { id: "u1", sessionId: "session-a" };
        expect((await call({ op: "turn-on" }, "text/plain")).status).toBe(400);
        expect((await call({ op: "purge-everything" })).status).toBe(400);
        expect((await call({ op: "turn-on" })).status).toBe(200);
    });

    it("refuses an administrator viewing as the account every read and change", async () => {
        fake.user = { id: "u1", sessionId: "session-a", viewingAs: {} };
        expect((await call({ op: "state" })).status).toBe(403);
        expect((await call({ op: "grants" })).status).toBe(403);
        expect((await call({ op: "turn-on" })).status).toBe(403);
        expect((await call({ op: "approve-grant", grantId: "0193b1d2-0000-7000-8000-000000000001", sealedKey: Buffer.alloc(1175).toString("base64url") })).status).toBe(403);
    });

    it("approves as the session the request came on, and reports the refusal", async () => {
        const response = await call({ op: "approve-grant", grantId: "0193b1d2-0000-7000-8000-000000000001", sealedKey: Buffer.alloc(1175).toString("base64url") });
        expect(response.status).toBe(409);
        expect(await response.json()).toEqual({ error: "same-device" });
        expect(fake.approvals).toEqual([{ userId: "u1", deviceId: "session-a" }]);
    });
});
