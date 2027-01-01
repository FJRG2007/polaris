// @vitest-environment node
/**
 * A pipeline's signed identity, exchanged for a short-lived key: who gets one, and
 * everything that must not - another project's token, a fork's code, a name somebody
 * else took, a key that is not the server's.
 */

import { createSign, generateKeyPairSync } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const PROJECT = "0190a1b2-0000-7000-8000-000000000001";
const OTHER = "0190a1b2-0000-7000-8000-000000000002";
const GITHUB = "https://token.actions.githubusercontent.com";

const state = vi.hoisted(() => ({
    rules: [] as Record<string, unknown>[],
    asked: [] as { address: string; allowPrivate: boolean }[],
    issued: [] as { userId: string; input: Record<string, unknown>; options: unknown }[],
    answers: {} as Record<string, unknown>
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        deployCiRule: {
            findMany: async ({ where }: { where: { projectId: string; issuer: string } }) =>
                state.rules.filter(
                    (rule) => rule.projectId === where.projectId && rule.issuer === where.issuer
                ),
            updateMany: async ({ where, data }: { where: { id: string }; data: object }) => {
                Object.assign(state.rules.find((rule) => rule.id === where.id)!, data);
                return { count: 1 };
            }
        },
        apiKey: { deleteMany: async () => ({ count: 0 }) }
    }
}));
vi.mock("@polaris/auth", () => ({
    createApiKey: async (userId: string, input: Record<string, unknown>, options: unknown) => {
        state.issued.push({ userId, input, options });
        return { id: "k", prefix: "plk_x", secret: "plk_x.secret" };
    }
}));
vi.mock("@/lib/deploy-audit", () => ({ recordDeployAudit: async () => undefined }));
vi.mock("@/lib/safe-fetch", () => ({
    configuredRequest: async (address: string, _: unknown, options: { allowPrivate: boolean }) => {
        state.asked.push({ address, ...options });
        const body = state.answers[address];
        return body ? Response.json(body) : new Response("", { status: 404 });
    },
    readCapped: async (response: Response) => new Uint8Array(await response.arrayBuffer())
}));

const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const stranger = generateKeyPairSync("rsa", { modulusLength: 2048 });
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

function signed(claims: Record<string, unknown>, key = privateKey, header: object = {}): string {
    const now = Math.floor(Date.now() / 1000);
    const head = encode({ alg: "RS256", kid: "one", ...header });
    const body = encode({
        iss: GITHUB,
        aud: `polaris-deploy:${PROJECT}`,
        exp: now + 300,
        nbf: now - 5,
        ref: "refs/heads/main",
        event_name: "push",
        repository: "Acme/Shop",
        repository_id: "77",
        ...claims
    });
    const signature = createSign("RSA-SHA256").update(`${head}.${body}`).sign(key);
    return `${head}.${body}.${signature.toString("base64url")}`;
}

function trust(rule: Record<string, unknown> = {}): Record<string, unknown> {
    const row = {
        id: `r${state.rules.length}`,
        projectId: PROJECT,
        userId: "maker",
        provider: "github",
        issuer: GITHUB,
        repository: "acme/shop",
        repositoryId: null,
        branch: "",
        environment: "",
        user: { isAdmin: false },
        project: { orgId: null },
        ...rule
    };
    state.rules.push(row);
    return row;
}

function publish(issuer: string, jwks = `${issuer}/keys`, named = issuer): void {
    state.answers[`${issuer}/.well-known/openid-configuration`] = { issuer: named, jwks_uri: jwks };
    state.answers[jwks] = { keys: [{ ...publicKey.export({ format: "jwk" }), kid: "one" }] };
}

/** A module of its own per test, so no test reads the keys another one kept. */
async function exchange(token: string) {
    return (await import("@/lib/deploy/ci/exchange")).exchangeCiIdentity(token);
}

beforeEach(() => {
    vi.resetModules();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    Object.assign(state, { rules: [], asked: [], issued: [], answers: {} });
    publish(GITHUB);
});

describe("a trusted repository", () => {
    it("gets a key of whoever trusted it, for this project and half an hour", async () => {
        const rule = trust();
        const given = await exchange(signed({}));
        expect(given).toMatchObject({ token: "plk_x.secret", projectId: PROJECT });
        const lasts = Date.parse(given.expiresAt) - Date.now();
        expect(lasts).toBeGreaterThan(29 * 60_000);
        expect(lasts).toBeLessThanOrEqual(30 * 60_000);
        expect(state.issued[0]).toMatchObject({
            userId: "maker",
            input: { scopes: ["deploy.read", "deploy.manage"] },
            options: { ci: { ruleId: "r0", projectId: PROJECT } }
        });
        expect(rule).toMatchObject({ repositoryId: "77", lastRef: "refs/heads/main" });
    });

    it("is still known after it is renamed, and is not whoever takes its old name", async () => {
        const rule = trust({ repositoryId: "77" });
        await exchange(signed({ repository: "acme/store" }));
        expect(rule.repository).toBe("acme/store");
        await expect(exchange(signed({ repository: "acme/store", repository_id: "78" }))).rejects.toThrow(
            /another one has its name/
        );
        expect(state.issued).toHaveLength(1);
    });

    it("is held to its branch and its environment", async () => {
        trust({ branch: "main", environment: "Production" });
        await exchange(signed({ environment: "production" }));
        for (const claims of [
            { environment: "production", ref: "refs/heads/dev" },
            { environment: "production", ref: "refs/tags/main" },
            { environment: "production", ref: "refs/pull/3/merge" },
            { environment: "staging" },
            {}
        ])
            await expect(exchange(signed(claims))).rejects.toThrow(/not on this branch or environment/);
        expect(state.issued).toHaveLength(1);
    });

    it("cannot deploy from a pipeline that runs a fork's code", async () => {
        trust();
        await expect(exchange(signed({ event_name: "pull_request_target" }))).rejects.toThrow(/fork/);
        const gitlab = "https://git.example.com";
        publish(gitlab);
        trust({ provider: "gitlab", issuer: gitlab });
        const job = { iss: gitlab, project_path: "acme/shop", project_id: "5", ref: "main", ref_type: "branch" };
        await expect(exchange(signed({ ...job, source_project_path: "mallory/shop" }))).rejects.toThrow(
            /fork/
        );
        await exchange(signed({ ...job, job_project_path: "acme/shop" }));
        expect(state.issued).toHaveLength(1);
    });
});

describe("what is refused", () => {
    it("everybody this project does not trust", async () => {
        trust();
        await expect(exchange(signed({ repository: "mallory/shop" }))).rejects.toMatchObject({ status: 403 });
    });

    it("a token for somebody else, an old one, or one the server did not sign", async () => {
        trust();
        const past = Math.floor(Date.now() / 1000) - 10;
        const unsigned = `${encode({ alg: "none", kid: "one" })}.${signed({}).split(".")[1]}.x`;
        for (const token of [
            "nonsense",
            unsigned,
            signed({ aud: "https://github.com/acme" }),
            signed({ aud: `polaris-deploy:${OTHER}` }),
            signed({ exp: past }),
            signed({ exp: undefined }),
            signed({}, stranger.privateKey),
            signed({}, privateKey, { kid: "two" }),
            signed({ repository_id: undefined })
        ])
            await expect(exchange(token)).rejects.toMatchObject({ status: 401 });
        expect(state.issued).toHaveLength(0);
    });

    it("a server no rule names, without asking it anything", async () => {
        trust();
        publish("https://evil.example.com");
        await expect(exchange(signed({ iss: "https://evil.example.com" }))).rejects.toMatchObject({
            status: 401
        });
        expect(state.asked).toEqual([]);
    });

    it("keys published from another place, or in another's name", async () => {
        const base = "https://git.example.com";
        trust({ provider: "gitlab", issuer: base });
        publish(base, "https://evil.example.com/keys");
        await expect(exchange(signed({ iss: base }))).rejects.toMatchObject({ status: 502 });
        publish(base, `${base}/keys`, GITHUB);
        await expect(exchange(signed({ iss: base }))).rejects.toMatchObject({ status: 502 });
    });
});

it("reads the keys once, and not again at once for a name they do not have", async () => {
    trust();
    const { exchangeCiIdentity } = await import("@/lib/deploy/ci/exchange");
    await exchangeCiIdentity(signed({}));
    await exchangeCiIdentity(signed({}));
    await exchangeCiIdentity(signed({}, privateKey, { kid: "two" })).catch(() => undefined);
    expect(state.asked).toHaveLength(2);
    expect(state.asked.every((one) => !one.allowPrivate)).toBe(true);
});
