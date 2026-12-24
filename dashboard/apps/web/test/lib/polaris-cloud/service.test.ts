/**
 * The whole Polaris Cloud round trip against a fake service: link with PKCE, the
 * heartbeat schedule, the certificate and game servers, a revoked credential and
 * unlinking. The fake checks what the real one checks - the code challenge against
 * the verifier, and every token's signature against the public key it was given -
 * so a request this version sends that the service would refuse fails here.
 */

import { createHash, createPublicKey, verify } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const settings = new Map<string, string>();
let observedIp: string | null = "203.0.113.7";
let certExpiry: number | null = null;
let localGames: { label: string; port: number }[] = [];
const orderCertificate = vi.fn(async () => Date.now() + 90 * 86_400_000);
const removeCertificate = vi.fn(async () => undefined);
const syncDashboardRoute = vi.fn(async () => true);

vi.mock("@/lib/setting-store", () => ({
    getSetting: async (key: string) => settings.get(key) ?? null,
    setSetting: async (key: string, value: string | null) => {
        if (value === null) settings.delete(key);
        else settings.set(key, value);
    }
}));
vi.mock("@/lib/tls/managed-certificates", () => ({
    sealText: (value: string) => `sealed:${value}`,
    openText: (value: string | null) => (value?.startsWith("sealed:") ? value.slice(7) : null)
}));
vi.mock("@/lib/network-service", () => ({ probePublicIp: async () => observedIp }));
vi.mock("@/lib/polaris-cloud/certificate", () => ({
    cloudCertificateExpiry: async () => certExpiry,
    orderCloudCertificate: orderCertificate,
    removeCloudCertificate: removeCertificate
}));
vi.mock("@/lib/polaris-cloud/games", () => ({
    localCloudGames: async () => localGames,
    gamesAppInstalled: async () => true,
    gamesHash: (games: unknown) => JSON.stringify(games)
}));
vi.mock("@polaris/config", () => ({ getCapabilities: () => ({ deploy: false }) }));
vi.mock("@/lib/domain-edge", () => ({ syncDashboardRoute }));

const Cloud = await import("@/lib/polaris-cloud/service");
const { activeCloudHostname } = await import("@/lib/polaris-cloud/state");

const REQUEST_ID = "0190a7c2-6d6e-7c1a-9f00-00000000000a";
const INSTANCE_ID = "0190a7c2-6d6e-7c1a-9f00-00000000000b";
const CODE = "ABCD2345EFGH";

interface Fake {
    challenge: string | null;
    jwk: { kty: string; crv: string; x: string } | null;
    linkBody: Record<string, unknown> | null;
    calls: { method: string; path: string; body: unknown }[];
    revoked: boolean;
    jtis: Set<string>;
    /** What a poll (a token request with no code) finds on the service's side. */
    poll: "pending" | "approved" | "denied" | "used" | "older";
}

let fake: Fake;

function json(body: unknown, status = 200): Response {
    return Response.json(body, { status });
}

function checkToken(header: string | null): boolean {
    if (!fake.jwk || !header?.startsWith("Bearer ")) return false;
    const [head, payload, signature] = header.slice(7).split(".");
    const key = createPublicKey({ key: fake.jwk, format: "jwk" });
    if (!verify(null, Buffer.from(`${head}.${payload}`), key, Buffer.from(signature ?? "", "base64url"))) return false;
    const claims = JSON.parse(Buffer.from(payload ?? "", "base64url").toString()) as { sub: string; jti: string; aud: string };
    if (claims.sub !== INSTANCE_ID || claims.aud !== "https://api.onpolaris.app" || fake.jtis.has(claims.jti)) return false;
    fake.jtis.add(claims.jti);
    return true;
}

async function handle(url: string, init: RequestInit): Promise<Response> {
    const path = url.replace("https://api.onpolaris.app/v1", "");
    const method = init.method ?? "GET";
    const body = init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
    fake.calls.push({ method, path, body });
    if (path === "/link/requests") {
        fake.linkBody = body ?? null;
        fake.challenge = String(body?.codeChallenge);
        fake.jwk = body?.publicKeyJwk as Fake["jwk"];
        return json(
            {
                requestId: REQUEST_ID,
                authorizeUrl: `https://panel.example/link?request=${REQUEST_ID}`,
                expiresAt: new Date(Date.now() + 600_000).toISOString(),
                expiresIn: 600
            },
            201
        );
    }
    if (path === "/link/token") {
        const verifier = String(body?.codeVerifier);
        if (body?.code === undefined && fake.poll !== "approved") {
            if (fake.poll === "older") return json({ error: "invalidRequest", message: "code is required." }, 400);
            if (fake.poll === "denied") return json({ error: "access_denied", message: "The link was declined." }, 400);
            if (fake.poll === "used") return json({ error: "alreadyUsed", message: "This request was already used." }, 400);
            return json({ error: "authorization_pending", message: "Waiting for approval.", interval: 2 }, 400);
        }
        if (createHash("sha256").update(verifier).digest("base64url") !== fake.challenge || (body?.code !== undefined && body.code !== CODE)) {
            return json({ error: "invalidGrant", message: "That code is not right." }, 400);
        }
        return json({
            instanceId: INSTANCE_ID,
            name: "myhome",
            hostname: "myhome.onpolaris.app",
            apiBaseUrl: "https://api.onpolaris.app/v1",
            heartbeatIntervalSeconds: 300
        });
    }
    const headers = init.headers as Record<string, string>;
    if (fake.revoked) return json({ error: "revoked", message: "This instance was unlinked from its account." }, 401);
    if (!checkToken(headers.authorization ?? null)) return json({ error: "unauthorized", message: "Bad token." }, 401);
    if (path === "/instance/heartbeat") {
        const ipv4 = (body?.ipv4 as string | undefined) ?? "198.51.100.99";
        return json({ addresses: { ipv4, ipv6: null }, published: true, heartbeatIntervalSeconds: 300 });
    }
    if (path === "/instance" && method === "GET") {
        return json({
            instanceId: INSTANCE_ID,
            label: "x",
            status: "active",
            suspendedReason: null,
            plan: "free",
            limits: {},
            name: "myhome",
            nameStatus: "active",
            hostname: "myhome.onpolaris.app",
            routeMode: "direct",
            addresses: { ipv4: "203.0.113.7", ipv6: null },
            lastSeenAt: null,
            minecraft: [],
            pendingAcmeChallenges: 0,
            warnings: [],
            heartbeatIntervalSeconds: 300,
            dashboardUrl: "https://panel.example/dash"
        });
    }
    if (path === "/instance/games") {
        const minecraft = (body?.minecraft as { label: string; port: number }[]).map((game) => ({
            ...game,
            hostname: `${game.label}.mc.myhome.onpolaris.app`
        }));
        return json({ minecraft });
    }
    if (path === "/instance" && method === "DELETE") return new Response(null, { status: 204 });
    return json({ error: "notFound", message: "No such route." }, 404);
}

function fetchCalls(): number {
    return (fetch as unknown as { mock: { calls: unknown[] } }).mock.calls.length;
}

beforeEach(() => {
    settings.clear();
    observedIp = "203.0.113.7";
    certExpiry = null;
    localGames = [];
    orderCertificate.mockClear();
    removeCertificate.mockClear();
    syncDashboardRoute.mockClear();
    fake = { challenge: null, jwk: null, linkBody: null, calls: [], revoked: false, jtis: new Set(), poll: "pending" };
    vi.stubGlobal("fetch", vi.fn(handle));
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

async function linked(): Promise<void> {
    await Cloud.startCloudLink("http://192.168.1.20:3000");
    await Cloud.completeCloudLink("abcd-2345-efgh");
}

describe("linking", () => {
    it("pushes a PKCE request with only the public key, then exchanges the pasted code", async () => {
        const started = await Cloud.startCloudLink("http://192.168.1.20:3000");
        expect(started.redirect).toBe(false);
        expect(Object.keys(fake.linkBody ?? {}).sort()).toEqual(
            ["codeChallenge", "codeChallengeMethod", "edition", "label", "publicKeyJwk", "version"].sort()
        );
        expect(fake.linkBody?.edition).toBe("limited");
        expect(fake.jwk).toEqual({ kty: "OKP", crv: "Ed25519", x: expect.stringMatching(/^[\w-]{43}$/) });
        expect(JSON.stringify(fake.linkBody)).not.toContain("PRIVATE");
        expect((await Cloud.cloudView()).state).toBe("pending");

        await Cloud.completeCloudLink("abcd-2345-efgh");
        const view = await Cloud.cloudView();
        expect(view.state).toBe("linked");
        expect(view.hostname).toBe("myhome.onpolaris.app");
        expect(await activeCloudHostname()).toBe("myhome.onpolaris.app");
        expect(syncDashboardRoute).toHaveBeenCalled();
        // The private key is stored sealed, never in the clear.
        expect(settings.get("cloud.link")).toContain("sealed:-----BEGIN PRIVATE KEY-----");
    });

    it("asks for a redirect only on a public https address, and checks its state", async () => {
        const started = await Cloud.startCloudLink("https://polaris.example.com");
        expect(started.redirect).toBe(true);
        expect(fake.linkBody?.redirectUri).toBe("https://polaris.example.com/api/admin/cloud/callback");
        await expect(Cloud.completeCloudLink(CODE, "not-the-state")).rejects.toThrow(/different link request/);
        await Cloud.completeCloudLink(CODE, String(fake.linkBody?.state));
        expect((await Cloud.cloudView()).state).toBe("linked");
    });

    it("refuses a malformed code before calling anyone", async () => {
        await Cloud.startCloudLink("http://polaris.local");
        const before = fake.calls.length;
        await expect(Cloud.completeCloudLink("123")).rejects.toThrow(/12 letters/);
        expect(fake.calls.length).toBe(before);
    });

    it("shows the service's sentence for a wrong code and keeps the request open", async () => {
        await Cloud.startCloudLink("http://polaris.local");
        await expect(Cloud.completeCloudLink("ZZZZ-ZZZZ-ZZZZ")).rejects.toThrow("That code is not right.");
        expect((await Cloud.cloudView()).state).toBe("pending");
    });

    it("refuses to start a second link while linked", async () => {
        await linked();
        await expect(Cloud.startCloudLink("http://polaris.local")).rejects.toThrow(/already linked/);
    });
});

describe("linking by polling, with no code", () => {
    it("keeps waiting at the service's interval until approval, then links on its own", async () => {
        await Cloud.startCloudLink("http://192.168.1.20:3000");
        expect(await Cloud.pollCloudLink()).toEqual({ state: "pending", intervalSeconds: 2 });
        const poll = fake.calls.at(-1);
        expect(poll?.path).toBe("/link/token");
        expect(Object.keys(poll?.body as object).sort()).toEqual(["codeVerifier", "requestId"]);

        fake.poll = "approved";
        expect(await Cloud.pollCloudLink()).toEqual({ state: "linked" });
        const view = await Cloud.cloudView();
        expect(view.state).toBe("linked");
        expect(view.hostname).toBe("myhome.onpolaris.app");
        expect(settings.get("cloud.link")).toContain("sealed:-----BEGIN PRIVATE KEY-----");
    });

    it("tells an older service apart, and leaves the request open for a pasted code", async () => {
        fake.poll = "older";
        await Cloud.startCloudLink("http://polaris.local");
        expect(await Cloud.pollCloudLink()).toEqual({ state: "unsupported" });
        expect((await Cloud.cloudView()).state).toBe("pending");
        await Cloud.completeCloudLink("abcd-2345-efgh");
        expect((await Cloud.cloudView()).state).toBe("linked");
    });

    it("closes the request when it is declined", async () => {
        fake.poll = "denied";
        await Cloud.startCloudLink("http://polaris.local");
        expect(await Cloud.pollCloudLink()).toMatchObject({ state: "closed", code: "access_denied", message: "The link was declined." });
        expect((await Cloud.cloudView()).state).toBe("unlinked");
    });

    it("counts a pasted code that won the race as linked", async () => {
        await Cloud.startCloudLink("http://polaris.local");
        const waiting = new Map(settings);
        await Cloud.completeCloudLink("abcd-2345-efgh");
        // The poll read the pending request just before the code finished the link.
        for (const [key, value] of waiting) if (!settings.has(key)) settings.set(key, value);
        fake.poll = "used";
        expect(await Cloud.pollCloudLink()).toEqual({ state: "linked" });
        expect((await Cloud.cloudView()).state).toBe("linked");
    });

    it("stops at its own expiry without asking the service", async () => {
        await Cloud.startCloudLink("http://polaris.local");
        const before = fake.calls.length;
        const now = Date.now();
        vi.spyOn(Date, "now").mockReturnValue(now + 601_000);
        expect(await Cloud.pollCloudLink()).toMatchObject({ state: "closed", code: "expired_token" });
        expect(fake.calls.length).toBe(before);
        expect((await Cloud.cloudView()).state).toBe("unlinked");
    });
});

describe("the scheduled pass", () => {
    it("does nothing at all before linking", async () => {
        expect(await Cloud.runCloudPass()).toEqual({ skipped: "not linked" });
        expect(fake.calls).toHaveLength(0);
    });

    it("sends the first heartbeat with the observed address, reads the view, publishes games and orders the certificate", async () => {
        await linked();
        localGames = [{ label: "survival", port: 25570 }];
        const result = await Cloud.runCloudPass();
        expect(result).toMatchObject({ heartbeat: "first", certificate: "ordered" });
        const heartbeat = fake.calls.find((call) => call.path === "/instance/heartbeat");
        expect(heartbeat?.body).toEqual({ version: "source", edition: "limited", ipv4: "203.0.113.7" });
        expect(orderCertificate).toHaveBeenCalledWith(
            expect.objectContaining({ instanceId: INSTANCE_ID }),
            "myhome.onpolaris.app"
        );
        const view = await Cloud.cloudView();
        expect(view.published).toBe(true);
        expect(view.addresses.ipv4).toBe("203.0.113.7");
        expect(view.games).toEqual([{ label: "survival", port: 25570, hostname: "survival.mc.myhome.onpolaris.app" }]);
    });

    it("stays quiet when nothing changed, and pushes as soon as the address moves", async () => {
        await linked();
        certExpiry = Date.now() + 80 * 86_400_000;
        await Cloud.runCloudPass();
        const after = fake.calls.length;
        expect(await Cloud.runCloudPass()).toMatchObject({ heartbeat: null });
        expect(fake.calls.length).toBe(after);
        observedIp = "198.51.100.4";
        expect(await Cloud.runCloudPass()).toMatchObject({ heartbeat: "address" });
        expect(fake.calls.at(-1)?.body).toMatchObject({ ipv4: "198.51.100.4" });
    });

    it("lets the service take the source address when no echo service answers", async () => {
        await linked();
        observedIp = null;
        await Cloud.runCloudPass();
        const heartbeat = fake.calls.find((call) => call.path === "/instance/heartbeat");
        expect(heartbeat?.body).toEqual({ version: "source", edition: "limited" });
        expect((await Cloud.cloudView()).addresses.ipv4).toBe("198.51.100.99");
    });

    it("sends the game list only when it changed", async () => {
        await linked();
        certExpiry = Date.now() + 80 * 86_400_000;
        localGames = [{ label: "a", port: 25565 }];
        await Cloud.runCloudPass();
        const sent = fake.calls.filter((call) => call.path === "/instance/games").length;
        expect(sent).toBe(1);
        observedIp = "198.51.100.5";
        await Cloud.runCloudPass();
        expect(fake.calls.filter((call) => call.path === "/instance/games").length).toBe(1);
        localGames = [
            { label: "a", port: 25565 },
            { label: "b", port: 25566 }
        ];
        observedIp = "198.51.100.6";
        await Cloud.runCloudPass();
        expect(fake.calls.filter((call) => call.path === "/instance/games").length).toBe(2);
    });

    it("backs off after a failure instead of retrying every pass", async () => {
        await linked();
        vi.stubGlobal("fetch", vi.fn(async () => new Response("down", { status: 503 })));
        expect(await Cloud.runCloudPass()).toMatchObject({ error: "unavailable" });
        expect((await Cloud.cloudView()).error?.code).toBe("unavailable");
        const calls = fetchCalls();
        await Cloud.runCloudPass();
        expect(fetchCalls()).toBe(calls);
    });

    it("stops and takes the name off the edge when the credential was revoked", async () => {
        await linked();
        fake.revoked = true;
        expect(await Cloud.runCloudPass()).toMatchObject({ error: "revoked" });
        expect((await Cloud.cloudView()).state).toBe("revoked");
        expect(await activeCloudHostname()).toBeNull();
        expect(removeCertificate).toHaveBeenCalled();
        const calls = fake.calls.length;
        expect(await Cloud.runCloudPass()).toEqual({ skipped: "not linked" });
        expect(fake.calls.length).toBe(calls);
        // Link again: the new request shows as waiting, then replaces the old link.
        fake.revoked = false;
        await Cloud.startCloudLink("http://polaris.local");
        expect((await Cloud.cloudView()).state).toBe("pending");
        await Cloud.completeCloudLink(CODE);
        expect((await Cloud.cloudView()).state).toBe("linked");
    });

    it("keeps a failed certificate order from retrying on every pass", async () => {
        await linked();
        orderCertificate.mockRejectedValueOnce(new Error("Incorrect TXT record"));
        expect(await Cloud.runCloudPass()).toMatchObject({ certificate: "failed" });
        expect((await Cloud.cloudView()).certificate.error?.message).toBe("Incorrect TXT record");
        orderCertificate.mockClear();
        await Cloud.runCloudPass();
        expect(orderCertificate).not.toHaveBeenCalled();
    });
});

describe("unlinking", () => {
    it("tells the service, forgets the credential and removes the certificate", async () => {
        await linked();
        await Cloud.unlinkCloud();
        expect(fake.calls.at(-1)).toMatchObject({ method: "DELETE", path: "/instance" });
        expect((await Cloud.cloudView()).state).toBe("unlinked");
        expect(settings.has("cloud.link")).toBe(false);
        expect(removeCertificate).toHaveBeenCalled();
    });

    it("changes nothing when the service cannot be reached", async () => {
        await linked();
        vi.stubGlobal("fetch", vi.fn(async () => new Response("down", { status: 503 })));
        await expect(Cloud.unlinkCloud()).rejects.toThrow();
        expect((await Cloud.cloudView()).state).toBe("linked");
    });
});

describe("redirectableOrigin", () => {
    it.each([
        ["https://polaris.example.com", "https://polaris.example.com"],
        ["https://polaris.example.com:8443/x", "https://polaris.example.com:8443"],
        ["http://polaris.example.com", null],
        ["https://192.168.1.20", null],
        ["https://polaris.local", null],
        ["https://localhost", null],
        ["https://[::1]", null],
        ["not a url", null]
    ])("%s -> %s", (origin, expected) => {
        expect(Cloud.redirectableOrigin(origin)).toBe(expected);
    });
});
