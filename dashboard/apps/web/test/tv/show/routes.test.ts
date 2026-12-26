/**
 * The TV's side of a show over HTTP: the inbox opens for a TV key only and for
 * its own TV only, the ticket in the address works once and not past its time,
 * and what the cookie reads stops with the show or with the TV's key.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

let principal: { keyId: string; userId: string; kind: string; scopes: string[] } | null = null;
let connected = true;

vi.mock("@polaris/db", () => ({
    prisma: {
        user: { findUnique: async () => ({ name: "Sample Person", locale: "es-ES" }) },
        apiKey: {
            count: async () => (connected ? 1 : 0),
            findMany: async () => [
                { id: "tv-new", name: "TV", clientName: "Living room", clientBuild: 23 },
                { id: "tv-old", name: "TV", clientName: "Kitchen", clientBuild: 22 }
            ]
        }
    }
}));
vi.mock("@polaris/config", () => ({
    loadEnv: () => ({ POLARIS_MASTER_KEY: "test-master-key", POLARIS_DATA_DIR: "/tmp/polaris" })
}));
vi.mock("@/lib/api-key-auth", () => ({ authenticateApiKey: async () => principal }));
vi.mock("@/lib/api-usage/recorder", () => ({ withKeyUsage: (handler: unknown) => handler }));
vi.mock("@/lib/rate-limit-service", () => ({
    rateLimit: async () => ({ ok: true, retryAfterMs: 0 })
}));
vi.mock("@/lib/cast/cast-service", () => ({
    readSource: async () => new Response("bytes", { headers: { "content-type": "video/mp4" } })
}));
vi.mock("@/lib/chat/call-server", () => ({ callServer: async () => null }));
// Who is in a call is `meeting.test.ts`; its real reads pull in the whole chat.
vi.mock("@/lib/tv/show/room-seat", () => ({ roomSeat: async () => null }));

const inbox = await import("@/app/api/tv/inbox/route");
const openRoute = await import("@/app/api/tv/show/open/route");
const mediaRoute = await import("@/app/api/tv/show/media/route");
const service = await import("@/lib/tv/show/service");

const ORIGIN = "https://polaris.example";
const tv = (keyId: string, userId = "owner") => ({ keyId, userId, kind: "tv", scopes: [] });
const ask = () => inbox.GET(new Request(`${ORIGIN}/api/tv/inbox?wait=0`));
const open = (ticket: string) =>
    openRoute.POST(
        new Request(`${ORIGIN}/api/tv/show/open`, {
            method: "POST",
            body: JSON.stringify({ ticket })
        })
    );
const media = (cookie: string) =>
    mediaRoute.GET(new Request(`${ORIGIN}/api/tv/show/media`, { headers: { cookie } }));

async function send(keyId = "tv-new") {
    return service.showSource({
        userId: "owner",
        keyId,
        source: { kind: "drive", connection: "c1", path: "videos/a.mp4" },
        title: "a.mp4"
    });
}

async function offered(): Promise<{ id: string; path: string } | null> {
    return ((await (await ask()).json()) as { show: { id: string; path: string } | null }).show;
}

beforeEach(() => {
    principal = tv("tv-new");
    connected = true;
});

describe("GET /api/tv/inbox", () => {
    it("opens for a TV key only", async () => {
        principal = null;
        expect((await ask()).status).toBe(401);
        principal = { ...tv("tv-new"), kind: "cli" };
        expect((await ask()).status).toBe(401);
    });

    it("hands a show to its own TV only, with the ticket in the fragment", async () => {
        const session = await send();
        principal = tv("tv-other");
        expect(await offered()).toBeNull();
        principal = tv("tv-new");
        const show = await offered();
        expect(show?.id).toBe(session.id);
        expect(show?.path).toMatch(/^\/tv-show\?lang=es-ES#[\w-]+\.[\w-]+$/);
    });

    it("refuses a TV too old to show anything, and one of somebody else's", async () => {
        await expect(send("tv-old")).rejects.toMatchObject({ code: "notYourTv" });
        await expect(send("tv-other")).rejects.toMatchObject({ code: "notYourTv" });
    });
});

describe("the show page", () => {
    it("exchanges the ticket once for a cookie that reads that show", async () => {
        await send();
        const ticket = (await offered())!.path.split("#")[1]!;
        const opened = await open(ticket);
        expect(opened.status).toBe(200);
        const cookie = opened.headers.get("set-cookie")!;
        expect(cookie).toContain("HttpOnly");
        expect(cookie).toContain("SameSite=Strict");
        expect(cookie).toContain("Path=/api/tv/show");
        expect((await open(ticket)).status).toBe(404);
        expect((await media(cookie.split(";")[0]!)).status).toBe(200);
    });

    it("refuses an expired ticket", async () => {
        await send();
        const ticket = (await offered())!.path.split("#")[1]!;
        vi.useFakeTimers({ now: Date.now() + 3 * 60_000 });
        expect((await open(ticket)).status).toBe(404);
        vi.useRealTimers();
    });

    it("reads nothing without the cookie, after Back, or once the TV is removed", async () => {
        expect((await media("")).status).toBe(404);
        const session = await send();
        const cookie = (await open((await offered())!.path.split("#")[1]!)).headers
            .get("set-cookie")!
            .split(";")[0]!;
        await inbox.POST(
            new Request(`${ORIGIN}/api/tv/inbox`, {
                method: "POST",
                body: JSON.stringify({ id: session.id })
            })
        );
        expect((await media(cookie)).status).toBe(404);

        await send();
        const second = (await open((await offered())!.path.split("#")[1]!)).headers
            .get("set-cookie")!
            .split(";")[0]!;
        connected = false;
        expect((await media(second)).status).toBe(404);
    });
});
