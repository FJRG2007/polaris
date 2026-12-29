// @vitest-environment jsdom

/**
 * The limit editor on a person, a group or a policy, rendered for real: a site
 * is searched, added and saved, sharing visibly brings what it implies, and a
 * search that failed is not drawn as one that found nothing.
 */

import { MessagesWrapper } from "../setup/i18n";
import { AccessLimits } from "@/components/access-limits";
import * as actions from "@/app/(app)/admin/access-limits/actions";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, configure, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("@/app/(app)/admin/access-limits/actions", () => ({
    loadLimitsAction: vi.fn(),
    saveLimitAction: vi.fn(),
    searchLimitResourcesAction: vi.fn()
}));

const SHOP = { id: "application:shop", label: "shop" };
const FAILED = "That did not work. Try again.";
const box = (name: string) => screen.getByRole<HTMLInputElement>("checkbox", { name });

// A loaded runner can take longer than the default second to draw what a
// click or a resolved search shows; failures here were that, in other PRs.
configure({ asyncUtilTimeout: 5000 });

// The app's section is folded until something in it is limited.
async function chooseOnly(app = "Analytics") {
    fireEvent.click(await screen.findByRole("button", { name: new RegExp(app) }));
    return screen.findByRole("radio", { name: "Only chosen" });
}

// The list has a search of its own, so the picker's is asked for by name.
const picker = { name: "Add a site..." };

function open() {
    render(<AccessLimits type="group" id="g" />, { wrapper: MessagesWrapper });
}

beforeEach(() => {
    vi.mocked(actions.loadLimitsAction).mockResolvedValue({
        limits: [{ app: "analytics", entries: null }]
    });
    vi.mocked(actions.saveLimitAction).mockResolvedValue({});
    vi.mocked(actions.searchLimitResourcesAction).mockResolvedValue([SHOP]);
});

afterEach(() => {
    cleanup();
    // What was opened is remembered; every case starts folded.
    window.localStorage.clear();
    vi.clearAllMocks();
});

describe("the limit editor", () => {
    it("adds a site and saves it with the features ticked", async () => {
        open();
        fireEvent.click(await chooseOnly());
        fireEvent.focus(await screen.findByRole("searchbox", picker));
        fireEvent.click(await screen.findByRole("button", { name: "shop" }));
        expect(box("View").disabled).toBe(true);
        fireEvent.click(box("Export"));
        fireEvent.click(screen.getByRole("button", { name: "Save limit" }));
        await waitFor(() =>
            expect(actions.saveLimitAction).toHaveBeenCalledWith({
                principal: { type: "group", id: "g" },
                app: "analytics",
                entries: [{ id: SHOP.id, features: ["view", "export"] }]
            })
        );
    });

    it("ticks and locks what sharing implies", async () => {
        vi.mocked(actions.loadLimitsAction).mockResolvedValue({
            limits: [{ app: "analytics", entries: [{ ...SHOP, features: ["view"] }] }]
        });
        open();
        await screen.findByText("shop");
        expect(box("Edit and clear data").checked).toBe(false);
        fireEvent.click(box("Share and remove site"));
        // The ticks follow a render, which a loaded runner may not have drawn yet.
        await waitFor(() => {
            for (const name of ["Edit and clear data", "Export"]) {
                expect(box(name).checked).toBe(true);
                expect(box(name).disabled).toBe(true);
            }
        });
        fireEvent.click(box("Share and remove site"));
        await waitFor(() => {
            expect(box("Edit and clear data").checked).toBe(false);
            expect(box("Edit and clear data").disabled).toBe(false);
        });
    });

    it("says a search failed instead of that nothing matches", async () => {
        vi.mocked(actions.searchLimitResourcesAction).mockRejectedValueOnce(new Error("offline"));
        open();
        fireEvent.click(await chooseOnly());
        fireEvent.focus(await screen.findByRole("searchbox", picker));
        expect((await screen.findByRole("alert")).textContent).toBe(FAILED);
        expect(screen.queryByText("Nothing matches.")).toBeNull();
        fireEvent.change(screen.getByRole("searchbox", picker), { target: { value: "sh" } });
        await screen.findByRole("button", { name: "shop" });
        expect(screen.queryByRole("alert")).toBeNull();
    });

    it("keeps the results open while picking, and closes them on Escape and on leaving", async () => {
        open();
        fireEvent.click(await chooseOnly());
        const field = await screen.findByRole("searchbox", picker);
        const result = () => screen.queryByRole("button", { name: "shop" });
        fireEvent.focus(field);
        await screen.findByRole("button", { name: "shop" });
        fireEvent.blur(field, { relatedTarget: result() });
        expect(result()).toBeTruthy();
        fireEvent.keyDown(field, { key: "Escape" });
        expect(result()).toBeNull();
        fireEvent.focus(field);
        expect(result()).toBeTruthy();
        fireEvent.blur(field, { relatedTarget: null });
        expect(result()).toBeNull();
    });

    it("shows why a save was refused and keeps what was chosen", async () => {
        vi.mocked(actions.saveLimitAction).mockResolvedValue({ error: FAILED });
        open();
        fireEvent.click(await chooseOnly());
        fireEvent.click(screen.getByRole("button", { name: "Save limit" }));
        expect((await screen.findByRole("alert")).textContent).toBe(FAILED);
        expect(screen.getByRole("button", { name: "Save limit" })).toBeTruthy();
    });

    it("offers Deploy projects, searched on the server, with their features", async () => {
        vi.mocked(actions.loadLimitsAction).mockResolvedValue({
            limits: [{ app: "deploy", entries: null }]
        });
        vi.mocked(actions.searchLimitResourcesAction).mockResolvedValue([
            { id: "p1", label: "site (Ada)" }
        ]);
        open();
        fireEvent.click(await chooseOnly("Deploy"));
        const field = await screen.findByRole("searchbox", { name: "Add a project..." });
        fireEvent.focus(field);
        fireEvent.change(field, { target: { value: "si" } });
        fireEvent.click(await screen.findByRole("button", { name: "site (Ada)" }));
        await waitFor(() =>
            expect(actions.searchLimitResourcesAction).toHaveBeenCalledWith("deploy", "si")
        );
        fireEvent.click(box("Settings, members, delete"));
        for (const name of ["Deploy and configure", "Logs and downloads"])
            expect(box(name).checked).toBe(true);
    });

    it("offers Places one by one, where managing brings every other feature", async () => {
        vi.mocked(actions.loadLimitsAction).mockResolvedValue({
            limits: [{ app: "places", entries: null }]
        });
        vi.mocked(actions.searchLimitResourcesAction).mockResolvedValue([
            { id: "home-1", label: "Home" }
        ]);
        open();
        fireEvent.click(await chooseOnly("Places"));
        fireEvent.focus(await screen.findByRole("searchbox", { name: "Add a place..." }));
        fireEvent.click(await screen.findByRole("button", { name: "Home" }));
        fireEvent.click(box("Place settings and sharing"));
        for (const implied of [
            "Live cameras",
            "Events and recordings",
            "Operate devices",
            "Devices, rooms and automations"
        ]) {
            expect(box(implied).checked).toBe(true);
            expect(box(implied).disabled).toBe(true);
        }
    });
});
