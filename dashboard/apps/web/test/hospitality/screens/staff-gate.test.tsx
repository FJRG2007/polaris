// @vitest-environment jsdom

/**
 * A shared handheld asking who is serving, used the way a waiter would: no
 * question by default, one tap on a name, the PIN pad when the venue wants it,
 * and the question again after a round reaches the kitchen when the venue opted in.
 */

import userEvent from "@testing-library/user-event";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const actions = vi.hoisted(() => ({
    readOnDutyAction: vi.fn(),
    takeOverAction: vi.fn(),
    goOffDutyAction: vi.fn(async () => ({ ok: true }))
}));
vi.mock("@polaris-app/hospitality/src/actions/orders", () => actions);
vi.mock("@polaris-app/hospitality/src/screens/i18n", () => ({
    useHospitalityT: () => (key: string, values?: Record<string, unknown>) => (values ? `${key} ${JSON.stringify(values)}` : key),
    unwrap: async (call: () => Promise<{ ok: boolean; error?: string }>) => {
        const answer = await call();
        if (!answer.ok) throw new Error(answer.error);
        return answer;
    },
    readCache: () => null,
    writeCache: () => undefined
}));

const { StaffGate } = await import("@polaris-app/hospitality/src/screens/staff-gate");
const { ORDER_SENT_EVENT } = await import("@polaris-app/hospitality/src/model/staff-mode");

const ana = { id: "a", name: "Ana", color: "sky", role: "waiter", hasPin: false };
const luis = { id: "l", name: "Luis", color: "red", role: "waiter", hasPin: true };
const duty = (mode: string, current: string | null = null, askAfterSend = false) => ({ ok: true, duty: { mode, staff: [ana, luis], current, idleSeconds: 120, askAfterSend } });

beforeEach(() => {
    actions.takeOverAction.mockImplementation(async (input: { staffId: string; pin?: string }) =>
        input.staffId === "l" && input.pin !== "4826" ? { ok: false, error: "staff.wrongPin" } : { ok: true, name: input.staffId }
    );
});
afterEach(() => {
    cleanup();
    vi.clearAllMocks();
});

describe("StaffGate", () => {
    it("serves at once when the venue asks nobody (the default)", async () => {
        actions.readOnDutyAction.mockResolvedValue(duty("none"));
        render(<StaffGate><p>service</p></StaffGate>);
        expect(screen.getByText("service")).toBeTruthy();
        await act(async () => undefined);
        expect(screen.getByText("service")).toBeTruthy();
        expect(screen.queryByText("staff.who")).toBeNull();
    });

    it("serves under the device's name when the list cannot be read", async () => {
        actions.readOnDutyAction.mockRejectedValue(new Error("offline"));
        render(<StaffGate><p>service</p></StaffGate>);
        await act(async () => undefined);
        expect(screen.getByText("service")).toBeTruthy();
    });

    it("says orders go out under the device's name when the list cannot be read", async () => {
        actions.readOnDutyAction.mockRejectedValue(new Error("offline"));
        render(<StaffGate><p>service</p></StaffGate>);
        expect((await screen.findByRole("status")).textContent).toBe("staff.unavailable");
    });

    it("keeps a tapped name after a send unless the venue opted in to asking again", async () => {
        actions.readOnDutyAction.mockResolvedValue(duty("tap"));
        const user = userEvent.setup();
        render(<StaffGate><p>service</p></StaffGate>);
        await user.click(await screen.findByRole("button", { name: /Ana/ }));
        expect(await screen.findByText('staff.serving {"name":"Ana"}')).toBeTruthy();
        await act(async () => void window.dispatchEvent(new Event(ORDER_SENT_EVENT)));
        expect(screen.getByText("service")).toBeTruthy();
        expect(screen.queryByText("staff.who")).toBeNull();
        expect(actions.goOffDutyAction).not.toHaveBeenCalled();
    });

    it("takes one tap on a name, then asks again once a round is sent when the venue opted in", async () => {
        actions.readOnDutyAction.mockResolvedValue(duty("tap", null, true));
        const user = userEvent.setup();
        render(<StaffGate><p>service</p></StaffGate>);
        await user.click(await screen.findByRole("button", { name: /Ana/ }));
        expect(actions.takeOverAction).toHaveBeenCalledWith({ staffId: "a" });
        expect(await screen.findByText("service")).toBeTruthy();
        expect(screen.getByText('staff.serving {"name":"Ana"}')).toBeTruthy();
        await act(async () => void window.dispatchEvent(new Event(ORDER_SENT_EVENT)));
        expect(screen.getByText("staff.who")).toBeTruthy();
        expect(actions.goOffDutyAction).toHaveBeenCalledOnce();
    });

    it("asks the PIN in pin mode, says when it is wrong, and lets the right one in", async () => {
        actions.readOnDutyAction.mockResolvedValue(duty("pin"));
        const user = userEvent.setup();
        render(<StaffGate><p>service</p></StaffGate>);
        // Ana has no PIN: in this mode she cannot take the device.
        expect((await screen.findByRole("button", { name: /Ana/ })).hasAttribute("disabled")).toBe(true);
        await user.click(screen.getByRole("button", { name: /Luis/ }));
        for (const d of ["1", "1", "1", "1"]) await user.click(screen.getByRole("button", { name: d }));
        await user.click(screen.getByRole("button", { name: "staff.go" }));
        expect((await screen.findByRole("alert")).textContent).toBe("staff.wrongPin");
        await user.type(screen.getByLabelText("staff.pin"), "4826");
        await user.click(screen.getByRole("button", { name: "staff.go" }));
        expect(await screen.findByText("service")).toBeTruthy();
        expect(actions.takeOverAction).toHaveBeenLastCalledWith({ staffId: "l", pin: "4826" });
    });

    it("keeps a shift's person after Send, until they sign out", async () => {
        actions.readOnDutyAction.mockResolvedValue(duty("shift", "a"));
        const user = userEvent.setup();
        render(<StaffGate><p>service</p></StaffGate>);
        expect(await screen.findByText('staff.serving {"name":"Ana"}')).toBeTruthy();
        await act(async () => void window.dispatchEvent(new Event(ORDER_SENT_EVENT)));
        expect(screen.getByText("service")).toBeTruthy();
        await user.click(screen.getByRole("button", { name: /staff.signOut/ }));
        expect(screen.getByText("staff.who")).toBeTruthy();
        expect(actions.goOffDutyAction).toHaveBeenCalledOnce();
    });
});
