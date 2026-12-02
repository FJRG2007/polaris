// @vitest-environment jsdom
/**
 * The menu tab's product tiles, rendered through the real screen.
 *
 * Reported 2026-11-30: on the dark theme the tiles were white with white text.
 * Each tile carries its category's daylight fill and a `dark:` tint; the dark
 * theme puts no class on `<html>`, so the tint never applied (fixed in the
 * dashboard's Tailwind config, `test/design/dark-variant.test.ts`). This pins the
 * tile to a pair the variant now reaches, and the two views' densities: standard
 * draws as many tiles to a row as the rest of Polaris would, basic fewer and
 * bigger.
 */

import { act, cleanup, render, screen } from "@testing-library/react";
import { useHospitalityMode } from "@polaris-app/hospitality/src/screens/view-prefs";
import { afterEach, describe, expect, it, vi } from "vitest";

const say = (key: string, values?: Record<string, unknown>) => (values ? `${key}:${Object.values(values).join(",")}` : key);

// The dashboard's pieces this screen reaches; anything else it names renders nothing.
vi.mock("@polaris/app-host/client", async () => {
    const { createDisplayFormat, DISPLAY_DEFAULTS } = await import("@polaris/core");
    const known: Record<string, unknown> = {
        displayFormat: { useDisplayFormat: () => createDisplayFormat(DISPLAY_DEFAULTS) },
        i18nProvider: { useClient: () => "browser", useLocale: () => "en-US" },
        runAction: { runAction: async <T,>(call: () => Promise<T>) => call() }
    };
    const nothing = () => null;
    const piece = new Proxy({}, { get: (_t, key) => (key === "then" ? undefined : nothing) });
    return { hostUi: new Proxy(known, { get: (target, key) => (key in target ? target[key as string] : key === "then" ? undefined : piece) }) };
});
vi.mock("@polaris-app/hospitality/src/screens/i18n", () => ({
    useHospitalityT: () => say,
    readCache: () => null,
    writeCache: () => undefined,
    unwrap: async (call: () => Promise<{ ok: boolean }>) => {
        const answer = await call();
        if (!answer.ok) throw new Error("refused");
        return answer;
    }
}));
vi.mock("@polaris-app/hospitality/src/screens/live-client", async () => {
    const prefs = await import("@polaris-app/hospitality/src/screens/view-prefs");
    return { useHospitalityLive: () => undefined, useHospitalityMode: prefs.useHospitalityMode };
});

const VENUE = {
    id: "venue-1",
    name: "Bar Sol",
    businessName: "",
    taxId: "",
    address: "",
    currency: "EUR",
    footer: "",
    ticketPrefix: "T",
    country: "ES",
    taxRates: null,
    pricesIncludeTax: true,
    cashRoundingCents: 0,
    freeAfterPaying: true,
    voidReasons: [],
    compReasons: [],
    discountLimits: {},
    staffMode: "device",
    tenders: []
};

function product(id: string, name: string, categoryId: string, price: number) {
    return {
        id,
        categoryId,
        name,
        description: "",
        price,
        menuPrice: price,
        taxRateBp: 1000,
        ownTaxRateBp: 1000,
        taxClass: null,
        allergens: [],
        sku: null,
        station: null,
        imageUrl: null,
        modifiers: [],
        available: true,
        sold: 0
    };
}

const MENU = {
    venues: [VENUE],
    venueId: "venue-1",
    categories: [
        { id: "drinks", name: "Drinks", color: "sky", station: "bar" },
        { id: "tapas", name: "Tapas", color: "", station: "kitchen" }
    ],
    products: [product("p1", "Caña", "drinks", 250), product("p2", "Croquetas", "tapas", 750)]
};

vi.mock("@polaris-app/hospitality/src/actions/catalog", () => {
    const ok = async () => ({ ok: true });
    return new Proxy({ readMenuAction: async () => ({ ok: true, menu: MENU }) } as Record<string, unknown>, {
        get: (target, key) => (key in target ? target[key as string] : key === "then" ? undefined : ok),
        has: () => true
    });
});
vi.mock("@polaris-app/hospitality/src/actions/pricing", () => ({ setScheduleAction: async () => ({ ok: true }) }));
vi.mock("@polaris-app/hospitality/src/actions/stock", () => new Proxy({}, { get: (_t, key) => (key === "then" ? undefined : async () => ({ ok: true })), has: () => true }));

import { HospitalityScreen } from "@polaris-app/hospitality/src/screens/menu-screen";

afterEach(cleanup);

/** The View menu's switch, as the waiter would use it. */
function Basic() {
    const [, setMode] = useHospitalityMode();
    return <button type="button" onClick={() => setMode("basic")}>to-basic</button>;
}

/** The tile a product's name is drawn in. */
async function tile(name: string): Promise<HTMLElement> {
    const label = await screen.findByTitle(name);
    return label.closest<HTMLElement>(".rounded-lg.border")!;
}

describe("menu tiles", () => {
    it("pairs every tile's daylight fill with a dark tint of the same hue", async () => {
        render(<HospitalityScreen manager />);
        const drinks = await tile("Caña");
        expect(drinks.className).toContain("bg-sky-50");
        expect(drinks.className).toContain("dark:bg-sky-500/10");
        // A category with no color of its own takes one from the rotation, with its tint as well.
        const tapas = await tile("Croquetas");
        expect(tapas.className).toMatch(/\bbg-[a-z]+-50\b/);
        expect(tapas.className).toMatch(/\bdark:bg-[a-z]+-500\/10\b/);
    });

    it("draws the standard view at Polaris density and the basic view bigger", async () => {
        render(<><HospitalityScreen manager /><Basic /></>);
        expect((await tile("Caña")).parentElement!.className).toContain("lg:grid-cols-6");
        act(() => screen.getByText("to-basic").click());
        const grid = (await tile("Caña")).parentElement!;
        expect(grid.className).toContain("lg:grid-cols-4");
        expect(screen.getByTitle("Caña").className).toContain("text-lg");
    });
});
