/**
 * Checking a credential kept in a variable: it goes to whoever issued it and to
 * nobody else, and what comes back is said without repeating the value.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const configuredRequest = vi.fn();
vi.mock("@/lib/safe-fetch", () => ({ configuredRequest }));

const { checkVariableValue } = await import("@/lib/deploy/variable-check");

const NOW = new Date("2026-05-10T12:00:00.000Z");
// Shaped like the real thing and issued by nobody.
const fake = (prefix: string) => prefix + "0".repeat(40);
const answers = (status: number, body: unknown = {}, headers: Record<string, string> = {}) =>
    configuredRequest.mockResolvedValue(new Response(JSON.stringify(body), { status, headers }));
const token = (claims: object) =>
    ["eyJhbGciOiJub25lIn0", Buffer.from(JSON.stringify(claims)).toString("base64url"), ""].join(
        "."
    );
const statusOf = async (value: string) => (await checkVariableValue(value, NOW)).status;

beforeEach(() => void configuredRequest.mockReset());

describe("a credential", () => {
    it("goes to its own issuer", async () => {
        const hosts: [string, string][] = [
            [fake("sk_live_"), "api.stripe.com"],
            [fake("sk-ant-api03-"), "api.anthropic.com"],
            [fake("sk-or-v1-"), "openrouter.ai"],
            [fake("sk-proj-"), "api.openai.com"],
            [fake("ghp_"), "api.github.com"],
            [fake("hf_"), "huggingface.co"]
        ];
        for (const [value, host] of hosts) {
            answers(200);
            expect(await statusOf(value)).toBe("works");
            expect(new URL(configuredRequest.mock.lastCall![0] as string).host).toBe(host);
        }
    });

    it("goes nowhere when its shape names no issuer", async () => {
        for (const value of ["", "hello", fake("sk-"), "${{shared.KEY}}", `x ${fake("ghp_")}`])
            expect(await statusOf(value)).toBe("unknown");
        expect(configuredRequest).not.toHaveBeenCalled();
    });

    it("tells refused, restricted and unanswered apart", async () => {
        const statuses: [number, string][] = [
            [401, "refused"],
            [403, "limited"],
            [429, "unanswered"],
            [503, "unanswered"]
        ];
        for (const [status, said] of statuses) {
            answers(status);
            expect(await statusOf(fake("sk_test_"))).toBe(said);
        }
        configuredRequest.mockRejectedValue(new Error("no route"));
        expect(await statusOf(fake("sk_test_"))).toBe("unanswered");
    });

    it("reads the answers a status code does not settle", async () => {
        answers(200, { ok: false, error: "token_revoked" });
        expect(await statusOf(fake("xoxb-"))).toBe("refused");
        answers(200, { ok: false, error: "ratelimited" });
        expect(await statusOf(fake("xoxb-"))).toBe("unanswered");
        answers(401, { name: "restricted_api_key" });
        expect(await statusOf(fake("re_"))).toBe("limited");
        answers(400, { message: "API key is invalid" });
        expect(await statusOf(fake("re_"))).toBe("refused");
    });

    it("says until when, if the issuer does", async () => {
        answers(200, {}, { "github-authentication-token-expiration": "2026-08-01 10:00:00 UTC" });
        expect(await checkVariableValue(fake("ghp_"), NOW)).toEqual({
            status: "works",
            issuer: "GitHub",
            expires: "2026-08-01"
        });
    });
});

describe("a signed token", () => {
    it("is read here, by the expiry written in it", async () => {
        const at = (day: string) => Date.parse(`${day}T00:00:00.000Z`) / 1000;
        expect(await checkVariableValue(token({ exp: at("2026-06-01") }), NOW)).toEqual({
            status: "works",
            issuer: null,
            expires: "2026-06-01"
        });
        expect(await statusOf(token({ exp: at("2026-04-01") }))).toBe("expired");
        expect(await statusOf(token({ sub: "x" }))).toBe("unknown");
        expect(configuredRequest).not.toHaveBeenCalled();
    });
});
