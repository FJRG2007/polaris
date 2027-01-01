// @vitest-environment jsdom
/** The servers a service runs on: adding one, taking one off, and what is said of each. */

import { MessagesWrapper } from "../setup/i18n";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ServiceServersView } from "@/lib/service-servers/service";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";

const own = { id: null, name: "Madrid", state: "running", problem: null, detail: null } as const;
const ALONE: ServiceServersView = { refusal: null, servers: [own], names: [], tookOver: null };
let view: ServiceServersView;
const addServiceServerAction = vi.fn(async (): Promise<{ refused?: string }> => ({}));
const removeServiceServerAction = vi.fn(async () => ({}));

vi.mock("@/components/use-live-resource", () => ({
    useLiveRead: () => ({ data: { move: null, servers: view }, refresh: () => undefined })
}));
vi.mock("@/app/(app)/apps/deploy/server-move-actions", () => ({
    addServiceServerAction,
    removeServiceServerAction
}));
vi.mock("@/components/server-picker", () => ({
    ServerPicker: ({ onValueChange }: { onValueChange: (id: string) => void }) => (
        <button type="button" onClick={() => onValueChange("srv-2")}>
            pick
        </button>
    )
}));

const { ServersCard } = await import("@/app/(app)/apps/deploy/servers-card");
const APP = { id: "app", environmentId: "env" } as never;
const draw = () => render(<ServersCard app={APP} canConfigure />, { wrapper: MessagesWrapper });

beforeEach(() => {
    view = ALONE;
});
afterEach(() => {
    cleanup();
    vi.clearAllMocks();
});

it("adds a server from its dialog, and says there why it cannot", async () => {
    addServiceServerAction.mockResolvedValueOnce({ refused: "neighbors" });
    const page = draw();
    fireEvent.click(page.getByRole("button", { name: "Add a server" }));
    const dialog = page.getByRole("dialog");
    const submit = [...dialog.querySelectorAll("button")].find(
        (one) => one.textContent === "Add a server"
    )!;
    expect(submit.disabled).toBe(true);
    fireEvent.click(page.getByText("pick"));
    fireEvent.click(submit);
    await waitFor(() => expect(addServiceServerAction).toHaveBeenCalledWith("app", "srv-2"));
    await waitFor(() => expect(page.getByRole("alert").textContent).toContain("cannot reach"));
    // The button comes back a moment after the message; a press before that is lost.
    await waitFor(() => expect(submit.disabled).toBe(false));
    fireEvent.click(submit);
    await waitFor(() => expect(page.queryByRole("dialog")).toBeNull());
});

it("says how each is, which addresses reach only one, and takes one off", async () => {
    view = {
        ...ALONE,
        servers: [
            own,
            { id: "r2", name: "Paris", state: "waiting", problem: null, detail: null },
            {
                id: "r3",
                name: "Rome",
                state: "problem",
                problem: "not-started",
                detail: "Port 3000 is taken."
            }
        ],
        names: [
            { hostname: "shop.test", how: "everywhere" },
            { hostname: "shop.other.test", how: "dns" }
        ]
    };
    const page = draw();
    const text = page.container.textContent;
    expect(text).toContain("Getting ready");
    expect(text).toContain("Port 3000 is taken.");
    expect(text).toContain("lead to one server only: shop.other.test.");
    fireEvent.click(page.getByRole("button", { name: "Take it off Paris" }));
    await waitFor(() => expect(removeServiceServerAction).toHaveBeenCalledWith("app", "r2"));
});

it("says why a service can only run on one", () => {
    view = { ...ALONE, refusal: "files" };
    const page = draw();
    expect(page.getByRole("button", { name: "Add a server" })).toHaveProperty("disabled", true);
    expect(page.container.textContent).toContain("only run on one");
});
