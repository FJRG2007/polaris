/**
 * What the collection endpoints do with Polaris' own site: a site that refuses beats
 * stores nothing (which is why heatmaps need collecting on), a ping only keeps a visit
 * online, and the sensitive screens are refused by the server whatever the script sent.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const site = vi.hoisted(() => ({
    value: null as null | { id: string; scopeType: string; trackerEnabled: boolean; rules: { ignoredIps: string[]; excludedPaths: string[] } }
}));
const spies = vi.hoisted(() => ({
    recordVisit: vi.fn(async (_input: unknown) => undefined),
    recordVisitLeave: vi.fn(async (_input: unknown) => undefined),
    recordHeatmap: vi.fn(async (..._args: unknown[]) => true),
    ingestReplayChunk: vi.fn(async (_input: unknown) => undefined)
}));

vi.mock("@polaris/db", () => ({ prisma: {} }));
vi.mock("@/lib/rate-limit-service", () => ({ rateLimit: async () => ({ ok: true }) }));
vi.mock("@/lib/analytics-rejections", () => ({ recordRejection: () => undefined }));
vi.mock("@/lib/analytics-tracker-options", async (original) => {
    const real = await original<typeof import("@/lib/analytics-tracker-options")>();
    return { ...real, readTrackerOptions: async () => real.parseTrackerOptions('{"heatmaps":true,"replay":true}') };
});
vi.mock("@/lib/analytics-service", () => ({
    getAnalyticsSiteByKey: async () => site.value,
    recordVisit: spies.recordVisit,
    recordVisitIdentify: vi.fn(),
    recordVisitLeave: spies.recordVisitLeave,
    recordVisitVitals: vi.fn()
}));
vi.mock("@/lib/analytics-heatmap", async (original) => ({
    ...(await original<typeof import("@/lib/analytics-heatmap")>()),
    recordHeatmap: spies.recordHeatmap
}));
vi.mock("@/lib/analytics-replay", () => ({ ingestReplayChunk: spies.ingestReplayChunk }));

const collect = await import("@/app/api/analytics/collect/route");
const heatmap = await import("@/app/api/analytics/heatmap/route");
const replay = await import("@/app/api/analytics/replay/route");

const HEADERS = { "content-type": "application/json", "x-forwarded-for": "203.0.113.9", "user-agent": "Mozilla/5.0 (Windows NT 10.0) Chrome/150" };
const KEY = "0123456789abcdef0123456789abcdef";

function post(path: string, body: unknown): Request {
    return new Request(`https://polaris.example${path}`, { method: "POST", headers: HEADERS, body: JSON.stringify(body) });
}

beforeEach(() => {
    vi.clearAllMocks();
    site.value = { id: "site-1", scopeType: "polaris", trackerEnabled: true, rules: { ignoredIps: [], excludedPaths: [] } };
});

describe("the visit endpoint", () => {
    it("stores nothing for a site that refuses the script's beats, and still answers an empty 204", async () => {
        site.value = { ...site.value!, trackerEnabled: false };
        const answer = await collect.POST(post("/api/analytics/collect", { key: KEY, type: "view", url: "/home" }));
        expect(answer.status).toBe(204);
        expect(spies.recordVisit).not.toHaveBeenCalled();
    });

    it("answers a refusing site's script no options, so no heatmap or recording script is loaded", async () => {
        site.value = { ...site.value!, trackerEnabled: false };
        const answer = await collect.GET(new Request(`https://polaris.example/api/analytics/collect?key=${KEY}`, { headers: HEADERS }));
        expect(await answer.json()).toEqual({});
    });

    it("serves a collecting site's script the heatmap and recording switches", async () => {
        const answer = await collect.GET(new Request(`https://polaris.example/api/analytics/collect?key=${KEY}`, { headers: HEADERS }));
        expect(await answer.json()).toMatchObject({ "data-heatmaps": true, "data-replay": true });
    });

    it("takes a ping as a visit kept alive, nothing more", async () => {
        const answer = await collect.POST(post("/api/analytics/collect", { key: KEY, type: "ping", url: "/home" }));
        expect(answer.status).toBe(204);
        expect(spies.recordVisit).not.toHaveBeenCalled();
        expect(spies.recordVisitLeave).toHaveBeenCalledTimes(1);
        expect(spies.recordVisitLeave).toHaveBeenCalledWith(expect.objectContaining({ siteId: "site-1", durationMs: null, scroll: null }));
    });

    it("counts a view of a private screen: only its heatmaps and recordings are refused", async () => {
        await collect.POST(post("/api/analytics/collect", { key: KEY, type: "view", url: "/chat" }));
        expect(spies.recordVisit).toHaveBeenCalledWith(expect.objectContaining({ url: "/chat" }));
    });

    it("turns away a beat of a type it does not know", async () => {
        await collect.POST(post("/api/analytics/collect", { key: KEY, type: "surprise", url: "/home" }));
        expect(spies.recordVisit).not.toHaveBeenCalled();
        expect(spies.recordVisitLeave).not.toHaveBeenCalled();
    });
});

describe("the heatmap endpoint", () => {
    const beat = (url: string) => ({ key: KEY, url, viewport: "desktop", height: 900, clicks: [], moves: [], targets: [], scroll: 4 });

    it("stores a Polaris page's counts", async () => {
        await heatmap.POST(post("/api/analytics/heatmap", beat("/home")));
        expect(spies.recordHeatmap).toHaveBeenCalledTimes(1);
    });

    it.each(["/vault", "/vault/items/12", "/chat/abc", "/account/api-keys", "/account/security", "/oauth/login", "/mail"])(
        "refuses the sensitive screen %s on Polaris' own site",
        async (path) => {
            await heatmap.POST(post("/api/analytics/heatmap", beat(path)));
            expect(spies.recordHeatmap).not.toHaveBeenCalled();
        }
    );

    it("does not decide for somebody else's site, which may have a page of the same name", async () => {
        site.value = { ...site.value!, scopeType: "external" };
        await heatmap.POST(post("/api/analytics/heatmap", beat("/vault")));
        expect(spies.recordHeatmap).toHaveBeenCalledTimes(1);
    });
});

describe("the recording endpoint", () => {
    const send = (page: string) =>
        replay.POST(
            new Request(`https://polaris.example/api/analytics/replay?key=${KEY}&id=0192f0aa-0000-7000-8000-0000000000f1&seq=0&enc=raw&u=${encodeURIComponent(page)}`, {
                method: "POST",
                headers: { ...HEADERS, "content-type": "application/octet-stream" },
                body: new Uint8Array([1, 2, 3])
            })
        );

    it("keeps a chunk of a Polaris page", async () => {
        await send("/home");
        expect(spies.ingestReplayChunk).toHaveBeenCalledTimes(1);
    });

    it.each(["/vault", "/chat/room-1", "/account/api-keys/new", "/oauth/login?next=/home"])("drops a chunk read on the sensitive screen %s", async (page) => {
        await send(page);
        expect(spies.ingestReplayChunk).not.toHaveBeenCalled();
    });
});
