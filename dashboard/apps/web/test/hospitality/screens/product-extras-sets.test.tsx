// @vitest-environment jsdom
/**
 * The product dialog's shared option groups: always offered, even before the
 * venue has one, and a new group made from there is saved, shown and attached
 * to the product in the same step - without saving the product under it.
 */

import userEvent from "@testing-library/user-event";
import type { FormEvent, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

const state = vi.hoisted(() => ({ saves: [] as unknown[] }));

vi.mock("@polaris/app-host/client", async () => {
    const { createDisplayFormat, DISPLAY_DEFAULTS } = await import("@polaris/core");
    const known: Record<string, unknown> = {
        displayFormat: { useDisplayFormat: () => createDisplayFormat(DISPLAY_DEFAULTS) },
        i18nProvider: { useClient: () => "browser", useLocale: () => "en-US" }
    };
    const nothing = () => null;
    const piece = new Proxy({}, { get: (_t, key) => (key === "then" ? undefined : nothing) });
    return { hostUi: new Proxy(known, { get: (target, key) => (key in target ? target[key as string] : key === "then" ? undefined : piece) }) };
});
vi.mock("@polaris-app/hospitality/src/screens/i18n", () => ({
    useHospitalityT: () => (key: string) => key,
    useHospitalityLocale: () => "en-US",
    readCache: () => null,
    writeCache: () => undefined,
    unwrap: async (call: () => Promise<{ ok: boolean; error?: string }>) => {
        const answer = await call();
        if (!answer.ok) throw new Error(answer.error ?? "refused");
        return answer;
    }
}));
// The real dialog is portalled; this one stays inline so the product form around it is a React ancestor either way.
vi.mock("@polaris-app/hospitality/src/screens/menu-screen", () => ({
    FormDialog: (props: { title: string; ready: boolean; submit: () => Promise<unknown>; onClose: () => void; children: ReactNode }) => (
        <form
            aria-label={props.title}
            onSubmit={(event) => {
                event.preventDefault();
                void props.submit().then(props.onClose);
            }}
        >
            {props.children}
            <button type="submit" disabled={!props.ready}>save</button>
        </form>
    )
}));
vi.mock("@polaris-app/hospitality/src/actions/catalog", () => ({
    saveModifierSetAction: async (input: unknown) => {
        state.saves.push(input);
        return { ok: true, id: "0196f1d2-0000-7000-8000-000000000009" };
    },
    deleteModifierSetAction: vi.fn(),
    readMenuAction: vi.fn(),
    setOptionSoldOutAction: vi.fn()
}));

const { useProductExtras } = await import("@polaris-app/hospitality/src/screens/product-extras");
type Sets = Parameters<typeof useProductExtras>[0]["sets"];

let payload: { modifierSets: string[] } | null = null;
function Harness(props: { sets: Sets; onProductSubmit: () => void }) {
    const extras = useProductExtras({ product: null, asSet: false, products: [], categories: [], sets: props.sets, typed: (c) => (c / 100).toFixed(2), routes: [] });
    payload = extras.payload;
    return (
        <form
            onSubmit={(event: FormEvent) => {
                event.preventDefault();
                props.onProductSubmit();
            }}
        >
            {extras.fields}
        </form>
    );
}

beforeEach(() => {
    state.saves = [];
    payload = null;
});
afterEach(cleanup);

describe("shared option groups on the product", () => {
    it("offers to make one when the venue has none, saves it alone and attaches it", async () => {
        const user = userEvent.setup();
        const productSubmit = vi.fn();
        render(<Harness sets={[]} onProductSubmit={productSubmit} />);
        expect(screen.getByText("extras.setsEmpty")).toBeTruthy();
        await user.click(screen.getByRole("button", { name: "extras.setCreate" }));
        await user.type(screen.getByPlaceholderText("extras.namePlaceholder"), "  Sauces ");
        await user.type(screen.getAllByLabelText("modifiers.optionName")[0]!, "Ketchup");
        await user.click(screen.getByRole("button", { name: "save" }));
        await waitFor(() => expect(screen.queryByRole("form", { name: "extras.new" })).toBeNull());
        expect(state.saves).toHaveLength(1);
        expect(productSubmit).not.toHaveBeenCalled();
        const chip = screen.getByRole("button", { name: "Sauces" });
        expect(chip.getAttribute("aria-pressed")).toBe("true");
        expect(screen.getByText("extras.sharedHint")).toBeTruthy();
        expect(payload?.modifierSets).toEqual(["0196f1d2-0000-7000-8000-000000000009"]);
        await user.click(chip);
        expect(payload?.modifierSets).toEqual([]);
    });

    it("lists the venue's groups beside the button and attaches one with a tap", async () => {
        const user = userEvent.setup();
        const sets = [{ id: "0196f1d2-0000-7000-8000-000000000001", name: "Burger extras", groups: [] }] as unknown as Sets;
        render(<Harness sets={sets} onProductSubmit={vi.fn()} />);
        expect(screen.getByRole("button", { name: "extras.setCreate" })).toBeTruthy();
        await user.click(screen.getByRole("button", { name: "Burger extras" }));
        expect(payload?.modifierSets).toEqual(["0196f1d2-0000-7000-8000-000000000001"]);
    });
});
