// @vitest-environment jsdom
/**
 * The guest menu a table's QR opens: the dishes in the first of the guest's
 * browser languages the menu is in, with this venue's prices, allergens by
 * name and sold-out dishes marked; one sentence for a link that opens nothing,
 * and a pause for an address that asks too often - checked before the slug is
 * looked at. On the phone, the allergy filter hides what the guest cannot eat
 * and a dish sold out at the bar is marked on its own.
 */

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PublicMenu as Menu } from "@polaris-app/hospitality/src/model/public-menu";

const state = vi.hoisted(() => ({
    allowed: true,
    acceptLanguage: "fr-FR,fr;q=0.9,en;q=0.8",
    rateLimit: vi.fn(),
    readPublicMenu: vi.fn()
}));

vi.mock("next/headers", () => ({ headers: async () => new Headers({ "accept-language": state.acceptLanguage }) }));
vi.mock("@polaris/app-host", () => ({
    host: {
        requestContext: { clientIp: vi.fn(async () => "203.0.113.7") },
        rateLimitService: { rateLimit: state.rateLimit },
        i18nRequest: { getLocale: vi.fn(async () => "en-US") }
    }
}));
vi.mock("@polaris-app/hospitality/src/lib/public-menu", () => ({ readPublicMenu: state.readPublicMenu }));
vi.mock("@polaris-app/hospitality/src/lib/i18n", () => ({
    hospitalityT: async () => (key: string, values?: Record<string, unknown>) => (values?.count !== undefined ? `${key}:${String(values.count)}` : key)
}));

const { PublicMenuPage } = await import("@polaris-app/hospitality/src/screens/public-menu-page");
const { PublicMenu, MENU_POLL_MS } = await import("@polaris-app/hospitality/src/screens/public-menu");

const SLUG = "abcdefghijklmnopqrstuvwx";

function menu(over: Partial<Menu> = {}): Menu {
    return {
        venue: { name: "Bar Sol", currency: "EUR", baseLanguage: "es", languages: ["es", "fr"] },
        categories: [{ id: "c1", name: "Tapas", color: "amber", imageUrl: "/api/hospitality/menu?s=x&i=pic", translations: { fr: { name: "Petites assiettes", description: "" } } }],
        products: [
            { id: "p1", categoryId: "c1", name: "Pulpo", description: "Con pimentón", translations: { fr: { name: "Poulpe", description: "" } }, price: 1450, imageUrl: null, allergens: ["molluscs"], soldOut: false },
            { id: "p2", categoryId: "c1", name: "Croquetas", description: "", translations: {}, price: 700, imageUrl: null, allergens: ["gluten", "milk"], soldOut: true },
            { id: "p3", categoryId: "c1", name: "Pimientos", description: "", translations: {}, price: 500, imageUrl: null, allergens: [], soldOut: false }
        ],
        ...over
    };
}

const words = {
    language: "language", original: "original", categories: "categories", allergies: "allergies", allergiesTitle: "allergiesTitle",
    hidden: Array.from({ length: 15 }, (_, n) => `hidden:${n}`), showAll: "showAll", soldOut: "soldOut", allergens: "allergens",
    empty: "empty", emptyFiltered: "emptyFiltered", allergenNote: "allergenNote",
    allergenNames: { gluten: "Gluten", crustaceans: "Crustaceans", eggs: "Eggs", fish: "Fish", peanuts: "Peanuts", soy: "Soy", milk: "Milk", nuts: "Tree nuts", celery: "Celery", mustard: "Mustard", sesame: "Sesame", sulphites: "Sulphites", lupin: "Lupin", molluscs: "Molluscs" }
} as const;

async function page(): Promise<string> {
    return renderToStaticMarkup(await PublicMenuPage({ slug: SLUG }));
}

beforeEach(() => {
    state.allowed = true;
    state.acceptLanguage = "fr-FR,fr;q=0.9,en;q=0.8";
    state.rateLimit.mockReset();
    state.rateLimit.mockImplementation(async () => ({ ok: state.allowed }));
    state.readPublicMenu.mockReset();
    try {
        localStorage.clear();
    } catch {
        // No storage here: the filter starts empty anyway.
    }
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe("the guest menu page", () => {
    it("opens in the guest's language, with prices, allergens and sold-out dishes", async () => {
        state.readPublicMenu.mockResolvedValue(menu());
        const html = await page();
        expect(html).toContain("Bar Sol");
        expect(html).toContain("Poulpe");
        expect(html).toContain("Petites assiettes");
        // A field with no French falls back to what was typed.
        expect(html).toContain("Con pimentón");
        expect(html).toContain('lang="fr"');
        expect(html).toContain("allergens.molluscs");
        expect(html).toMatch(/data-sold-out="true"[^]*soldOut/);
        expect(html).toContain("14,50");
        expect(state.readPublicMenu).toHaveBeenCalledWith(SLUG);
        expect(state.rateLimit).toHaveBeenCalledWith("hospitality.menu.page:203.0.113.7", expect.any(Number), 60_000);
    });

    it("shows the menu as typed to a guest whose languages it is not in", async () => {
        state.acceptLanguage = "ja,zh;q=0.8";
        state.readPublicMenu.mockResolvedValue(menu());
        const html = await page();
        expect(html).toContain("Pulpo");
        expect(html).not.toContain("Poulpe");
    });

    it("says the link opens nothing for a menu that is off, changed or unknown", async () => {
        state.readPublicMenu.mockResolvedValue(null);
        const html = await page();
        expect(html).toContain("guestMenu.goneTitle");
        expect(html).not.toContain("Bar Sol");
    });

    it("asks to wait, without reading any menu, when the address asked too often", async () => {
        state.allowed = false;
        const html = await page();
        expect(html).toContain("guestMenu.slowTitle");
        expect(state.readPublicMenu).not.toHaveBeenCalled();
    });

    it("escapes what the menu says instead of drawing it as markup", async () => {
        state.readPublicMenu.mockResolvedValue(menu({ venue: { name: "<b>Bar</b>", currency: "EUR", baseLanguage: "es", languages: ["es"] } }));
        const html = await page();
        expect(html).not.toContain("<b>Bar</b>");
        expect(html).toContain("&lt;b&gt;Bar&lt;/b&gt;");
    });
});

describe("the guest menu on the phone", () => {
    it("hides every dish with an allergen the guest picks, and shows them again", () => {
        vi.stubGlobal("fetch", vi.fn(async () => Response.json(menu())));
        render(<PublicMenu slug={SLUG} initial={menu()} language="es" locale="es-ES" words={words} />);
        expect(screen.getByText("Croquetas")).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: /allergies/ }));
        fireEvent.click(screen.getByRole("button", { name: /Gluten/ }));
        expect(screen.queryByText("Croquetas")).toBeNull();
        expect(screen.getByText("Pulpo")).toBeTruthy();
        expect(screen.getByText("hidden:1")).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: /showAll/ }));
        expect(screen.getByText("Croquetas")).toBeTruthy();
    });

    it("says so when the filter leaves nothing", () => {
        vi.stubGlobal("fetch", vi.fn(async () => Response.json(menu())));
        const only = menu({ products: [menu().products[1]!] });
        render(<PublicMenu slug={SLUG} initial={only} language={null} locale="en-US" words={words} />);
        fireEvent.click(screen.getByRole("button", { name: /allergies/ }));
        fireEvent.click(screen.getByRole("button", { name: /Milk/ }));
        expect(screen.getByText("emptyFiltered")).toBeTruthy();
    });

    it("marks a dish sold out at the bar on its own", async () => {
        vi.useFakeTimers();
        const next = menu();
        const fetch = vi.fn(async () => Response.json({ ...next, products: next.products.map((p) => (p.id === "p3" ? { ...p, soldOut: true } : p)) }));
        vi.stubGlobal("fetch", fetch);
        const { container } = render(<PublicMenu slug={SLUG} initial={menu()} language="es" locale="es-ES" words={words} />);
        expect(container.querySelector('[data-product="p3"]')?.getAttribute("data-sold-out")).toBeNull();
        await act(async () => {
            await vi.advanceTimersByTimeAsync(MENU_POLL_MS);
        });
        expect(fetch).toHaveBeenCalledWith(`/api/hospitality/menu?s=${SLUG}`, { cache: "no-store" });
        expect(container.querySelector('[data-product="p3"]')?.getAttribute("data-sold-out")).toBe("true");
    });
});
