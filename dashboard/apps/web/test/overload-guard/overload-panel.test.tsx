// @vitest-environment jsdom
/** The protection of a server on its page: what it shows, and a refused switch. */

import { MessagesWrapper } from "../setup/i18n";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import type { OverloadView } from "@/app/(app)/apps/servers/overload-actions";

let view: OverloadView;
const replace = vi.fn();
const setOverloadAction = vi.fn(async (): Promise<{ error?: string }> => ({}));

vi.mock("@/components/use-live-resource", () => ({
    useLiveRead: () => ({ data: { view }, error: null, replace })
}));
const setUpkeepAction = vi.fn(async (): Promise<{ error?: string }> => ({}));
vi.mock("@/app/(app)/apps/servers/overload-actions", () => ({
    setOverloadAction,
    setUpkeepAction
}));

const { OverloadPanel } = await import("@/app/(app)/apps/servers/overload-panel");

const RUNNING: OverloadView = {
    state: "running",
    choice: { enabled: true, restart: true },
    reserve: { wanted: true, found: { state: "own", megabytes: 2048 } },
    watchdog: { wanted: true, found: "own" },
    holds: [{ service: "Shop", kind: "memory", since: 1 }],
    events: [
        {
            seq: 3,
            at: 1798499800,
            kind: "query-stopped",
            used: 5 * 1024 ** 3,
            limit: 0,
            detail: "app orders",
            service: "Orders"
        },
        { seq: 2, at: 1798499500, kind: "cpu-held", used: 96, limit: 70, service: "Jobs" },
        { seq: 1, at: 1798499000, kind: "restarted", used: 1024 ** 3, limit: 0, service: "Shop" }
    ]
};

afterEach(() => {
    cleanup();
    vi.clearAllMocks();
});

it("shows what is held and what was done", () => {
    view = RUNNING;
    const { container } = render(<OverloadPanel server="local" />, { wrapper: MessagesWrapper });
    const text = container.textContent ?? "";
    expect(text).toContain("Protected");
    expect(text).toContain("Shop is being held back");
    expect(text).toContain("Jobs took 96% of the processor and was held to 70%");
    expect(text).toMatch(/Shop was restarted while using 1(\.0+)? Gi?B/);
    expect(text).toMatch(/A query on Orders using 5(\.0+)? Gi?B was canceled \(app orders\)/);
    expect(text).not.toContain("overload.");
});

it("puts a switch back when the save is refused", async () => {
    view = RUNNING;
    setOverloadAction.mockResolvedValueOnce({ error: "Not yours" });
    const page = render(<OverloadPanel server="local" />, { wrapper: MessagesWrapper });
    fireEvent.click(page.getByRole("switch", { name: "Overload protection" }));
    expect(setOverloadAction).toHaveBeenCalledWith("local", { enabled: false, restart: true });
    await waitFor(() => expect(page.container.textContent).toContain("Not yours"));
    expect(replace).toHaveBeenLastCalledWith({ view: RUNNING });
});

it("cannot be switched where nothing runs it, and says what does", () => {
    view = {
        state: "unavailable",
        choice: RUNNING.choice,
        reserve: { wanted: true, found: null },
        watchdog: { wanted: true, found: null },
        holds: [],
        events: []
    };
    const page = render(<OverloadPanel server="local" />, { wrapper: MessagesWrapper });
    expect(page.getByRole("switch")).toHaveProperty("disabled", true);
    expect(page.container.textContent).toContain("Update Polaris");
});

it("says how much memory is in reserve, and turns it off", async () => {
    view = RUNNING;
    const page = render(<OverloadPanel server="local" />, { wrapper: MessagesWrapper });
    expect(page.container.textContent).toMatch(/2(\.0+)? Gi?B of disk stands in/);
    fireEvent.click(page.getByRole("switch", { name: "Memory in reserve" }));
    await waitFor(() =>
        expect(setUpkeepAction).toHaveBeenCalledWith("local", { kind: "reserve", wanted: false })
    );
});

it("says it restarts when it freezes, and turns that off", async () => {
    view = RUNNING;
    const page = render(<OverloadPanel server="local" />, { wrapper: MessagesWrapper });
    expect(page.container.textContent).toContain("for three minutes, it restarts by itself");
    fireEvent.click(page.getByRole("switch", { name: "Restart if it freezes" }));
    await waitFor(() =>
        expect(setUpkeepAction).toHaveBeenCalledWith("local", { kind: "watchdog", wanted: false })
    );
});
