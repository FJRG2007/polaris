// @vitest-environment jsdom

/**
 * The Customize panel lists sources, and a source opens onto its cards. Adding
 * and removing there is what changes the grid and what is saved, and a layout
 * stored before the panel changed loads as it was.
 */

import { ToastProvider } from "@polaris/ui";
import { MessagesWrapper } from "../setup/i18n";
import type { AppWidgetKind } from "../../src/lib/overview/app-widgets";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseOverviewPreferences, type OverviewPreferences } from "@polaris/core";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";

const saveLayout = vi.hoisted(() => vi.fn(async (_input: unknown) => ({})));
const saveCards = vi.hoisted(() => vi.fn(async (_input: unknown) => ({})));

vi.mock("@/app/(app)/home/actions", () => ({ saveOverviewPreferencesAction: saveLayout }));
vi.mock("@/app/(app)/home/app-widget-actions", () => ({
    actOnAppWidgetAction: vi.fn(),
    saveAppWidgetsAction: saveCards
}));
vi.mock("@/app/(app)/home/home-polls", () => ({
    appWidgets: vi.fn(async () => ({ cards: {} })),
    appWidgetTargets: vi.fn(async () => ({ targets: [{ id: "lamp", label: "Desk lamp" }] }))
}));
vi.mock("@/app/(app)/home/widgets/personal", () => ({
    AppsWidget: () => <p>apps body</p>,
    NotificationsWidget: () => null,
    RecentWidget: () => null,
    ShortcutsWidget: () => <p>shortcuts body</p>
}));
vi.mock("@/app/(app)/home/widgets/infrastructure", () => ({
    AlarmsWidget: () => null,
    GamesWidget: () => null,
    ServicesWidget: () => null,
    StorageWidget: () => null,
    TasksWidget: () => null,
    UsageWidget: () => null
}));
vi.mock("@/app/(app)/home/widgets/account", () => ({
    ActivityWidget: () => null,
    SessionsWidget: () => null
}));
vi.mock("@/app/(app)/home/widgets/calendar", () => ({ CalendarWidget: () => null }));
vi.mock("@/app/(app)/home/widgets/dns-blocker", () => ({ DnsBlockerWidget: () => null }));
vi.mock("@/app/(app)/home/shortcut-picker", () => ({ ShortcutPicker: () => null }));

const { OverviewGrid } = await import("../../src/app/(app)/home/overview-grid");

const KIND: AppWidgetKind = {
    app: "places",
    kind: "controls",
    label: "Quick controls",
    hint: "Switch things from here",
    defaultSize: "md"
};

/** As a row stored it, read the way the page reads it. */
const STORED: OverviewPreferences = parseOverviewPreferences(
    JSON.stringify({
        widgets: [
            { id: "apps", size: "lg", hidden: false },
            { id: "shortcuts", size: "md", hidden: true }
        ],
        shortcuts: [],
        greeting: false,
        arranged: true
    })
);

function draw() {
    return render(
        <MessagesWrapper>
            <ToastProvider>
                <OverviewGrid
                    name="Fixture User"
                    isAdmin={false}
                    preferences={STORED}
                    available={["shortcuts", "apps"]}
                    layout={STORED.widgets}
                    apps={[{ id: "places", label: "Places", description: "", href: "/places" }]}
                    gate={{ held: [], installed: [], limited: [] }}
                    appKinds={[KIND]}
                />
            </ToastProvider>
        </MessagesWrapper>
    );
}

const drawn = (container: HTMLElement): string[] =>
    [...container.querySelectorAll(".overview-grid > [data-widget]")].map(
        (cell) => cell.getAttribute("data-widget")!
    );

async function click(element: Element): Promise<void> {
    await act(async () => {
        fireEvent.click(element);
    });
}

const press = (name: string) => click(screen.getByRole("button", { name }));

const source = (id: string) => document.querySelector<HTMLElement>(`[data-source="${id}"]`)!;

beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response("{}", { status: 200 }))
    );
});

afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    saveLayout.mockClear();
    saveCards.mockClear();
});

describe("Customize your Overview", () => {
    it("draws a stored layout as it was saved", async () => {
        const { container } = draw();
        expect(drawn(container)).toEqual(["apps"]);
        await press("Customize");
        expect(within(source("polaris")).getByText("1 of 2 added")).toBeTruthy();
        expect(within(source("places")).getByText("0 of 1 added")).toBeTruthy();
        expect(saveLayout).not.toHaveBeenCalled();
    });

    it("opens an app, adds its card to the grid and removes it", async () => {
        const { container } = draw();
        await press("Customize");
        await click(source("places"));
        await press("Add Quick controls");
        await click(screen.getByRole("checkbox"));
        await press("Show these");

        expect(drawn(container).filter((key) => key.startsWith("app:"))).toHaveLength(1);
        expect(saveCards).toHaveBeenLastCalledWith([
            expect.objectContaining({ app: "places", kind: "controls", targets: ["lamp"] })
        ]);

        await press("Remove Quick controls");
        expect(drawn(container)).toEqual(["apps"]);
        expect(saveCards).toHaveBeenLastCalledWith([]);
    });

    it("keeps the sizes a layout was saved with when a card is added back", async () => {
        draw();
        await press("Customize");
        await click(source("polaris"));
        await press("Add Quick access");
        await act(async () => {
            vi.advanceTimersByTime(1000);
        });
        expect(saveLayout).toHaveBeenLastCalledWith(
            expect.objectContaining({
                greeting: false,
                widgets: expect.arrayContaining([
                    { id: "apps", size: "lg", hidden: false },
                    { id: "shortcuts", size: "md", hidden: false }
                ])
            })
        );
    });

    it("finds a card from the first level by its name", async () => {
        draw();
        await press("Customize");
        await act(async () => {
            fireEvent.change(screen.getByRole("searchbox"), { target: { value: "quick contr" } });
        });
        expect(screen.getByRole("button", { name: "Add Quick controls" })).toBeTruthy();
        expect(screen.queryByRole("button", { name: "Remove Your apps" })).toBeNull();
    });
});
