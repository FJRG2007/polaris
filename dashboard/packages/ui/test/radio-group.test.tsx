// @vitest-environment jsdom

/**
 * The one radio group: the roles a screen reader needs, one tab stop for the group,
 * arrow keys that move and choose, and options that can be locked.
 */

import { RadioGroup } from "../src/components/radio-group";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

afterEach(cleanup);

const OPTIONS = [
    { value: "all", label: "All access points" },
    { value: "groups", label: "Only these groups", description: "Pick the groups below." },
    { value: "none", label: "Nowhere", disabled: true }
] as const;

function setup(value: "all" | "groups" | "none" | null = "all", onValueChange = vi.fn()) {
    render(
        <RadioGroup
            aria-label="Broadcast on"
            value={value}
            onValueChange={onValueChange}
            options={OPTIONS}
        />
    );
    return onValueChange;
}

describe("RadioGroup", () => {
    it("is a labelled radiogroup of radios with the chosen one checked", () => {
        setup("groups");
        expect(screen.getByRole("radiogroup", { name: "Broadcast on" })).toBeTruthy();
        const radios = screen.getAllByRole("radio");
        expect(radios.map((one) => one.getAttribute("aria-checked"))).toEqual([
            "false",
            "true",
            "false"
        ]);
    });

    it("names each radio by its label and reads the description with it", () => {
        setup();
        const radio = screen.getByRole("radio", { name: "Only these groups" });
        const described = radio.getAttribute("aria-describedby") ?? "";
        expect(document.getElementById(described)?.textContent).toBe("Pick the groups below.");
        expect(screen.getByRole("radio", { name: "All access points" }).hasAttribute("aria-describedby")).toBe(false);
    });

    it("keeps only the chosen radio in the tab order", () => {
        setup("groups");
        const tabs = screen.getAllByRole("radio").map((one) => one.getAttribute("tabindex"));
        expect(tabs).toEqual(["-1", "0", "-1"]);
    });

    it("puts the first enabled radio in the tab order when none is chosen", () => {
        setup(null);
        const tabs = screen.getAllByRole("radio").map((one) => one.getAttribute("tabindex"));
        expect(tabs).toEqual(["0", "-1", "-1"]);
    });

    it("chooses on click, and not again on the one already chosen", () => {
        const change = setup("all");
        fireEvent.click(screen.getByRole("radio", { name: "All access points" }));
        expect(change).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole("radio", { name: "Only these groups" }));
        expect(change).toHaveBeenCalledWith("groups");
    });

    it("moves and chooses with the arrow keys, skipping a locked option and wrapping", () => {
        const change = setup("all");
        const all = screen.getByRole("radio", { name: "All access points" });
        const groups = screen.getByRole("radio", { name: "Only these groups" });
        fireEvent.keyDown(all, { key: "ArrowDown" });
        expect(change).toHaveBeenLastCalledWith("groups");
        expect(document.activeElement).toBe(groups);
        // From the last enabled one, the next enabled is the first: "none" is skipped.
        fireEvent.keyDown(groups, { key: "ArrowRight" });
        expect(change).toHaveBeenLastCalledWith("all");
        fireEvent.keyDown(all, { key: "ArrowUp" });
        expect(change).toHaveBeenLastCalledWith("groups");
    });

    it("reaches the ends with Home and End, never landing on a locked option", () => {
        const change = setup("groups");
        const groups = screen.getByRole("radio", { name: "Only these groups" });
        fireEvent.keyDown(groups, { key: "Home" });
        expect(change).toHaveBeenLastCalledWith("all");
        fireEvent.keyDown(groups, { key: "End" });
        expect(change).toHaveBeenLastCalledWith("groups");
    });

    it("leaves other keys alone", () => {
        const change = setup("all");
        fireEvent.keyDown(screen.getByRole("radio", { name: "All access points" }), { key: "a" });
        expect(change).not.toHaveBeenCalled();
    });

    it("cannot choose a locked option", () => {
        const change = setup("all");
        const locked = screen.getByRole("radio", { name: "Nowhere" }) as HTMLButtonElement;
        expect(locked.disabled).toBe(true);
        fireEvent.click(locked);
        expect(change).not.toHaveBeenCalled();
    });

    it("locks every option when the group is disabled", () => {
        const change = vi.fn();
        render(
            <RadioGroup
                aria-label="Status"
                disabled
                value="all"
                onValueChange={change}
                options={OPTIONS}
            />
        );
        for (const radio of screen.getAllByRole("radio")) {
            expect((radio as HTMLButtonElement).disabled).toBe(true);
        }
        expect(screen.getByRole("radiogroup").getAttribute("aria-disabled")).toBe("true");
    });

    it("draws the dot from the chosen state", () => {
        setup("groups");
        const marks = document.querySelectorAll("[data-checked]");
        expect(Array.from(marks).map((one) => one.getAttribute("data-checked"))).toEqual([
            "false",
            "true",
            "false"
        ]);
    });
});
