// @vitest-environment jsdom
/**
 * The host stand, rendered: a titled page whose sections each have a heading
 * the list is labelled by, a count beside it, an empty section drawn as a
 * dashed placeholder that says so, and the parties of a section in one
 * bordered list. Light and dark only differ by the design tokens.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { createDisplayFormat, DISPLAY_DEFAULTS } from "@polaris/core";
import { cleanup, render, screen, within } from "@testing-library/react";

const state = vi.hoisted(() => ({ list: [] as object[] }));

vi.mock("@polaris/app-host/client", () => ({ hostUi: { displayFormat: { useDisplayFormat: () => createDisplayFormat(DISPLAY_DEFAULTS) } } }));
vi.mock("@polaris-app/hospitality/src/screens/i18n", () => ({
    useHospitalityT: () => (key: string, values?: Record<string, unknown>) => (values ? `${key}:${Object.values(values).join(",")}` : key),
    readCache: () => null,
    writeCache: () => undefined,
    unwrap: async (call: () => Promise<{ ok: boolean }>) => {
        const answer = await call();
        if (!answer.ok) throw new Error("refused");
        return answer;
    }
}));
vi.mock("@polaris-app/hospitality/src/screens/live-client", () => ({ useHospitalityLive: () => undefined }));
vi.mock("@polaris-app/hospitality/src/actions/reservations", () => ({
    readReservationsAction: vi.fn(async () => ({ ok: true, venueId: "venue-a", list: state.list, tables: [], busy: [] }))
}));

const { ReservationsScreen } = await import("@polaris-app/hospitality/src/screens/reservations-screen");
const { ToastProvider } = await import("@polaris/ui");

afterEach(cleanup);

describe.each(["light", "dark"])("hospitality reservations (%s)", (theme) => {
    it("draws titled sections with counts and a placeholder for each empty one", async () => {
        document.documentElement.classList.toggle("dark", theme === "dark");
        state.list = [];
        render(<ToastProvider><ReservationsScreen /></ToastProvider>);
        expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("tabs.reservations");
        const waiting = await screen.findByRole("region", { name: "reservations.waitlist" });
        const empty = within(waiting).getByText("reservations.noneWaiting");
        expect(empty.className).toContain("border-dashed");
        expect(within(waiting).getByText("0").className).toContain("tabular-nums");
        expect(screen.getByRole("region", { name: "reservations.today" })).toBeTruthy();
        // Both ways to add a party are there before any data, each a full touch target.
        expect(screen.getByRole("button", { name: /reservations.addWaiting/ }).className).toContain("pointer:coarse");
    });
});
