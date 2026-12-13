/**
 * The look an administrator starts from the Custom choice: refused to anybody
 * else, validated and normalized before anything is asked, rate limited per
 * administrator, and the key typed for it never written to a log.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = { admin: true, limited: false };
const discover = vi.fn();

vi.mock("@/lib/session", () => ({
    requireAdmin: async () => {
        if (!state.admin) throw new Error("NEXT_REDIRECT");
        return { id: "00000000-0000-7000-8000-000000000001", isAdmin: true };
    }
}));
vi.mock("@/lib/rate-limit-service", () => ({
    rateLimit: async (key: string) => ({
        ok: !state.limited && key.startsWith("provider-discovery:"),
        retryAfterMs: 0
    })
}));
vi.mock("@/lib/integrations/provider-discovery", () => ({ discoverProvider: discover }));
vi.mock("@/lib/audit-service", () => ({ recordAudit: async () => undefined }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/integrations/provider-catalog", () => ({}));
vi.mock("@/lib/agents/model-key-actions", () => ({}));
vi.mock("@/lib/agents/model-key-providers", () => ({ providerRow: () => ({}) }));

const { discoverCustomProviderAction } =
    await import("@/app/(app)/admin/apps/[appId]/settings/_polar/providers/actions");

beforeEach(() => {
    state.admin = true;
    state.limited = false;
    discover.mockReset();
    discover.mockResolvedValue({ state: "unreachable", probes: 1 });
});

describe("discoverCustomProviderAction", () => {
    it("is refused to anybody who is not an administrator", async () => {
        state.admin = false;
        await expect(discoverCustomProviderAction({ baseUrl: "api.acme.example" })).rejects.toThrow(
            "NEXT_REDIRECT"
        );
        expect(discover).not.toHaveBeenCalled();
    });

    it("looks at the normalized address, with the key typed", async () => {
        const result = await discoverCustomProviderAction({
            baseUrl: " API.acme.example/v1/chat/completions ",
            key: " sk-1 "
        });
        expect(result).toEqual({
            ok: true,
            discovery: { state: "unreachable", probes: 1 },
            baseUrl: "https://api.acme.example/v1"
        });
        expect(discover).toHaveBeenCalledWith("https://api.acme.example/v1", "sk-1");
    });

    it("refuses a private or malformed address before asking anything", async () => {
        for (const baseUrl of [
            "localhost:11434",
            "https://192.168.1.2/v1",
            "http://api.acme.example",
            "",
            42
        ])
            expect(await discoverCustomProviderAction({ baseUrl })).toEqual({
                ok: false,
                reason: "invalid"
            });
        expect(discover).not.toHaveBeenCalled();
    });

    it("is rate limited per administrator", async () => {
        state.limited = true;
        expect(await discoverCustomProviderAction({ baseUrl: "api.acme.example" })).toEqual({
            ok: false,
            reason: "limited"
        });
        expect(discover).not.toHaveBeenCalled();
    });

    it("never logs the key when the look fails", async () => {
        const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
        discover.mockRejectedValue(new Error("boom sk-secret-123"));
        expect(
            await discoverCustomProviderAction({
                baseUrl: "api.acme.example",
                key: "sk-secret-123"
            })
        ).toEqual({
            ok: false,
            reason: "failed"
        });
        expect(JSON.stringify(errors.mock.calls)).not.toContain("sk-secret-123");
        errors.mockRestore();
    });
});
