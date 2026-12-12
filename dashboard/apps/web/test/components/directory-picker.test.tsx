// @vitest-environment jsdom
/**
 * The one people-and-organization picker: fixed options in one click, people
 * and organizations from a single search as the name is typed, keyboard
 * navigation, entries the action refuses shown disabled with the reason, and
 * the search error shown in place of results. Fixture data throughout.
 */

import { withMessages } from "../setup/i18n";
import type { DirectoryEntry } from "@polaris/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { DirectoryPicker, type DirectoryChoice } from "@/components/directory-picker";

afterEach(cleanup);

const results: DirectoryEntry[] = [
    { kind: "user", id: "user-fixture", name: "Fixture Person", handle: "fixture", image: null },
    { kind: "org", id: "org-fixture", name: "Fixture Org", handle: "fixture-org", image: null },
    {
        kind: "user",
        id: "user-refused",
        name: "Refused Person",
        handle: "refused",
        image: null,
        unavailable: "Cannot receive this"
    }
];

function mount(search = vi.fn(async () => ({ results }))) {
    const picked: (DirectoryChoice | null)[] = [];
    render(
        withMessages(
            <DirectoryPicker
                value={null}
                onChange={(choice) => picked.push(choice)}
                search={search}
                fixed={[{ kind: "self", id: "self", name: "My account" }]}
                aria-label="New owner"
            />
        )
    );
    return { search, picked, field: screen.getByRole("combobox", { name: "New owner" }) };
}

describe("DirectoryPicker", () => {
    it("offers the fixed options on focus, one click away, without searching", async () => {
        const { search, picked, field } = mount();
        fireEvent.focus(field);
        fireEvent.mouseDown(await screen.findByRole("option", { name: /My account/ }));
        expect(picked).toEqual([expect.objectContaining({ kind: "self", id: "self" })]);
        expect(search).not.toHaveBeenCalled();
    });

    it("searches people and organizations together once two characters are typed", async () => {
        const { search, field } = mount();
        fireEvent.change(field, { target: { value: "f" } });
        fireEvent.change(field, { target: { value: "fi" } });
        expect(await screen.findByRole("option", { name: /Fixture Person/ })).toBeTruthy();
        expect(screen.getByRole("option", { name: /Fixture Org/ })).toBeTruthy();
        expect(search).toHaveBeenCalledTimes(1);
        expect(search).toHaveBeenCalledWith("fi");
    });

    it("moves with the arrow keys and picks with Enter", async () => {
        const { picked, field } = mount();
        fireEvent.change(field, { target: { value: "fix" } });
        await screen.findByRole("option", { name: /Fixture Org/ });
        fireEvent.keyDown(field, { key: "ArrowDown" });
        fireEvent.keyDown(field, { key: "Enter" });
        expect(picked).toEqual([expect.objectContaining({ kind: "org", id: "org-fixture" })]);
    });

    it("shows a refused entry disabled with its reason and does not pick it", async () => {
        const { picked, field } = mount();
        fireEvent.change(field, { target: { value: "ref" } });
        const refused = await screen.findByRole("option", { name: /Refused Person/ });
        expect(refused.getAttribute("aria-disabled")).toBe("true");
        expect(screen.getByText("Cannot receive this")).toBeTruthy();
        fireEvent.mouseDown(refused);
        expect(picked).toEqual([]);
    });

    it("shows the search's error instead of an empty list", async () => {
        const { field } = mount(vi.fn(async () => ({ error: "Too many lookups." })));
        fireEvent.change(field, { target: { value: "someone@example.test" } });
        await waitFor(() => expect(screen.getByText("Too many lookups.")).toBeTruthy());
    });
});
