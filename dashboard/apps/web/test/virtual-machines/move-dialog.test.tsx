// @vitest-environment jsdom
/** Moving a machine between servers whose Incus is too old to keep it running: each one
 *  the reader may update has a button for it, and the move is checked again after. */

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ConnectionView } from "../../../virtual-machines/src/lib/service";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const old = { mode: "short", reason: "version", behind: ["here", "there"], problems: [], newAddress: false, without: [] };
const actions = vi.hoisted(() => ({ movePlanAction: vi.fn(), moveAction: vi.fn(), updateIncusAction: vi.fn() }));
vi.mock("../../../virtual-machines/src/actions/machines", () => actions);
vi.mock("../../../virtual-machines/src/screens/i18n", () => ({
    useVmT: () => (key: string, values?: Record<string, string>) => (values?.name ? `${key} ${values.name}` : key)
}));

const { MoveDialog } = await import("../../../virtual-machines/src/screens/move-dialog");

const connection = (id: string, name: string, console: boolean) => ({ id, name, console }) as ConnectionView;

beforeEach(() => {
    actions.movePlanAction.mockReset().mockResolvedValue({ ok: true, plan: old });
    actions.updateIncusAction.mockReset().mockResolvedValue({ ok: true });
});
afterEach(cleanup);

function open(own: boolean) {
    render(<MoveDialog target={{ connectionId: "a", name: "web-1" }} connections={[connection("a", "First", true), connection("b", "Second", own)]} onClose={() => {}} onStarted={() => {}} />);
}

it("updates a server from here, and says then that it can keep running", async () => {
    open(true);
    await screen.findByText("move.update Second");
    actions.movePlanAction.mockResolvedValue({ ok: true, plan: { ...old, mode: "live", reason: null, behind: [] } });
    fireEvent.click(screen.getByText("move.update First"));
    await screen.findByText("move.submitLive");
    expect(actions.updateIncusAction).toHaveBeenCalledWith("a");
    expect(screen.queryByText(/^move\.update /)).toBeNull();
});

it("offers only the servers the reader signs in to, and says why one failed", async () => {
    open(false);
    await screen.findByText("move.update First");
    expect(screen.queryByText("move.update Second")).toBeNull();
    actions.updateIncusAction.mockResolvedValue({ ok: false, error: "it did not finish" });
    fireEvent.click(screen.getByText("move.update First"));
    await screen.findByText("it did not finish");
    // Still possible the way it was.
    await waitFor(() => expect((screen.getByRole("button", { name: "move.submitShort" }) as HTMLButtonElement).disabled).toBe(false));
});
