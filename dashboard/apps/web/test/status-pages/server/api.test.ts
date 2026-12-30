/**
 * The management API's gate and the outgoing webhooks' signature and retries.
 */

import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const prisma = vi.hoisted(() => ({
    statusPage: { findMany: vi.fn() },
    statusWebhook: { findMany: vi.fn(), updateMany: vi.fn() },
    statusHookDelivery: { findMany: vi.fn(), updateMany: vi.fn(), createMany: vi.fn() }
}));
const calls = vi.hoisted(() => ({ key: vi.fn(), request: vi.fn() }));
vi.mock("@polaris/db", () => ({ prisma }));
vi.mock("@polaris/app-host", () => ({
    host: {
        apiKeyAuth: { authenticateApiKey: calls.key },
        rateLimitService: { rateLimit: async () => ({ ok: true }) },
        safeFetch: { configuredRequest: calls.request }
    }
}));

import { handleApi } from "@polaris-app/status-pages/src/lib/api";
import { deliverHooks } from "@polaris-app/status-pages/src/lib/webhooks";
import { retryDelayMs, webhookInput } from "@polaris-app/status-pages/src/model/hooks";

const request = (method = "GET", body?: string) =>
    new Request("https://polaris.test/api/status-pages/v1/pages", { method, body });

describe("management API", () => {
    beforeEach(() => vi.clearAllMocks());

    it("needs a key with the status scope", async () => {
        calls.key.mockResolvedValue(null);
        expect((await handleApi(request(), ["pages"])).status).toBe(401);
        calls.key.mockResolvedValue({ keyId: "k", userId: "u", scopes: ["chat.use"] });
        expect((await handleApi(request(), ["pages"])).status).toBe(403);
        expect(prisma.statusPage.findMany).not.toHaveBeenCalled();
    });

    it("lists pages, and names what is wrong with a body", async () => {
        calls.key.mockResolvedValue({ keyId: "k", userId: "u", scopes: ["status.manage"] });
        prisma.statusPage.findMany.mockResolvedValue([]);
        expect(await (await handleApi(request(), ["pages"])).json()).toEqual({ items: [] });
        const answer = await handleApi(request("POST", '{"slug":"a"}'), ["pages"]);
        expect(answer.status).toBe(422);
        expect((await answer.json()).fields).toContain("title");
        expect((await handleApi(request("POST", "nope"), ["pages"])).status).toBe(422);
        expect((await handleApi(request(), ["else"])).status).toBe(404);
    });
});

describe("webhooks", () => {
    beforeEach(() => vi.clearAllMocks());

    it("takes web addresses and at least one event", () => {
        const base = { pageId: "01900000-0000-7000-8000-000000000001" };
        const events = ["incident.created"];
        expect(webhookInput.safeParse({ ...base, url: "ftp://x.test", events }).success).toBe(false);
        expect(webhookInput.safeParse({ ...base, url: "https://x.test", events: [] }).success)
            .toBe(false);
    });

    it("signs the body and leaves a failure to be tried again later", async () => {
        const now = new Date("2026-03-10T12:00:00Z");
        prisma.statusHookDelivery.findMany.mockResolvedValue([
            {
                id: "d1",
                body: '{"a":1}',
                attempts: 0,
                nextAt: now,
                webhook: { id: "w1", url: "https://x.test", secret: "s" }
            }
        ]);
        prisma.statusHookDelivery.updateMany.mockResolvedValue({ count: 1 });
        calls.request.mockResolvedValue({ ok: false, status: 500 });
        await deliverHooks(now);
        const signature = `sha256=${createHmac("sha256", "s").update('{"a":1}').digest("hex")}`;
        expect(calls.request.mock.calls[0]![1].headers["x-polaris-signature"]).toBe(signature);
        // Claimed with a later next try, and not marked done.
        expect(prisma.statusHookDelivery.updateMany).toHaveBeenCalledTimes(1);
        expect(prisma.statusHookDelivery.updateMany.mock.calls[0]![0].data.nextAt).toEqual(
            new Date(now.getTime() + retryDelayMs(1))
        );
        expect(prisma.statusWebhook.updateMany.mock.calls[0]![0].data.lastError).toBe("HTTP 500");
    });
});
