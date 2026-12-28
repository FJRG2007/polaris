/**
 * The code a guest device shows and a signed-in account answers: the grant goes
 * to the router for that MAC although the sheet is closed, a code is answered
 * once and only while it lives, only its hash is stored, and an account that may
 * not use the network gets nothing.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown> & { id: string };
const rows: Row[] = [];
const world = vi.hoisted(() => ({
    terms: "",
    online: true,
    refuse: false,
    admitted: [] as { mac: string; user: string }[]
}));

const matches = (row: Row, where: Record<string, unknown>) =>
    Object.entries(where).every(([key, value]) =>
        value && typeof value === "object" && "gt" in value
            ? (row[key] as Date) > (value as { gt: Date }).gt
            : row[key] === value
    );

const rules = vi.hoisted(() => ({ verdict: "allow" as "allow" | "block" }));
vi.mock("@/lib/router/portal/network-rules", () => ({
    portalRules: async () => rules.verdict
}));
vi.mock("@polaris/db", () => ({
    prisma: {
        portalDeviceRequest: {
            deleteMany: async () => ({ count: 0 }),
            create: async ({ data }: { data: Record<string, unknown> }) => {
                const row = { id: `req-${rows.length + 1}`, status: "pending", ...data } as Row;
                rows.push(row);
                return row;
            },
            findUnique: async ({ where }: { where: Record<string, unknown> }) =>
                rows.find((row) => matches(row, where)) ?? null,
            updateMany: async ({ where, data }: { where: Record<string, unknown>; data: object }) => {
                const found = rows.filter((row) => matches(row, where));
                found.forEach((row) => Object.assign(row, data));
                return { count: found.length };
            },
            update: async ({ where, data }: { where: { id: string }; data: object }) =>
                Object.assign(rows.find((row) => row.id === where.id)!, data)
        }
    }
}));
vi.mock("@/lib/audit-service", () => ({ recordAudit: async () => undefined }));
vi.mock("@/lib/router/portal/service", () => ({
    portalView: async () => ({ name: "plr_guest", config: { terms: world.terms } }),
    admitApproved: async (ticket: { mac: string }, user: string) => {
        if (world.refuse) throw Object.assign(new Error("refused"), { code: "account" });
        world.admitted.push({ mac: ticket.mac, user });
        return { network: "plr_guest", online: world.online };
    }
}));

const service = await import("@/lib/router/portal/device-request");
const ticket = { r: "r1", n: "n1", mac: "AA:BB:CC:00:11:22", dst: "", exp: 0 };
const make = () => service.createDeviceRequest(ticket, { device: "Safari on iOS", ip: "10.0.0.9" });
const approve = (code: string, user = "u1", accept = false) =>
    service.decideDeviceRequest(user, "s1", { code, approve: true, accept });

beforeEach(() => {
    rows.length = 0;
    world.admitted.length = 0;
    world.terms = "";
    world.online = true;
    world.refuse = false;
});

describe("letting a guest device on from another device", () => {
    it("grants the device's MAC with nothing more from the sheet that showed the code", async () => {
        const { id, code } = await make();
        expect(rows[0]!.codeHash).not.toBe(code);
        expect(await approve(code)).toEqual({ ok: true, outcome: "connected" });
        expect(world.admitted).toEqual([{ mac: ticket.mac, user: "u1" }]);
        expect(await service.deviceRequestState(id, ticket)).toEqual({ state: "connected" });
    });

    it("answers a code once", async () => {
        const { code } = await make();
        await approve(code);
        expect(await approve(code, "u2")).toEqual({ ok: false, reason: "gone" });
        expect(await service.describeDeviceRequest(code)).toBeNull();
        expect(world.admitted).toHaveLength(1);
    });

    it("refuses an expired code and one it never made", async () => {
        const { code } = await make();
        rows[0]!.expiresAt = new Date(Date.now() - 1);
        expect(await approve(code)).toEqual({ ok: false, reason: "gone" });
        expect(await approve("BCDFGHJK")).toEqual({ ok: false, reason: "gone" });
        expect(world.admitted).toHaveLength(0);
    });

    it("grants nothing to an account that may not use the network, and says so", async () => {
        world.refuse = true;
        const { code } = await make();
        expect(await approve(code)).toEqual({ ok: false, reason: "account" });
        expect(await approve(code)).toEqual({ ok: false, reason: "gone" });
    });

    it("refuses a device the account's network rules block, leaving the code unspent", async () => {
        const { code } = await make();
        rules.verdict = "block";
        expect(await approve(code)).toEqual({ ok: false, reason: "rules" });
        expect(world.admitted).toHaveLength(0);
        rules.verdict = "allow";
        expect(await approve(code)).toEqual({ ok: true, outcome: "connected" });
    });

    it("asks for the network's terms before granting", async () => {
        world.terms = "Be kind";
        const { code } = await make();
        expect(await approve(code)).toEqual({ ok: false, reason: "terms" });
        expect(await approve(code, "u1", true)).toEqual({ ok: true, outcome: "connected" });
    });

    it("hands the way back once when the router could not be told, to that device only", async () => {
        world.online = false;
        const { id, code } = await make();
        await approve(code);
        const other = { ...ticket, mac: "AA:BB:CC:00:11:33" };
        expect(await service.deviceRequestState(id, other)).toEqual({ state: "expired" });
        expect(await service.deviceRequestState(id, ticket)).toEqual({ state: "granted", userId: "u1" });
        expect(await service.deviceRequestState(id, ticket)).toEqual({ state: "expired" });
    });
});
