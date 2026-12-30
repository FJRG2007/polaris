// @vitest-environment jsdom
/** Choosing a backup server, and what the card says about it. */

import { MessagesWrapper } from "../setup/i18n";
import type { StandbyView } from "@/lib/server-moves/standby";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";

const OFF: StandbyView = {
    serverId: null,
    serverName: "",
    state: "off",
    problem: null,
    refusal: null,
    byHand: [],
    tookOver: null
};
let view: StandbyView;
const setStandbyAction = vi.fn(async (): Promise<{ refused?: string }> => ({}));

vi.mock("@/components/use-live-resource", () => ({
    useLiveRead: () => ({ data: { move: null, standby: view }, refresh: () => undefined })
}));
vi.mock("@/app/(app)/apps/deploy/server-move-actions", () => ({ setStandbyAction }));
vi.mock("@/components/server-picker", () => ({
    ServerPicker: ({ onValueChange }: { onValueChange: (id: string) => void }) => (
        <button onClick={() => onValueChange("srv-2")}>pick</button>
    )
}));

const { StandbyCard } = await import("@/app/(app)/apps/deploy/standby-card");
const APP = { id: "app", environmentId: "env" } as never;
const draw = () => render(<StandbyCard app={APP} canConfigure />, { wrapper: MessagesWrapper });

beforeEach(() => {
    view = OFF;
});
afterEach(() => {
    cleanup();
    vi.clearAllMocks();
});

it("chooses the server after it is switched on", async () => {
    const page = draw();
    expect(page.queryByText("pick")).toBeNull();
    fireEvent.click(page.getByRole("switch"));
    expect(setStandbyAction).not.toHaveBeenCalled();
    fireEvent.click(page.getByText("pick"));
    await waitFor(() => expect(setStandbyAction).toHaveBeenCalledWith("app", "srv-2"));
});

it("says that it is ready and what would be left to do by hand, and switches it off", async () => {
    view = {
        ...OFF,
        serverId: "srv-2",
        serverName: "Paris",
        state: "ready",
        byHand: ["shop.example.test"]
    };
    const page = draw();
    expect(page.container.textContent).toContain("Paris is ready to take over.");
    expect(page.container.textContent).toContain("shop.example.test");
    fireEvent.click(page.getByRole("switch"));
    await waitFor(() => expect(setStandbyAction).toHaveBeenCalledWith("app", null));
});

it("says why a service cannot have one", () => {
    view = { ...OFF, refusal: "files" };
    const page = draw();
    expect(page.getByRole("switch")).toHaveProperty("disabled", true);
    expect(page.container.textContent).toContain("keeps files on its server");
});
