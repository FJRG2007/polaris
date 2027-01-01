// @vitest-environment node

/**
 * Reading a secret manager: what each one is asked, what its answer becomes, and what is
 * said when it refuses. And the rules on a saved secret, a name and a field.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const asked = vi.hoisted(() => ({
    calls: [] as { url: string; init: Record<string, unknown>; allowPrivate: boolean }[],
    answers: [] as { status?: number; body: unknown }[]
}));

vi.mock("@/lib/safe-fetch", async (original) => ({
    ...(await original<typeof import("@/lib/safe-fetch")>()),
    configuredRequest: async (
        url: string,
        init: Record<string, unknown>,
        options: { allowPrivate: boolean }
    ) => {
        asked.calls.push({ url, init, allowPrivate: options.allowPrivate });
        const next = asked.answers.shift();
        if (!next) throw new Error("nobody there");
        return new Response(JSON.stringify(next.body), { status: next.status ?? 200 });
    }
}));

const { readSource } = await import("@/lib/deploy/secret-sources/read");
const form = await import("@/lib/deploy/secret-sources/form");

const how = { allowPrivate: false };
const headers = (at: number) => asked.calls[at]!.init.headers as Record<string, string>;

beforeEach(() => {
    asked.calls.length = 0;
    asked.answers.length = 0;
});

describe("what each one is asked", () => {
    it("reads a whole config with its token, without the three that name it", async () => {
        asked.answers.push({ body: { DB_URL: "postgres://x", DOPPLER_CONFIG: "prd" } });
        expect(await readSource("doppler", { secret: "test-token" }, how)).toEqual([["DB_URL", "postgres://x"]]);
        expect(headers(0).authorization).toBe("Bearer test-token");
    });

    it("signs in first, and a folder's own value wins over an imported one", async () => {
        asked.answers.push(
            { body: { accessToken: "short-lived" } },
            {
                body: {
                    secrets: [{ secretKey: "A", secretValue: "own" }],
                    imports: [{ secrets: [{ secretKey: "A", secretValue: "imported" }] }]
                }
            }
        );
        const values = {
            address: "https://secrets.example.com",
            clientId: "id",
            secret: "test-secret",
            project: "p 1",
            environment: "prod",
            path: "a/b"
        };
        expect(new Map(await readSource("infisical", values, how)).get("A")).toBe("own");
        const url = new URL(asked.calls[1]!.url);
        expect(Object.fromEntries(url.searchParams)).toEqual({
            projectId: "p 1",
            environment: "prod",
            secretPath: "/a/b"
        });
        expect(headers(1).authorization).toBe("Bearer short-lived");
    });

    it("never takes a hidden value for a real one", async () => {
        asked.answers.push(
            { body: { accessToken: "t" } },
            { body: { secrets: [{ secretKey: "A", secretValue: "<hidden>", secretValueHidden: true }] } }
        );
        await expect(
            readSource("infisical", { address: "https://secrets.example.com" }, how)
        ).rejects.toMatchObject({ problem: "denied" });
    });

    it("reads both versions of a key/value engine", async () => {
        const values = {
            address: "https://vault.example.com",
            secret: "test-token",
            mount: "secret",
            path: "apps/my shop",
            namespace: "team"
        };
        asked.answers.push({ body: { data: { data: { PORT: 80, ON: true, NONE: null } } } });
        expect(await readSource("vault", values, how)).toEqual([
            ["PORT", "80"],
            ["ON", "true"]
        ]);
        expect(asked.calls[0]!.url).toBe("https://vault.example.com/v1/secret/data/apps/my%20shop");
        expect(headers(0)).toMatchObject({ "x-vault-token": "test-token", "x-vault-namespace": "team" });
        asked.answers.push({ status: 404, body: { errors: [] } }, { body: { data: { A: "1" } } });
        expect(await readSource("vault", values, how)).toEqual([["A", "1"]]);
    });

    it("says why the first address refused when the second does too", async () => {
        const values = { address: "https://vault.example.com", secret: "t", mount: "m", path: "p" };
        asked.answers.push({ status: 403, body: {} }, { status: 404, body: {} });
        await expect(readSource("vault", values, how)).rejects.toMatchObject({ problem: "denied" });
    });

    it("finds an item by name, and a quote in the name stays in the name", async () => {
        asked.answers.push(
            { body: [{ id: "v1" }] },
            { body: [{ id: "i1" }] },
            { body: { fields: [{ label: "password", value: "x" }, { label: "empty" }, { label: "notes", value: "n", purpose: "NOTES" }] } }
        );
        const values = { address: "https://connect.example.com", secret: "t", vaultName: 'Our "own"', item: "Shop" };
        expect(await readSource("onepassword", values, how)).toEqual([["password", "x"]]);
        expect(new URL(asked.calls[0]!.url).searchParams.get("filter")).toBe('name eq "Our \\"own\\""');
    });

    it("reads a secret of several values, or of one by its own name", async () => {
        const values = { region: "eu-west-1", clientId: "AKIAEXAMPLE", secret: "test", item: "arn:aws:x" };
        asked.answers.push(
            { body: { Name: "prod/db", SecretString: '{"USER":"u"}' } },
            { body: { Name: "prod/api-key", SecretString: "plain" } },
            { status: 400, body: { __type: "ResourceNotFoundException" } }
        );
        expect(await readSource("aws", values, how)).toEqual([["USER", "u"]]);
        expect(await readSource("aws", values, how)).toEqual([["api-key", "plain"]]);
        await expect(readSource("aws", values, how)).rejects.toMatchObject({ problem: "missing" });
        expect(asked.calls[0]!.url).toMatch(/^https:\/\/secretsmanager\.eu-west-1\.amazonaws\.com/);
    });

    it("only reaches a private network for who may", async () => {
        const values = { address: "http://vault.internal", secret: "t", mount: "m", path: "p" };
        asked.answers.push({ body: { data: { data: {} } } });
        await readSource("vault", values, { allowPrivate: true });
        expect(asked.calls[0]!.allowPrivate).toBe(true);
        await expect(readSource("vault", values, how)).rejects.toMatchObject({ problem: "unreachable" });
        expect(asked.calls.at(-1)!.allowPrivate).toBe(false);
    });
});

describe("the form", () => {
    it("asks for what is missing and refuses what cannot be", () => {
        expect(form.sourceIssues("doppler", {})).toEqual({ secret: "missing" });
        expect(form.sourceIssues("doppler", {}, true)).toEqual({});
        expect(
            form.sourceIssues("vault", {
                address: "https://user:pass@vault.example.com",
                secret: "t",
                mount: "secret",
                path: "a/../../sys"
            })
        ).toEqual({ address: "invalid", path: "invalid" });
        expect(form.sourceIssues("aws", { region: "evil.example.com/", clientId: "a", secret: "b", item: "c" })).toEqual({
            region: "invalid"
        });
    });

    it("lets a saved secret go only where it already went", () => {
        const values = { address: "https://a.example.com", mount: "secret", path: "shop" };
        const mine = { kind: "vault" as const, values, mine: true };
        const theirs = { ...mine, mine: false };
        expect(form.keepsSecret(mine, "vault", { ...values, path: "other" })).toBe(true);
        expect(form.keepsSecret(mine, "vault", { ...values, address: "https://b.example.com" })).toBe(false);
        expect(form.keepsSecret(theirs, "vault", { ...values, path: "/shop/" })).toBe(true);
        expect(form.keepsSecret(theirs, "vault", { ...values, path: "other" })).toBe(false);
        expect(form.keepsSecret(mine, "doppler", {})).toBe(false);
    });

    it("writes a name the way variables are", () => {
        expect(form.variableName("DB_url")).toBe("DB_url");
        expect(form.variableName("db-password")).toBe("DB_PASSWORD");
        expect(form.variableName("2fa key")).toBe("_2FA_KEY");
        expect(form.variableName("--")).toBe("");
    });
});
