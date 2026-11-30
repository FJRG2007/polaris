/**
 * The public invoice request (`/api/hospitality/invoice`): limited per address
 * before anything is read, the receipt token and the customer's data checked
 * before the database is asked, the invoice's page in the answer (the same one
 * for a second request), a refusal said in the reader's words, never cached,
 * and nothing internal in a failure.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    allowed: true,
    rateLimit: vi.fn(),
    requestInvoice: vi.fn()
}));

class Refusal extends Error {
    constructor(readonly key: string, readonly values?: Record<string, string>) {
        super(key);
    }
}

vi.mock("@polaris/app-host", () => ({
    host: { requestContext: { clientIp: vi.fn(async () => "203.0.113.7") }, rateLimitService: { rateLimit: state.rateLimit } }
}));
vi.mock("@polaris-app/hospitality/src/lib/i18n", () => ({ hospitalityT: async () => (key: string) => `t:${key}` }));
vi.mock("@polaris-app/hospitality/src/lib/outcome", () => ({ HospitalityRefusal: Refusal }));
vi.mock("@polaris-app/hospitality/src/lib/invoices", () => ({ requestInvoice: state.requestInvoice }));

const { POST } = await import("@polaris-app/hospitality/src/routes/api/hospitality/invoice/route");

const TOKEN = "abcdefghijklmnopqrstuvwxyz012345";
const customer = { name: "Acme SL", taxId: "B12345674", address: "Calle Mayor 1", postcode: "28013", city: "Madrid", country: "ES" };

function post(body: unknown): Request {
    return new Request("https://polaris.example.test/api/hospitality/invoice", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
}

beforeEach(() => {
    state.allowed = true;
    state.rateLimit.mockReset();
    state.rateLimit.mockImplementation(async () => ({ ok: state.allowed }));
    state.requestInvoice.mockReset();
});

describe("public invoice request", () => {
    it("issues the invoice and answers its page, uncached", async () => {
        state.requestInvoice.mockResolvedValue({ number: "F2026-000001", token: "T".repeat(32) });
        const answer = await POST(post({ token: TOKEN, customer }));
        expect(answer.status).toBe(200);
        expect(answer.headers.get("cache-control")).toBe("no-store");
        await expect(answer.json()).resolves.toEqual({ number: "F2026-000001", page: `/hospitality-link/f/${"T".repeat(32)}` });
        expect(state.requestInvoice).toHaveBeenCalledWith(TOKEN, expect.objectContaining({ taxId: "B12345674", country: "ES" }));
        expect(state.rateLimit).toHaveBeenCalledWith("hospitality.invoice:203.0.113.7", expect.any(Number), 60_000);
    });

    it("waits an address that asked too often, before reading anything", async () => {
        state.allowed = false;
        const answer = await POST(post({ token: TOKEN, customer }));
        expect(answer.status).toBe(429);
        expect(answer.headers.get("retry-after")).toBe("60");
        expect(state.requestInvoice).not.toHaveBeenCalled();
    });

    it("refuses a bad token or a tax id that fails its check without asking the database", async () => {
        expect((await POST(post({ token: "../etc", customer }))).status).toBe(400);
        expect((await POST(post({ token: TOKEN, customer: { ...customer, taxId: "B12345675" } }))).status).toBe(400);
        expect((await POST(new Request("https://polaris.example.test/api/hospitality/invoice", { method: "POST", body: "{" }))).status).toBe(400);
        expect(state.requestInvoice).not.toHaveBeenCalled();
    });

    it("says a refusal in the reader's words: past the window, or a link that opens nothing", async () => {
        state.requestInvoice.mockRejectedValueOnce(new Refusal("invoice.closed"));
        const late = await POST(post({ token: TOKEN, customer }));
        expect(late.status).toBe(409);
        await expect(late.json()).resolves.toEqual({ error: "t:invoice.closed" });
        state.requestInvoice.mockRejectedValueOnce(new Refusal("invoice.gone"));
        expect((await POST(post({ token: TOKEN, customer }))).status).toBe(404);
    });

    it("never shows what failed inside", async () => {
        const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
        state.requestInvoice.mockRejectedValueOnce(new Error("connect ECONNREFUSED 10.0.0.5:5432"));
        const answer = await POST(post({ token: TOKEN, customer }));
        expect(answer.status).toBe(500);
        await expect(answer.json()).resolves.toEqual({ error: "t:invoice.request.failed" });
        quiet.mockRestore();
    });
});
