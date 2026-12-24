// @vitest-environment jsdom

/**
 * The time zone field reports the IANA string, starts on the browser's zone,
 * and finds Europe/Madrid by city, by country in either language, accents or not.
 */

import { I18nContext } from "../src/i18n";
import { detectTimeZone } from "@polaris/core";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { TimeZoneSelect } from "../src/components/time-zone-select";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

beforeAll(() => {
    // jsdom lays nothing out; give the list a window so the virtualizer draws rows.
    const box = { width: 300, height: 300, top: 0, left: 0, right: 300, bottom: 300, x: 0, y: 0, toJSON: () => ({}) };
    HTMLElement.prototype.getBoundingClientRect = () => box as DOMRect;
    for (const key of ["offsetHeight", "offsetWidth", "clientHeight", "clientWidth"])
        Object.defineProperty(HTMLElement.prototype, key, { configurable: true, value: 300 });
    globalThis.ResizeObserver ??= class {
        observe() {}
        unobserve() {}
        disconnect() {}
    } as unknown as typeof ResizeObserver;
});

afterEach(cleanup);

function open(value: string, onValueChange: (zone: string) => void = () => undefined) {
    render(
        <I18nContext.Provider value={{ locale: "es-ES", messages: {} } as never}>
            <TimeZoneSelect value={value} onValueChange={onValueChange} aria-label="Zone" />
        </I18nContext.Provider>
    );
    fireEvent.keyDown(screen.getByRole("button", { name: "Zone" }), { key: "Enter" });
}

function madridRow() {
    const row = screen
        .queryAllByRole("menuitem")
        .find((one) => one.textContent?.includes("Europe/Madrid"));
    expect(row).toBeDefined();
    return row!;
}

describe("TimeZoneSelect", () => {
    it.each(["madrid", "spain", "españa", "ESPANA"])("finds Europe/Madrid by typing %s", async (typed) => {
        open("UTC");
        fireEvent.change(screen.getByRole("textbox"), { target: { value: typed } });
        await waitFor(() => madridRow());
    });

    it("reports the IANA name of the chosen row", async () => {
        const seen: string[] = [];
        open("UTC", (zone) => seen.push(zone));
        fireEvent.change(screen.getByRole("textbox"), { target: { value: "madrid" } });
        await waitFor(() => madridRow());
        fireEvent.click(madridRow());
        expect(seen).toEqual(["Europe/Madrid"]);
    });

    it("shows a stored zone with its offset on the trigger", () => {
        render(<TimeZoneSelect value="Europe/Madrid" onValueChange={() => undefined} aria-label="Zone" />);
        expect(screen.getByRole("button", { name: "Zone" }).textContent).toMatch(
            /Europe\/Madrid \(UTC\+0[12]:00\)/
        );
    });

    it("starts an empty value on the browser's zone and says so once", () => {
        const seen: string[] = [];
        render(<TimeZoneSelect value="" onValueChange={(zone) => seen.push(zone)} aria-label="Zone" />);
        expect(seen).toEqual([detectTimeZone()]);
        expect(screen.getByRole("button", { name: "Zone" }).textContent).toContain(
            detectTimeZone().replace(/_/g, " ")
        );
    });
});
