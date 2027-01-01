// @vitest-environment jsdom
/** A model that cannot be picked says why in a sorted list, which has no headings. */

import { MessagesWrapper } from "../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ModelPickerMenu } from "@/components/polar/elements/model-picker-menu";

const row = (source: string, name: string, reasoning: boolean) => ({
    source,
    model: name,
    name,
    facts: { reasoning, costIn: 1, costOut: 1 }
});
const groups = [
    { key: "a", title: "First", mark: () => null, models: [row("a", "open-model", true)] },
    {
        key: "b",
        title: "Second",
        blocked: "Sign in again to use it",
        mark: () => null,
        models: [row("b", "locked-model", false)]
    }
];

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

describe("a blocked model in a sorted list", () => {
    it("says why", async () => {
        vi.stubGlobal("fetch", async () => Response.json({}));
        render(
            <ModelPickerMenu
                open
                title="Model"
                trigger={<button type="button">pick</button>}
                groups={groups}
                find={() => groups}
                picked={null}
                onPick={() => undefined}
            />,
            { wrapper: MessagesWrapper }
        );
        fireEvent.click(await screen.findByRole("button", { name: "Suggested" }));
        fireEvent.click(await screen.findByText("Cheapest"));
        expect(await screen.findByText("Sign in again to use it")).toBeTruthy();
        expect(screen.queryByText("Second")).toBeNull();
    });
});
