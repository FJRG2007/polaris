/**
 * The instance identity and the two public routes that publish and prove it.
 *
 * What has to hold: an install with no identity gets one on first use and keeps
 * it, the private key is only ever stored sealed, a challenge is signed for the
 * origin it was asked on so `@polaris/core`'s verifier accepts it, and malformed
 * or excessive requests are refused.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createFailover, freshNonce, verifyChallenge } from "@polaris/core/instance-fallback";

const rows = new Map<string, string>();
let limited = false;

vi.mock("@polaris/db", () => ({
    prisma: {
        setting: {
            findUnique: vi.fn(async ({ where }: { where: { key: string } }) =>
                rows.has(where.key) ? { value: rows.get(where.key) } : null
            ),
            create: vi.fn(async ({ data }: { data: { key: string; value: string } }) => {
                if (rows.has(data.key)) throw Object.assign(new Error("unique"), { code: "P2002" });
                rows.set(data.key, data.value);
                return data;
            })
        }
    }
}));
vi.mock("@polaris/config", () => ({
    loadEnv: () => ({ POLARIS_MASTER_KEY: MASTER_KEY, POLARIS_DATA_DIR: DATA_DIR })
}));
vi.mock("@/lib/request-context", () => ({ clientIp: async () => "192.168.1.50" }));
vi.mock("@/lib/rate-limit-service", () => ({
    rateLimit: async () =>
        limited ? { ok: false, retryAfterMs: 30_000 } : { ok: true, retryAfterMs: 0 }
}));
vi.mock("@/lib/host-address", () => ({
    getHostLanIp: async () => "192.168.1.20",
    getHostLanIps: async () => ["192.168.1.20"]
}));
vi.mock("@/lib/router/equipment/leg-service", () => ({
    edgeLegAddresses: async () => ["10.99.30.2", "192.168.1.20"]
}));
vi.mock("@/lib/domain-edge", () => ({ dashboardHosts: async () => ["polaris.example.com"] }));
vi.mock("@/lib/domain-service", () => ({
    appBaseUrl: async () => "https://polaris.example.com",
    requestOrigin: (request: Request) => `https://${request.headers.get("host")}`
}));

const MASTER_KEY = randomBytes(32).toString("base64");
const DATA_DIR = mkdtempSync(join(tmpdir(), "polaris-instance-"));
/** `openssl x509 -noout -fingerprint -sha256` of the fixture CA, independent of the code under test. */
const FIXTURE_CA_SHA256 = "9f4f55c5188f09e449a8264efbbd36b8f4223b1f4b71411c4b748ce4bb897719";

const identityModule = await import("@/lib/instance-identity");
const instanceRoute = await import("@/app/api/instance/route");
const challengeRoute = await import("@/app/api/instance/challenge/route");

function challenge(host: string, body: unknown): Request {
    return new Request(`http://0.0.0.0:3000/api/instance/challenge`, {
        method: "POST",
        headers: { host, "content-type": "application/json" },
        body: JSON.stringify(body)
    });
}

beforeEach(() => {
    rows.clear();
    limited = false;
    identityModule.forgetInstanceIdentity();
});

describe("instance identity", () => {
    it("is made on an install that has none, sealed, and kept", async () => {
        const first = await identityModule.ensureInstanceIdentity();
        expect(first?.id).toMatch(/^plr_/);
        const stored = rows.get(identityModule.IDENTITY_KEY) ?? "";
        expect(stored).not.toContain("PRIVATE KEY");
        expect(JSON.parse(stored)).toMatchObject({ id: first?.id, publicKey: first?.publicKey });

        identityModule.forgetInstanceIdentity();
        const again = await identityModule.ensureInstanceIdentity();
        expect(again?.id).toBe(first?.id);
        expect(again?.publicKey).toBe(first?.publicKey);
    });

    it("is never replaced when the stored one cannot be read", async () => {
        rows.set(identityModule.IDENTITY_KEY, "not json");
        expect(await identityModule.ensureInstanceIdentity()).toBeNull();
        expect(rows.get(identityModule.IDENTITY_KEY)).toBe("not json");
    });
});

describe("GET /api/instance", () => {
    it("answers the id, the key and the https addresses, readable from any origin", async () => {
        const response = await instanceRoute.GET();
        expect(response.headers.get("access-control-allow-origin")).toBe("*");
        const body = (await response.json()) as {
            id: string;
            publicKey: string;
            addresses: string[];
        };
        expect(body.addresses).toEqual([
            "https://polaris.example.com",
            // The LAN address before the `.local` name: with two boxes on one network the name may be the other one's.
            "https://192.168.1.20",
            "https://10.99.30.2",
            "https://polaris.local"
        ]);
        expect(body.publicKey).toMatch(/^[A-Za-z0-9_-]{43}$/);
    });

    it("is rate-limited", async () => {
        limited = true;
        expect((await instanceRoute.GET()).status).toBe(429);
    });

    it("publishes no local CA fingerprint while there is no local CA, and creates none", async () => {
        rmSync(join(DATA_DIR, "ca"), { recursive: true, force: true });
        const body = (await (await instanceRoute.GET()).json()) as Record<string, unknown>;
        expect(body["id"]).toEqual(expect.any(String));
        expect("localCaSha256" in body).toBe(false);
        const { readLocalCaRoot } = await import("@/lib/local-ca-service");
        expect(await readLocalCaRoot()).toBeNull();
    });

    it("publishes the existing local CA's SHA-256", async () => {
        mkdirSync(join(DATA_DIR, "ca"), { recursive: true });
        copyFileSync(
            join(import.meta.dirname, "fixtures", "local-ca.crt"),
            join(DATA_DIR, "ca", "ca.crt")
        );
        try {
            const body = (await (await instanceRoute.GET()).json()) as Record<string, unknown>;
            expect(body["localCaSha256"]).toEqual([FIXTURE_CA_SHA256]);
        } finally {
            rmSync(join(DATA_DIR, "ca"), { recursive: true, force: true });
        }
    });

    it("publishes nothing for a CA file that is not a certificate", async () => {
        mkdirSync(join(DATA_DIR, "ca"), { recursive: true });
        writeFileSync(join(DATA_DIR, "ca", "ca.crt"), "not a certificate");
        try {
            const body = (await (await instanceRoute.GET()).json()) as Record<string, unknown>;
            expect(body["id"]).toEqual(expect.any(String));
            expect("localCaSha256" in body).toBe(false);
        } finally {
            rmSync(join(DATA_DIR, "ca"), { recursive: true, force: true });
        }
    });
});

describe("POST /api/instance/challenge", () => {
    it("signs the nonce for the origin it was asked on", async () => {
        const record = (await (await instanceRoute.GET()).json()) as {
            id: string;
            publicKey: string;
            addresses: string[];
        };
        const nonce = freshNonce();
        const answer = (await (
            await challengeRoute.POST(challenge("polaris.local", { nonce }))
        ).json()) as {
            id: string;
            signature: string;
        };
        expect(answer.id).toBe(record.id);
        expect(
            await verifyChallenge(record, "https://polaris.local", nonce, answer.signature)
        ).toBe(true);
        // The same signature does not vouch for another address.
        expect(await verifyChallenge(record, "https://192.168.1.20", nonce, answer.signature)).toBe(
            false
        );
    });

    it("refuses a missing or malformed nonce", async () => {
        expect((await challengeRoute.POST(challenge("polaris.local", {}))).status).toBe(400);
        expect(
            (await challengeRoute.POST(challenge("polaris.local", { nonce: "short" }))).status
        ).toBe(400);
        expect(
            (
                await challengeRoute.POST(
                    challenge("polaris.local", { nonce: freshNonce(), extra: 1 })
                )
            ).status
        ).toBe(400);
    });

    it("is rate-limited", async () => {
        limited = true;
        expect(
            (await challengeRoute.POST(challenge("polaris.local", { nonce: freshNonce() }))).status
        ).toBe(429);
    });

    it("is what the shared client verifier accepts end to end", async () => {
        const record = (await (await instanceRoute.GET()).json()) as never;
        const fetchImpl = async (url: string, init: RequestInit = {}): Promise<Response> => {
            const parsed = new URL(url);
            if (parsed.origin === "https://polaris.example.com")
                throw new TypeError("fetch failed");
            if (parsed.pathname === "/api/instance/challenge") {
                return challengeRoute.POST(
                    new Request(url, {
                        method: "POST",
                        headers: { host: parsed.host },
                        body: init.body as string
                    })
                );
            }
            return Response.json({ ok: true });
        };
        const failover = createFailover({
            primary: "https://polaris.example.com",
            instance: record,
            fetch: fetchImpl
        });
        expect((await failover.request("/api/v1/me")).status).toBe(200);
        expect(failover.status().origin).toBe("https://192.168.1.20");
    });
});
