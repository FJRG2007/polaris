/** An organization's feature switches hold for embeddings as for chat. */

import { describe, expect, it, vi } from "vitest";

vi.mock("@polaris/db", () => ({ prisma: {} }));
vi.mock("@/lib/api-key-auth", () => ({ authenticateApiKey: async () => null }));
vi.mock("@/lib/agents/session-service", () => ({ nativeSessionForToken: async () => null }));
vi.mock("@/lib/rate-limit-service", () => ({ rateLimit: async () => ({ ok: true, retryAfterMs: 0 }) }));
vi.mock("@/lib/polar/access", () => ({
    polarAccessFor: async () => ({ use: false }),
    polarKeySources: async () => new Map(),
    polarCredentialsFor: async () => []
}));

const { UNRESTRICTED } = await import("@/lib/polar/company/rules");
const { runEmbeddings } = await import("@/lib/polar/compat/embeddings");

const embed = (features: ("chat" | "code" | "media")[], runId?: string) =>
    runEmbeddings(
        { userId: "u1", runId, access: { company: { ...UNRESTRICTED, features } } } as never,
        "text-embedding-3-small",
        ["hello"],
        undefined,
        new AbortController().signal
    );

describe("embeddings and the company's switches", () => {
    it("refuses a key's call once chat is off, and a session's once code is off", async () => {
        expect(await embed(["media"])).toMatchObject({ type: "permission_error" });
        expect(await embed(["code"])).toMatchObject({ type: "permission_error" });
        expect(await embed(["chat"], "run-1")).toMatchObject({ type: "permission_error" });
    });
});
