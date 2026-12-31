// @vitest-environment jsdom

/**
 * The New Year countdown in the header: through the season on the reader's
 * clock, the greeting after midnight, and gone when anybody turned it off.
 */

import { withMessages } from "../../setup/i18n";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { DEFAULT_NEW_YEAR_DESIGN, DEFAULT_SEASON_CALENDAR, packKey } from "@polaris/core";

const hide = vi.fn(async (_year: number): Promise<{ error?: string }> => ({}));
vi.mock("@/app/(app)/account/preferences/seasonal-actions", () => ({
    hideCountdownAction: (year: number) => hide(year)
}));
vi.mock("@/app/(app)/chat/call-hold", () => ({ useHeldCall: () => null }));

const { NewYearChip } = await import("@/components/seasonal/new-year-chip");

const chip = (props: Partial<Parameters<typeof NewYearChip>[0]> = {}) =>
    withMessages(
        <NewYearChip
            design={DEFAULT_NEW_YEAR_DESIGN}
            hiddenYear={0}
            mutedPacks={[]}
            calendar={DEFAULT_SEASON_CALENDAR}
            {...props}
        />
    );
const shown = () => document.querySelector("[data-new-year-chip]");
const later = (ms: number) => act(() => vi.advanceTimersByTime(ms));

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 30, 20, 30, 0));
    hide.mockClear();
});

afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe("the New Year countdown chip", () => {
    it("counts days, hours and minutes through the season", () => {
        render(chip());
        expect(shown()?.textContent).toContain("1d 3h 30m");
        later(60_000);
        expect(shown()?.textContent).toContain("1d 3h 29m");
    });

    it("counts seconds in the last hour and greets after midnight", () => {
        vi.setSystemTime(new Date(2026, 11, 31, 23, 59, 30));
        render(chip());
        expect(shown()?.textContent).toContain("0:30");
        later(1000);
        expect(shown()?.textContent).toContain("0:29");
        later(29_000);
        expect(shown()?.getAttribute("data-new-year-chip")).toBe("greeting");
        expect(shown()?.getAttribute("aria-label")).toBe("Happy New Year 2027!");
    });

    it("is not there outside the season", () => {
        vi.setSystemTime(new Date(2026, 11, 20, 12, 0, 0));
        render(chip());
        expect(shown()).toBeNull();
    });

    it("is hidden when the admin turned the season off", () => {
        const newYear = { ...DEFAULT_SEASON_CALENDAR.newYear, enabled: false };
        render(chip({ calendar: { ...DEFAULT_SEASON_CALENDAR, newYear } }));
        expect(shown()).toBeNull();
    });

    it("is hidden by the account's choice and by its muted sounds, for that run only", () => {
        render(chip({ hiddenYear: 2027 }));
        expect(shown()).toBeNull();
        cleanup();
        render(chip({ mutedPacks: [packKey("newYear", new Date())] }));
        expect(shown()).toBeNull();
        cleanup();
        render(chip({ hiddenYear: 2026 }));
        expect(shown()).not.toBeNull();
    });

    it("puts itself away from its card", async () => {
        render(chip());
        fireEvent.click(shown()!);
        await act(async () => fireEvent.click(screen.getByRole("switch")));
        expect(hide).toHaveBeenCalledWith(2027);
        expect(shown()).toBeNull();
    });

    it("comes back when the choice could not be saved", async () => {
        hide.mockResolvedValueOnce({ error: "no" });
        render(chip());
        fireEvent.click(shown()!);
        await act(async () => fireEvent.click(screen.getByRole("switch")));
        expect(shown()).not.toBeNull();
    });

    it("renders nothing on the server", () => {
        expect(renderToString(chip())).not.toContain("data-new-year-chip");
    });
});
