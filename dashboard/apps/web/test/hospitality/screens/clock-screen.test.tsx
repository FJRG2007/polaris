// @vitest-environment jsdom

/**
 * The time clock used the way a waiter would on a shared till: who is on shift
 * on top, a tap on their name, the PIN pad when they have a PIN, and only what
 * they may clock from where they stand. A refusal says why on the same screen,
 * and the tag button exists only where the browser reads NFC.
 */

import userEvent from "@testing-library/user-event";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const actions = vi.hoisted(() => ({
    readClockBoardAction: vi.fn(),
    clockAction: vi.fn(),
    clockTagAction: vi.fn(),
    bindTagAction: vi.fn(),
    readMyClockAction: vi.fn()
}));
const toasts = vi.hoisted(() => [] as Array<{ title: string; body?: string }>);
vi.mock("@polaris-app/hospitality/src/actions/clock", () => actions);
vi.mock("@polaris-app/hospitality/src/screens/clock-report", () => ({ ClockReportPanel: () => <p>report</p> }));
vi.mock("@polaris-app/hospitality/src/screens/live-client", () => ({ useHospitalityLive: () => undefined }));
vi.mock("@polaris-app/hospitality/src/screens/format", () => ({ useHospitalityFormat: () => ({ time: (at: string | number) => new Date(at).toISOString().slice(11, 16) }) }));
vi.mock("@polaris-app/hospitality/src/screens/offline", () => ({
    useOfflineQueue: () => ({ waiting: 0, submit: vi.fn() }),
    sendOrQueue: async (_queue: unknown, op: { payload: Record<string, unknown> }, pin: string | undefined, send: (p: Record<string, unknown>) => Promise<{ ok: boolean; error?: string }>) => {
        const answer = await send({ ...op.payload, pin });
        if (!answer.ok) throw new Error(answer.error);
        return "done";
    }
}));
vi.mock("@polaris-app/hospitality/src/screens/i18n", () => ({
    useHospitalityT: () => (key: string, values?: Record<string, unknown>) => (values ? `${key} ${JSON.stringify(values)}` : key),
    useHospitalityLocale: () => "en-US",
    unwrap: async (call: () => Promise<{ ok: boolean; error?: string }>) => {
        const answer = await call();
        if (!answer.ok) throw new Error(answer.error);
        return answer;
    },
    readCache: () => null,
    writeCache: () => undefined
}));
vi.mock("@polaris/ui", async (load) => ({ ...(await load<object>()), useToast: () => ({ show: (toast: { title: string; body?: string }) => void toasts.push(toast) }) }));

const { ClockScreen } = await import("@polaris-app/hospitality/src/screens/clock-screen");

const ana = { id: "a", name: "Ana", color: "sky", role: "waiter", hasPin: true, hasTag: false, state: "off", since: null, spanStart: null, forgot: false };
const luis = { id: "l", name: "Luis", color: "red", role: "bar", hasPin: false, hasTag: false, state: "working", since: "2026-11-30T08:02:00.000Z", spanStart: "2026-11-30T08:02:00.000Z", forgot: false };
const board = (people: object[]) => ({ ok: true, board: { venueId: "v", people } });

beforeEach(() => {
    toasts.length = 0;
    actions.readClockBoardAction.mockResolvedValue(board([ana, luis]));
    actions.clockAction.mockImplementation(async (input: { staffId: string; pin?: string; kind: string }) =>
        input.staffId === "a" && input.pin !== "4826" ? { ok: false, error: "staff.wrongPin" } : { ok: true, done: { kind: input.kind } }
    );
});
afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
});

async function open() {
    render(<ClockScreen manager={false} />);
    await act(async () => undefined);
}

describe("ClockScreen", () => {
    it("shows who is on shift now and everyone's state", async () => {
        await open();
        expect(screen.getByText("clock.now")).toBeTruthy();
        expect(screen.getAllByText("Luis")).toHaveLength(2);
        expect(screen.getAllByText("clock.states.working").length).toBeGreaterThan(0);
        expect(screen.getByRole("button", { name: /Ana/ })).toBeTruthy();
        // No NFC in this browser: no tag button anywhere.
        expect(screen.queryByText("clock.tag.scan")).toBeNull();
    });

    it("asks for the PIN, offers only the clock-in to someone off, and clocks them in with it", async () => {
        const user = userEvent.setup();
        await open();
        await user.click(screen.getByRole("button", { name: /Ana/ }));
        expect(screen.queryByRole("button", { name: /clock.kinds.out/ })).toBeNull();
        const clockIn = screen.getByRole("button", { name: /clock.kinds.in/ });
        expect(clockIn.hasAttribute("disabled")).toBe(true);
        for (const digit of ["1", "1", "1", "1"]) await user.click(screen.getByRole("button", { name: digit }));
        await user.click(screen.getByRole("button", { name: /clock.kinds.in/ }));
        expect(await screen.findByRole("alert")).toBeTruthy();
        expect(screen.getByRole("alert").textContent).toBe("staff.wrongPin");
        for (const digit of ["4", "8", "2", "6"]) await user.click(screen.getByRole("button", { name: digit }));
        await user.click(screen.getByRole("button", { name: /clock.kinds.in/ }));
        expect(actions.clockAction).toHaveBeenLastCalledWith(expect.objectContaining({ staffId: "a", kind: "in", pin: "4826", venueId: "v" }));
        expect(toasts.at(-1)?.title).toMatch(/^clock.done.in/);
        // Back on the list, with Ana now working.
        expect(await screen.findByText("clock.everyone")).toBeTruthy();
    });

    it("lets someone without a PIN tap, offering a break or the clock-out while working", async () => {
        const user = userEvent.setup();
        await open();
        await user.click(screen.getByRole("button", { name: /^Luis/ }));
        expect(screen.queryByLabelText("staff.pin")).toBeNull();
        expect(screen.queryByRole("button", { name: /clock.kinds.in/ })).toBeNull();
        await user.click(screen.getByRole("button", { name: /clock.kinds.breakStart/ }));
        expect(actions.clockAction).toHaveBeenCalledWith(expect.objectContaining({ staffId: "l", kind: "breakStart", pin: undefined }));
    });

    it("offers the tag only where the browser reads NFC", async () => {
        vi.stubGlobal("NDEFReader", class {});
        await open();
        expect(await screen.findByText("clock.tag.scan")).toBeTruthy();
    });

    it("gives a manager the report beside the clock", async () => {
        const user = userEvent.setup();
        render(<ClockScreen manager />);
        await act(async () => undefined);
        await user.click(screen.getByRole("button", { name: "clock.views.report" }));
        expect(screen.getByText("report")).toBeTruthy();
    });
});
