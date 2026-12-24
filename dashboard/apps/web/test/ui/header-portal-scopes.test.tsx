// @vitest-environment jsdom

/**
 * A screen's choosers go into the bar as `scopes`, and on a narrow bar the bar
 * draws them itself: one compact button naming what is chosen, which opens the
 * one chooser in a sheet, or several stacked under their labels on a screen of
 * their own. No screen writes a narrow layout of its own.
 */

import { webCatalogs } from "../../messages";
import { useState, type ReactNode } from "react";
import { I18nProvider } from "@/components/i18n/i18n-provider";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HeaderPortal, type HeaderScope } from "@/components/header-portal";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

function draw(node: ReactNode) {
    document.body.innerHTML = `<header><div id="polaris-header-slot"></div></header><main></main>`;
    return render(
        <I18nProvider locale="en-US" messages={webCatalogs.pick("en-US", ["components"])}>
            {node}
        </I18nProvider>,
        { container: document.querySelector("main")! }
    );
}

const bar = () => document.getElementById("polaris-header-slot")!;
const narrowButton = () => bar().querySelector<HTMLButtonElement>("[data-header-scopes-trigger]")!;

function scope(key: string, label: string, value: string): HeaderScope {
    return { key, label, value, control: <button type="button" data-control={key}>{`${label} control`}</button> };
}

beforeEach(() => {
    // A phone: 360 px wide, where the bar has no room for the choosers inline.
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 360 });
    vi.stubGlobal(
        "matchMedia",
        (query: string) => ({ matches: /max-width/.test(query), media: query, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false })
    );
});
afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
});

describe("the bar's choosers on a narrow screen", () => {
    it("open one chooser in a sheet titled with what it picks", async () => {
        draw(<HeaderPortal scopes={[scope("venue", "Venue", "Bar Centro")]} />);
        await waitFor(() => expect(narrowButton()).not.toBeNull());
        expect(narrowButton().textContent).toBe("Bar Centro");
        expect(narrowButton().className).toContain("tb-md:hidden");
        expect(narrowButton().getAttribute("aria-label")).toBe("Change what is shown: Bar Centro");
        // The wide copy is there too, shown only from the bar's md width.
        expect(bar().querySelector("[data-header-scopes-inline]")!.className).toMatch(/\bhidden\b.*tb-md:flex/);

        await act(async () => fireEvent.click(narrowButton()));
        const sheet = await screen.findByRole("dialog");
        expect(within(sheet).getByRole("heading", { name: "Venue" })).toBeTruthy();
        expect(sheet.querySelector('[data-header-scope="venue"] [data-control="venue"]')).not.toBeNull();
        expect(within(sheet).queryByText("Choose what to show")).toBeNull();
    });

    it("stack several under their labels, in order, on a screen of their own", async () => {
        draw(<HeaderPortal scopes={[scope("project", "Project", "Shop"), scope("environment", "Environment", "production")]} actions={<button type="button">Sync</button>} />);
        await waitFor(() => expect(narrowButton()).not.toBeNull());
        expect(narrowButton().textContent).toBe("Shop / production");

        await act(async () => fireEvent.click(narrowButton()));
        const sheet = await screen.findByRole("dialog");
        expect(within(sheet).getByText("Choose what to show")).toBeTruthy();
        const stacked = [...sheet.querySelectorAll<HTMLElement>("[data-header-scope]")];
        expect(stacked.map((entry) => entry.dataset.headerScope)).toEqual(["project", "environment"]);
        expect(stacked.map((entry) => entry.firstElementChild!.textContent)).toEqual(["Project", "Environment"]);
        expect(stacked[1]!.querySelector('[data-control="environment"]')).not.toBeNull();
        // An action stays in the bar at every width, never inside the sheet.
        expect(within(sheet).queryByRole("button", { name: "Sync" })).toBeNull();
        // The open screen hides the page behind it from assistive tech; the button is still in the bar.
        expect(within(bar()).getByRole("button", { name: "Sync", hidden: true })).toBeTruthy();
    });

    it("leave out a chooser that has nothing to show, and draw nothing when none has", async () => {
        const { unmount } = draw(<HeaderPortal scopes={[scope("kind", "Scope", "Server"), { key: "target", label: "Target", control: null, value: "" }]} />);
        await waitFor(() => expect(narrowButton()).not.toBeNull());
        expect(narrowButton().textContent).toBe("Server");
        await act(async () => fireEvent.click(narrowButton()));
        expect(within(await screen.findByRole("dialog")).getByRole("heading", { name: "Scope" })).toBeTruthy();
        unmount();

        draw(<HeaderPortal scopes={[{ key: "target", label: "Target", control: null, value: "" }]} />);
        await act(async () => {});
        expect(bar().querySelector("[data-header-scopes-trigger]")).toBeNull();
        expect(bar().textContent).toBe("");
    });

    it("close the single sheet once a choice is made", async () => {
        function Venue() {
            const [value, setValue] = useState("Bar Centro");
            const control = (
                <button type="button" onClick={() => setValue("Bar Playa")}>
                    Pick Bar Playa
                </button>
            );
            return <HeaderPortal scopes={[{ key: "venue", label: "Venue", control, value }]} />;
        }
        draw(<Venue />);
        await waitFor(() => expect(narrowButton()).not.toBeNull());
        await act(async () => fireEvent.click(narrowButton()));
        const sheet = await screen.findByRole("dialog");
        await act(async () => fireEvent.click(within(sheet).getByRole("button", { name: "Pick Bar Playa" })));
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        expect(narrowButton().textContent).toBe("Bar Playa");
    });
});
