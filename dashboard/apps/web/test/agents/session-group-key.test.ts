/**
 * The key a Code session started on a model group calls with: good for that
 * session and that group, and only while the session is live.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const row = vi.hoisted(() => ({ current: null as Record<string, unknown> | null }));

vi.mock("@polaris/db", () => ({ prisma: { agentSession: { findUnique: async () => row.current } } }));
vi.mock("@polaris/config", () => ({ loadEnv: () => ({ POLARIS_AUTH_SECRET: "test-secret-value-for-signing" }) }));

const keys = await import("@/lib/agents/session-group-key");

const live = { state: "working", startedById: "owner", modelProvider: "group", model: "g1" };

beforeEach(() => {
    row.current = { ...live };
});

describe("a group session's key", () => {
    it("names the owner and the one group it may call", async () => {
        const token = keys.sessionGroupToken("s1");
        expect(await keys.sessionForGroupToken(token)).toEqual({
            sessionId: "s1",
            userId: "owner",
            model: "group/g1"
        });
    });

    it("is refused when altered, ended or not on a group", async () => {
        const token = keys.sessionGroupToken("s1");
        expect(await keys.sessionForGroupToken(token.replace("s1", "s2"))).toBeNull();
        row.current = { ...live, state: "failed" };
        expect(await keys.sessionForGroupToken(token)).toBeNull();
        row.current = { ...live, modelProvider: "anthropic" };
        expect(await keys.sessionForGroupToken(token)).toBeNull();
        row.current = null;
        expect(await keys.sessionForGroupToken(token)).toBeNull();
    });
});
