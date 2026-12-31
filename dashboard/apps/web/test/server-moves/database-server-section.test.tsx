// @vitest-environment jsdom
/** Moving a database from its settings: what it says beforehand, and a refusal in words. */

import { MessagesWrapper } from "../setup/i18n";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import type { MoveReply } from "@/app/(app)/apps/deploy/server-move-actions";

const refresh = vi.fn();
const onMoved = vi.fn();
let move: Record<string, unknown> | null = null;
const startDatabaseMoveAction = vi.fn(async (): Promise<MoveReply> => ({}));

vi.mock("@/components/use-live-resource", () => ({
    useLiveRead: () => ({ data: { move }, refresh })
}));
vi.mock("@/components/server-picker", () => ({
    ServerPicker: ({
        onValueChange,
        disabled
    }: {
        onValueChange: (id: string, picked: { name: string }) => void;
        disabled?: boolean;
    }) => (
        <button
            type="button"
            disabled={disabled}
            onClick={() => onValueChange("server-b", { name: "Second" })}
        >
            pick
        </button>
    )
}));
vi.mock("@/app/(app)/apps/deploy/server-move-actions", () => ({
    startDatabaseMoveAction,
    startServerMoveAction: vi.fn(),
    finishServerMoveAction: vi.fn(),
    moveForecastAction: async () => ({ cut: "waits", manual: [], replaced: [] })
}));

const { DatabaseServerSection } =
    await import("@/app/(app)/apps/deploy/database-server-section");

const SERVER = {
    id: "server-a",
    name: "First",
    environmentId: "env",
    openPort: null as number | null,
    keptVersion: null as string | null
};
const show = (server = SERVER) =>
    render(
        <DatabaseServerSection databaseId="db" server={server} manage onMoved={onMoved} />,
        { wrapper: MessagesWrapper }
    );

beforeEach(() => {
    move = null;
});
afterEach(() => {
    cleanup();
    vi.clearAllMocks();
});

it("offers the move only once another server is chosen, and says what changes", async () => {
    const page = show({ ...SERVER, openPort: 5433, keptVersion: "16" });
    expect(page.queryByRole("button", { name: "Move to Second" })).toBeNull();
    expect(page.container.textContent).not.toContain("5433");
    fireEvent.click(page.getByText("pick"));
    expect(page.container.textContent).toContain("port 5433 of First");
    expect(page.container.textContent).toContain("no longer go back to version 16");
    fireEvent.click(page.getByRole("button", { name: "Move to Second" }));
    await waitFor(() => expect(startDatabaseMoveAction).toHaveBeenCalledWith("db", "server-b"));
    await waitFor(() => expect(onMoved).toHaveBeenCalled());
});

it("says why it cannot be moved", async () => {
    startDatabaseMoveAction.mockResolvedValueOnce({ refused: "cluster" });
    const page = show();
    fireEvent.click(page.getByText("pick"));
    fireEvent.click(page.getByRole("button", { name: "Move to Second" }));
    const alert = await waitFor(() => page.getByRole("alert"));
    expect(alert.textContent).toContain("several containers");
    expect(onMoved).not.toHaveBeenCalled();
});

it("shows how it is going and offers nothing else meanwhile", () => {
    move = {
        state: "copying",
        from: "First",
        to: "Second",
        copiedBytes: 1,
        totalBytes: 2,
        stopped: false,
        holds: true,
        manual: [],
        replaced: [],
        problem: null,
        finishedAt: null
    };
    const page = show();
    expect(page.container.textContent).toContain("Copying its files to Second");
    expect((page.getByText("pick") as HTMLButtonElement).disabled).toBe(true);
    expect(page.queryByRole("button", { name: /Move to|Remove the old copy/ })).toBeNull();
});
