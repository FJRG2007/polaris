// @vitest-environment jsdom
/**
 * The offline queue handed from one address of this Polaris to another
 * (`polarisCarry`): what one page has waiting is taken whole, the other page
 * takes only well-formed ops of a kind it sends, once each, and never a PIN.
 */

import { describe, expect, it, vi } from "vitest";

vi.mock("@polaris-app/hospitality/src/actions/till", () => ({
    markLinesAction: vi.fn(),
    moveCashAction: vi.fn(),
    payAction: vi.fn(),
    refundAction: vi.fn(),
    reopenOrderAction: vi.fn()
}));
vi.mock("@polaris-app/hospitality/src/actions/orders", () => ({ addLinesAction: vi.fn(), openOrderAction: vi.fn(), sendLinesAction: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/screens/connection", () => ({ reportReach: vi.fn(), reportWaiting: vi.fn() }));

await import("@polaris-app/hospitality/src/screens/offline");

type Carry = { take(): Promise<string>; give(json: unknown): Promise<number> };
const carry = (window as unknown as { polarisCarry: Carry }).polarisCarry;
const op = (id: string, kind = "send") => ({ id, kind, payload: { orderId: "o1" }, queuedAt: 1 });

describe("polarisCarry", () => {
    it("takes in what another address had waiting, once per op", async () => {
        expect(await carry.give(JSON.stringify([op("a"), op("b", "pay")]))).toBe(2);
        expect(await carry.give(JSON.stringify([op("a"), op("c")]))).toBe(1);
        const held = JSON.parse(await carry.take()) as { id: string }[];
        expect(held.map((o) => o.id).sort()).toEqual(["a", "b", "c"]);
    });

    it("refuses anything that is not a list of queued ops, and kinds it does not send", async () => {
        expect(await carry.give("not json")).toBe(0);
        expect(await carry.give(JSON.stringify({ id: "x" }))).toBe(0);
        expect(await carry.give(JSON.stringify([{ id: "y", kind: "send" }]))).toBe(0);
        expect(await carry.give(JSON.stringify([op("z", "dropTables")]))).toBe(0);
        expect(await carry.give(42)).toBe(0);
    });
});
