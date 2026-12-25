/**
 * A rename-only save of a stored sign-in: the name is written and the
 * credential is left as it was.
 */

import { describe, expect, it, vi } from "vitest";

const writes = vi.hoisted(() => [] as Array<Record<string, unknown>>);

vi.mock("@polaris/db", () => ({
    prisma: {
        userModelKey: {
            findMany: async () => [],
            findFirst: async () => ({ provider: "signin-codex-chatgpt-auth", config: "{}" }),
            update: async ({ data }: { data: Record<string, unknown> }) => void writes.push(data)
        }
    }
}));
vi.mock("@/lib/audit-service", () => ({ recordAudit: async () => undefined }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));

const { editKey } = await import("@/lib/agents/model-key-actions");

describe("renaming a stored sign-in", () => {
    it("writes the new name and nothing about the secret", async () => {
        const result = await editKey(
            { owner: "user-1", actorId: "user-1", path: "/polar/settings", audit: "account" },
            { id: "0190a3c2-7a3e-7000-8000-000000000001", name: "ChatGPT-Admin", expiresAt: null }
        );
        expect(result).toEqual({});
        expect(writes).toEqual([{ name: "ChatGPT-Admin", expiresAt: null, expiryNotice: "" }]);
    });
});
