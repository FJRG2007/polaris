// @vitest-environment jsdom

/**
 * Pressing a notification opens it where it is.
 *
 * The complaint was that a press followed the link and showed nothing of what
 * the notice said. Now the press unfolds the row - the whole message, the facts
 * its producer recorded, when it came - marks it read, and an explicit "Open ..."
 * goes to the exact record. A row written before details existed still opens.
 */

import { MessagesWrapper, withMessages } from "../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { NotificationView } from "@/lib/notification-service";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

const markRead = vi.fn();
const remove = vi.fn();
const markManyRead = vi.fn();
const removeMany = vi.fn();
let items: NotificationView[] = [];

vi.mock("@/components/notifications/notifications-provider", () => ({
    useNotificationFeed: () => ({
        items,
        unread: items.filter((row) => !row.read).length,
        markRead,
        markAllRead: vi.fn(),
        remove,
        clearAll: vi.fn(),
        markManyRead,
        removeMany,
        holdRead: vi.fn()
    })
}));
vi.mock("@/app/(app)/account/notifications/actions", () => ({
    loadNotificationHistoryAction: async () => ({ items: [], cursor: null })
}));
vi.mock("@/components/use-phone", () => ({ usePhone: () => false }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

const { NotificationsView } = await import("@/app/(app)/account/notifications/notifications-view");
const { NotificationBell } = await import("@/components/notification-bell");

function row(overrides: Partial<NotificationView>): NotificationView {
    return {
        id: "n-fixture",
        type: "games.xray",
        title: "Suspicious mining on Fixture Server",
        body: "Player FixturePlayer mined 40 diamonds in 3 minutes.\nCheck the replay before banning.",
        href: "/game-servers/install-fixture/security",
        level: "warning",
        audience: "you",
        audienceLabel: null,
        actionRequired: true,
        read: false,
        createdAt: "2026-11-30T10:00:00.000Z",
        repeatCount: 1,
        about: null,
        details: [
            { key: "player", value: "FixturePlayer" },
            { key: "address", value: "play.fixture.test" }
        ],
        ...overrides
    };
}

afterEach(() => {
    cleanup();
    markRead.mockReset();
    remove.mockReset();
    markManyRead.mockReset();
    removeMany.mockReset();
    window.history.replaceState(null, "", "/");
});

describe("the notification history", () => {
    it("opens a notice in place with its whole message and details, and marks it read", () => {
        items = [row({})];
        render(<NotificationsView />, { wrapper: MessagesWrapper });
        const title = screen.getByRole("button", { name: /Suspicious mining on Fixture Server/ });
        expect(title.getAttribute("aria-expanded")).toBe("false");
        expect(screen.queryByRole("region")).toBeNull();

        fireEvent.click(title);

        expect(title.getAttribute("aria-expanded")).toBe("true");
        const region = screen.getByRole("region");
        expect(title.getAttribute("aria-controls")).toBe(region.id);
        // The whole message, both lines, not the two-line clamp.
        expect(region.textContent).toContain("Check the replay before banning.");
        expect(within(region).getByText("Player")).toBeTruthy();
        expect(within(region).getByText("FixturePlayer")).toBeTruthy();
        expect(within(region).getByText("play.fixture.test")).toBeTruthy();
        expect(region.querySelector("time")?.getAttribute("datetime")).toBe("2026-11-30T10:00:00.000Z");
        expect(markRead).toHaveBeenCalledWith("n-fixture");
    });

    it("offers Open, naming the record, linked to the exact deep link", () => {
        items = [row({})];
        render(<NotificationsView />, { wrapper: MessagesWrapper });
        fireEvent.click(screen.getByRole("button", { name: /Suspicious mining/ }));
        const open = screen.getByRole("link", { name: "Open game server" });
        expect(open.getAttribute("href")).toBe("/game-servers/install-fixture/security");
    });

    it("folds back on a second press and does not mark a read notice again", () => {
        items = [row({ read: true })];
        render(<NotificationsView />, { wrapper: MessagesWrapper });
        const title = screen.getByRole("button", { name: /Suspicious mining/ });
        fireEvent.click(title);
        fireEvent.click(title);
        expect(title.getAttribute("aria-expanded")).toBe("false");
        expect(markRead).not.toHaveBeenCalled();
    });

    it("still opens an old row that recorded no body and no details", () => {
        const old = row({ body: null, href: null, read: true }) as Partial<NotificationView>;
        delete old.details;
        items = [old as NotificationView];
        render(<NotificationsView />, { wrapper: MessagesWrapper });
        fireEvent.click(screen.getByRole("button", { name: /Suspicious mining/ }));
        const region = screen.getByRole("region");
        expect(region.textContent).toContain("Nothing else was recorded for this one.");
        expect(screen.queryByRole("link", { name: /^Open/ })).toBeNull();
    });

    it("never turns a javascript: link into an Open button", () => {
        items = [row({ href: "javascript:alert(1)" })];
        render(<NotificationsView />, { wrapper: MessagesWrapper });
        fireEvent.click(screen.getByRole("button", { name: /Suspicious mining/ }));
        expect(screen.queryByRole("link", { name: /^Open/ })).toBeNull();
    });

    it("opens the notice a ?notice= link names", () => {
        window.history.replaceState(null, "", "/account/notifications?notice=n-fixture");
        items = [row({})];
        render(<NotificationsView />, { wrapper: MessagesWrapper });
        expect(screen.getByRole("region")).toBeTruthy();
    });

    it("says so when the linked notice is gone", () => {
        window.history.replaceState(null, "", "/account/notifications?notice=n-gone");
        items = [row({})];
        render(<NotificationsView />, { wrapper: MessagesWrapper });
        expect(screen.getByRole("status").textContent).toContain("no longer here");
    });

    it("draws in Spanish from the catalog", () => {
        items = [row({})];
        render(withMessages(<NotificationsView />, "es-ES"));
        fireEvent.click(screen.getByRole("button", { name: /Suspicious mining/ }));
        expect(screen.getByRole("link", { name: "Ver servidor" })).toBeTruthy();
        expect(screen.getByText("Jugador")).toBeTruthy();
    });
});

describe("the bell", () => {
    function openBell() {
        const trigger = screen.getByRole("button", { name: /Notifications/ });
        fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: "mouse" });
        if (trigger.getAttribute("aria-expanded") !== "true") fireEvent.keyDown(trigger, { key: "Enter" });
    }

    it("opens a notice in place instead of leaving for its link", () => {
        items = [row({})];
        render(<NotificationBell />, { wrapper: MessagesWrapper });
        openBell();
        const item = screen.getByRole("menuitem", { name: /^Suspicious mining/ });
        expect(item.getAttribute("aria-expanded")).toBe("false");
        // The row itself is not a link any more.
        expect(item.tagName).not.toBe("A");

        fireEvent.click(item);

        expect(item.getAttribute("aria-expanded")).toBe("true");
        const region = screen.getByRole("region");
        expect(region.textContent).toContain("Check the replay before banning.");
        expect(within(region).getByText("FixturePlayer")).toBeTruthy();
        expect(markRead).toHaveBeenCalledWith("n-fixture");
        const open = screen.getByRole("menuitem", { name: "Open game server" });
        expect(open.getAttribute("href")).toBe("/game-servers/install-fixture/security");
    });

    it("names its menu even when the trigger kept another id than the one it hydrated under (BUG-0329)", () => {
        items = [row({})];
        render(<NotificationBell />, { wrapper: MessagesWrapper });
        // The id the server rendered, left on the element by a hydration that computed another.
        screen.getByRole("button", { name: /Notifications/ }).id = "radix-_R_server_";
        openBell();
        expect(screen.getByRole("menu", { name: "Notifications" })).toBeTruthy();
    });

    it("deletes an opened notice from its own actions", () => {
        items = [row({})];
        render(<NotificationBell />, { wrapper: MessagesWrapper });
        openBell();
        fireEvent.click(screen.getByRole("menuitem", { name: /^Suspicious mining/ }));
        fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
        expect(remove).toHaveBeenCalledWith("n-fixture");
    });
});

/** Three failed runs of one repository, newest first. */
function failedRuns(): NotificationView[] {
    return [3, 2, 1].map((at) =>
        row({
            id: `run-${at}`,
            type: "runners.failed",
            title: "A run failed in example/repo",
            body: `Workflow ${at}`,
            href: `/runners/runs/${at}`,
            actionRequired: false,
            createdAt: `2026-11-30T1${at}:00:00.000Z`
        })
    );
}

describe("alerts that say the same thing", () => {
    it("are one row in the bell, which opens into each of them and reads them all", () => {
        items = [...failedRuns(), row({})];
        render(<NotificationBell />, { wrapper: MessagesWrapper });
        const trigger = screen.getByRole("button", { name: /Notifications/ });
        fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: "mouse" });
        if (trigger.getAttribute("aria-expanded") !== "true") fireEvent.keyDown(trigger, { key: "Enter" });
        const stacked = screen.getAllByRole("menuitem", { name: /^A run failed in example\/repo/ });
        expect(stacked).toHaveLength(1);
        expect(stacked[0]!.textContent).toContain("x3");

        fireEvent.click(stacked[0]!);

        expect(markManyRead).toHaveBeenCalledWith(["run-3", "run-2", "run-1"]);
        expect(screen.getByRole("menuitem", { name: /^Workflow 2/ }).getAttribute("href")).toBe("/runners/runs/2");
        fireEvent.click(screen.getByRole("menuitem", { name: "Delete all 3" }));
        expect(removeMany).toHaveBeenCalledWith(["run-3", "run-2", "run-1"]);
    });

    it("are one row in the history, and deleting it deletes them all", () => {
        items = failedRuns();
        render(<NotificationsView />, { wrapper: MessagesWrapper });
        const titles = screen.getAllByRole("button", { name: /^A run failed in example\/repo/ });
        expect(titles).toHaveLength(1);
        fireEvent.click(titles[0]!);
        expect(screen.getByRole("link", { name: /^Workflow 1/ }).getAttribute("href")).toBe("/runners/runs/1");
        fireEvent.click(screen.getByRole("button", { name: "Delete all 3" }));
        expect(removeMany).toHaveBeenCalledWith(["run-3", "run-2", "run-1"]);
    });

    it("are listed one by one when something is searched for", () => {
        items = failedRuns();
        render(<NotificationsView />, { wrapper: MessagesWrapper });
        fireEvent.change(screen.getByPlaceholderText("Search notifications"), { target: { value: "failed" } });
        expect(screen.getAllByRole("button", { name: /^A run failed in example\/repo/ })).toHaveLength(3);
    });

    it("open from a link to any one of them", () => {
        window.history.replaceState(null, "", "/account/notifications?notice=run-2");
        items = failedRuns();
        render(<NotificationsView />, { wrapper: MessagesWrapper });
        expect(screen.getByRole("link", { name: /^Workflow 2/ })).toBeTruthy();
    });
});

describe("the home widget", () => {
    it("opens the notice in the history rather than following its link", async () => {
        items = [row({})];
        const { NotificationsWidget } = await import("@/app/(app)/home/widgets/personal");
        render(<NotificationsWidget />, { wrapper: MessagesWrapper });
        const link = screen.getByRole("link", { name: /Suspicious mining/ });
        expect(link.getAttribute("href")).toBe("/account/notifications?notice=n-fixture");
    });
});
