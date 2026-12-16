// @vitest-environment jsdom
/**
 * The menu's duplicate and import tools (owner, 2026-12-07, items 16 and 17):
 * duplicates are offered, never merged on their own, and "Keep both" stays
 * kept; items from another venue or a file are previewed with what happens to
 * each, imported as previewed, and the toast offers Undo.
 */

import { freshWebStorage } from "../../helpers/memory-storage";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const state = vi.hoisted(() => ({
    merges: [] as Array<{ keepId: string; dropId: string }>,
    previews: [] as unknown[],
    applies: [] as Array<Record<string, unknown>>,
    undos: [] as unknown[],
    toasts: [] as Array<{
        title: string;
        body?: string;
        actions?: Array<{ label: string; run: () => Promise<unknown> }>;
    }>,
    choose: vi.fn(async () => [] as File[])
}));

vi.mock("@polaris/app-host/client", () => ({
    hostUi: { filePicker: { useChooseFiles: () => [state.choose, null] } }
}));

const say = (key: string, values?: Record<string, unknown>) =>
    values ? `${key}:${Object.values(values).join(",")}` : key;

vi.mock("@polaris-app/hospitality/src/screens/i18n", () => ({
    useHospitalityT: () => say,
    unwrap: async (call: () => Promise<{ ok: boolean; error?: string }>) => {
        const answer = await call();
        if (!answer.ok) throw new Error(answer.error ?? "refused");
        return answer;
    }
}));
vi.mock("@polaris-app/hospitality/src/screens/menu-screen", () => ({
    Field: (props: { label: string; children: React.ReactNode }) => (
        <label>
            {props.label}
            {props.children}
        </label>
    )
}));
vi.mock("@polaris-app/hospitality/src/screens/stock-shared", () => ({ download: vi.fn() }));
vi.mock("@polaris/ui", async (load) => ({
    ...(await load<object>()),
    useToast: () => ({ show: (toast: (typeof state.toasts)[number]) => state.toasts.push(toast) }),
    Select: (props: {
        "aria-label"?: string;
        placeholder?: string;
        value: string;
        onValueChange: (v: string) => void;
        options: Array<{ value: string; label: string }>;
    }) => (
        <select
            aria-label={props["aria-label"] ?? props.placeholder}
            value={props.value}
            onChange={(e) => props.onValueChange(e.target.value)}
        >
            {props.options.map((o) => (
                <option key={o.value} value={o.value}>
                    {o.label}
                </option>
            ))}
        </select>
    )
}));

const BUNDLE = {
    format: "polaris-hospitality-menu",
    version: 1,
    currency: "EUR",
    venue: "Bar Norte",
    categories: [],
    modifierSets: [],
    products: []
};
const plan = {
    items: [
        {
            key: "k-cana",
            name: "Caña",
            category: "Bebidas",
            price: 280,
            status: "same",
            match: { id: "p-cana", name: "Caña", price: 250 },
            action: "skip",
            actions: ["skip", "price", "add"]
        },
        {
            key: "k-burger",
            name: "Burger",
            category: "Burgers",
            price: 1200,
            status: "new",
            match: null,
            action: "add",
            actions: ["add", "skip"]
        }
    ],
    categories: { reuse: {}, create: [] },
    modifierSets: { reuse: {}, create: [] }
};

vi.mock("@polaris-app/hospitality/src/actions/catalog", () => ({
    mergeProductsAction: async (input: { keepId: string; dropId: string }) => (
        state.merges.push(input),
        { ok: true }
    ),
    readOptionAreasAction: async () => ({
        ok: true,
        areas: [
            { id: "terrace", name: "Terraza", venueId: "sur" },
            { id: "other", name: "Otra", venueId: "norte" }
        ]
    }),
    exportMenuAction: async () => ({
        ok: true,
        bundle: BUNDLE,
        left: 0,
        fileName: "bar-norte.polaris-menu.json"
    }),
    previewMenuImportAction: async (input: unknown) => (
        state.previews.push(input),
        { ok: true, plan, signature: "sig-1", otherCurrency: null }
    ),
    applyMenuImportAction: async (input: Record<string, unknown>) => (
        state.applies.push(input),
        { ok: true, added: 1, repriced: 1, skipped: 0, changeId: "change-1" }
    ),
    undoMenuImportAction: async (input: unknown) => (
        state.undos.push(input),
        { ok: true, removed: 1, kept: 0 }
    )
}));

const { DuplicatesDialog, MenuTransferDialog } =
    await import("@polaris-app/hospitality/src/screens/catalog-tools");

const product = (id: string, name: string, over: Record<string, unknown> = {}) => ({
    id,
    categoryId: "drinks",
    name,
    description: "",
    price: 250,
    menuPrice: 250,
    taxRateBp: 1000,
    ownTaxRateBp: 1000,
    taxClass: null,
    allergens: [],
    sku: null,
    station: null,
    imageUrl: null,
    modifiers: [],
    available: true,
    sold: 0,
    ...over
});

const menu = (
    products = [
        product("a", "Caña"),
        product("b", "caña"),
        product("c", "Caña", { menuPrice: 300 })
    ]
) =>
    ({
        venues: [
            { id: "sur", name: "Bar Sur" },
            { id: "norte", name: "Bar Norte" }
        ],
        venueId: "sur",
        categories: [{ id: "drinks", name: "Bebidas", color: "sky", station: "bar" }],
        products
    }) as never;

const money = (cents: number) => `${(cents / 100).toFixed(2)} EUR`;

beforeEach(() => {
    state.merges = [];
    state.previews = [];
    state.applies = [];
    state.undos = [];
    state.toasts = [];
    freshWebStorage();
});
afterEach(cleanup);

describe("DuplicatesDialog", () => {
    it("offers only the items that are surely the same, merges into the one picked, and nothing on its own", async () => {
        const saved = vi.fn();
        render(
            <DuplicatesDialog
                menu={menu()}
                money={money}
                onClose={() => undefined}
                onSaved={saved}
            />
        );
        const groups = await screen.findAllByRole("radiogroup");
        expect(groups).toHaveLength(1);
        // "Caña" at 3.00 is another item (a large one), never grouped.
        expect(within(groups[0]!).getAllByRole("radio")).toHaveLength(2);
        expect(state.merges).toEqual([]);
        fireEvent.click(within(groups[0]!).getAllByRole("radio")[1]!);
        fireEvent.click(screen.getByRole("button", { name: "duplicates.merge:1" }));
        await waitFor(() => expect(state.merges).toEqual([{ keepId: "b", dropId: "a" }]));
        expect(saved).toHaveBeenCalled();
    });

    it("remembers Keep both, so the group is not offered again", async () => {
        const { unmount } = render(
            <DuplicatesDialog
                menu={menu()}
                money={money}
                onClose={() => undefined}
                onSaved={() => undefined}
            />
        );
        fireEvent.click(await screen.findByRole("button", { name: "duplicates.keepBoth" }));
        expect(await screen.findByText("duplicates.none")).toBeTruthy();
        unmount();
        render(
            <DuplicatesDialog
                menu={menu()}
                money={money}
                onClose={() => undefined}
                onSaved={() => undefined}
            />
        );
        expect(await screen.findByText("duplicates.none")).toBeTruthy();
        expect(state.merges).toEqual([]);
    });
});

describe("MenuTransferDialog", () => {
    it("previews another venue's items into this one, imports them as chosen, and offers Undo", async () => {
        const saved = vi.fn();
        const closed = vi.fn();
        render(<MenuTransferDialog menu={menu()} money={money} onClose={closed} onSaved={saved} />);
        expect(await screen.findByText("menuTransfer.summary:1,1,0")).toBeTruthy();
        expect(state.previews.at(-1)).toEqual({ bundle: BUNDLE, venueId: "sur", areaId: null });
        // Only this venue's areas are offered as where the items go.
        const into = screen.getByRole("combobox", {
            name: "menuTransfer.sharedMenu"
        }) as HTMLSelectElement;
        expect([...into.options].map((o) => o.textContent)).toEqual([
            "menuTransfer.sharedMenu",
            "Terraza"
        ]);
        expect(screen.getByText("Caña").closest("li")!.textContent).toContain(
            "menuTransfer.like:Caña,2.50 EUR"
        );

        // Skipping the same item by default: one item to import, until the person asks for its price too.
        expect(screen.getByRole("button", { name: "menuTransfer.apply:1" })).toBeTruthy();
        fireEvent.change(screen.getByRole("combobox", { name: "Caña" }), {
            target: { value: "price" }
        });
        fireEvent.click(screen.getByRole("button", { name: "menuTransfer.apply:2" }));
        await waitFor(() => expect(state.applies).toHaveLength(1));
        expect(state.applies[0]).toEqual({
            bundle: BUNDLE,
            venueId: "sur",
            areaId: null,
            signature: "sig-1",
            choices: { "k-cana": "price" }
        });
        await waitFor(() => expect(closed).toHaveBeenCalled());
        const toast = state.toasts.at(-1)!;
        expect(toast.title).toBe("menuTransfer.done:1,1");
        await toast.actions![0]!.run();
        expect(state.undos).toEqual([{ changeId: "change-1" }]);
        expect(state.toasts.at(-1)!.title).toBe("menuTransfer.undone:1,0");
    });

    it("reads a picked file, and says so when it is not a menu file", async () => {
        render(
            <MenuTransferDialog
                menu={menu()}
                money={money}
                onClose={() => undefined}
                onSaved={() => undefined}
            />
        );
        await screen.findByText("menuTransfer.summary:1,1,0");
        fireEvent.change(screen.getByRole("combobox", { name: "menuTransfer.source" }), {
            target: { value: "file" }
        });
        const button = document.querySelector("[data-menu-file]") as HTMLButtonElement;
        const bad = new File(["not json"], "menu.json", { type: "application/json" });
        state.choose.mockResolvedValueOnce([bad]);
        fireEvent.click(button);
        expect(await screen.findByRole("alert")).toHaveProperty(
            "textContent",
            "menuTransfer.badFile"
        );
        const before = state.previews.length;
        const good = new File([JSON.stringify(BUNDLE)], "menu.json", { type: "application/json" });
        state.choose.mockResolvedValueOnce([good]);
        fireEvent.click(button);
        await waitFor(() => expect(state.previews.length).toBe(before + 1));
        expect(screen.queryByRole("alert")).toBeNull();
    });
});
