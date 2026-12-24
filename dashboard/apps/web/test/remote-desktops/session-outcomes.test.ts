/**
 * Remote desktops: how a connection is logged (BUG-0323). A connection that
 * never reaches the desktop ends as Failed or Unreachable with the reason in
 * words - unreachable, refused, sign-in rejected, timed out - never left as
 * "Started". A row nobody closed (the tab was closed, the gateway restarted)
 * is closed with its real outcome: abandoned if it never connected, ended at
 * the moment it was last seen if it did. The gateway's path sign-in is handed
 * out only for the session recorded with that path, once, while it starts.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const SID = "0190b9f6-0000-7000-8000-000000000601";
const PC = "0190b9f6-0000-7000-8000-0000000000a1";
const PATH = "0190b9f6-0000-7000-8000-0000000000f1";
const SECRET = "test-auth-secret-for-remote-desktops";

type Row = Record<string, unknown>;
const state = vi.hoisted(() => ({ sessions: [] as Record<string, unknown>[], computers: [] as Record<string, unknown>[], paths: new Map<string, Record<string, unknown>>() }));

function test(value: unknown, condition: unknown): boolean {
    if (condition && typeof condition === "object" && !(condition instanceof Date)) {
        const ops = condition as { lt?: Date; gte?: Date; in?: unknown[] };
        if (ops.in) return ops.in.includes(value);
        if (ops.lt) return value instanceof Date && value < ops.lt;
        if (ops.gte) return value instanceof Date && value >= ops.gte;
    }
    return (value ?? null) === condition;
}

function matches(row: Row, where: Row | undefined): boolean {
    return Object.entries(where ?? {}).every(([key, condition]) =>
        key === "OR" ? (condition as Row[]).some((one) => matches(row, one)) : test(row[key], condition)
    );
}

function table(rows: () => Row[]) {
    return {
        findMany: vi.fn(async ({ where }: { where?: Row }) => rows().filter((row) => matches(row, where))),
        findFirst: vi.fn(async ({ where }: { where: Row }) =>
            rows()
                .filter((row) => matches(row, where))
                .sort((a, b) => (b.requestedAt as Date).getTime() - (a.requestedAt as Date).getTime())[0] ?? null
        ),
        findUnique: vi.fn(async ({ where }: { where: { id: string } }) => rows().find((row) => row.id === where.id) ?? null),
        updateMany: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
            const hit = rows().filter((row) => matches(row, where));
            for (const row of hit) Object.assign(row, data);
            return { count: hit.length };
        })
    };
}

vi.mock("@polaris/db", () => ({
    prisma: {
        remoteDesktopSession: table(() => state.sessions),
        remoteComputer: table(() => state.computers),
        remoteComputerRoute: { ...table(() => []), findUnique: vi.fn(async () => null) },
        remoteNetworkPath: { findUnique: vi.fn(async ({ where }: { where: { id: string } }) => state.paths.get(where.id) ?? null) },
        user: { findMany: vi.fn(async () => []) }
    }
}));

vi.mock("@polaris/app-host", () => ({
    host: {
        workspaceScope: { currentShelf: vi.fn(async () => ({ orgId: null })), orgAccess: vi.fn(async () => null) },
        session: { sessionCan: vi.fn(async () => true) },
        i18nRequest: { getLocale: vi.fn(async () => "en-US"), getClient: vi.fn(async () => null) }
    }
}));

vi.mock("@/lib/remote-desktops-host", () => ({
    pathVia: vi.fn(async (path: Row) => (path.kind === "ssh" ? { host: "bastion.example.test", port: 22, username: "jump", password: "fixture-password", hostKeys: ["AAAA"] } : null))
}));

process.env.POLARIS_AUTH_SECRET = SECRET;
const gatewayRoute = await import("@/app/api/deploy/remote-desktop/route");
const viaRoute = await import("@/app/api/deploy/remote-desktop/via/route");
const computers = await import("@polaris-app/remote-desktops/src/lib/computers");

const USER = { id: "u1", isAdmin: false } as Parameters<typeof computers.settleSession>[0];

function post(handler: (request: Request) => Promise<Response>, body: unknown, key = SECRET) {
    return handler(new Request("http://127.0.0.1/internal", { method: "POST", headers: { "content-type": "application/json", "x-internal-key": key }, body: JSON.stringify(body) }));
}

function session(overrides: Row = {}): Row {
    const row = {
        id: SID,
        computerId: PC,
        computerName: "Office PC",
        userId: "u1",
        protocol: "rdp",
        requestedAt: new Date(),
        connectedAt: null,
        endedAt: null,
        lastSeenAt: null,
        outcome: "requested",
        reason: null,
        pathId: null,
        pathName: "",
        ...overrides
    };
    state.sessions.push(row);
    return row;
}

beforeEach(() => {
    state.sessions = [];
    state.computers = [{ id: PC, pathId: null, reachState: null, reachCheckedAt: null }];
    state.paths.clear();
});

describe("what the gateway reports", () => {
    it("is refused without the internal key", async () => {
        expect((await post(gatewayRoute.POST, { sid: SID, event: "connected" }, "guessed")).status).toBe(403);
    });

    it("records a connection that never reached the computer as unreachable, with why, and marks the computer", async () => {
        const row = session();
        expect((await post(gatewayRoute.POST, { sid: SID, event: "unreachable", reason: "privateNetwork" })).status).toBe(200);
        expect(row).toMatchObject({ outcome: "unreachable", reason: "privateNetwork" });
        expect(row.endedAt).toBeInstanceOf(Date);
        expect(state.computers[0]).toMatchObject({ reachState: "privateNetwork" });
    });

    it("keeps a live session's last sign of life and length, and never reopens an ended one", async () => {
        const row = session();
        await post(gatewayRoute.POST, { sid: SID, event: "connected" });
        expect(row).toMatchObject({ outcome: "connected" });
        expect(state.computers[0]).toMatchObject({ reachState: "reachable" });
        await post(gatewayRoute.POST, { sid: SID, event: "alive", bytesIn: 10, bytesOut: 5 });
        expect(row.bytesIn).toBe(10n);
        await post(gatewayRoute.POST, { sid: SID, event: "ended", bytesIn: 20, bytesOut: 7 });
        expect(row).toMatchObject({ outcome: "ended", bytesIn: 20n });
        await post(gatewayRoute.POST, { sid: SID, event: "connected" });
        expect(row.outcome).toBe("ended");
    });
});

describe("what the browser saw", () => {
    it("records a refused sign-in as Failed even after the gateway saw the computer answer", async () => {
        const row = session({ outcome: "ended", connectedAt: new Date(), endedAt: new Date() });
        expect(await computers.settleSession(USER, PC, "credentials")).toBe("credentials");
        expect(row).toMatchObject({ outcome: "failed", reason: "credentials" });
    });

    it("keeps the gateway's reason for a dial it explained", async () => {
        const row = session({ outcome: "unreachable", reason: "jumpLogin", endedAt: new Date() });
        expect(await computers.settleSession(USER, PC, "noAnswer")).toBe("jumpLogin");
        expect(row).toMatchObject({ outcome: "unreachable", reason: "jumpLogin" });
    });

    it("reads silence from a Tailscale address as a network this server is not on", async () => {
        state.computers[0]!.host = "100.100.10.20";
        const row = session();
        expect(await computers.settleSession(USER, PC, "noAnswer")).toBe("privateNetwork");
        expect(row).toMatchObject({ reason: "privateNetwork" });
    });

    it("keeps silence from a plain address as nothing answering", async () => {
        state.computers[0]!.host = "203.0.113.7";
        session();
        expect(await computers.settleSession(USER, PC, "noAnswer")).toBe("noAnswer");
    });

    it("closes a row the gateway never answered for as Failed with the browser's reason", async () => {
        const row = session();
        expect(await computers.settleSession(USER, PC, "expired")).toBe("expired");
        expect(row).toMatchObject({ outcome: "failed", reason: "expired" });
        expect(row.endedAt).toBeInstanceOf(Date);
    });
});

describe("rows nobody closed", () => {
    it("ends a Started row past its ticket as Failed (abandoned) and a silent Connected one where it was last seen", async () => {
        const now = new Date("2026-12-06T12:00:00Z");
        const abandoned = session({ id: "a", requestedAt: new Date(now.getTime() - 10 * 60_000) });
        const starting = session({ id: "b", requestedAt: new Date(now.getTime() - 30_000) });
        const seen = new Date(now.getTime() - 20 * 60_000);
        const lost = session({ id: "c", outcome: "connected", connectedAt: new Date(now.getTime() - 60 * 60_000), lastSeenAt: seen });
        const live = session({ id: "d", outcome: "connected", connectedAt: new Date(now.getTime() - 60 * 60_000), lastSeenAt: new Date(now.getTime() - 30_000) });
        const old = session({ id: "e", outcome: "connected", connectedAt: new Date(now.getTime() - 60 * 60_000), lastSeenAt: null });

        expect(await computers.closeStaleSessions(now)).toBe(3);
        expect(abandoned).toMatchObject({ outcome: "failed", reason: "abandoned" });
        expect(starting).toMatchObject({ outcome: "requested", endedAt: null });
        expect(lost).toMatchObject({ outcome: "ended", reason: "lost", endedAt: seen });
        expect(live).toMatchObject({ outcome: "connected", endedAt: null });
        // No report after connecting: ended where it connected, so its length reads as unknown.
        expect(old).toMatchObject({ outcome: "ended", reason: "lost" });
        expect(old.endedAt).toEqual(old.connectedAt);
    });

    it("are closed before the log is read, and the log carries the reason and the path", async () => {
        session({ requestedAt: new Date(Date.now() - 10 * 60_000), pathName: "Office jump" });
        const page = await computers.listSessions(USER, null);
        expect(page.rows[0]).toMatchObject({ outcome: "failed", reason: "abandoned", pathName: "Office jump" });
    });
});

describe("a path's sign-in for the gateway", () => {
    beforeEach(() => {
        state.paths.set(PATH, { kind: "ssh", config: {}, encryptedSecret: Buffer.from("x"), secretNonce: Buffer.from("n"), secretKeyId: "k" });
    });

    it("is handed out for the session recorded with that path while it starts", async () => {
        session({ pathId: PATH });
        const answer = await post(viaRoute.POST, { sid: SID, via: PATH });
        expect(answer.status).toBe(200);
        expect((await answer.json()).via).toMatchObject({ host: "bastion.example.test", username: "jump" });
    });

    it("is refused without the key, for another path, once the session started, and for an old session", async () => {
        session({ pathId: PATH });
        expect((await post(viaRoute.POST, { sid: SID, via: PATH }, "guessed")).status).toBe(403);
        expect((await post(viaRoute.POST, { sid: SID, via: "0190b9f6-0000-7000-8000-0000000000f2" })).status).toBe(404);
        state.sessions[0]!.outcome = "connected";
        expect((await post(viaRoute.POST, { sid: SID, via: PATH })).status).toBe(404);
        state.sessions[0]!.outcome = "requested";
        state.sessions[0]!.requestedAt = new Date(Date.now() - 10 * 60_000);
        expect((await post(viaRoute.POST, { sid: SID, via: PATH })).status).toBe(404);
    });
});
