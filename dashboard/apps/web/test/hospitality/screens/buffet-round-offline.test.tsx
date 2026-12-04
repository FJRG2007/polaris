// @vitest-environment jsdom
/**
 * A buffet round with no connection: the round goes to the device's offline
 * queue under the ids the dialog made (so the replay adds it once) and the
 * dialog closes saying it is queued; a server that answers and refuses keeps
 * the choice in the dialog to fix; with a connection the round is sent as before.
 */

import userEvent from "@testing-library/user-event";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({ round: vi.fn(), waste: vi.fn() }));

const t = (key: string, values?: Record<string, unknown>) => (values ? `${key} ${JSON.stringify(values)}` : key);
vi.mock("@polaris-app/hospitality/src/screens/i18n", () => ({
    useHospitalityT: () => t,
    unwrap: async (call: () => Promise<{ ok: boolean; error?: string }>) => {
        const answer = await call();
        if (!answer.ok) throw new Error(answer.error ?? "refused");
        return answer;
    }
}));
vi.mock("@polaris-app/hospitality/src/actions/orders", () => ({ buffetRoundAction: calls.round, buffetWasteAction: calls.waste }));

const { BuffetBar } = await import("@polaris-app/hospitality/src/screens/extras-till");
const { ToastProvider } = await import("@polaris/ui");

const ORDER = "0196f1d2-0000-7000-8000-0000000000c1";
const BUFFET = "0196f1d2-0000-7000-8000-0000000000d1";
const SUSHI = "0196f1d2-0000-7000-8000-0000000000d2";
const CAT = "0196f1d2-0000-7000-8000-0000000000e1";

const buffet = { minutes: 0, categoryIds: [CAT], productIds: [], perRound: 0, roundMinutes: 0, drinksIncluded: false, wasteCharge: 0, tiers: [] };
const product = { id: BUFFET, name: "Buffet", price: 2000, categoryId: CAT, available: true, buffet } as never;
const menu = { products: [{ id: SUSHI, name: "Sushi", categoryId: CAT, available: true, price: 0 }], categories: [] } as never;
const onChanged = vi.fn();
const queue = { waiting: 0, submit: vi.fn() };

function bar() {
    render(
        <ToastProvider>
            <BuffetBar orderId={ORDER} product={product} people={2} startedAt={Date.now()} rounds={0} menu={menu} money={(c) => String(c)} onChanged={onChanged} queue={queue} />
        </ToastProvider>
    );
}

async function chooseAndSend() {
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /buffet\.newRound/ }));
    await user.click(screen.getByRole("button", { name: "order.more" }));
    await user.click(screen.getByRole("button", { name: /buffet\.send/ }));
}

beforeEach(() => {
    calls.round.mockReset();
    queue.submit.mockReset();
    onChanged.mockReset();
});
afterEach(cleanup);

describe("a buffet round", () => {
    it("waits in the offline queue when the server does not answer, under the dialog's ids", async () => {
        calls.round.mockRejectedValue(new TypeError("Failed to fetch"));
        queue.submit.mockResolvedValue({ left: 1, refused: [], refusedIds: [] });
        bar();
        await chooseAndSend();
        expect(await screen.findByText("offline.queued")).toBeTruthy();
        const [ops] = queue.submit.mock.calls[0]! as [Array<{ id: string; kind: string; payload: { orderId: string; lines: Array<{ id: string; productId: string; quantity: number }> } }>];
        expect(ops).toHaveLength(1);
        expect(ops[0]!.kind).toBe("round");
        expect(ops[0]!.payload.orderId).toBe(ORDER);
        expect(ops[0]!.payload.lines).toEqual([{ id: expect.any(String), productId: SUSHI, quantity: 1 }]);
        expect(ops[0]!.id).toBe(`round:${ops[0]!.payload.lines[0]!.id}`);
        expect(calls.round.mock.calls[0]![0]).toEqual(ops[0]!.payload);
        expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("keeps the choice in the dialog when the server answers and refuses", async () => {
        calls.round.mockResolvedValue({ ok: false, error: "Too soon" });
        bar();
        await chooseAndSend();
        expect(await screen.findByText("Too soon")).toBeTruthy();
        expect(queue.submit).not.toHaveBeenCalled();
        expect(screen.getByRole("dialog")).toBeTruthy();
    });

    it("is added at once with a connection", async () => {
        calls.round.mockResolvedValue({ ok: true, fired: [], printed: null });
        bar();
        await chooseAndSend();
        await vi.waitFor(() => expect(onChanged).toHaveBeenCalled());
        expect(queue.submit).not.toHaveBeenCalled();
    });
});
