// @vitest-environment jsdom
/**
 * The rail's Settings page (BUG-0202), with the venue's name (BUG-0200) and
 * ticket footer (BUG-0201) on it, rendered through the real screen: the name
 * and footer start from the venue, Save waits for a change, sends them trimmed
 * the way the ticket prints them, and a footer longer than a ticket holds says
 * so and is not sent. BUG-0241: those settings are pages, one per part.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const say = (key: string, values?: Record<string, unknown>) => (values ? `${key}:${Object.values(values).join(",")}` : key);

const state = vi.hoisted(() => ({
    saved: [] as Array<Record<string, unknown>>,
    toasts: [] as Array<{ title: string; body?: string }>,
    venues: 1,
    pathname: "/hospitality/settings",
    /** What the menu read waits on, so a test can see the page before the venue arrives. */
    held: Promise.resolve() as Promise<void>
}));

vi.mock("next/navigation", () => ({ usePathname: () => state.pathname, useSearchParams: () => new URLSearchParams("venue=venue-1") }));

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
vi.mock("@polaris/ui", async (load) => ({
    ...(await load<object>()),
    useToast: () => ({ show: (toast: { title: string; body?: string }) => state.toasts.push(toast) })
}));
vi.mock("@polaris-app/hospitality/src/screens/i18n", () => ({
    useHospitalityT: () => say,
    useHospitalityLocale: () => "en-US",
    readCache: () => null,
    writeCache: () => undefined,
    unwrap: async (call: () => Promise<{ ok: boolean; error?: string }>) => {
        const answer = await call();
        if (!answer.ok) throw new Error(answer.error ?? "refused");
        return answer;
    }
}));
vi.mock("@polaris-app/hospitality/src/screens/live-client", () => ({ useHospitalityLive: () => undefined }));
// The panels that save on their own, each with reads of its own: not what is under test.
vi.mock("@polaris-app/hospitality/src/screens/managers-panel", () => ({ ManagersPanel: () => null }));
vi.mock("@polaris-app/hospitality/src/screens/printers-panel", () => ({ PrintersPanel: () => null }));
vi.mock("@polaris-app/hospitality/src/screens/gift-cards-panel", () => ({ GiftCardsPanel: () => null }));
vi.mock("@polaris-app/hospitality/src/screens/menu-link-panel", () => ({ MenuLinkPanel: () => null }));
vi.mock("@polaris-app/hospitality/src/screens/self-order-settings", () => ({ SelfOrderPanel: () => null }));
vi.mock("@polaris-app/hospitality/src/screens/staff-panel", () => ({ StaffPanel: () => null }));
vi.mock("@polaris-app/hospitality/src/screens/view-menu", () => ({ ViewPrefsFields: () => null }));

const venue = (id: string, name: string) => ({
    id,
    name,
    businessName: "",
    taxId: "",
    address: "",
    currency: "EUR",
    footer: "Gracias",
    ticketPrefix: "T",
    invoicePrefix: "F",
    invoiceRequestDays: null,
    country: "ES",
    taxRates: { standard: 2100, reduced: 1000 },
    pricesIncludeTax: true,
    cashRoundingCents: 0,
    freeAfterPaying: true,
    voidReasons: [],
    compReasons: [],
    discountLimits: {},
    staffMode: "none",
    tenders: [],
    tipsEnabled: false,
    tipPercents: [5, 10]
});

vi.mock("@polaris-app/hospitality/src/actions/catalog", () => ({
    readMenuAction: async () => {
        await state.held;
        return {
        ok: true,
        menu: {
            venues: [venue("venue-1", "Mi local"), venue("venue-2", "Terraza")].slice(0, state.venues),
            venueId: "venue-1",
            categories: [],
            products: []
        }
    };
    },
    saveVenueAction: async (input: Record<string, unknown>) => {
        state.saved.push(input);
        return { ok: true, id: input.id };
    }
}));

const { SettingsScreen } = await import("@polaris-app/hospitality/src/screens/settings-screen");
const { SETTINGS_PAGES, settingsPageAt } = await import("@polaris-app/hospitality/src/model/settings-sections");
const { hospitalityScreen } = await import("@polaris-app/hospitality/src/screens/sections");

beforeEach(() => {
    state.saved = [];
    state.toasts = [];
    state.venues = 1;
    state.pathname = "/hospitality/settings";
    state.held = Promise.resolve();
});
afterEach(cleanup);

const save = () => screen.getByRole("button", { name: "actions.save" });
const nameField = () => screen.getByRole("textbox", { name: /^venue\.name \*/ }) as HTMLInputElement;
const footerField = () => screen.getByRole("textbox", { name: /^venue\.footer/ }) as HTMLTextAreaElement;

describe("venue settings as the rail's page (BUG-0200, BUG-0201, BUG-0202)", () => {
    it("starts from the venue and waits for a change before Save does anything", async () => {
        render(<SettingsScreen />);
        await screen.findByDisplayValue("Mi local");
        expect(footerField().value).toBe("Gracias");
        expect(save().getAttribute("aria-disabled")).toBe("true");
        fireEvent.click(save());
        expect(state.saved).toHaveLength(0);
    });

    it("saves the name and the footer trimmed the way the ticket prints them", async () => {
        render(<SettingsScreen />);
        await screen.findByDisplayValue("Mi local");
        fireEvent.change(nameField(), { target: { value: "  Bar Sol de Triana " } });
        fireEvent.change(footerField(), { target: { value: " Gracias por su visita \n\n IVA incluido " } });
        expect(save().getAttribute("aria-disabled")).toBe("false");
        fireEvent.click(save());
        await waitFor(() => expect(state.saved).toHaveLength(1));
        expect(state.saved[0]).toMatchObject({ id: "venue-1", name: "Bar Sol de Triana", footer: "Gracias por su visita\nIVA incluido", currency: "EUR", country: "ES" });
        await waitFor(() => expect(state.toasts).toEqual([{ title: "venue.saved" }]));
        // Saved: nothing differs any more.
        expect(save().getAttribute("aria-disabled")).toBe("true");
    });

    it("asks the country and its tax region apart, and the currency from Polaris' list", async () => {
        render(<SettingsScreen />);
        await screen.findByDisplayValue("Mi local");
        expect(screen.getByLabelText("venue.country", { selector: "button" }).textContent).toContain("venue.countries.ES");
        // Spain has three tax territories: the region is its own choice, the Peninsula's IVA by default.
        expect(screen.getByLabelText("venue.taxRegion", { selector: "button" }).textContent).toContain("venue.regions.ES:IVA");
        // Chosen, never typed: the currency is a picker named in the reader's language.
        expect(screen.getByLabelText("venue.currency", { selector: "button" }).textContent).toContain("EUR - Euro");
        expect(screen.queryByRole("textbox", { name: /venue\.currency/ })).toBeNull();
    });

    it("will not save without a name", async () => {
        render(<SettingsScreen />);
        await screen.findByDisplayValue("Mi local");
        fireEvent.change(nameField(), { target: { value: "   " } });
        expect(save().getAttribute("aria-disabled")).toBe("true");
        fireEvent.click(save());
        expect(state.saved).toHaveLength(0);
    });

    it("says when the footer is longer than a ticket holds, and does not send it", async () => {
        render(<SettingsScreen />);
        await screen.findByDisplayValue("Mi local");
        fireEvent.change(footerField(), { target: { value: ["1", "2", "3", "4", "5", "6", "7"].join("\n") } });
        expect(footerField().getAttribute("aria-invalid")).toBe("true");
        expect(screen.getByText("venue.footerTooLong:6,240")).toBeTruthy();
        expect(save().getAttribute("aria-disabled")).toBe("true");
        fireEvent.change(footerField(), { target: { value: "Gracias\nVuelva pronto" } });
        expect(screen.getByText("venue.footerHint:6")).toBeTruthy();
        expect(screen.getByText("21/240")).toBeTruthy();
    });

    it("leaves picking the venue to the rail's switcher (BUG-0194)", async () => {
        state.venues = 2;
        render(<SettingsScreen />);
        await screen.findByDisplayValue("Mi local");
        expect(screen.queryByRole("combobox", { name: "venue.pick" })).toBeNull();
    });
});

/**
 * BUG-0241: every setting was on one long page. Each part is a page of its own
 * at its own address. BUG-0255: their list is Polaris' rail while Settings is
 * open (sidebar-sections.test.tsx), so the page draws no second one.
 */
describe("venue settings in pages (BUG-0241, BUG-0255)", () => {
    it("draws only the page at its address, with no list of pages of its own", async () => {
        render(<SettingsScreen />);
        await screen.findByDisplayValue("Mi local");
        expect(screen.queryByRole("navigation")).toBeNull();
        expect(screen.queryByRole("link")).toBeNull();
        expect(screen.queryByText("venue.rates")).toBeNull();
    });

    it("opens a page by its address, with Save under its fields", async () => {
        state.pathname = "/hospitality/settings/taxes";
        render(<SettingsScreen />);
        await screen.findByText("venue.rates");
        expect(screen.queryByDisplayValue("Mi local")).toBeNull();
        expect(screen.queryByRole("navigation")).toBeNull();
        expect(save().getAttribute("aria-disabled")).toBe("true");
    });

    it("sketches the open page's own fields while the venue is on its way, not grey blocks", async () => {
        let release = () => {};
        state.held = new Promise<void>((resolve) => (release = resolve));
        state.pathname = "/hospitality/settings/taxes";
        const { container } = render(<SettingsScreen />);
        const sketch = container.querySelector("[data-settings-skeleton]")!;
        expect(sketch.getAttribute("data-settings-skeleton")).toBe("taxes");
        // Taxes: its rates as a grid of three labeled inputs, and the prices-include switch.
        expect(sketch.querySelector("[class~='sm:grid-cols-3']")).not.toBeNull();
        expect(sketch.querySelectorAll(".rounded-full")).toHaveLength(1);
        // Every bone is the size of a label, an input or a switch - none is a guessed block.
        for (const bone of sketch.querySelectorAll(".animate-pulse")) expect(bone.className).not.toMatch(/h-(1[2-9]|[2-9]\d)/);
        release();
        await screen.findByText("venue.rates");
        expect(container.querySelector("[data-settings-skeleton]")).toBeNull();
    });

    it("sketches each page differently, the way each is laid out", async () => {
        const { SettingsSkeleton } = await import("@polaris-app/hospitality/src/screens/settings-skeleton");
        const shapes = SETTINGS_PAGES.map((page) => {
            const { container, unmount } = render(<SettingsSkeleton page={page} />);
            const html = container.innerHTML;
            unmount();
            return html.replace(/data-settings-skeleton="[a-z]+"/, "");
        });
        expect(new Set(shapes).size).toBe(SETTINGS_PAGES.length);
    });

    it("keeps what was typed on one page while another is open, and Save sends it", async () => {
        const view = render(<SettingsScreen />);
        await screen.findByDisplayValue("Mi local");
        fireEvent.change(nameField(), { target: { value: "Bar Sol" } });
        state.pathname = "/hospitality/settings/printers";
        view.rerender(<SettingsScreen />);
        expect(screen.queryByDisplayValue("Bar Sol")).toBeNull();
        // A page Save has nothing of shows it only while a change waits elsewhere.
        fireEvent.click(save());
        await waitFor(() => expect(state.saved).toHaveLength(1));
        expect(state.saved[0]).toMatchObject({ name: "Bar Sol" });
        await waitFor(() => expect(screen.queryByRole("button", { name: "actions.save" })).toBeNull());
    });

    it("answers only the pages there are", () => {
        expect(hospitalityScreen(["settings", "taxes"])?.path).toBe("settings");
        expect(hospitalityScreen(["settings"])?.path).toBe("settings");
        expect(hospitalityScreen(["settings", "nope"])).toBeNull();
        expect(hospitalityScreen(["settings", ""])).toBeNull();
        expect(hospitalityScreen(["menu", "taxes"])).toBeNull();
        expect(settingsPageAt("/hospitality/settings/staff")).toBe("staff");
        expect(settingsPageAt("/hospitality/settings")).toBe("venue");
        expect(settingsPageAt("/hospitality/menu")).toBeNull();
    });
});
