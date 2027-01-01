// @vitest-environment jsdom

/**
 * The cards beyond the everyday catalog and the model's own drawing: what is
 * stored reads back as a view and as words, a card with no source for a price
 * or a score is not drawn, and a drawing gets a frame that can reach nothing
 * and speaks to the chat only after a press.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const { withMessages } = await import("../setup/i18n");
const visuals = await import("@/lib/polar/visuals");
const extras = await import("@/lib/polar/visual-extras");
const frame = await import("@/lib/polar/visual-frame");
const { PolarVisualView } = await import("@/components/polar/visuals/visual-view");

afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

const draw = (input: unknown, onAsk?: (text: string) => void) => {
    const visual = visuals.visualOf(input);
    expect(visual).not.toBeNull();
    return render(withMessages(<PolarVisualView visual={visual!} onAsk={onAsk} />, "en-US"));
};

const recipe = {
    title: "Pancakes",
    view: {
        kind: "recipe",
        servings: 2,
        ingredients: [{ name: "flour", amount: 150, unit: "g" }, { name: "salt" }],
        steps: [{ text: "Mix." }, { text: "Rest the batter.", minutes: 1 }]
    }
};
const quote = {
    view: {
        kind: "quote",
        symbol: "ACME",
        price: 12.5,
        currency: "EUR",
        percent: -1.2,
        source: "Example Exchange",
        asOf: "31 Dec, 17:30"
    }
};

describe("a stored part", () => {
    it("reads back from each of the three tools", () => {
        for (const tool of ["polar_show", "polar_draw", "polar_card"])
            expect(visuals.isVisualPart({ type: `tool-${tool}` })).toBe(true);
        expect(visuals.isVisualPart({ type: "tool-polar_weather" })).toBe(false);
        const drawing = visuals.visualOf({
            title: "Orbit",
            alt: "A moon going round.",
            html: "<svg></svg>"
        });
        expect(drawing?.view.kind).toBe("canvas");
        expect(visuals.visualMarkdown(drawing!)).toBe("**Orbit**\n\nA moon going round.");
        expect(visuals.visualOf({ html: "<svg></svg>" })).toBeNull();
        expect(visuals.visualBeingWritten({ html: "<sv" })?.view).toMatchObject({
            kind: "canvas",
            html: "<sv"
        });
        expect(visuals.visualBeingWritten({ title: "Orb" })).toBeNull();
    });

    it("draws no price or score that names no source", () => {
        const { source: _source, ...unsourced } = quote.view;
        expect(visuals.visualOf({ view: unsourced })).toBeNull();
        expect(visuals.visualOf(quote)).not.toBeNull();
        const link = {
            view: { kind: "places", items: [{ name: "A", url: "javascript:alert(1)" }] }
        };
        expect(visuals.visualOf(link)).toBeNull();
    });

    it("still refuses what the everyday catalog refuses", () => {
        const chart = {
            kind: "chart",
            type: "pie",
            categories: ["a"],
            series: [{ label: "s", values: [-1] }]
        };
        expect(visuals.visualOf({ view: chart })).toBeNull();
    });
});

describe("the cards", () => {
    it("scales a recipe and times a step", () => {
        vi.useFakeTimers();
        draw(recipe);
        expect(screen.getByText(/150 g/)).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "More servings" }));
        expect(screen.getByText(/225 g/)).toBeTruthy();
        const salt = screen.getByRole("checkbox", { name: "salt" }) as HTMLInputElement;
        fireEvent.click(salt);
        expect(salt.checked).toBe(true);
        fireEvent.click(salt);
        expect(salt.checked).toBe(false);
        fireEvent.click(screen.getByRole("button", { name: "1 min" }));
        act(() => void vi.advanceTimersByTime(30_000));
        expect(screen.getByRole("button", { name: "Stop the timer" }).textContent).toBe("0:30");
        act(() => void vi.advanceTimersByTime(31_000));
        expect(screen.getByRole("status").textContent).toBe("Time is up");
    });

    it("names the source of a price and draws no map where nothing can be fetched", () => {
        draw(quote);
        expect(screen.getByText(/Source: Example Exchange, 31 Dec, 17:30/)).toBeTruthy();
        cleanup();
        const { container } = draw({
            view: { kind: "places", items: [{ name: "Castle", lat: 38.71, lon: -9.13 }] }
        });
        expect(container.querySelector("img")).toBeNull();
        expect(
            screen.getByRole("link", { name: "Open on the map" }).getAttribute("href")
        ).toContain("mlat=38.71");
    });

    it("knows the questions they answer", () => {
        for (const text of [
            "dónde podemos comer en Lisboa",
            "receta de tortitas",
            "who won the match",
            "precio de las acciones de Acme",
            "timeline of the Roman empire"
        ])
            expect(extras.wantsCard(text)).toBe(true);
        expect(extras.wantsCard("rename this function")).toBe(false);
    });
});

describe("a drawing", () => {
    it("runs in a frame of its own origin with no address allowed", () => {
        const page = frame.frameDocument(
            { scheme: "dark", vars: { "--text": 'red"><script>' } },
            "en-US"
        );
        expect(page).toContain("default-src 'none'");
        expect(page).not.toMatch(/https?:/);
        expect(page).not.toContain('red"><script>');
        const { container } = draw({ alt: "A moon going round.", html: "<svg></svg>" });
        expect(container.querySelector("iframe")!.getAttribute("sandbox")).not.toContain(
            "allow-same-origin"
        );
    });

    it("puts a question only after a press inside it", () => {
        const asked = vi.fn();
        const { container } = draw({ alt: "A quiz.", html: "<button>Go</button>" }, asked);
        const source = container.querySelector("iframe")!.contentWindow;
        const say = (from: unknown, origin = "null") =>
            act(
                () =>
                    void window.dispatchEvent(
                        new MessageEvent("message", {
                            data: { polar: "ask", text: "Why?" },
                            origin,
                            source: from as Window
                        })
                    )
            );
        vi.stubGlobal("navigator", { ...navigator, userActivation: { isActive: false } });
        say(source);
        expect(asked).not.toHaveBeenCalled();
        vi.stubGlobal("navigator", { ...navigator, userActivation: { isActive: true } });
        say(window);
        say(source, "https://example.com");
        expect(asked).not.toHaveBeenCalled();
        say(source);
        expect(asked).toHaveBeenCalledWith("Why?");
    });
});
