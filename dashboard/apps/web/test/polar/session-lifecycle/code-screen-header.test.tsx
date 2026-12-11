// @vitest-environment jsdom

/**
 * Polar Code's shared screen header: a way back to Polar, the page's icon and
 * title, an optional status, and whatever actions the page hands it - none of
 * them dropped.
 */

import { CalendarClock } from "lucide-react";
import { MessagesWrapper } from "../../setup/i18n";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { CodeScreenHeader } from "@/components/polar/session-lifecycle/code-screen-header";

afterEach(() => {
    cleanup();
});

describe("CodeScreenHeader", () => {
    it("links back to Polar, draws the title and status, and keeps every action it was given", () => {
        render(
            <MessagesWrapper>
                <CodeScreenHeader
                    icon={<CalendarClock />}
                    title="Scheduled"
                    status={<span>refreshing</span>}
                >
                    <button type="button">Sessions</button>
                    <button type="button">Board</button>
                    <button type="button">New schedule</button>
                </CodeScreenHeader>
            </MessagesWrapper>
        );

        const back = screen.getByRole("link", { name: "Back to Polar" });
        expect(back.getAttribute("href")).toBe("/polar");

        const header = screen.getByRole("heading", { level: 1, name: "Scheduled" });
        expect(screen.getByText("refreshing")).toBeTruthy();

        const section = within(header.closest("header") as HTMLElement);
        for (const label of ["Sessions", "Board", "New schedule"]) {
            expect(section.getByRole("button", { name: label })).toBeTruthy();
        }
    });

    it("draws no status and no action group when none were given", () => {
        render(
            <MessagesWrapper>
                <CodeScreenHeader icon={<CalendarClock />} title="Sessions" />
            </MessagesWrapper>
        );

        expect(screen.queryByRole("button")).toBeNull();
        expect(screen.getByRole("link", { name: "Back to Polar" })).toBeTruthy();
    });
});
