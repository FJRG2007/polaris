// @vitest-environment jsdom

/**
 * The picker for Polaris's own language, shared by the dashboard and the site:
 * each locale in its own name from the registry, the reader's name for it at
 * the right, the "partially translated" mark only when the caller supplies the
 * word, and a subset when the caller offers fewer languages.
 */

import { LOCALE_INFO, LOCALES, type Locale } from "@polaris/core";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { LocaleSelect, localeChoices } from "../src/components/locale-select";

beforeAll(() => {
    globalThis.ResizeObserver ??= class {
        observe() {}
        unobserve() {}
        disconnect() {}
    } as unknown as typeof ResizeObserver;
});

afterEach(cleanup);

function open(props: { value: Locale; locales?: readonly Locale[]; readerLocale?: string }) {
    let picked: string | null = null;
    render(
        <LocaleSelect
            {...props}
            onValueChange={(value) => (picked = value)}
            searchPlaceholder="Search"
            emptyText="None"
            aria-label="Language"
        />
    );
    const trigger = screen.getByRole("button", { name: "Language" });
    fireEvent.keyDown(trigger, { key: "Enter" });
    return { trigger, rows: screen.getAllByRole("menuitem"), picked: () => picked };
}

describe("locale picker", () => {
    it("lists every locale in its own name, with the region", () => {
        const { rows, trigger } = open({ value: "en-US" });
        expect(rows.map((row) => row.querySelector("span.flex-1")?.textContent)).toEqual(
            LOCALES.map((locale) => LOCALE_INFO[locale].name)
        );
        expect(trigger.textContent).toContain(LOCALE_INFO["en-US"].name);
        expect(trigger.querySelector("[data-flag='us']")).not.toBeNull();
    });

    it("names the others in the chosen language when no reader locale is given", () => {
        const { rows } = open({ value: "en-US" });
        const spanish = rows[LOCALES.indexOf("es-ES")]!;
        expect(spanish.querySelector("span[title='Spanish (Spain)']")).not.toBeNull();
    });

    it("checks the chosen row and reports the picked locale", () => {
        const { rows, picked } = open({ value: "es-ES" });
        expect(rows.map((row) => row.querySelector("svg.lucide-check") !== null)).toEqual(
            LOCALES.map((locale) => locale === "es-ES")
        );
        fireEvent.click(rows[LOCALES.indexOf("en-US")]!);
        expect(picked()).toBe("en-US");
    });

    it("offers only the locales it is given", () => {
        const { rows } = open({ value: "en-US", locales: ["en-US"] });
        expect(rows).toHaveLength(1);
    });
});

describe("locale choices", () => {
    it("marks an incomplete locale only when given the word for it", () => {
        const partial = localeChoices("Partial", LOCALES);
        const plain = localeChoices(undefined, LOCALES);
        expect(plain.every((choice) => choice.note === undefined)).toBe(true);
        for (const choice of partial) {
            const complete = LOCALE_INFO[choice.value as Locale].complete;
            expect(choice.note).toBe(complete ? undefined : "Partial");
        }
    });
});
