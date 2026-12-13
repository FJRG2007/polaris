// @vitest-environment jsdom

/**
 * A list of brands is searched by name however short it is, and each row and the
 * trigger carry the brand's mark.
 */

import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Select } from "../src/components/select";
import * as services from "../src/downloads/account/service-marks";

beforeAll(() => {
    globalThis.ResizeObserver ??= class {
        observe() {}
        unobserve() {}
        disconnect() {}
    } as unknown as typeof ResizeObserver;
});

afterEach(cleanup);

const OPTIONS = [
    {
        value: "netflix",
        label: "Netflix",
        icon: <services.NetflixMark data-testid="mark-netflix" />
    },
    {
        value: "youtube",
        label: "YouTube",
        icon: <services.YouTubeMark data-testid="mark-youtube" />
    },
    { value: "twitch", label: "Twitch", icon: <services.TwitchMark data-testid="mark-twitch" /> }
];

describe("a searchable select", () => {
    it("opens a search box on a short list and narrows it by typing", () => {
        render(
            <Select
                searchable
                value="netflix"
                onValueChange={() => undefined}
                options={OPTIONS}
                aria-label="Service"
            />
        );
        const trigger = screen.getByRole("button", { name: "Service" });
        expect(trigger.querySelector("[data-testid=mark-netflix]")).not.toBeNull();
        fireEvent.keyDown(trigger, { key: "Enter" });
        expect(screen.getAllByRole("menuitem")).toHaveLength(3);
        fireEvent.change(screen.getByPlaceholderText("Search"), { target: { value: "tube" } });
        const rows = screen.getAllByRole("menuitem");
        expect(rows).toHaveLength(1);
        expect(rows[0]!.textContent).toContain("YouTube");
        expect(rows[0]!.querySelector("[data-testid=mark-youtube]")).not.toBeNull();
    });

    it("stays a plain select when not asked to search", () => {
        render(
            <Select
                value="netflix"
                onValueChange={() => undefined}
                options={OPTIONS}
                aria-label="Service"
            />
        );
        expect(screen.getByRole("combobox", { name: "Service" })).toBeTruthy();
    });
});

describe("service marks", () => {
    it("draws every mark as one sized, decorative path", () => {
        for (const [name, Mark] of Object.entries(services)) {
            const { container, unmount } = render(<Mark className="size-4" />);
            const svg = container.querySelector("svg");
            expect(svg, name).not.toBeNull();
            expect(svg!.getAttribute("aria-hidden"), name).toBe("true");
            expect(svg!.getAttribute("class"), name).toContain("shrink-0");
            expect(container.querySelectorAll("path"), name).toHaveLength(1);
            unmount();
        }
    });
});
