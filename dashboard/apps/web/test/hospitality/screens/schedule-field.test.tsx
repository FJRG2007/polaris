// @vitest-environment jsdom
/**
 * Selling hours in several stretches (owner, 2026-12-07, item 2): "Always" by
 * default; off, one stretch to fill in, "Add hours" for another (lunch and
 * dinner), each removable while another is left, and a one-line summary of
 * what was set.
 */

import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { Schedule } from "@polaris-app/hospitality/src/model/availability";

const say = (key: string, values?: Record<string, unknown>) => (values ? `${key}:${Object.values(values).join(",")}` : key);

vi.mock("@polaris-app/hospitality/src/screens/i18n", () => ({ useHospitalityT: () => say }));
vi.mock("@polaris-app/hospitality/src/screens/menu-screen", () => ({
    Field: (props: { label: string; children: React.ReactNode }) => (
        <label>
            {props.label}
            {props.children}
        </label>
    )
}));
vi.mock("@polaris-app/hospitality/src/screens/pricing-panel", () => ({
    Chip: (props: { on: boolean; onClick: () => void; children: React.ReactNode }) => (
        <button type="button" aria-pressed={props.on} onClick={props.onClick}>
            {props.children}
        </button>
    )
}));

const { ScheduleField, scheduleText } = await import("@polaris-app/hospitality/src/screens/schedule-field");

let last: Schedule | null = null;
function Harness(props: { initial: Schedule | null }) {
    const [value, setValue] = useState<Schedule | null>(props.initial);
    return (
        <ScheduleField
            value={value}
            onChange={(next) => {
                last = next;
                setValue(next);
            }}
        />
    );
}

afterEach(() => {
    cleanup();
    last = null;
});

describe("ScheduleField", () => {
    it("starts as Always, and off gives one stretch to fill in", () => {
        render(<Harness initial={null} />);
        expect(document.querySelectorAll("[data-schedule-window]")).toHaveLength(0);
        fireEvent.click(screen.getByRole("switch", { name: "schedule.always" }));
        expect(document.querySelectorAll("[data-schedule-window]")).toHaveLength(1);
        expect(last).toMatchObject({ windows: [{ days: [], from: null, to: null }], channels: [] });
    });

    it("adds a second stretch for dinner, saves both, and summarizes them", () => {
        render(<Harness initial={null} />);
        fireEvent.click(screen.getByRole("switch", { name: "schedule.always" }));
        fireEvent.change(screen.getAllByLabelText("schedule.from")[0]!, { target: { value: "13:00" } });
        fireEvent.change(screen.getAllByLabelText("schedule.to")[0]!, { target: { value: "16:00" } });
        fireEvent.click(screen.getByRole("button", { name: "schedule.addHours" }));
        expect(document.querySelectorAll("[data-schedule-window]")).toHaveLength(2);
        fireEvent.change(screen.getAllByLabelText("schedule.from")[1]!, { target: { value: "20:00" } });
        fireEvent.change(screen.getAllByLabelText("schedule.to")[1]!, { target: { value: "23:30" } });
        expect(last!.windows).toEqual([
            { days: [], from: 780, to: 960 },
            { days: [], from: 1200, to: 1410 }
        ]);
        // The first stretch is also written where an older screen reads one.
        expect(last).toMatchObject({ from: 780, to: 960 });
        expect(screen.getByText("schedule.summary:13:00-16:00 · 20:00-23:30")).toBeTruthy();

        fireEvent.click(screen.getByRole("button", { name: "schedule.removeHours:1" }));
        expect(last!.windows).toEqual([{ days: [], from: 1200, to: 1410 }]);
        // The one left cannot be removed: turning Always back on is how it goes.
        expect(screen.queryByRole("button", { name: /schedule.removeHours/ })).toBeNull();
    });

    it("reads a schedule saved before there could be several stretches", () => {
        const old = { days: [1, 2], from: 780, to: 960, channels: [] } as Schedule;
        expect(scheduleText(old, say as never)).toBe("days.d1 days.d2 13:00-16:00");
        render(<Harness initial={old} />);
        expect(document.querySelectorAll("[data-schedule-window]")).toHaveLength(1);
    });
});
