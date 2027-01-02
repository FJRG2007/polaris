// @vitest-environment jsdom

/**
 * The automatic-review fields, on the controls every repository page shares:
 * a list that inherits says what it inherits and offers to set it here; a list
 * set here is a table, added to and edited in a dialog, searched, and removed
 * after a confirmation, and goes back to inheriting. The output fields do the
 * same for rows of a name and instructions. Every setting says whether it is
 * inherited or set here.
 */

import { useState } from "react";
import * as core from "@polaris/core";
import { MessagesWrapper } from "../setup/i18n";
import { ListField } from "@polaris/ui";
import { afterEach, describe, expect, it } from "vitest";
import { ReviewFields } from "@/components/agents/review-fields";
import { ReviewOutputFields } from "@/components/agents/review-output-fields";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

afterEach(cleanup);

function Harness({ initial }: { initial: core.ReviewSettings }) {
    const [value, setValue] = useState(initial);
    return (
        <>
            <ReviewFields
                value={value}
                inherited={{ ...core.DEFAULT_REVIEW, ignoreAuthors: ["dependabot[bot]"] }}
                onChange={setValue}
            />
            <output data-testid="value">{JSON.stringify(value.ignoreAuthors)}</output>
        </>
    );
}

describe("ListField", () => {
    function List() {
        const [value, setValue] = useState<string[]>([]);
        return (
            <>
                <ListField value={value} onChange={setValue} aria-label="Labels" caseInsensitive />
                <output data-testid="list">{JSON.stringify(value)}</output>
            </>
        );
    }

    it("adds on Enter and comma, skips repeats, removes by button", () => {
        render(<List />, { wrapper: MessagesWrapper });
        const input = screen.getByLabelText("Labels");
        fireEvent.change(input, { target: { value: "bug" } });
        fireEvent.keyDown(input, { key: "Enter" });
        fireEvent.change(input, { target: { value: "Bug, docs," } });
        expect(screen.getByTestId("list").textContent).toBe('["bug","docs"]');
        fireEvent.click(screen.getByRole("button", { name: "Remove bug" }));
        expect(screen.getByTestId("list").textContent).toBe('["docs"]');
    });
});

describe("ReviewFields", () => {
    it("shows an inherited list and lets this tier take it over and give it back", () => {
        render(<Harness initial={core.INHERIT_REVIEW} />, { wrapper: MessagesWrapper });
        expect(screen.getByText("Inherited: dependabot[bot]")).toBeTruthy();
        const overrides = screen.getAllByRole("button", { name: "Set here" });
        // Target branches, labels, title words, authors, never answer - in that order.
        fireEvent.click(overrides[3]!);
        expect(screen.getByTestId("value").textContent).toBe('["dependabot[bot]"]');
        fireEvent.click(screen.getByRole("button", { name: "Use inherited" }));
        expect(screen.getByTestId("value").textContent).toBe("null");
    });

    it("marks every setting as inherited until it is set here", () => {
        render(<Harness initial={core.INHERIT_REVIEW} />, { wrapper: MessagesWrapper });
        // The five lists wear a badge; a count says it in its own field.
        const before = screen.getAllByText("Inherited").length;
        expect(before).toBe(5);
        expect(screen.getAllByPlaceholderText(/^Inherited: /).length).toBe(2);
        const buttons = screen.getAllByRole("button", { name: "Set here" }).length;
        // Every "Set here" so far is a button; none is a badge.
        expect(screen.getAllByText("Set here").length).toBe(buttons);
        fireEvent.click(screen.getAllByRole("button", { name: "Set here" })[3]!);
        expect(screen.getAllByText("Inherited").length).toBe(before - 1);
        // One button went, one badge arrived.
        expect(screen.getAllByText("Set here").length).toBe(buttons);
    });

    it("adds, rejects a repeat, edits, searches and removes a value in a dialog", () => {
        render(<Harness initial={{ ...core.INHERIT_REVIEW, ignoreAuthors: [] }} />, {
            wrapper: MessagesWrapper
        });
        const own = () => screen.getByTestId("value").textContent;
        expect(screen.getByText("Nothing here yet. Add the first one.")).toBeTruthy();
        // The authors list is the only one set here, so it owns the only Add button.
        fireEvent.click(screen.getByRole("button", { name: "Add" }));
        fireEvent.change(screen.getByLabelText("Value"), { target: { value: "  Renovate[bot] " } });
        fireEvent.click(screen.getByRole("button", { name: "Done" }));
        expect(own()).toBe('["Renovate[bot]"]');

        fireEvent.click(screen.getByRole("button", { name: "Add" }));
        fireEvent.change(screen.getByLabelText("Value"), { target: { value: "renovate[BOT]" } });
        expect(screen.getByText("That one is already in the list.")).toBeTruthy();
        expect(screen.getByRole("button", { name: "Done" }).hasAttribute("disabled")).toBe(true);
        fireEvent.change(screen.getByLabelText("Value"), { target: { value: "snyk-bot" } });
        fireEvent.click(screen.getByRole("button", { name: "Done" }));
        expect(own()).toBe('["Renovate[bot]","snyk-bot"]');

        fireEvent.click(screen.getByRole("button", { name: "Edit snyk-bot" }));
        fireEvent.change(screen.getByLabelText("Value"), { target: { value: "snyk" } });
        fireEvent.click(screen.getByRole("button", { name: "Done" }));
        expect(own()).toBe('["Renovate[bot]","snyk"]');

        fireEvent.change(screen.getByLabelText("Search Skip authors"), {
            target: { value: "sny" }
        });
        expect(screen.queryByText("Renovate[bot]")).toBeNull();
        fireEvent.change(screen.getByLabelText("Search Skip authors"), {
            target: { value: "zzz" }
        });
        expect(screen.getByText("No entry matches.")).toBeTruthy();
        fireEvent.change(screen.getByLabelText("Search Skip authors"), { target: { value: "" } });

        fireEvent.click(screen.getByRole("button", { name: "Remove snyk" }));
        expect(own()).toBe('["Renovate[bot]","snyk"]');
        fireEvent.click(screen.getByRole("button", { name: /^Delete/ }));
        expect(own()).toBe('["Renovate[bot]"]');
    });
});

describe("ReviewOutputFields", () => {
    function Output() {
        const [value, setValue] = useState(core.INHERIT_REVIEW);
        return (
            <>
                <ReviewOutputFields
                    value={value}
                    inherited={core.DEFAULT_REVIEW}
                    onChange={setValue}
                />
                <output data-testid="recipes">{JSON.stringify(value.recipes)}</output>
            </>
        );
    }

    it("takes recipes over, adds a row only with both halves, edits and removes it", () => {
        render(<Output />, { wrapper: MessagesWrapper });
        // Your checks, leave out, path rules, recipes - in that order.
        fireEvent.click(screen.getAllByRole("button", { name: "Set here" })[3]!);
        expect(screen.getByTestId("recipes").textContent).toBe("[]");
        fireEvent.click(screen.getByRole("button", { name: "Add" }));
        fireEvent.change(screen.getByLabelText("Recipe name"), { target: { value: "add tests" } });
        expect(screen.getByRole("button", { name: "Done" }).hasAttribute("disabled")).toBe(true);
        fireEvent.change(screen.getByLabelText("Instructions"), {
            target: { value: "Write unit tests." }
        });
        fireEvent.click(screen.getByRole("button", { name: "Done" }));
        expect(screen.getByTestId("recipes").textContent).toBe(
            '[{"name":"add tests","instructions":"Write unit tests."}]'
        );

        fireEvent.click(screen.getByRole("button", { name: "Edit add tests" }));
        fireEvent.change(screen.getByLabelText("Instructions"), {
            target: { value: "Write tests first." }
        });
        fireEvent.click(screen.getByRole("button", { name: "Done" }));
        expect(screen.getByTestId("recipes").textContent).toBe(
            '[{"name":"add tests","instructions":"Write tests first."}]'
        );

        fireEvent.click(screen.getByRole("button", { name: "Remove add tests" }));
        fireEvent.click(screen.getByRole("button", { name: /^Delete/ }));
        expect(screen.getByTestId("recipes").textContent).toBe("[]");
    });
});
