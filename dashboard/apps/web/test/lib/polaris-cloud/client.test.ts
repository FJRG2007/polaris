import { generateKeyPairSync, verify } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CloudApiError, cloudCall, instanceToken } from "@/lib/polaris-cloud/client";
import { CLOUD_API_BASE, heartbeatResponseSchema } from "@/lib/polaris-cloud/contract";

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const credential = {
    instanceId: "0190a7c2-6d6e-7c1a-9f00-000000000001",
    privateKeyPem: privateKey.export({ format: "pem", type: "pkcs8" }).toString()
};

function decode(part: string): Record<string, unknown> {
    return JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as Record<string, unknown>;
}

afterEach(() => vi.unstubAllGlobals());

describe("instanceToken", () => {
    it("is an EdDSA JWT the service can verify with the public key alone", () => {
        const now = 1_800_000_000_000;
        const token = instanceToken(credential, now);
        const [header, payload, signature] = token.split(".");
        expect(decode(header ?? "")).toEqual({ alg: "EdDSA", typ: "JWT" });
        const claims = decode(payload ?? "");
        expect(claims).toMatchObject({
            iss: credential.instanceId,
            sub: credential.instanceId,
            aud: "https://api.onpolaris.app",
            iat: now / 1000
        });
        expect((claims.exp as number) - (claims.iat as number)).toBeLessThanOrEqual(300);
        expect(claims.jti).toMatch(/^[A-Za-z0-9_-]{16,128}$/);
        expect(verify(null, Buffer.from(`${header}.${payload}`), publicKey, Buffer.from(signature ?? "", "base64url"))).toBe(true);
    });

    it("never reuses a jti", () => {
        const a = decode(instanceToken(credential).split(".")[1] ?? "");
        const b = decode(instanceToken(credential).split(".")[1] ?? "");
        expect(a.jti).not.toBe(b.jti);
    });
});

describe("cloudCall", () => {
    it("calls the fixed API with the token and validates the answer", async () => {
        const fetchMock = vi.fn(async () =>
            Response.json({ addresses: { ipv4: "203.0.113.7", ipv6: null }, published: true, heartbeatIntervalSeconds: 300 })
        );
        vi.stubGlobal("fetch", fetchMock);
        const answer = await cloudCall({
            method: "PUT",
            path: "/instance/heartbeat",
            body: { version: "abc", edition: "full" },
            credential,
            schema: heartbeatResponseSchema
        });
        expect(answer.addresses.ipv4).toBe("203.0.113.7");
        const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
        expect(url).toBe(`${CLOUD_API_BASE}/instance/heartbeat`);
        expect((init.headers as Record<string, string>).authorization).toMatch(/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/);
        expect(init.redirect).toBe("error");
    });

    it("carries the service's code and sentence", async () => {
        vi.stubGlobal("fetch", async () => Response.json({ error: "revoked", message: "This instance was unlinked." }, { status: 401 }));
        await expect(cloudCall({ method: "GET", path: "/instance", credential })).rejects.toMatchObject({
            code: "revoked",
            message: "This instance was unlinked.",
            status: 401
        });
    });

    it("turns an unreadable failure into a code from its status", async () => {
        vi.stubGlobal("fetch", async () => new Response("<html>bad gateway</html>", { status: 502 }));
        const error = await cloudCall({ method: "GET", path: "/instance", credential }).catch((caught: unknown) => caught);
        expect(error).toBeInstanceOf(CloudApiError);
        expect((error as CloudApiError).code).toBe("unavailable");
        expect((error as CloudApiError).transient).toBe(true);
        expect((error as CloudApiError).message).not.toContain("html");
    });

    it("does not pass an unknown code through", async () => {
        vi.stubGlobal("fetch", async () => Response.json({ error: "somethingNew", message: "x" }, { status: 400 }));
        await expect(cloudCall({ method: "GET", path: "/instance" })).rejects.toMatchObject({ code: "invalidRequest" });
    });

    it("reports a network failure as unavailable, without its internals", async () => {
        vi.stubGlobal("fetch", async () => {
            throw new Error("getaddrinfo ENOTFOUND api.onpolaris.app");
        });
        const error = (await cloudCall({ method: "GET", path: "/instance" }).catch((caught: unknown) => caught)) as CloudApiError;
        expect(error.code).toBe("unavailable");
        expect(error.message).not.toContain("ENOTFOUND");
    });

    it("refuses an answer of the wrong shape", async () => {
        vi.stubGlobal("fetch", async () => Response.json({ addresses: "203.0.113.7" }));
        await expect(
            cloudCall({ method: "PUT", path: "/instance/heartbeat", body: {}, credential, schema: heartbeatResponseSchema })
        ).rejects.toMatchObject({ code: "unavailable" });
    });
});
