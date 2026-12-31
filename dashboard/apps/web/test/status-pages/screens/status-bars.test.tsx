// @vitest-environment jsdom
/** The status day bars: their arithmetic, keyboard, tooltip, states and words. */

import {
    StatusBars,
    fillStatusDays,
    formatStatusDuration,
    getDayStatus,
    getDayUptime,
    type StatusDay
} from "@polaris/ui";
import en from "../../../messages/en-US/components.json";
import es from "../../../messages/es-ES/components.json";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";

beforeAll(() => {
    globalThis.ResizeObserver ??= class {
        observe() {}
        unobserve() {}
        disconnect() {}
    } as unknown as typeof ResizeObserver;
});
afterEach(cleanup);

const days: StatusDay[] = fillStatusDays("2026-03-01", "2026-03-10", [
    { date: "2026-03-09", degraded: 30 },
    { date: "2026-03-10", downtime: 144, incidents: [{ title: "Cache node", minutes: 65 }] }
]);

const grid = (container: HTMLElement) => container.querySelector<HTMLElement>('[role="grid"]')!;
const tip = (container: HTMLElement) =>
    container.querySelector('[data-slot="status-bars-tooltip"]')?.textContent ?? "";

describe("day arithmetic", () => {
    it("derives a day's status and uptime from its minutes, and lets both be overridden", () => {
        expect(getDayStatus({ date: "" })).toBe("up");
        expect(getDayStatus({ date: "", degraded: 1 })).toBe("degraded");
        expect(getDayStatus({ date: "", downtime: 1, degraded: 1 })).toBe("down");
        expect(getDayStatus({ date: "", status: "none", downtime: 5 })).toBe("none");
        expect(getDayUptime({ date: "", downtime: 144 })).toBe(90);
        expect(getDayUptime({ date: "", downtime: 9999 })).toBe(0);
        expect(getDayUptime({ date: "", uptime: 42, downtime: 1 })).toBe(42);
    });

    it("fills every day between two dates, across a month end", () => {
        const filled = fillStatusDays("2026-02-27", "2026-03-02", [{ date: "2026-03-01", downtime: 1 }]);
        expect(filled.map((day) => day.date)).toEqual(["2026-02-27", "2026-02-28", "2026-03-01", "2026-03-02"]);
        expect(filled[2]!.downtime).toBe(1);
    });

    it("writes a duration in hours and minutes", () => {
        expect(formatStatusDuration(65, "en-US")).toBe("1h 5m");
        expect(formatStatusDuration(120, "en-US")).toBe("2h");
        expect(formatStatusDuration(0.2, "en-US")).toBe("1m");
    });
});

describe("StatusBars", () => {
    it("pads a young service to the whole range and reports uptime over measured days", () => {
        const { container } = render(<StatusBars label="API" days={days} />);
        expect(container.querySelectorAll('[role="gridcell"]')).toHaveLength(90);
        expect(grid(container).getAttribute("aria-label")).toBe("API, last 90 days, 99% uptime");
        expect(container.textContent).toContain("Outage");
    });

    it("moves through the days from the keyboard and closes on Escape", () => {
        const { container } = render(<StatusBars label="API" days={days} />);
        const strip = grid(container);
        const active = () => strip.getAttribute("aria-activedescendant")?.split("-day-")[1];
        fireEvent.keyDown(strip, { key: "End" });
        expect(active()).toBe("89");
        fireEvent.keyDown(strip, { key: "ArrowLeft" });
        expect(active()).toBe("88");
        fireEvent.keyDown(strip, { key: "PageUp" });
        expect(active()).toBe("81");
        fireEvent.keyDown(strip, { key: "PageDown" });
        expect(active()).toBe("88");
        fireEvent.keyDown(strip, { key: "ArrowRight" });
        fireEvent.keyDown(strip, { key: "ArrowRight" });
        expect(active()).toBe("89");
        fireEvent.keyDown(strip, { key: "Home" });
        expect(active()).toBe("0");
        expect(tip(container)).toContain("Before tracking");
        fireEvent.keyDown(strip, { key: "Escape" });
        expect(active()).toBeUndefined();
    });

    it("says in the tooltip the date, the share up and each incident", () => {
        const { container } = render(<StatusBars label="API" days={days} />);
        fireEvent.keyDown(grid(container), { key: "End" });
        const said = tip(container);
        expect(said).toContain("Tue, Mar 10");
        expect(said).toContain("90%");
        expect(said).toContain("Cache node");
        expect(said).toContain("1h 5m");
    });

    it("leaves the name, status and axis out when compact", () => {
        const { container } = render(<StatusBars label="API" days={days} compact />);
        expect(container.textContent).toBe("");
        expect(grid(container).getAttribute("aria-label")).toContain("API");
    });

    it("holds its place while loading and takes no focus", () => {
        const { container } = render(<StatusBars label="API" days={[]} loading />);
        expect(container.textContent).toContain("Checking...");
        expect(container.textContent).toContain("Loading...");
        expect(grid(container).tabIndex).toBe(-1);
        fireEvent.keyDown(grid(container), { key: "End" });
        expect(tip(container)).toBe("");
    });
});

describe("words", () => {
    it("has every key in both languages, and no Spanish label outgrows its room", () => {
        const english: Record<string, string> = en.ui.statusBars;
        const spanish: Record<string, string> = es.ui.statusBars;
        expect(Object.keys(spanish)).toEqual(Object.keys(english));
        // The room test/i18n/lengths.test.ts gives a translated label: its own
        // length plus a quarter, at least three characters. Natural words, not
        // abbreviations squeezed under the English length.
        for (const [key, said] of Object.entries(english)) {
            if (/[{<]/.test(said)) continue;
            const room = said.length + Math.max(3, Math.ceil(said.length * 0.25));
            expect(spanish[key]!.length, key).toBeLessThanOrEqual(room);
        }
    });
});
