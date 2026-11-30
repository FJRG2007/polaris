/**
 * The public self-order route: limited per address before anything is read,
 * and per table on every write; a malformed token, phone id or body answers
 * without reaching the database; a link that takes no orders answers 404; a
 * round the server could not take answers 409 with what to take off, never
 * cached.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    rateLimit: vi.fn(),
    submitTableRound: vi.fn(),
    callFromTable: vi.fn(),
    readTableMenu: vi.fn(),
    readTableStatus: vi.fn(),
    limited: new Set<string>()
}));

vi.mock("@polaris/app-host", () => ({
    host: {
        requestContext: { clientIp: vi.fn(async () => "203.0.113.9") },
        rateLimitService: { rateLimit: state.rateLimit }
    }
}));
vi.mock("@polaris-app/hospitality/src/lib/self-order", () => ({
    submitTableRound: state.submitTableRound,
    callFromTable: state.callFromTable,
    readTableMenu: state.readTableMenu,
    readTableStatus: state.readTableStatus
}));

const route = await import("@polaris-app/hospitality/src/routes/api/hospitality/self-order/route");

const TOKEN = "abcdefghijklmnopqrstuvwx";
const PHONE = "phone-aaaaaaaaaaaaaaaa";
const ROUND = { id: "0196f1d2-0000-7000-8000-0000000000e1", lines: [{ productId: "0196f1d2-0000-7000-8000-0000000000c1", quantity: 1 }] };

const get = (query: string) => route.GET(new Request(`https://polaris.example.test/api/hospitality/self-order?${query}`));
const post = (body: unknown) =>
    route.POST(new Request("https://polaris.example.test/api/hospitality/self-order", { method: "POST", headers: { "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) }));

beforeEach(() => {
    state.limited = new Set();
    state.rateLimit.mockReset();
    state.rateLimit.mockImplementation(async (key: string) => ({ ok: ![...state.limited].some((prefix) => key.startsWith(prefix)) }));
    for (const fn of [state.submitTableRound, state.callFromTable, state.readTableMenu, state.readTableStatus]) fn.mockReset();
});

describe("the self-order route", () => {
    it("asks an address that asks too often to wait, before reading anything", async () => {
        state.limited.add("hospitality.selforder.read:");
        state.limited.add("hospitality.selforder.write:");
        const read = await get(`t=${TOKEN}&menu=1`);
        expect(read.status).toBe(429);
        expect(read.headers.get("retry-after")).toBe("60");
        expect((await post({ action: "round", token: TOKEN, phoneId: PHONE, round: ROUND })).status).toBe(429);
        expect(state.readTableMenu).not.toHaveBeenCalled();
        expect(state.submitTableRound).not.toHaveBeenCalled();
    });

    it("limits each table's writes on its own token", async () => {
        state.limited.add(`hospitality.selforder.table:${TOKEN}`);
        expect((await post({ action: "call", token: TOKEN, phoneId: PHONE, kind: "waiter" })).status).toBe(429);
        expect(state.callFromTable).not.toHaveBeenCalled();
        expect(state.rateLimit).toHaveBeenCalledWith("hospitality.selforder.write:203.0.113.9", expect.any(Number), 60_000);
    });

    it("answers 404 for a malformed token or phone, and for a link that takes no orders", async () => {
        expect((await get("t=../../etc&menu=1")).status).toBe(404);
        expect((await get(`t=${TOKEN}&p=short`)).status).toBe(404);
        state.readTableMenu.mockResolvedValue(null);
        const gone = await get(`t=${TOKEN}&menu=1`);
        expect(gone.status).toBe(404);
        expect(gone.headers.get("cache-control")).toBe("no-store");
        state.submitTableRound.mockResolvedValue({ ok: false, error: "gone" });
        expect((await post({ action: "round", token: TOKEN, phoneId: PHONE, round: ROUND })).status).toBe(404);
        state.callFromTable.mockResolvedValue(false);
        expect((await post({ action: "call", token: TOKEN, phoneId: PHONE, kind: "bill" })).status).toBe(404);
    });

    it("refuses a body that does not parse or breaks the limits, without reading anything", async () => {
        expect((await post("{not json")).status).toBe(400);
        expect((await post({ action: "round", token: TOKEN, phoneId: PHONE, round: { ...ROUND, lines: [{ ...ROUND.lines[0], quantity: 999 }] } })).status).toBe(400);
        expect((await post({ action: "round", token: TOKEN, phoneId: PHONE, round: { ...ROUND, lines: [{ ...ROUND.lines[0], note: "x".repeat(40_000) }] } })).status).toBe(400);
        expect(state.submitTableRound).not.toHaveBeenCalled();
    });

    it("hands back the round, or what to take off with 409", async () => {
        state.submitTableRound.mockResolvedValueOnce({ ok: true, round: { id: ROUND.id, state: "received" } });
        const ok = await post({ action: "round", token: TOKEN, phoneId: PHONE, round: ROUND });
        expect(ok.status).toBe(200);
        expect(state.submitTableRound).toHaveBeenCalledWith(TOKEN, PHONE, { id: ROUND.id, name: "", lines: [{ ...ROUND.lines[0], modifierIds: [], note: "" }] });
        state.submitTableRound.mockResolvedValueOnce({ ok: false, error: "soldOut", soldOut: [ROUND.lines[0]!.productId], unavailable: [], invalid: [] });
        const sold = await post({ action: "round", token: TOKEN, phoneId: PHONE, round: ROUND });
        expect(sold.status).toBe(409);
        expect(await sold.json()).toMatchObject({ error: "soldOut", soldOut: [ROUND.lines[0]!.productId] });
    });

    it("reads this phone's status for its table", async () => {
        state.readTableStatus.mockResolvedValue({ ordering: true, rounds: [], calls: { waiter: false, bill: false } });
        const answer = await get(`t=${TOKEN}&p=${PHONE}`);
        expect(answer.status).toBe(200);
        expect(state.readTableStatus).toHaveBeenCalledWith(TOKEN, PHONE);
    });
});
