// @vitest-environment jsdom

/**
 * Double-clicking an event or a task opens its editor straight away, as in
 * Google Calendar; a single click still shows the summary card.
 */

import "@/components/app-host/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import GridView, { type GridViewProps } from "@polaris-app/calendar/src/screens/grid-view";

afterEach(cleanup);

const EVENT = {
    id: "occurrence-1",
    title: "Planning",
    start: "2026-10-07",
    allDay: true,
    extendedProps: { item: { kind: "event", occurrence: { objectId: "object-1" } } }
};

describe("an event on the grid", () => {
    it("asks for its editor on a double click", () => {
        const onItemOpen = vi.fn();
        const { container } = render(<GridView {...props({ events: [EVENT], onItemOpen })} />);
        const chip = container.querySelector('[data-event-id="occurrence-1"]');
        expect(chip).not.toBeNull();
        fireEvent.doubleClick(chip!);
        expect(onItemOpen).toHaveBeenCalledWith("occurrence-1");
    });

    it("leaves a task's round mark to tick it off", () => {
        const onItemOpen = vi.fn();
        const { container } = render(<GridView {...props({ events: [EVENT], onItemOpen })} />);
        const chip = container.querySelector('[data-event-id="occurrence-1"]')!;
        const mark = document.createElement("span");
        mark.setAttribute("data-task-mark", "");
        chip.appendChild(mark);
        fireEvent.doubleClick(mark);
        expect(onItemOpen).not.toHaveBeenCalled();
    });
});

function props(patch: Partial<GridViewProps>): GridViewProps {
    return {
        view: "month",
        anchor: "2026-10-07",
        customDays: 4,
        zone: "UTC",
        secondaryZone: null,
        locale: "en-US",
        hour12: false,
        firstDay: 1,
        showWeekends: true,
        showWeekNumbers: false,
        now: new Date("2026-10-07T10:00:00Z"),
        fadePast: false,
        scrollToNowSignal: 0,
        slotMinutes: 30,
        dayStart: "08:00",
        eventLimit: 4,
        businessHours: [],
        events: [],
        selectedId: null,
        selection: null,
        words: {
            allDay: "All day",
            noEvents: "No events",
            week: "W",
            more: (count) => `+${count} more`,
            secondaryZone: "",
            day: (day) => day
        },
        onSelectRange: () => true,
        onItemClick: () => undefined,
        onItemOpen: () => undefined,
        onItemFocus: () => undefined,
        onChange: () => undefined,
        onTaskDrop: () => undefined,
        onTaskToggle: () => undefined,
        onOpenDay: () => undefined,
        ...patch
    };
}
