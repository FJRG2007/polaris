// @vitest-environment jsdom
/**
 * Taking a set menu at the table, the way a waiter would on a handheld:
 * course by course, a course of one dish moving on by itself, a sold-out
 * dish not choosable, a dish's own options asked under it, the supplement
 * shown on the dish and in the price, and Add only once every course has
 * its choice.
 */

import fs from "node:fs";
import path from "node:path";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

vi.mock("@polaris-app/hospitality/src/screens/i18n", () => ({
    useHospitalityT: () => (key: string, values?: Record<string, unknown>) => (values ? `${key} ${JSON.stringify(values)}` : key)
}));

const { SetMenuDialog } = await import("@polaris-app/hospitality/src/screens/set-menu-picker");
type Props = Parameters<typeof SetMenuDialog>[0];

const uuid = (n: number) => `0196f1d2-0000-7000-8000-${String(n).padStart(12, "0")}`;
const [SALAD, SOUP, HAKE, STEAK, FLAN] = [1, 2, 3, 4, 5].map(uuid) as [string, string, string, string, string];

const product = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
    id, categoryId: uuid(90), name, description: "", price: 900, menuPrice: 900, taxRateBp: 1000, ownTaxRateBp: 1000, taxClass: null,
    allergens: [], sku: null, station: null, imageUrl: null, modifiers: [], available: true, sold: 0, schedule: null, setMenu: null, ...extra
}) as unknown as Props["products"][number];

const products = [
    product(SALAD, "Ensalada mixta"),
    product(SOUP, "Salmorejo", { allergens: ["gluten"] }),
    product(HAKE, "Merluza", { available: false }),
    product(STEAK, "Entrecot", { modifiers: [{ id: "point", name: "Punto", min: 1, max: 1, options: [{ id: "rare", name: "Poco hecho", price: 0 }, { id: "done", name: "Al punto", price: 0 }] }] }),
    product(FLAN, "Flan")
];

const setMenu = {
    courses: [
        { id: "first", name: "Primeros", course: 1, picks: 1, required: true, options: [{ productId: SALAD, supplement: 0 }, { productId: SOUP, supplement: 0 }] },
        { id: "second", name: "Segundos", course: 2, picks: 1, required: true, options: [{ productId: HAKE, supplement: 0 }, { productId: STEAK, supplement: 300 }] },
        { id: "dessert", name: "Postre", course: 3, picks: 1, required: true, options: [{ productId: FLAN, supplement: 0 }] }
    ]
};

const money = (cents: number) => `${(cents / 100).toFixed(2)} €`;

function open(onConfirm = vi.fn()) {
    const menu = { ...product(uuid(50), "Menú del día", { price: 1450 }), setMenu } as Props["product"];
    render(<SetMenuDialog product={menu} products={products} picks={[]} note="" price={1450} allergies={["gluten"]} money={money} onClose={() => undefined} onConfirm={onConfirm} />);
    return onConfirm;
}

const dishButton = (name: string) => screen.getByRole("button", { name: new RegExp(`^${name}`) });

afterEach(cleanup);

describe("SetMenuDialog", () => {
    it("goes course by course and adds the set menu with one dish each, the steak's point chosen and its supplement in the price", async () => {
        const user = userEvent.setup();
        const onConfirm = open();
        expect(screen.getByRole("button", { name: /Primeros/ }).getAttribute("aria-current")).toBe("step");
        // A dish the guests cannot eat is marked.
        expect(dishButton("Salmorejo").textContent).toContain("allergy.contains");
        await user.click(dishButton("Salmorejo"));
        // One dish to choose and nothing to ask: on to the seconds by itself.
        expect(screen.getByRole("button", { name: /Segundos/ }).getAttribute("aria-current")).toBe("step");
        expect((dishButton("Merluza") as HTMLButtonElement).disabled).toBe(true);
        expect(dishButton("Merluza").textContent).toContain("menu.soldOut");
        expect(dishButton("Entrecot").textContent).toContain("+3.00 €");
        await user.click(dishButton("Entrecot"));
        // The steak asks how it is done before the round can move on.
        await user.click(screen.getByRole("button", { name: "Al punto" }));
        await user.click(screen.getByRole("button", { name: /setMenu.next/ }));
        expect(screen.getByRole("button", { name: /Postre/ }).getAttribute("aria-current")).toBe("step");
        await user.click(dishButton("Flan"));
        const add = screen.getByRole("button", { name: /order.add/ });
        expect(add.textContent).toContain("17.50 €");
        await user.click(add);
        expect(onConfirm).toHaveBeenCalledTimes(1);
        const [picks] = onConfirm.mock.calls[0] as [Array<{ courseId: string; productId: string; modifierIds: string[]; id: string }>];
        expect(picks.map((p) => [p.courseId, p.productId, p.modifierIds])).toEqual([["first", SOUP, []], ["second", STEAK, ["done"]], ["dessert", FLAN, []]]);
        expect(new Set(picks.map((p) => p.id)).size).toBe(3);
    });

    it("keeps Add off until every course has its choice", async () => {
        const user = userEvent.setup();
        const onConfirm = open();
        await user.click(screen.getByRole("button", { name: /Postre/ }));
        await user.click(dishButton("Flan"));
        const add = screen.getByRole("button", { name: /order.add/ }) as HTMLButtonElement;
        expect(add.disabled).toBe(true);
        await user.click(add);
        expect(onConfirm).not.toHaveBeenCalled();
    });

    // BUG-0175: a dish button is a design-system Button, which does not wrap, so a
    // long name was cut mid-word on a phone instead of wrapping onto two lines.
    it("lets a long dish name wrap onto two lines inside its button", () => {
        open();
        const name = dishButton("Ensalada mixta").querySelector("span[title]");
        expect(name?.className).toContain("line-clamp-2");
        expect(name?.className).toContain("whitespace-normal");
    });

    it("never clamps text to lines in a hospitality screen without letting it wrap", () => {
        const dir = path.resolve(__dirname, "../../../../hospitality/src/screens");
        const clamped = fs
            .readdirSync(dir)
            .filter((f) => f.endsWith(".tsx"))
            .flatMap((f) => [...fs.readFileSync(path.join(dir, f), "utf8").matchAll(/"[^"]*line-clamp-\d[^"]*"/g)].map((m) => `${f}: ${m[0]}`));
        expect(clamped.length).toBeGreaterThan(0);
        expect(clamped.filter((c) => !c.includes("whitespace-normal"))).toEqual([]);
    });
});
