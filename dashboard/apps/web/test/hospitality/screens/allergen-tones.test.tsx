// @vitest-environment jsdom
/**
 * Every EU allergen has its own picture and color, readable on both themes, and
 * the product editor draws them (BUG-0196).
 *
 * The colors are measured, not trusted: each class in `ALLERGEN_TONE` is looked
 * up in Tailwind's palette and each page background in the theme tokens, and
 * the pairs are held to WCAG 2.2 - 4.5:1 for a name, 3:1 for a picture.
 */

import { resolve } from "node:path";
import { readFileSync } from "node:fs";
import colors from "tailwindcss/colors";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ALLERGEN_KEYS } from "@polaris-app/hospitality/src/model/allergens";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { ALLERGEN_ICON, ALLERGEN_TONE } from "@polaris-app/hospitality/src/screens/allergen-icons";

type Rgb = [number, number, number];

function hex(value: string): Rgb {
    const n = Number.parseInt(value.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function hsl(h: number, s: number, l: number): Rgb {
    const a = s * Math.min(l, 1 - l);
    const f = (n: number) => {
        const k = (n + h / 30) % 12;
        return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
    };
    return [f(0), f(8), f(4)];
}

function luminance([r, g, b]: Rgb): number {
    const c = (v: number) => {
        const x = v / 255;
        return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * c(r) + 0.7152 * c(g) + 0.0722 * c(b);
}

function contrast(a: Rgb, b: Rgb): number {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
}

/** The palette color a class names (`dark:text-amber-200` -> amber 200), for the light or the dark theme. */
function pick(classes: string, property: "text" | "bg", dark: boolean): Rgb {
    const prefix = dark ? "dark:" : "";
    const found = classes.split(/\s+/).find((c) => c.startsWith(`${prefix}${property}-`) && (dark || !c.includes(":")));
    expect(found, `${prefix}${property}- in "${classes}"`).toBeTruthy();
    const [, hue = "", step = ""] = /-([a-z]+)-(\d+)$/.exec(found!) ?? [];
    const value = (colors as unknown as Record<string, Record<string, string> | undefined>)[hue]?.[step];
    expect(value, `${hue} ${step} in Tailwind's palette`).toBeTruthy();
    return hex(value!);
}

/** Every page and hover background the themes define (`tokens.css`), split by lightness. */
function backgrounds(): { light: Rgb[]; dark: Rgb[] } {
    const css = readFileSync(resolve(__dirname, "../../../../../packages/ui/src/styles/tokens.css"), "utf8");
    const found = [...css.matchAll(/--(?:background|muted):\s*(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)%\s+(\d+(?:\.\d+)?)%/g)].map((m) => ({
        l: Number(m[3]),
        rgb: hsl(Number(m[1]), Number(m[2]) / 100, Number(m[3]) / 100)
    }));
    return { light: found.filter((x) => x.l > 50).map((x) => x.rgb), dark: found.filter((x) => x.l <= 50).map((x) => x.rgb) };
}

describe("allergen pictures and colors", () => {
    it("gives each of the fourteen allergens its own picture and its own hue", () => {
        expect(ALLERGEN_KEYS).toHaveLength(14);
        for (const key of ALLERGEN_KEYS) {
            expect(ALLERGEN_ICON[key], key).toBeTruthy();
            expect(ALLERGEN_TONE[key], key).toBeTruthy();
            for (const part of [ALLERGEN_TONE[key].chip, ALLERGEN_TONE[key].chosen, ALLERGEN_TONE[key].icon]) expect(part).toContain(`-${ALLERGEN_TONE[key].hue}-`);
        }
        expect(new Set(ALLERGEN_KEYS.map((k) => ALLERGEN_TONE[k].hue)).size).toBe(14);
        expect(new Set(ALLERGEN_KEYS.map((k) => ALLERGEN_ICON[k])).size).toBe(14);
    });

    it("keeps a badge's name at 4.5:1 and a lone picture at 3:1 on both themes", () => {
        const pages = backgrounds();
        expect(pages.light.length).toBeGreaterThan(0);
        expect(pages.dark.length).toBeGreaterThan(0);
        for (const key of ALLERGEN_KEYS) {
            const tone = ALLERGEN_TONE[key];
            for (const dark of [false, true]) {
                const name = contrast(pick(tone.chip, "text", dark), pick(tone.chip, "bg", dark));
                expect(name, `${key} badge ${dark ? "dark" : "light"}: ${name.toFixed(2)}`).toBeGreaterThanOrEqual(4.5);
                for (const page of dark ? pages.dark : pages.light) {
                    const picture = contrast(pick(tone.icon, "text", dark), page);
                    expect(picture, `${key} picture ${dark ? "dark" : "light"}: ${picture.toFixed(2)}`).toBeGreaterThanOrEqual(3);
                }
            }
        }
    });
});

// The product editor, rendered through the real menu screen.
const say = (key: string, values?: Record<string, unknown>) => (values ? `${key}:${Object.values(values).join(",")}` : key);

vi.mock("@polaris/app-host/client", async () => {
    const { createDisplayFormat, DISPLAY_DEFAULTS } = await import("@polaris/core");
    const known: Record<string, unknown> = {
        displayFormat: { useDisplayFormat: () => createDisplayFormat(DISPLAY_DEFAULTS) },
        i18nProvider: { useClient: () => "browser", useLocale: () => "en-US" },
        filePicker: { useChooseFiles: () => [() => undefined, null] },
        runAction: { runAction: async <T,>(call: () => Promise<T>) => call() }
    };
    const nothing = () => null;
    const piece = new Proxy({}, { get: (_t, key) => (key === "then" ? undefined : nothing) });
    return { hostUi: new Proxy(known, { get: (target, key) => (key in target ? target[key as string] : key === "then" ? undefined : piece) }) };
});
vi.mock("@polaris-app/hospitality/src/screens/i18n", () => ({
    useHospitalityT: () => say,
    useHospitalityLocale: () => "en-US",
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

const CROQUETAS = {
    id: "p1",
    categoryId: "tapas",
    name: "Croquetas",
    description: "",
    price: 750,
    menuPrice: 750,
    taxRateBp: 1000,
    ownTaxRateBp: 1000,
    taxClass: null,
    allergens: ["gluten", "milk"],
    sku: null,
    station: null,
    imageUrl: null,
    modifiers: [],
    available: true,
    sold: 0,
    translations: {}
};

const MENU = { venues: [VENUE], venueId: "venue-1", categories: [{ id: "tapas", name: "Tapas", color: "amber", station: "kitchen" }], products: [CROQUETAS] };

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

describe("product editor", () => {
    it("shows the dish's allergens on its tile as pictures named for a screen reader", async () => {
        render(<HospitalityScreen manager />);
        const list = await screen.findByRole("list", { name: "allergens.gluten, allergens.milk" });
        const badges = within(list).getAllByRole("img");
        expect(badges.map((b) => b.getAttribute("aria-label"))).toEqual(["allergens.gluten", "allergens.milk"]);
        expect(badges[0].className).toContain("bg-amber-50");
        expect(badges[0].querySelector("svg")).toBeTruthy();
    });

    it("draws every allergen as a toggle chip with its picture, name and color, and a clear chosen state", async () => {
        render(<HospitalityScreen manager />);
        fireEvent.click(await screen.findByRole("button", { name: "menu.edit" }));
        const dialog = await screen.findByRole("dialog");
        const chips = [...dialog.querySelectorAll<HTMLButtonElement>("button[data-allergen]")];
        expect(chips.map((c) => c.dataset.allergen)).toEqual([...ALLERGEN_KEYS]);
        for (const chip of chips) {
            const key = chip.dataset.allergen as (typeof ALLERGEN_KEYS)[number];
            expect(chip.textContent).toContain(`allergens.${key}`);
            expect(chip.querySelector("svg")).toBeTruthy();
            const on = ["gluten", "milk"].includes(key);
            expect(chip.getAttribute("aria-pressed")).toBe(String(on));
            if (on) expect(chip.className).toContain(ALLERGEN_TONE[key].chosen.split(" ")[0]);
            else expect(chip.innerHTML).toContain(ALLERGEN_TONE[key].icon.split(" ")[0]);
        }
        const eggs = chips.find((c) => c.dataset.allergen === "eggs")!;
        fireEvent.click(eggs);
        expect(eggs.getAttribute("aria-pressed")).toBe("true");
        expect(eggs.className).toContain("bg-yellow-50");
        expect(within(dialog).getByText("product.allergensHint:3")).toBeTruthy();
    });

    it("draws Translations as a section with its own empty state and an Add translation button", async () => {
        render(<HospitalityScreen manager />);
        fireEvent.click(await screen.findByRole("button", { name: "menu.edit" }));
        const dialog = await screen.findByRole("dialog");
        const section = dialog.querySelector<HTMLElement>("[data-translations]")!;
        expect(section).toBeTruthy();
        expect(within(section).getByText("translations.title")).toBeTruthy();
        expect(within(section).getByText("translations.empty")).toBeTruthy();
        expect(within(section).queryByText(/translations\.count/)).toBeNull();
        expect(within(section).getByRole("button", { name: "translations.add" })).toBeTruthy();
    });
});
