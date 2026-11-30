// @vitest-environment jsdom
/**
 * The delivery board, rendered: each delivery in the column of its step, a
 * late one marked in words, what the driver collects and the change to
 * carry, the map link on OpenStreetMap; out stays off until a driver is
 * chosen; a step goes through the device's queue naming where it comes from,
 * delivered with a payment id made here, and the card moves at once; an
 * empty board says where deliveries come from.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

const state = vi.hoisted(() => ({
    answer: { ok: true, venueId: "venue-a", currency: "EUR", board: { cards: [] as object[], drivers: [] as object[] } } as Record<string, unknown>,
    submitted: [] as Array<{ id: string; kind: string; payload: Record<string, unknown> }>
}));

vi.mock("@polaris-app/hospitality/src/screens/i18n", () => ({
    useHospitalityT: () => (key: string, values?: Record<string, unknown>) => (values ? `${key}:${Object.values(values).join(",")}` : key),
    readCache: () => null,
    writeCache: () => undefined,
    unwrap: async (call: () => Promise<{ ok: boolean; error?: string }>, fallback: string) => {
        const answer = await call();
        if (!answer.ok) throw new Error(answer.error ?? fallback);
        return answer;
    }
}));
vi.mock("@polaris-app/hospitality/src/screens/live-client", () => ({ useHospitalityLive: () => undefined, useHospitalityMode: () => ["standard", () => undefined] }));
vi.mock("@polaris-app/hospitality/src/screens/offline", () => ({
    useOfflineQueue: () => ({ waiting: 0, submit: async (ops: typeof state.submitted) => (state.submitted.push(...ops), { refused: [], refusedIds: [], left: 0 }) })
}));
vi.mock("@polaris-app/hospitality/src/actions/delivery", () => ({
    readDeliveryBoardAction: vi.fn(async () => state.answer),
    cancelDeliveryAction: vi.fn(async () => ({ ok: true })),
    printDeliverySlipAction: vi.fn(async () => ({ ok: true, printed: "printed" }))
}));
vi.mock("@polaris-app/hospitality/src/screens/format", () => ({
    useHospitalityFormat: () => ({ time: (iso: string) => iso.slice(11, 16), money: (cents: number) => `${(cents / 100).toFixed(2)} EUR` })
}));
vi.mock("@polaris-app/hospitality/src/screens/menu-screen", () => ({ useMoney: () => (cents: number) => `${(cents / 100).toFixed(2)} EUR` }));

const { DeliveryScreen } = await import("@polaris-app/hospitality/src/screens/delivery-screen");
const { ToastProvider } = await import("@polaris/ui");

afterEach(() => {
    cleanup();
    state.submitted = [];
});

const card = (over: Record<string, unknown>) => ({
    orderId: "o1",
    name: "Lucía",
    phone: "600112233",
    address: "Calle Feria 12, 41003 Sevilla",
    mapUrl: "https://www.openstreetmap.org/search?query=Calle%20Feria%2012%2C%2041003%20Sevilla",
    notes: "",
    wantedAt: null,
    receivedAt: "2026-11-30T19:00:00.000Z",
    status: "received",
    payment: "cash",
    changeFor: 5000,
    driverId: null,
    driverName: "",
    times: { kitchenAt: null, readyAt: null, outAt: null, deliveredAt: null, canceledAt: null },
    items: 2,
    total: 2350,
    due: 2350,
    collect: 2350,
    change: 2650,
    paid: false,
    ticketNo: null,
    late: false,
    ...over
});

describe("hospitality delivery board", () => {
    it("puts each delivery in its column, with what to collect, the change and the map", async () => {
        state.answer = {
            ok: true,
            venueId: "venue-a",
            currency: "EUR",
            board: {
                drivers: [{ id: "d1", name: "Luis" }],
                cards: [
                    card({ orderId: "o1", name: "Lucía", late: true, wantedAt: "2026-11-30T19:30:00.000Z" }),
                    card({ orderId: "o2", name: "Pedro", status: "ready", payment: "card", change: 0 }),
                    card({ orderId: "o3", name: "Marta", status: "delivered", times: { kitchenAt: null, readyAt: null, outAt: null, deliveredAt: "2026-11-30T20:10:00.000Z", canceledAt: null } })
                ]
            }
        };
        render(<ToastProvider><DeliveryScreen manager /></ToastProvider>);
        const lucia = await screen.findByRole("article", { name: "Lucía" });
        expect(lucia.closest("section")?.getAttribute("aria-labelledby")).toBe("delivery-received");
        expect(within(lucia).getByText(/delivery.board.late/)).toBeTruthy();
        expect(within(lucia).getByText(/delivery.board.collect:23.50 EUR/)).toBeTruthy();
        expect(within(lucia).getByText("delivery.board.change:26.50 EUR")).toBeTruthy();
        expect(within(lucia).getByRole("link", { name: /delivery.board.map/ }).getAttribute("href")).toMatch(/^https:\/\/www\.openstreetmap\.org\/search\?query=/);
        const pedro = screen.getByRole("article", { name: "Pedro" });
        expect(pedro.closest("section")?.getAttribute("aria-labelledby")).toBe("delivery-ready");
        // Finished ones are listed apart, not as cards.
        expect(screen.queryByRole("article", { name: "Marta" })).toBeNull();
        expect(screen.getByText("Marta")).toBeTruthy();
    });

    it("keeps a ready delivery in until it has a driver, and sends a step through the queue naming where it comes from", async () => {
        state.answer = { ok: true, venueId: "venue-a", currency: "EUR", board: { drivers: [{ id: "d1", name: "Luis" }], cards: [card({ orderId: "o2", name: "Pedro", status: "ready" }), card({ orderId: "o4", name: "Rosa", status: "ready", driverId: "d1", driverName: "Luis" })] } };
        render(<ToastProvider><DeliveryScreen manager /></ToastProvider>);
        const pedro = await screen.findByRole("article", { name: "Pedro" });
        expect((within(pedro).getByRole("button", { name: /delivery.steps.out/ }) as HTMLButtonElement).disabled).toBe(true);
        const rosa = screen.getByRole("article", { name: "Rosa" });
        fireEvent.click(within(rosa).getByRole("button", { name: /delivery.steps.out/ }));
        expect(state.submitted).toEqual([{ id: "delivery:o4:ready:out", kind: "delivery", payload: { orderId: "o4", from: "ready", to: "out" } }]);
        // On its way at once.
        expect(screen.getByRole("article", { name: "Rosa" }).closest("section")?.getAttribute("aria-labelledby")).toBe("delivery-out");
    });

    it("marks it delivered with a payment id made on this device", async () => {
        state.answer = { ok: true, venueId: "venue-a", currency: "EUR", board: { drivers: [], cards: [card({ orderId: "o5", name: "Juan", status: "out", driverId: "d1", driverName: "Luis" })] } };
        render(<ToastProvider><DeliveryScreen manager /></ToastProvider>);
        const juan = await screen.findByRole("article", { name: "Juan" });
        fireEvent.click(within(juan).getByRole("button", { name: /delivery.steps.delivered/ }));
        expect(state.submitted[0]).toMatchObject({ kind: "delivery", payload: { orderId: "o5", from: "out", to: "delivered", paymentId: expect.stringMatching(/^[0-9a-f-]{36}$/) } });
    });

    it("says where deliveries come from when there are none", async () => {
        state.answer = { ok: true, venueId: "venue-a", currency: "EUR", board: { cards: [], drivers: [] } };
        render(<ToastProvider><DeliveryScreen manager /></ToastProvider>);
        expect(await screen.findByText("delivery.board.empty")).toBeTruthy();
        expect(screen.getByText("delivery.board.emptyHint")).toBeTruthy();
    });
});
