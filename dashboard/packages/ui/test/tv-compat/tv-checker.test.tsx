// @vitest-environment jsdom

/**
 * "Does it work on my TV?" as it draws: the tiers, a model found by its number
 * typed without dashes, and a TV no list names answered from its About screen
 * instead of a dead end - with the install offered only where there is one.
 */

import type { ReactNode } from "react";
import { I18nContext } from "../../src/i18n";
import { TV_MODELS, type OwnTv } from "@polaris/core/tv-compat";
import { afterEach, describe, expect, it } from "vitest";
import { TvChecker, TvPrivacyGuide } from "../../src/tv-compat/tv-checker";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import en from "../../../../apps/web/messages/en-US/tvCompat.json" with { type: "json" };
import es from "../../../../apps/web/messages/es-ES/tvCompat.json" with { type: "json" };

afterEach(cleanup);

function inLocale(locale: "en-US" | "es-ES", children: ReactNode) {
    const tvCompat = (locale === "en-US" ? en : es) as never;
    return (
        <I18nContext.Provider value={{ locale, messages: { tvCompat } }}>
            {children}
        </I18nContext.Provider>
    );
}

const install = (tier: string) =>
    tier === "network" ? null : <button type="button">Install here</button>;

describe("TvChecker", () => {
    it("explains the three tiers and that a model need not be listed", () => {
        render(inLocale("en-US", <TvChecker />));
        expect(screen.getByRole("heading", { name: en.title })).toBeTruthy();
        expect(screen.getByText(en.intro)).toBeTruthy();
        for (const tier of ["full", "app", "network"] as const)
            expect(screen.getAllByText(en.tiers[tier].name).length).toBeGreaterThan(0);
    });

    it("finds a model by its number typed without dashes", () => {
        render(inLocale("en-US", <TvChecker action={install} />));
        fireEvent.change(screen.getByLabelText(en.search.label), {
            target: { value: "kd75xe8596" }
        });
        const results = screen.getByRole("region", { name: en.search.results });
        expect(within(results).getByText(/KD-75XE8596/)).toBeTruthy();
        expect(within(results).getAllByRole("button", { name: "Install here" }).length).toBe(1);
        expect(within(results).getByText(/upstream launcher/)).toBeTruthy();
    });

    it("answers an unlisted TV by its platform and version", () => {
        render(inLocale("en-US", <TvChecker action={install} />));
        fireEvent.change(screen.getByLabelText(en.search.label), {
            target: { value: "zzqx9000" }
        });
        expect(screen.getByText("0 models")).toBeTruthy();
        const missing = screen.getByRole("region", { name: en.missing.title });
        expect(within(missing).getByText(en.tiers.full.summary)).toBeTruthy();
        expect(within(missing).getByRole("button", { name: "Install here" })).toBeTruthy();
        fireEvent.change(within(missing).getByLabelText(en.missing.version), {
            target: { value: "7.1" }
        });
        expect(within(missing).getByText(en.tiers.network.summary)).toBeTruthy();
        expect(within(missing).getByText(en.quirks["android-too-old"])).toBeTruthy();
        expect(within(missing).queryByRole("button", { name: "Install here" })).toBeNull();
    });

    it("offers the same series when only another size is listed", () => {
        render(inLocale("en-US", <TvChecker action={install} />));
        fireEvent.change(screen.getByLabelText(en.search.label), {
            target: { value: " TCL 98RM7L" }
        });
        const results = screen.getByRole("region", { name: en.search.results });
        expect(within(results).getByText(/The RM7L series is/)).toBeTruthy();
        expect(within(results).getByText(/TCL 85RM7L/)).toBeTruthy();
        expect(within(results).getByRole("button", { name: "Install here" })).toBeTruthy();
    });

    it("shows a model of another brand instead of calling it unlisted", () => {
        render(inLocale("en-US", <TvChecker heading={false} />));
        const chips = screen.getByRole("group", { name: en.search.brands });
        const results = screen.getByRole("region", { name: en.search.results });
        const search = screen.getByLabelText(en.search.label);
        fireEvent.click(within(chips).getByRole("button", { name: /^Sony/ }));
        fireEvent.change(search, { target: { value: "55C645" } });
        expect(within(results).getByText("No Sony TV matches. In other brands:")).toBeTruthy();
        expect(within(results).getByText(/55C645/)).toBeTruthy();
        expect(within(results).queryByText(/not listed/)).toBeNull();
        fireEvent.change(search, { target: { value: "TCL" } });
        fireEvent.click(within(results).getByRole("button", { name: en.search.showMore }));
        expect(
            within(chips).getByRole("button", { name: /^All/ }).getAttribute("aria-pressed")
        ).toBe("true");
        fireEvent.click(within(chips).getByRole("button", { name: /^Sony/ }));
        fireEvent.change(search, { target: { value: "98RM7L" } });
        expect(within(results).getByText(/The RM7L series is/)).toBeTruthy();
    });

    it("draws the connected TVs first, with what each can take", () => {
        const one = (id: string, over: Partial<OwnTv>): OwnTv => ({
            id,
            name: `TV ${id}`,
            model: null,
            platform: null,
            place: null,
            address: null,
            app: "Places",
            href: `/places/devices?device=${id}`,
            ...over
        });
        const own = [
            one("a", { model: "98RM7L", platform: "android-tv", place: "Home" }),
            one("b", { platform: "roku" }),
            one("c", {})
        ];
        const asked: unknown[] = [];
        render(
            inLocale(
                "en-US",
                <TvChecker
                    own={own}
                    action={(tier, platform, picked) => {
                        if (picked) asked.push([picked.id, tier, platform]);
                        return install(tier);
                    }}
                />
            )
        );
        const mine = screen.getByRole("region", { name: en.own.title });
        expect(within(mine).getByText("Connected in Places")).toBeTruthy();
        expect(within(mine).getByText("98RM7L - Home")).toBeTruthy();
        expect(within(mine).getAllByRole("button", { name: "Install here" })).toHaveLength(1);
        expect(within(mine).getByText(en.own.unknown)).toBeTruthy();
        // The series on the list says which of the two systems it is.
        expect(asked).toContainEqual(["a", "full", "google-tv"]);
        expect(asked).toContainEqual(["b", "network", "roku"]);
        fireEvent.change(screen.getByLabelText(en.search.label), { target: { value: "sony" } });
        expect(screen.queryByRole("region", { name: en.own.title })).toBeNull();
    });

    it("narrows to a brand from its chip", () => {
        render(inLocale("en-US", <TvChecker heading={false} />));
        const chips = screen.getByRole("group", { name: en.search.brands });
        fireEvent.click(within(chips).getByRole("button", { name: /^TCL/ }));
        expect(
            within(chips).getByRole("button", { name: /^TCL/ }).getAttribute("aria-pressed")
        ).toBe("true");
        const tcl = TV_MODELS.filter((model) => model.brand === "TCL").length;
        expect(screen.getByText(`${tcl} models`)).toBeTruthy();
    });

    it("draws in Spanish from the Spanish catalog", () => {
        render(inLocale("es-ES", <TvChecker />));
        expect(screen.getByRole("heading", { name: es.title })).toBeTruthy();
    });
});

describe("TvPrivacyGuide", () => {
    it("lists each brand with its menu paths and a source", () => {
        render(inLocale("en-US", <TvPrivacyGuide />));
        expect(screen.getByRole("heading", { name: "Roku" })).toBeTruthy();
        expect(screen.getAllByText(/Settings > Privacy/).length).toBeGreaterThan(0);
        expect(screen.getAllByRole("link", { name: en.privacy.source }).length).toBeGreaterThan(5);
    });
});
