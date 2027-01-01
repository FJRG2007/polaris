// @vitest-environment jsdom
/**
 * Self-order on screen. On the guest's phone: Add puts a dish in the basket,
 * a dish with a required choice opens its picker and adds only once the
 * choice is made, the basket shows the total and a note per line, and Send
 * hands the server product ids, quantities, choices and notes - never a price.
 * A dish the server answers sold out comes off with a sentence naming it and
 * the rest stays to send; a dish of a kind ordered from the waiter has no Add.
 * On the waiter's service screen: a guest's round waiting for an OK shows its
 * table, lines and notes, Accept sends it, Reject asks for the reason first,
 * and a table calling for the bill is done in one tap.
 */

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PublicMenu as Menu } from "@polaris-app/hospitality/src/model/public-menu";

const state = vi.hoisted(() => ({
    queue: { rounds: [] as object[], calls: [] as object[] },
    accept: vi.fn(async () => ({ ok: true, orderId: "o1", fired: 1 })),
    reject: vi.fn(async () => ({ ok: true })),
    close: vi.fn(async () => ({ ok: true }))
}));

vi.mock("@polaris-app/hospitality/src/screens/i18n", () => ({
    useHospitalityT: () => (key: string, values?: Record<string, unknown>) => (values ? `${key}:${Object.values(values).join(",")}` : key),
    unwrap: async (call: () => Promise<{ ok: boolean; error?: string }>, fallback: string) => {
        const answer = await call();
        if (!answer.ok) throw new Error(answer.error ?? fallback);
        return answer;
    }
}));
vi.mock("@polaris-app/hospitality/src/screens/live-client", () => ({ useHospitalityLive: () => undefined }));
vi.mock("@polaris-app/hospitality/src/screens/format", () => ({
    useHospitalityFormat: () => ({ time: (iso: string) => iso.slice(11, 16), money: (cents: number) => `${(cents / 100).toFixed(2)} EUR` })
}));
vi.mock("@polaris-app/hospitality/src/actions/self-order", () => ({
    readGuestQueueAction: vi.fn(async () => ({ ok: true, queue: state.queue })),
    acceptGuestRoundAction: state.accept,
    rejectGuestRoundAction: state.reject,
    closeGuestCallAction: state.close
}));

const { Ordering } = await import("@polaris-app/hospitality/src/screens/self-order");
const { GuestRequests } = await import("@polaris-app/hospitality/src/screens/guest-requests");
const { ToastProvider } = await import("@polaris/ui");

const P1 = "0196f1d2-0000-7000-8000-0000000000c1";
const P2 = "0196f1d2-0000-7000-8000-0000000000c2";
const P3 = "0196f1d2-0000-7000-8000-0000000000c3";
const SET = "0196f1d2-0000-7000-8000-0000000000c4";

const menu: Menu = {
    venue: { name: "Bar Sol", currency: "EUR", baseLanguage: "es", languages: ["es"] },
    categories: [{ id: "c1", name: "Tapas", color: "amber", imageUrl: null, translations: {} }],
    products: [
        { id: P1, categoryId: "c1", name: "Bravas", description: "", translations: {}, price: 550, imageUrl: null, allergens: [], soldOut: false, groups: [], orderable: true },
        { id: P2, categoryId: "c1", name: "Pulpo", description: "", translations: {}, price: 1450, imageUrl: null, allergens: [], soldOut: false, groups: [], orderable: true },
        {
            id: P3,
            categoryId: "c1",
            name: "Burger",
            description: "",
            translations: {},
            price: 1200,
            imageUrl: null,
            allergens: [],
            soldOut: false,
            orderable: true,
            groups: [{ id: "g1", name: "Point", min: 1, max: 1, options: [{ id: "rare", name: "Rare", price: 0 }, { id: "done", name: "Well done", price: 0 }] }]
        },
        { id: SET, categoryId: "c1", name: "Menú del día", description: "", translations: {}, price: 1500, imageUrl: null, allergens: [], soldOut: false, groups: [], orderable: false }
    ]
};

const menuWords = {
    language: "language", original: "original", categories: "categories", allergies: "allergies", allergiesTitle: "allergiesTitle",
    hidden: Array.from({ length: 15 }, (_, n) => `hidden:${n}`), showAll: "showAll", soldOut: "soldOut", allergens: "allergens",
    empty: "empty", emptyFiltered: "emptyFiltered", allergenNote: "allergenNote",
    allergenNames: { gluten: "Gluten", crustaceans: "Crustaceans", eggs: "Eggs", fish: "Fish", peanuts: "Peanuts", soy: "Soy", milk: "Milk", nuts: "Tree nuts", celery: "Celery", mustard: "Mustard", sesame: "Sesame", sulphites: "Sulphites", lupin: "Lupin", molluscs: "Molluscs" }
} as const;

const { guestWords } = await import("@polaris-app/hospitality/src/screens/self-order-words");
const words = guestWords(((key: string, values?: Record<string, unknown>) => (values ? `${key}|${Object.entries(values).map(([k, v]) => `${k}=${String(v)}`).join("|")}` : key)) as never);

beforeEach(() => {
    try {
        sessionStorage.clear();
        localStorage.clear();
    } catch {
        // No storage: the basket starts empty anyway.
    }
    state.queue = { rounds: [], calls: [] };
    for (const fn of [state.accept, state.reject, state.close]) fn.mockClear();
});
afterEach(cleanup);

function renderOrdering(send: ReturnType<typeof vi.fn>) {
    return render(
        <Ordering slug="" initial={menu} language="es" locale="es-ES" menuWords={menuWords} words={words} storageKey="test" poll={async () => null} send={send as never} askName />
    );
}

const addButton = (id: string) => within(document.querySelector(`[data-product="${id}"]`) as HTMLElement).getByRole("button");

describe("the guest's basket", () => {
    it("adds dishes, asks a required choice first, and sends ids and quantities, never a price", async () => {
        const send = vi.fn(async (_round: unknown) => ({ kind: "ok", round: { id: "r", state: "received", reason: "", total: 0, createdAt: "", pickupNo: null, lines: [] } }));
        renderOrdering(send);
        fireEvent.click(addButton(P1));
        fireEvent.click(addButton(P1));
        fireEvent.click(addButton(P3));
        const sheet = document.querySelector("[data-options-sheet]") as HTMLElement;
        const add = within(sheet).getByRole("button", { name: /selfOrder.guest.addToOrder/ });
        expect(add).toHaveProperty("disabled", true);
        fireEvent.click(within(sheet).getByRole("button", { name: "Well done" }));
        fireEvent.change(within(sheet).getByRole("textbox"), { target: { value: "no pickles" } });
        fireEvent.click(add);
        expect(document.querySelector("[data-options-sheet]")).toBeNull();
        // The set menu is asked for from the waiter: no Add.
        expect(within(document.querySelector(`[data-product="${SET}"]`) as HTMLElement).queryByRole("button")).toBeNull();

        fireEvent.click(document.querySelector("[data-basket-bar]") as HTMLElement);
        const basket = document.querySelector("[data-basket]") as HTMLElement;
        expect(basket.textContent).toContain("23,00");
        fireEvent.change(within(basket).getByLabelText(/selfOrder.guest.name/), { target: { value: "Ana" } });
        await act(async () => {
            fireEvent.click(within(basket).getByRole("button", { name: "selfOrder.guest.send" }));
        });
        expect(send).toHaveBeenCalledTimes(1);
        const round = send.mock.calls[0]![0] as { id: string; name: string; lines: unknown[] };
        expect(round.name).toBe("Ana");
        expect(round.lines).toEqual([
            { productId: P1, quantity: 2, modifierIds: [], note: "" },
            { productId: P3, quantity: 1, modifierIds: ["done"], note: "no pickles" }
        ]);
        expect(JSON.stringify(round)).not.toMatch(/price/i);
        expect(document.querySelector("[data-basket-bar]")).toBeNull();
        expect(screen.getByRole("status").textContent).toContain("selfOrder.guest.sentApproval");
    });

    it("takes off what the server says is sold out, names it, and keeps the rest to send", async () => {
        const send = vi.fn(async (_round: unknown) => ({ kind: "soldOut", soldOut: [P2], unavailable: [], invalid: [] }));
        renderOrdering(send);
        fireEvent.click(addButton(P1));
        fireEvent.click(addButton(P2));
        fireEvent.click(document.querySelector("[data-basket-bar]") as HTMLElement);
        await act(async () => {
            fireEvent.click(screen.getByRole("button", { name: "selfOrder.guest.send" }));
        });
        expect(screen.getByRole("alert").textContent).toContain("names=Pulpo");
        const lines = [...document.querySelectorAll("[data-basket] [data-line]")].map((l) => l.getAttribute("data-line"));
        expect(lines).toEqual([P1]);
        // Sent again, it goes as the same round: a lost answer never orders twice.
        await act(async () => {
            fireEvent.click(screen.getByRole("button", { name: "selfOrder.guest.send" }));
        });
        const ids = send.mock.calls.map((c) => (c[0] as { id: string }).id);
        expect(ids[0]).toBe(ids[1]);
    });
});

describe("the waiter's guest requests", () => {
    const round = {
        id: "0196f1d2-0000-7000-8000-0000000000e1",
        tableId: "t4",
        tableName: "4",
        pickupNo: null,
        name: "Ana",
        total: 1650,
        createdAt: "2026-11-30T20:15:00.000Z",
        lines: [{ name: "Bravas", quantity: 3, modifiers: [], note: "extra spicy" }]
    };

    async function renderRequests(onChanged = vi.fn()) {
        await act(async () => {
            render(
                <ToastProvider>
                    <GuestRequests venueId="v1" currency="EUR" onChanged={onChanged} />
                </ToastProvider>
            );
        });
        return onChanged;
    }

    it("draws nothing when no guest waits", async () => {
        await renderRequests();
        expect(document.querySelector("[data-guest-requests]")).toBeNull();
    });

    it("shows a waiting round with its table and notes, and Accept sends it", async () => {
        state.queue = { rounds: [round], calls: [] };
        const onChanged = await renderRequests();
        const card = document.querySelector(`[data-guest-round="${round.id}"]`) as HTMLElement;
        expect(card.textContent).toContain("selfOrder.roundAt:4");
        expect(card.textContent).toContain("Bravas");
        expect(card.textContent).toContain("extra spicy");
        expect(card.textContent).toContain("16.50 EUR");
        await act(async () => {
            fireEvent.click(within(card).getByRole("button", { name: "selfOrder.acceptFor:selfOrder.roundAt:4" }));
        });
        expect(state.accept).toHaveBeenCalledWith({ roundId: round.id });
        expect(onChanged).toHaveBeenCalled();
    });

    it("asks the reason the guest reads before rejecting", async () => {
        state.queue = { rounds: [round], calls: [] };
        await renderRequests();
        const card = document.querySelector(`[data-guest-round="${round.id}"]`) as HTMLElement;
        fireEvent.click(within(card).getByRole("button", { name: "selfOrder.rejectFor:selfOrder.roundAt:4" }));
        const confirm = within(card).getByRole("button", { name: "selfOrder.reject" });
        expect(confirm).toHaveProperty("disabled", true);
        fireEvent.change(within(card).getByRole("textbox", { name: "selfOrder.rejectReason" }), { target: { value: "Kitchen closed" } });
        await act(async () => {
            fireEvent.click(confirm);
        });
        expect(state.reject).toHaveBeenCalledWith({ roundId: round.id, reason: "Kitchen closed" });
    });

    it("closes a table's call for the bill in one tap", async () => {
        state.queue = { rounds: [], calls: [{ id: "c1", tableId: "t4", tableName: "4", kind: "bill", createdAt: "2026-11-30T20:20:00.000Z" }] };
        await renderRequests();
        const call = document.querySelector('[data-guest-call="bill"]') as HTMLElement;
        expect(call.textContent).toContain("selfOrder.callBill:4");
        await act(async () => {
            fireEvent.click(within(call).getByRole("button"));
        });
        expect(state.close).toHaveBeenCalledWith({ callId: "c1" });
    });
});

describe("a basket left on a shared screen", () => {
    it("goes before the next guest, and stays on a guest's own phone", () => {
        vi.useFakeTimers();
        try {
            const screenOf = (idleClearMs?: number) => (
                <Ordering slug="" initial={menu} language="es" locale="es-ES" menuWords={menuWords} words={words} storageKey="idle" poll={async () => null} send={vi.fn() as never} askName={false} idleClearMs={idleClearMs} />
            );
            const view = render(screenOf());
            fireEvent.click(addButton(P1));
            act(() => void vi.advanceTimersByTime(600_000));
            expect(document.querySelector("[data-basket-bar]")).not.toBeNull();
            view.rerender(screenOf(1000));
            act(() => void vi.advanceTimersByTime(1001));
            expect(document.querySelector("[data-basket-bar]")).toBeNull();
        } finally {
            vi.useRealTimers();
        }
    });
});
