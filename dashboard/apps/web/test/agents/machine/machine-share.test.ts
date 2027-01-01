/** A shared link: who it opens for, what reaches the app and what comes back. */

import type { AddressInfo } from "node:net";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const SESSION = "00000000-0000-4000-8000-00000000d001";

const db = vi.hoisted(() => ({
    shares: [] as Record<string, unknown>[],
    machine: null as { pausedAt: Date | null; pausedBy: string | null } | null,
    user: { isAdmin: true, bannedAt: null, bannedUntil: null, disabledAt: null as Date | null },
    session: { startedById: "me", state: "idle" },
    sharing: null as string | null,
    port: 0
}));
const wake = vi.hoisted(() => vi.fn(async () => undefined));

vi.mock("@polaris/config", async (original) => ({
    ...(await original<typeof import("@polaris/config")>()),
    loadEnv: () => ({ POLARIS_AUTH_SECRET: "share-test-secret-share-test-secret-xx" })
}));
vi.mock("@polaris/db", () => ({
    prisma: {
        user: { findUnique: async () => db.user },
        agentSession: { findUnique: async () => db.session },
        agentMachine: { findUnique: async () => db.machine },
        agentPreviewShare: {
            count: async () => db.shares.length,
            findMany: async () => db.shares,
            findUnique: async ({ where }: { where: { id: string } }) =>
                db.shares.find((row) => row.id === where.id) ?? null,
            create: async ({ data }: { data: Record<string, unknown> }) => {
                db.shares.push({ createdAt: new Date(), ...data });
                return data;
            },
            deleteMany: async ({ where }: { where: { id: string; ownerId: string } }) => {
                const before = db.shares.length;
                db.shares = db.shares.filter((row) => row.id !== where.id || row.ownerId !== where.ownerId);
                return { count: before - db.shares.length };
            }
        }
    }
}));
vi.mock("@polaris/auth", () => ({ userHasPermission: async () => false }));
vi.mock("@/lib/setting-store", () => ({ getSetting: async () => db.sharing }));
vi.mock("@/lib/agents/machine/visit", () => ({ wakeForVisit: wake }));
vi.mock("@/lib/agents/session-service", () => ({
    sessionPlacement: async () => ({ place: "local", hostId: null, containerId: "127.0.0.1", state: "idle" })
}));
vi.mock("@/lib/agents/session-ports", () => ({
    withContainerPorts: async (_host: null, work: (ports: unknown) => Promise<unknown>) =>
        work({
            runIn: async () => ({
                output: `0: 00000000:${db.port.toString(16).toUpperCase().padStart(4, "0")} 00000000:0000 0A`
            })
        })
}));
vi.mock("@/lib/connection-pool", () => ({ borrowSsh: vi.fn() }));
vi.mock("@/lib/host-service", () => ({ getHostConnectionUnscoped: vi.fn() }));
vi.mock("@/lib/rate-limit-service", () => ({ rateLimit: async () => ({ ok: true, retryAfterMs: 0 }) }));
vi.mock("@/lib/request-context", () => ({ clientIp: async () => "203.0.113.9" }));
vi.mock("@/lib/i18n/request", () => ({ getTranslations: async () => (key: string) => key }));

import * as share from "@/lib/agents/machine/share";
import { previewBase } from "@/lib/agents/session-preview-link";
import { hidingStream } from "@/lib/agents/session-preview-shared";
import { GET, POST } from "@/app/api/agents/shared/[token]/[[...path]]/route";

let server: Server;
let received: IncomingHttpHeaders = {};
const owner = () => `${previewBase(SESSION)}/${db.port}`;

beforeAll(async () => {
    // A dev server given the owner's preview address as its base path.
    server = createServer((request, response) => {
        received = request.headers;
        if (!request.url!.startsWith(owner())) {
            response.writeHead(404).end();
            return;
        }
        response.writeHead(200, { "content-type": "text/html", "set-cookie": "a=1", "x-base": owner() });
        response.end(`<script src="${owner()}/app.js"></script><i>${previewBase(SESSION)}</i>`);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    db.port = (server.address() as AddressInfo).port;
});
afterAll(() => void server.close());
beforeEach(() => {
    db.shares = [];
    db.machine = null;
    db.user = { isAdmin: true, bannedAt: null, bannedUntil: null, disabledAt: null };
    db.session = { startedById: "me", state: "idle" };
    db.sharing = null;
    wake.mockClear();
});

async function make(password = "", hours = 24): Promise<string> {
    const made = await share.createShare("me", SESSION, { port: db.port, hours, password });
    if ("refusal" in made) throw new Error(made.refusal);
    return made.path;
}

const tokenOf = (path: string) => path.split("/")[4]!;

function visit(path: string, init?: RequestInit) {
    const url = new URL(path, "http://polaris.test");
    const [, , , , token, ...rest] = url.pathname.split("/");
    const handler = init?.method === "POST" ? POST : GET;
    return handler(new Request(url, init), {
        params: Promise.resolve({ token: token!, path: rest.filter(Boolean) })
    });
}

describe("making and revoking", () => {
    it("stores only a hash of the secret", async () => {
        const token = tokenOf(await make("hunter22"));
        const stored = JSON.stringify(db.shares);
        expect(stored).not.toContain(token.split(".")[1]);
        expect(stored).not.toContain("hunter22");
    });

    it("takes only a port the session listens on", async () => {
        expect(await share.createShare("me", SESSION, { port: 1, hours: 1, password: "" })).toEqual({
            refusal: "sharePort"
        });
    });

    it("is off when the administrator turns it off, links already out included", async () => {
        const token = tokenOf(await make());
        db.sharing = "off";
        expect(await share.openShare(token)).toBeNull();
        expect(await share.createShare("me", SESSION, { port: db.port, hours: 1, password: "" })).toEqual({
            refusal: "shareOff"
        });
    });

    it("opens nothing for a wrong secret, past its time, revoked or with its maker gone", async () => {
        const token = tokenOf(await make("", 1));
        expect(await share.openShare(token)).not.toBeNull();
        expect(await share.openShare(`${token.split(".")[0]}.${"A".repeat(43)}`)).toBeNull();
        expect(await share.openShare(token, new Date(Date.now() + 2 * 60 * 60_000))).toBeNull();
        db.user.disabledAt = new Date();
        expect(await share.openShare(token)).toBeNull();
        db.user.disabledAt = null;
        db.session.state = "done";
        db.session.startedById = "somebody";
        expect(await share.openShare(token)).toBeNull();
        db.session = { startedById: "me", state: "idle" };
        const id = db.shares[0]!.id as string;
        expect(await share.revokeShare("somebody", SESSION, id)).toBe(false);
        expect(await share.revokeShare("me", SESSION, id)).toBe(true);
        expect(await share.openShare(token)).toBeNull();
    });
});

describe("visiting", () => {
    it("keeps Polaris's headers out and the owner's address in", async () => {
        const path = await make();
        const response = await visit(`${path}open/`, {
            headers: { cookie: "polaris=1", authorization: "Bearer x", "x-polaris-path": "/x", referer: "u" }
        });
        const body = await response.text();
        const prefix = `${path}open`;
        expect(response.status).toBe(200);
        expect(body).toContain(`src="${prefix}/app.js"`);
        expect(body).not.toContain(previewBase(SESSION).split("/").at(-1)!);
        expect(response.headers.get("x-base")).toBe(prefix);
        expect(response.headers.get("set-cookie")).toBeNull();
        expect(response.headers.get("content-security-policy")).not.toContain("allow-same-origin");
        for (const name of ["cookie", "authorization", "x-polaris-path", "referer"])
            expect(received[name]).toBeUndefined();
    });

    it("asks for the password before anything reaches the app", async () => {
        const path = await make("hunter22");
        received = {};
        expect((await visit(`${path}open/`)).status).toBe(303);
        expect((await visit(path)).status).toBe(200);
        expect(received).toEqual({});
        const post = (password: string) =>
            visit(path, {
                method: "POST",
                headers: { "content-type": "application/x-www-form-urlencoded", "content-length": "20" },
                body: `password=${password}`
            });
        expect((await post("wrong")).status).toBe(403);
        const opened = await post("hunter22");
        expect(opened.status).toBe(303);
        expect((await visit(opened.headers.get("location")!)).status).toBe(200);
    });

    it("never wakes a machine its person paused", async () => {
        const path = await make();
        db.machine = { pausedAt: new Date(), pausedBy: "person" };
        expect((await visit(`${path}open/`)).status).toBe(503);
        expect(wake).not.toHaveBeenCalled();
        db.machine = { pausedAt: new Date(), pausedBy: "idle" };
        expect((await visit(`${path}open/`)).status).toBe(200);
        expect(wake).toHaveBeenCalledWith(SESSION, expect.any(Number));
    });

    it("says the same for a link that does not exist", async () => {
        const response = await visit(`${share.SHARE_ROOT}/nothing/open/`);
        expect(response.status).toBe(404);
        expect(await response.text()).toBe("machine.share.visitor.unavailable");
    });
});

describe("rewriting the answer", () => {
    it("finds the address split anywhere between chunks", async () => {
        const text = `a ${owner()}/x b ${previewBase(SESSION)} c`;
        for (let cut = 1; cut < text.length; cut += 1) {
            const stream = hidingStream(owner(), "/s");
            const chunks: Buffer[] = [];
            stream.on("data", (chunk: Buffer) => chunks.push(chunk));
            const ended = new Promise((resolve) => stream.on("end", resolve));
            stream.write(Buffer.from(text.slice(0, cut)));
            stream.end(Buffer.from(text.slice(cut)));
            await ended;
            const out = Buffer.concat(chunks).toString();
            expect(out).toContain("a /s/x b ");
            expect(out).not.toContain(previewBase(SESSION).split("/").at(-1)!);
        }
    });
});
