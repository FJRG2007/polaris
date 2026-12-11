// @vitest-environment jsdom
/**
 * "No sale" on the till: the drawer opens only with a reason, one tap on a
 * built-in one or typed, and the screen says what the drawer did - opened, no
 * till printer to open it, or a printer that did not answer.
 */

import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

const state = vi.hoisted(() => ({ answer: { ok: true, drawer: "printed" } as Record<string, unknown> }));
const openDrawer = vi.hoisted(() => vi.fn(async (_input: unknown) => state.answer));

const t = (key: string) => key;
vi.mock("@polaris-app/hospitality/src/screens/i18n", () => ({
    useHospitalityT: () => t,
    unwrap: async (call: () => Promise<{ ok: boolean; error?: string }>) => {
        const answer = await call();
        if (!answer.ok) throw new Error(answer.error ?? "refused");
        return answer;
    }
}));
vi.mock("@polaris-app/hospitality/src/actions/till", () => ({ openDrawerAction: openDrawer }));

const { DrawerButton, drawerWords } = await import("@polaris-app/hospitality/src/screens/drawer-button");
const { ToastProvider } = await import("@polaris/ui");

const VENUE = "0196f1d2-0000-7000-8000-0000000000a1";

beforeEach(() => {
    state.answer = { ok: true, drawer: "printed" };
    openDrawer.mockClear();
});
afterEach(cleanup);

function renderButton() {
    render(
        <ToastProvider>
            <DrawerButton venueId={VENUE} />
        </ToastProvider>
    );
}

describe("the no sale button", () => {
    it("asks for a reason before it opens the drawer, then says it opened", async () => {
        const user = userEvent.setup();
        renderButton();
        await user.click(screen.getByRole("button", { name: "drawer.button" }));
        const confirm = screen.getByRole("button", { name: "drawer.confirm" });
        expect((confirm as HTMLButtonElement).disabled).toBe(true);
        await user.click(screen.getByRole("button", { name: "reasons.drawer.change" }));
        await user.click(confirm);
        expect(openDrawer).toHaveBeenCalledOnce();
        expect(openDrawer.mock.calls[0]![0]).toMatchObject({ venueId: VENUE, reason: "reasons.drawer.change" });
        expect(await screen.findByText("drawer.opened")).toBeTruthy();
        expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("takes a reason typed in its own words", async () => {
        const user = userEvent.setup();
        renderButton();
        await user.click(screen.getByRole("button", { name: "drawer.button" }));
        await user.type(screen.getByRole("textbox", { name: "reasons.other" }), "Supplier paid at the door");
        await user.click(screen.getByRole("button", { name: "drawer.confirm" }));
        expect(openDrawer.mock.calls[0]![0]).toMatchObject({ reason: "Supplier paid at the door" });
    });

    it("tells a venue with no till printer that the drawer opens with its key", async () => {
        state.answer = { ok: true, drawer: "noPrinter" };
        const user = userEvent.setup();
        renderButton();
        await user.click(screen.getByRole("button", { name: "drawer.button" }));
        await user.click(screen.getByRole("button", { name: "reasons.drawer.count" }));
        await user.click(screen.getByRole("button", { name: "drawer.confirm" }));
        expect(await screen.findByText("drawer.noPrinter")).toBeTruthy();
    });
});

describe("drawerWords", () => {
    it("names each outcome of the kick", () => {
        expect(drawerWords("printed")).toBe("drawer.opened");
        expect(drawerWords("backup")).toBe("drawer.opened");
        expect(drawerWords("noPrinter")).toBe("drawer.noPrinter");
        expect(drawerWords("busy")).toBe("drawer.failed");
        expect(drawerWords(null)).toBe("drawer.failed");
    });
});
