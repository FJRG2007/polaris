/**
 * What a chat's credentials look like with the gateway's additions: an
 * owner's round-robin turns their keys over call after call (even when only
 * the first is asked for), and a keyless provider the administrator switched
 * on answers after every stored key, as the deployment's.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    own: [] as Array<{ id: string; provider: string }>,
    strategies: [] as Array<{ userId: string | null; provider: string; strategy: string }>,
    settings: new Map<string, string>()
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        userModelKey: {
            findMany: vi.fn(async ({ where }: { where?: { userId?: string | null } } = {}) =>
                (where?.userId ? state.own : []).map((row) => ({
                    ...row,
                    config: "{}",
                    name: row.id,
                    limits: "{}",
                    coolingUntil: null,
                    coolingReason: null,
                    expiresAt: null,
                    encryptedSecret: Buffer.from(row.id),
                    secretNonce: Buffer.from("n"),
                    secretKeyId: "k"
                }))
            ),
            updateMany: vi.fn(async () => ({ count: 0 }))
        },
        modelKeyStrategy: {
            findMany: vi.fn(async ({ where }: { where: { userId: string | null } }) =>
                state.strategies.filter((row) => row.userId === where.userId)
            )
        },
        polarUsage: { groupBy: vi.fn(async () => []) }
    }
}));
vi.mock("@polaris/config", () => ({ loadEnv: () => ({ POLARIS_MASTER_KEY: "test" }) }));
vi.mock("@polaris/storage", () => ({
    encryptSecret: (value: string) => ({ ciphertext: Buffer.from(value), nonce: Buffer.from("n"), keyId: "k" }),
    decryptSecret: (blob: { ciphertext: Buffer }) => `secret-of-${blob.ciphertext.toString()}`,
    CredentialDecryptError: class extends Error {},
    secretFingerprint: (value: string) => `fp-${value}`
}));
vi.mock("@/lib/setting-store", () => ({
    getSetting: async (key: string) => state.settings.get(key) ?? null,
    setSetting: async () => undefined
}));

const keys = await import("@/lib/agents/model-keys");
const strategy = await import("@/lib/agents/key-strategy");
const keyless = await import("@/lib/polar/keyless");
const { resetTurns } = await import("@/lib/polar/router/distribution");

beforeEach(() => {
    state.own = [
        { id: "a", provider: "groq" },
        { id: "b", provider: "groq" },
        { id: "c", provider: "groq" }
    ];
    state.strategies = [];
    // Sharing off: only the person's own keys and the keyless providers.
    state.settings = new Map([["agents.keys.shareInstance", "off"]]);
    strategy.resetKeyStrategies();
    keyless.resetKeyless();
    resetTurns();
});

const ids = (found: Array<{ keyId?: string; provider: string }>) => found.map((one) => one.keyId ?? `keyless:${one.provider}`);

describe("a person's round-robin", () => {
    it("keeps the order on failover", async () => {
        expect(ids(await keys.chatCredentialsFor("u1", "groq"))).toEqual(["a", "b", "c"]);
        expect(ids(await keys.chatCredentialsFor("u1", "groq", null, 1))).toEqual(["a"]);
    });

    it("starts each call on the next key, even when only one is asked for", async () => {
        state.strategies = [{ userId: "u1", provider: "groq", strategy: "round_robin" }];
        expect(ids(await keys.chatCredentialsFor("u1", "groq", null, 1))).toEqual(["a"]);
        expect(ids(await keys.chatCredentialsFor("u1", "groq", null, 1))).toEqual(["b"]);
        expect(ids(await keys.chatCredentialsFor("u1", "groq"))).toEqual(["c", "a", "b"]);
    });
});

describe("keyless providers", () => {
    it("answer only once switched on, after every stored key, as the deployment's", async () => {
        state.own.push({ id: "own-llm7", provider: "llm7" });
        expect(ids(await keys.chatCredentialsFor("u1", "llm7"))).toEqual(["own-llm7"]);
        state.settings.set("polar.keyless.enabled", '["llm7"]');
        keyless.resetKeyless();
        const found = await keys.chatCredentialsFor("u1", "llm7");
        expect(ids(found)).toEqual(["own-llm7", "keyless:llm7"]);
        expect(found[1]).toMatchObject({ source: "instance", secret: "" });
        // Paying with one's own key only leaves the keyless one out.
        expect(ids(await keys.chatCredentialsFor("u1", "llm7", "own"))).toEqual(["own-llm7"]);
    });

    it("cover a provider nobody holds a key for", async () => {
        state.settings.set("polar.keyless.enabled", '["aihorde"]');
        keyless.resetKeyless();
        expect((await keys.keySourcesFor("u1")).get("aihorde")).toBe("instance");
        const found = await keys.chatCredentialsFor("u1", "aihorde");
        expect(found).toEqual([{ provider: "aihorde", source: "instance", secret: "0000000000", baseUrl: null, gatewayModel: null }]);
    });
});
