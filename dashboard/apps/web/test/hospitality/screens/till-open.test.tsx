// @vitest-environment jsdom
/**
 * Opening the till at the start of the day: the float field says what it is
 * (it was a bare "0,00" box), empty opens with nothing in the drawer, and the
 * typed float is what reaches the server.
 */

import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

const VENUE = { id: "0196f1d2-0000-7000-8000-0000000000a1", currency: "EUR", cashRoundingCents: 0 };
const openShift = vi.hoisted(() => vi.fn(async (_input: unknown) => ({ ok: true })));

const t = (key: string) => key;
vi.mock("@polaris-app/hospitality/src/screens/i18n", () => ({
    useHospitalityT: () => t,
    readCache: () => null,
    writeCache: () => undefined,
    unwrap: async (call: () => Promise<{ ok: boolean; error?: string }>) => {
        const answer = await call();
        if (!answer.ok) throw new Error(answer.error ?? "refused");
        return answer;
    }
}));
vi.mock("@polaris-app/hospitality/src/actions/till", () => ({
    readTillScreenAction: vi.fn(async () => ({ ok: true, venue: VENUE, till: null, checks: [] })),
    openShiftAction: openShift
}));
vi.mock("@polaris-app/hospitality/src/actions/orders", () => ({}));
vi.mock("@polaris-app/hospitality/src/screens/format", () => ({ useHospitalityFormat: () => ({ money: (cents: number) => `${(cents / 100).toFixed(2)} EUR`, rate: (bp: number) => `${bp / 100} %` }) }));
vi.mock("@polaris-app/hospitality/src/screens/menu-screen", () => ({ useMoney: () => (cents: number) => `${(cents / 100).toFixed(2)} EUR` }));

const { TillScreen } = await import("@polaris-app/hospitality/src/screens/till-screen");
const { ToastProvider } = await import("@polaris/ui");

afterEach(cleanup);

describe("opening the till", () => {
    it("labels the float, explains it, and sends what was typed in cents", async () => {
        render(<ToastProvider><TillScreen manager /></ToastProvider>);
        const field = await screen.findByLabelText(/till\.float/);
        expect(screen.getByText("till.floatHint")).toBeTruthy();
        await userEvent.type(field, "150,50");
        await userEvent.click(screen.getByRole("button", { name: "till.open" }));
        expect(openShift).toHaveBeenCalledWith({ venueId: VENUE.id, float: 15050 });
    });
});
