// @vitest-environment jsdom
/**
 * The reports screen's venue picker: a manager with more than one venue picks
 * one, or "All venues", which asks for every venue's report at once and draws
 * the totals per currency (saying when the venues use more than one), with a
 * line per venue. With one venue there is nothing to pick.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDisplayFormat, DISPLAY_DEFAULTS } from "@polaris/core";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { foldReport, type ReportRows } from "@polaris-app/hospitality/src/model/report-shape";
import { resolveRange } from "@polaris-app/hospitality/src/model/report-ranges";
import { allVenues } from "@polaris-app/hospitality/src/model/report-venues";

const NOW = new Date("2026-07-17T19:00:00Z");

function report(id: string, name: string, currency: string, sales: number) {
    const rows: ReportRows = {
        orders: [{ dim: "total", key: null, name: null, orders: 2, sales, covers: 4 }],
        products: [{ productId: "p1", name: "Caña", categoryId: null, category: null, quantity: 2, gross: sales }],
        adjustments: [],
        voids: [],
        methods: [{ method: "card", count: 2, amount: sales, tips: 0 }],
        refunds: [],
        walkouts: { count: 0, lost: 0 },
        remakes: { count: 0, quantity: 0 },
        previous: { orders: 0, sales: 0, covers: 0, refunded: 0 }
    };
    return foldReport(rows, resolveRange({ preset: "today" }, "Europe/Madrid", NOW, 360), { id, name, currency });
}

const SOL = report("venue-sol", "Bar Sol", "EUR", 5000);
const CROWN = report("venue-crown", "The Crown", "GBP", 9000);
const VENUES = [
    { id: "venue-sol", name: "Bar Sol", currency: "EUR" },
    { id: "venue-crown", name: "The Crown", currency: "GBP" }
];

const state = vi.hoisted(() => ({
    venues: [] as object[],
    read: vi.fn(),
    push: vi.fn()
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: state.push }), usePathname: () => "/hospitality/reports" }));

vi.mock("@polaris/app-host/client", () => ({ hostUi: { displayFormat: { useDisplayFormat: () => createDisplayFormat(DISPLAY_DEFAULTS) } } }));
// One translator for every render, as the app's own is.
const say = (key: string, values?: Record<string, unknown>) => (values ? `${key}:${Object.values(values).join(",")}` : key);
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
vi.mock("@polaris-app/hospitality/src/screens/live-client", () => ({ useHospitalityLive: () => undefined }));
vi.mock("@polaris-app/hospitality/src/actions/reports", () => ({ readReportAction: state.read }));
// The picker as a plain select, so the test picks by its label and value.
vi.mock("@polaris/ui", async (load) => ({
    ...(await load<object>()),
    Select: (props: { "aria-label"?: string; value: string; onValueChange: (v: string) => void; options: Array<{ value: string; label: string }> }) => (
        <select aria-label={props["aria-label"]} value={props.value} onChange={(e) => props.onValueChange(e.target.value)}>
            {props.options.map((o) => (
                <option key={o.value} value={o.value}>{o.label}</option>
            ))}
        </select>
    )
}));

const { ReportsScreen } = await import("@polaris-app/hospitality/src/screens/reports-screen");
const { ToastProvider } = await import("@polaris/ui");

beforeEach(() => {
    state.read.mockReset();
    state.read.mockImplementation(async (input: { all?: boolean }) =>
        input.all
            ? { ok: true, report: null, all: allVenues([SOL, CROWN]), venues: state.venues }
            : { ok: true, report: SOL, all: null, venues: state.venues }
    );
});
afterEach(cleanup);

describe("the reports venue picker", () => {
    it("offers All venues, and draws the totals per currency with a line per venue", async () => {
        state.venues = VENUES;
        render(<ToastProvider><ReportsScreen manager /></ToastProvider>);
        const picker = (await screen.findByRole("combobox", { name: "venue.pick" })) as HTMLSelectElement;
        expect([...picker.options].map((o) => o.textContent)).toEqual(["reports.allVenues", "Bar Sol", "The Crown"]);
        expect(picker.value).toBe("venue-sol");

        fireEvent.change(picker, { target: { value: "all" } });
        await waitFor(() => expect(state.read).toHaveBeenLastCalledWith(expect.objectContaining({ all: true, venueId: null })));
        // Two currencies: said so, never added up, and a picker for which to total.
        expect(await screen.findByText("reports.mixedCurrencies:2")).toBeTruthy();
        const currency = screen.getByRole("combobox", { name: "reports.currency" }) as HTMLSelectElement;
        expect([...currency.options].map((o) => o.value)).toEqual(["GBP", "EUR"]);
        expect(screen.getByText("reports.allVenuesNote:2")).toBeTruthy();
        const byVenue = screen.getByRole("heading", { name: "reports.sections.venues" }).closest("section")!;
        expect(within(byVenue).getByText("Bar Sol")).toBeTruthy();
        expect(within(byVenue).getByText("The Crown")).toBeTruthy();
        expect(within(byVenue).getByText(/90[.,]00/)).toBeTruthy();
        expect((screen.getByRole("combobox", { name: "venue.pick" }) as HTMLSelectElement).value).toBe("all");

        // Back to one venue: asked for that venue alone.
        fireEvent.change(screen.getByRole("combobox", { name: "venue.pick" }), { target: { value: "venue-crown" } });
        await waitFor(() => expect(state.read).toHaveBeenLastCalledWith(expect.objectContaining({ all: false, venueId: "venue-crown" })));
        // One venue picked here is the venue every screen works on (BUG-0194): the address carries it.
        expect(state.push).toHaveBeenLastCalledWith("/hospitality/reports?venue=venue-crown");
    });

    it("has nothing to pick with one venue", async () => {
        state.venues = VENUES.slice(0, 1);
        render(<ToastProvider><ReportsScreen manager /></ToastProvider>);
        await screen.findByText(/Bar Sol - reports.zone/);
        expect(screen.queryByRole("combobox", { name: "venue.pick" })).toBeNull();
    });
});
