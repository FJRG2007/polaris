// @vitest-environment jsdom
/** Emptying a server on its page: choosing where, watching it, and what stays. */

import { MessagesWrapper } from "../setup/i18n";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import type { EmptyingPanelView } from "@/app/(app)/apps/servers/emptying-actions";

let view: EmptyingPanelView;
const startEmptyingAction = vi.fn(async (): Promise<{ error?: string }> => ({}));
const stopEmptyingAction = vi.fn(async (): Promise<{ error?: string }> => ({}));
let picked = { id: "server-b", name: "Second" };

vi.mock("@/components/use-live-resource", () => ({
    useLiveRead: () => ({ data: { view }, error: null, refresh: vi.fn() })
}));
vi.mock("@/app/(app)/apps/servers/servers-polls", () => ({ serverEmptying: vi.fn() }));
vi.mock("@/app/(app)/apps/servers/emptying-actions", () => ({
    startEmptyingAction,
    stopEmptyingAction
}));
vi.mock("@/components/server-picker", () => ({
    ServerPicker: ({ onValueChange }: { onValueChange: (id: string, one: object) => void }) => (
        <button onClick={() => onValueChange(picked.id, picked)}>pick</button>
    )
}));

const { EmptyingPanel } = await import("@/app/(app)/apps/servers/emptying-panel");

const IDLE: EmptyingPanelView = {
    to: null,
    left: 3,
    moved: 0,
    moving: null,
    stays: [],
    databases: ["orders"]
};

const show = () =>
    render(<EmptyingPanel server="server-a" isLocal={false} />, { wrapper: MessagesWrapper });

afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    picked = { id: "server-b", name: "Second" };
});

it("asks before moving everything, and names what stays", async () => {
    view = IDLE;
    const page = show();
    expect(page.container.textContent).toContain("Databases stay here: orders.");
    fireEvent.click(page.getByText("pick"));
    fireEvent.click(page.getByRole("button", { name: "Move everything" }));
    await waitFor(() => page.getByText("Move 3 services to Second?"));
    expect(startEmptyingAction).not.toHaveBeenCalled();
    fireEvent.click(page.getAllByRole("button", { name: "Move everything" }).at(-1)!);
    await waitFor(() => expect(startEmptyingAction).toHaveBeenCalledWith("server-a", "server-b"));
});

it("refuses the server itself without asking", async () => {
    view = IDLE;
    picked = { id: "server-a", name: "First" };
    const page = show();
    fireEvent.click(page.getByText("pick"));
    fireEvent.click(page.getByRole("button", { name: "Move everything" }));
    await waitFor(() => page.getByText("Choose a different server."));
    expect(startEmptyingAction).not.toHaveBeenCalled();
});

it("shows how far it is, what could not leave and why", async () => {
    view = {
        to: { machine: "server-b", name: "Second" },
        left: 2,
        moved: 2,
        moving: "shop",
        stays: [{ id: "x", name: "legacy", why: "It has its own compose file." }],
        databases: []
    };
    const page = show();
    const text = page.container.textContent ?? "";
    expect(text).toContain("Moving shop to Second");
    expect(text).toContain("2 of 3");
    expect(text).toContain("legacyIt has its own compose file.");
    expect(text).not.toContain("emptying.");
    fireEvent.click(page.getByRole("button", { name: "Try the rest again" }));
    await waitFor(() => expect(startEmptyingAction).toHaveBeenCalledWith("server-a", "server-b"));
    fireEvent.click(page.getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(stopEmptyingAction).toHaveBeenCalledWith("server-a"));
});

it("says so when nothing is left", () => {
    view = { ...IDLE, to: { machine: "local", name: "" }, left: 0, moved: 3, databases: [] };
    const page = show();
    expect(page.container.textContent).toContain("Every service has left");
    expect(page.queryByRole("progressbar")).toBeNull();
    page.getByRole("button", { name: "Done" });
});
