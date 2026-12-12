// @vitest-environment jsdom

/**
 * The shared flag every country, region and language picker draws: a vendored
 * flag for a known code in either case, a neutral blank of the same size for
 * anything else, and that blank kept off a select's closed trigger.
 */

import { Select } from "../src/components/select";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { CountryFlag, flagKey } from "../src/components/country-flag";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

beforeAll(() => {
    globalThis.ResizeObserver ??= class {
        observe() {}
        unobserve() {}
        disconnect() {}
    } as unknown as typeof ResizeObserver;
});

afterEach(cleanup);

describe("flagKey", () => {
    it("finds a vendored flag by its code in either case", () => {
        expect(flagKey("ES")).toBe("es");
        expect(flagKey("es")).toBe("es");
        expect(flagKey("ES-CT")).toBe("es-ct");
    });

    it("has no flag for an unknown, empty or missing code", () => {
        expect(flagKey("ZZ")).toBeNull();
        expect(flagKey("ES-CN")).toBeNull();
        expect(flagKey("")).toBeNull();
        expect(flagKey(null)).toBeNull();
        expect(flagKey(undefined)).toBeNull();
    });
});

describe("CountryFlag", () => {
    it("draws a known code's flag", async () => {
        const { container } = render(<CountryFlag code="PT" />);
        const flag = container.querySelector("[data-flag]") as HTMLElement;
        expect(flag.dataset.flag).toBe("pt");
        expect(flag.hasAttribute("data-icon-placeholder")).toBe(false);
        expect(flag.getAttribute("aria-hidden")).toBe("true");
        await waitFor(() => expect(flag.style.backgroundImage).toContain("data:image/svg+xml"));
    });

    it("keeps a blank of the same size for a code with no flag", () => {
        const { container } = render(<CountryFlag code="ZZ" className="extra" />);
        const flag = container.querySelector("[data-flag]") as HTMLElement;
        expect(flag.dataset.flag).toBe("none");
        expect(flag.hasAttribute("data-icon-placeholder")).toBe(true);
        expect(flag.style.backgroundImage).toBe("");
        expect(flag.className).toContain("shrink-0");
        expect(flag.className).toContain("extra");
    });

    it("fetches an eager flag at once, without waiting to be scrolled near", async () => {
        const previous = globalThis.IntersectionObserver;
        globalThis.IntersectionObserver = class {
            observe() {}
            disconnect() {}
        } as unknown as typeof IntersectionObserver;
        try {
            const { container } = render(
                <>
                    <CountryFlag code="IE" />
                    <CountryFlag code="IS" eager />
                </>
            );
            const lazy = container.querySelector("[data-flag='ie']") as HTMLElement;
            const eager = container.querySelector("[data-flag='is']") as HTMLElement;
            await waitFor(() => expect(eager.style.backgroundImage).toContain("data:image/svg+xml"));
            expect(lazy.style.backgroundImage).toBe("");
        } finally {
            globalThis.IntersectionObserver = previous;
        }
    });
});

describe("Select with flags", () => {
    it("shows the chosen country's flag on the trigger and hides a blank one", () => {
        const options = [
            { value: "", label: "Other", icon: <CountryFlag code={null} /> },
            { value: "ES", label: "Spain", icon: <CountryFlag code="ES" /> }
        ];
        render(<Select value="ES" onValueChange={() => undefined} options={options} aria-label="Country" />);
        const trigger = screen.getByRole("combobox", { name: "Country" });
        expect(trigger.querySelector("[data-flag='es']")).not.toBeNull();
        expect(trigger.className).toContain("[&_[data-icon-placeholder]]:hidden");
        cleanup();
        render(<Select value="" onValueChange={() => undefined} options={options} aria-label="Country" />);
        const blank = screen.getByRole("combobox", { name: "Country" });
        expect(blank.querySelector("[data-flag='none']")).not.toBeNull();
        expect(blank.textContent).toContain("Other");
    });
});
