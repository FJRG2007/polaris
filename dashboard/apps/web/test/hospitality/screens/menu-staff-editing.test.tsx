// @vitest-environment jsdom
/**
 * The day-one editing a bar needs, used the way a manager and a waiter would:
 * the amount of a "Varios" typed on the keypad (or the keyboard) before it
 * goes on the round, someone on the staff renamed or given a new PIN in their
 * own row, and the menu put in order with up and down buttons, Save off until
 * something moved.
 */

import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";

const calls = vi.hoisted(() => ({
    editStaff: vi.fn(async (_input: unknown) => ({ ok: true })),
    orderCategories: vi.fn(async (_input: unknown) => ({ ok: true })),
    orderProducts: vi.fn(async (_input: unknown) => ({ ok: true }))
}));

vi.mock("@polaris-app/hospitality/src/screens/i18n", () => ({
    useHospitalityT: () => (key: string, values?: Record<string, unknown>) => (values?.name !== undefined ? `${key} ${String(values.name)}` : key),
    unwrap: async (call: () => Promise<{ ok: boolean; error?: string }>) => {
        const answer = await call();
        if (!answer.ok) throw new Error(answer.error ?? "refused");
        return answer;
    }
}));
vi.mock("@polaris-app/hospitality/src/actions/orders", () => ({ editStaffAction: calls.editStaff, moveOrderAction: vi.fn(), splitOrderAction: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/actions/pricing", () => ({ previewMoveAction: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/actions/catalog", () => ({ orderCategoriesAction: calls.orderCategories, orderProductsAction: calls.orderProducts }));

const { OpenPriceDialog } = await import("@polaris-app/hospitality/src/screens/order-dialogs");
const { StaffRowEditor } = await import("@polaris-app/hospitality/src/screens/staff-row-editor");
const { ArrangeDialog } = await import("@polaris-app/hospitality/src/screens/arrange-dialog");
const { ToastProvider } = await import("@polaris/ui");

const uuid = (n: number) => `0196f1d2-0000-7000-8000-${String(n).padStart(12, "0")}`;
const VENUE = uuid(1);
const money = (cents: number) => `${(cents / 100).toFixed(2)} EUR`;

beforeEach(() => {
    calls.editStaff.mockClear();
    calls.orderCategories.mockClear();
    calls.orderProducts.mockClear();
});
afterEach(cleanup);

describe("a product priced at sale on the till", () => {
    const misc = { id: uuid(2), name: "Varios" } as never;

    it("takes the amount on the keypad, and Add stays off until there is one", async () => {
        const user = userEvent.setup();
        const confirm = vi.fn();
        render(<OpenPriceDialog product={misc} money={money} onClose={vi.fn()} onConfirm={confirm} />);
        const add = screen.getByRole("button", { name: "order.add" }) as HTMLButtonElement;
        expect(add.disabled).toBe(true);
        for (const key of ["1", "2", "5", "0"]) await user.click(screen.getByRole("button", { name: key }));
        expect(screen.getByLabelText("order.openPriceAmount").textContent).toBe("12.50 EUR");
        await user.click(screen.getByRole("button", { name: "staff.erase" }));
        await user.click(screen.getByRole("button", { name: "00" }));
        expect(screen.getByLabelText("order.openPriceAmount").textContent).toBe("125.00 EUR");
        await user.click(add);
        expect(confirm).toHaveBeenCalledWith(12500);
    });

    it("takes it from a keyboard too, Enter adding it", async () => {
        const user = userEvent.setup();
        const confirm = vi.fn();
        render(<OpenPriceDialog product={misc} money={money} onClose={vi.fn()} onConfirm={confirm} />);
        await user.keyboard("350{Backspace}5{Enter}");
        expect(confirm).toHaveBeenCalledWith(355);
    });

    it("starts from the amount typed before when it is changed", () => {
        render(<OpenPriceDialog product={misc} price={800} money={money} onClose={vi.fn()} onConfirm={vi.fn()} />);
        expect(screen.getByLabelText("order.openPriceAmount").textContent).toBe("8.00 EUR");
    });
});

describe("someone on the staff, changed in their row", () => {
    const ana = { id: uuid(3), name: "Ana", role: "waiter", hasPin: true };

    function renderRow(pinRequired = false, onDone = vi.fn()) {
        render(
            <ToastProvider>
                <StaffRowEditor venueId={VENUE} person={ana} pinRequired={pinRequired} onDone={onDone} onCancel={vi.fn()} />
            </ToastProvider>
        );
        return onDone;
    }

    it("keeps Save off until something differs, then sends the new name with their PIN kept", async () => {
        const user = userEvent.setup();
        const onDone = renderRow();
        const save = screen.getByRole("button", { name: "actions.save" }) as HTMLButtonElement;
        expect(save.disabled).toBe(true);
        const name = screen.getByRole("textbox");
        await user.clear(name);
        await user.type(name, "Ana María");
        expect(save.disabled).toBe(false);
        await user.click(save);
        expect(calls.editStaff).toHaveBeenCalledWith({ venueId: VENUE, id: ana.id, name: "Ana María", role: "waiter", clearPin: false });
        expect(onDone).toHaveBeenCalled();
    });

    it("refuses an easy PIN before sending it, and sends a good one", async () => {
        const user = userEvent.setup();
        renderRow();
        const pin = screen.getByPlaceholderText("staff.pinKept");
        await user.type(pin, "1234");
        expect(screen.getByText("managers.pinWeak")).toBeTruthy();
        expect((screen.getByRole("button", { name: "actions.save" }) as HTMLButtonElement).disabled).toBe(true);
        await user.clear(pin);
        await user.type(pin, "4826{Enter}");
        expect(calls.editStaff).toHaveBeenCalledWith(expect.objectContaining({ pin: "4826", clearPin: false }));
    });

    it("offers to take a PIN away only where the venue does not require one", () => {
        renderRow(true);
        expect(screen.queryByText("staff.clearPin")).toBeNull();
        cleanup();
        renderRow(false);
        expect(screen.getByText("staff.clearPin")).toBeTruthy();
    });
});

describe("putting the menu in order", () => {
    const [DRINKS, TAPAS, BEER, WINE, COLA] = [10, 11, 12, 13, 14].map(uuid) as [string, string, string, string, string];
    const menu = {
        venues: [],
        venueId: null,
        categories: [
            { id: DRINKS, name: "Drinks", color: "sky", station: "bar" },
            { id: TAPAS, name: "Tapas", color: "amber", station: "kitchen" }
        ],
        products: [
            { id: BEER, categoryId: DRINKS, name: "Beer" },
            { id: WINE, categoryId: DRINKS, name: "Wine" },
            { id: COLA, categoryId: DRINKS, name: "Cola" }
        ]
    } as never;

    function renderArrange(category: string | null) {
        const onSaved = vi.fn();
        render(
            <ToastProvider>
                <ArrangeDialog menu={menu} category={category} onClose={vi.fn()} onSaved={onSaved} />
            </ToastProvider>
        );
        return onSaved;
    }

    it("moves a product up and saves that category's order, kept on the order screen", async () => {
        const user = userEvent.setup();
        const onSaved = renderArrange(DRINKS);
        const save = screen.getByRole("button", { name: "actions.save" });
        expect(save.getAttribute("aria-disabled")).toBe("true");
        expect((screen.getByRole("button", { name: "arrange.up Beer" }) as HTMLButtonElement).disabled).toBe(true);
        await user.click(screen.getByRole("button", { name: "arrange.up Cola" }));
        const rows = within(screen.getByRole("list")).getAllByRole("listitem").map((li) => li.textContent);
        expect(rows).toEqual(["1Beer", "2Cola", "3Wine"]);
        // Moving by hand turns "best sellers first" off.
        expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(false);
        await user.click(save);
        expect(calls.orderProducts).toHaveBeenCalledWith({ categoryId: DRINKS, ids: [BEER, COLA, WINE], handOrdered: true });
        expect(calls.orderCategories).not.toHaveBeenCalled();
        expect(onSaved).toHaveBeenCalled();
    });

    it("orders the categories, and sends nothing when an item is moved back where it was", async () => {
        const user = userEvent.setup();
        renderArrange(null);
        await user.click(screen.getByRole("button", { name: "arrange.down Drinks" }));
        await user.click(screen.getByRole("button", { name: "arrange.up Drinks" }));
        expect(screen.getByRole("button", { name: "actions.save" }).getAttribute("aria-disabled")).toBe("true");
        await user.click(screen.getByRole("button", { name: "arrange.down Drinks" }));
        await user.click(screen.getByRole("button", { name: "actions.save" }));
        expect(calls.orderCategories).toHaveBeenCalledWith({ ids: [TAPAS, DRINKS] });
        expect(calls.orderProducts).not.toHaveBeenCalled();
    });
});
