// @vitest-environment jsdom
/**
 * The rail's Settings page (BUG-0202), with the venue's name (BUG-0200) and
 * ticket footer (BUG-0201) on it, rendered through the real screen: the name
 * and footer start from the venue, Save waits for a change, sends them trimmed
 * the way the ticket prints them, and a footer longer than a ticket holds says
 * so and is not sent.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const say = (key: string, values?: Record<string, unknown>) => (values ? `${key}:${Object.values(values).join(",")}` : key);

const state = vi.hoisted(() => ({
    saved: [] as Array<Record<string, unknown>>,
    toasts: [] as Array<{ title: string; body?: string }>,
    venues: 1
}));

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
    readMenuAction: async () => ({
        ok: true,
        menu: {
            venues: [venue("venue-1", "Mi local"), venue("venue-2", "Terraza")].slice(0, state.venues),
            venueId: "venue-1",
            categories: [],
            products: []
        }
    }),
    saveVenueAction: async (input: Record<string, unknown>) => {
        state.saved.push(input);
        return { ok: true, id: input.id };
    }
}));

const { SettingsScreen } = await import("@polaris-app/hospitality/src/screens/settings-screen");

beforeEach(() => {
    state.saved = [];
    state.toasts = [];
    state.venues = 1;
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
