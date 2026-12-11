/**
 * Polaris Cloud contract, checked from this side against the service's published
 * examples (`fixtures/cloud-contract-examples.json`, a copy of the examples the
 * service documents and runs through its own routes in its tests).
 *
 * A fake service answers every call with the documented answer, verbatim, and
 * records what this version sent. Every documented answer has to pass this
 * version's schemas, and every request this version sends has to have the
 * documented shape - so the two sides cannot drift apart without a test failing on
 * one of them.
 */

import { generateKeyPairSync } from "node:crypto";
import examples from "./fixtures/cloud-contract-examples.json";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const settings = new Map<string, string>();
let localGames: { label: string; port: number }[] = [];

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
// The heartbeat example's address (vi.mock factories cannot read the imported fixture).
vi.mock("@/lib/network-service", () => ({ probePublicIp: async () => "93.184.216.34" }));
vi.mock("@/lib/polaris-cloud/certificate", async (importActual) => ({
    ...(await importActual<typeof import("@/lib/polaris-cloud/certificate")>()),
    cloudCertificateExpiry: async () => Date.now() + 80 * 86_400_000,
    orderCloudCertificate: async () => Date.now() + 90 * 86_400_000,
    removeCloudCertificate: async () => undefined
}));
vi.mock("@/lib/polaris-cloud/games", () => ({
    localCloudGames: async () => localGames,
    gamesHash: (games: unknown) => JSON.stringify(games),
    gamesAppInstalled: async () => true
}));
vi.mock("@polaris/config", () => ({ getCapabilities: () => ({ deploy: true }) }));
vi.mock("@/lib/domain-edge", () => ({ syncDashboardRoute: async () => true, dashboardOrigin: () => "https://home.example.com" }));

const Cloud = await import("@/lib/polaris-cloud/service");
const Contract = await import("@/lib/polaris-cloud/contract");
const { polarisCloudDns01 } = await import("@/lib/polaris-cloud/certificate");

type Example = { method: string; path: string; request?: unknown; status: number; response: unknown };
const routes = examples as Record<string, Example>;

/** The JSON type of every leaf, keyed by path: what both sides have to agree on. */
function shapeOf(value: unknown): unknown {
    if (Array.isArray(value)) return value.length ? [shapeOf(value[0])] : [];
    if (value && typeof value === "object") {
        return Object.fromEntries(
            Object.entries(value)
                .sort(([a], [b]) => a.localeCompare(b))
                .map(([key, item]) => [key, shapeOf(item)])
        );
    }
    return value === null ? "null" : typeof value;
}

let sent: { method: string; path: string; body: unknown }[] = [];
let tokenAnswer: Example = routes.linkToken;

function answer(example: Example): Response {
    return Response.json(example.response, { status: example.status });
}

async function fakeService(url: string, init: RequestInit): Promise<Response> {
    const path = url.replace(Contract.CLOUD_API_BASE, "");
    const method = init.method ?? "GET";
    const body = init.body ? (JSON.parse(String(init.body)) as unknown) : undefined;
    sent.push({ method, path, body });
    if (path === "/link/token") return answer(tokenAnswer);
    const match = Object.values(routes).find((example) => example.method === method && example.path === path);
    return match ? answer(match) : Response.json({ error: "notFound", message: "No such route." }, { status: 404 });
}

function sentTo(method: string, path: string): unknown {
    return sent.find((call) => call.method === method && call.path === path)?.body;
}

beforeEach(() => {
    settings.clear();
    sent = [];
    localGames = [];
    tokenAnswer = routes.linkToken;
    // The examples carry fixed times: the clock stands just before them.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-07T10:00:00.000Z"));
    vi.stubGlobal("fetch", vi.fn(fakeService));
});

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe("documented answers pass this version's schemas", () => {
    it.each([
        ["linkRequest", Contract.linkRequestResponseSchema],
        ["linkToken", Contract.linkTokenResponseSchema],
        ["heartbeat", Contract.heartbeatResponseSchema],
        ["instance", Contract.instanceViewSchema],
        ["games", Contract.gamesResponseSchema],
        ["acmeChallenge", Contract.acmeChallengeResponseSchema]
    ] as const)("%s", (name, schema) => {
        expect(schema.safeParse(routes[name].response).success).toBe(true);
    });

    it("an error answer has a code this version knows", () => {
        const parsed = Contract.cloudErrorSchema.parse(routes.linkTokenNoAssignedName.response);
        expect(Contract.CLOUD_ERROR_CODES).toContain(parsed.error);
    });

    it("polling answers the link once approved, and a pending error with its interval before that", () => {
        expect(Contract.linkTokenResponseSchema.safeParse(routes.linkPoll.response).success).toBe(true);
        const pending = Contract.cloudErrorSchema.parse(routes.linkPollPending.response);
        expect(pending.error).toBe("authorization_pending");
        expect(pending.interval).toBe(2);
    });
});

describe("requests this version sends have the documented shape", () => {
    it("links with an operator-assigned name, then heartbeats and publishes its game servers", async () => {
        await Cloud.startCloudLink("https://home.example.com");
        const linkBody = sentTo("POST", "/link/requests") as { state: string };
        expect(shapeOf(linkBody)).toEqual(shapeOf(routes.linkRequest.request));

        await Cloud.completeCloudLink((routes.linkToken.request as { code: string }).code, linkBody.state);
        expect(shapeOf(sentTo("POST", "/link/token"))).toEqual(shapeOf(routes.linkToken.request));
        expect((await Cloud.cloudView()).hostname).toBe("x.onpolaris.app");

        localGames = [{ label: "survival", port: 25570 }];
        await Cloud.runCloudPass();
        expect(shapeOf(sentTo("PUT", "/instance/heartbeat"))).toEqual(shapeOf(routes.heartbeat.request));
        expect(sentTo("PUT", "/instance/games")).toEqual(routes.games.request);
        expect((await Cloud.cloudView()).games).toEqual(routes.games.response.minecraft);
    });

    it("publishes a DNS-01 answer the documented way", async () => {
        const { privateKey } = generateKeyPairSync("ed25519");
        const provider = polarisCloudDns01({
            instanceId: (routes.linkToken.response as { instanceId: string }).instanceId,
            privateKeyPem: privateKey.export({ format: "pem", type: "pkcs8" }).toString()
        });
        const request = routes.acmeChallenge.request as { fqdn: string; value: string };
        const id = await provider.present(request.fqdn, request.value);
        expect(sentTo("POST", "/acme/challenges")).toEqual(request);
        expect(id).toBe((routes.acmeChallenge.response as { id: string }).id);
    });
});

describe("an account without an assigned name", () => {
    it("closes the link and says so with the code, so the screen can say who to ask", async () => {
        tokenAnswer = routes.linkTokenNoAssignedName;
        await Cloud.startCloudLink("http://192.168.1.20:3000");
        const failure = await Cloud.completeCloudLink("ABCD-2345-EFGH").catch((error: unknown) => error);
        expect(failure).toBeInstanceOf(Cloud.CloudRefusal);
        expect((failure as InstanceType<typeof Cloud.CloudRefusal>).code).toBe("noAssignedName");
        // The request can never work again: the next press of Link starts clean.
        expect((await Cloud.cloudView()).state).toBe("unlinked");
    });
});
