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

    it("skips a row that cannot be picked when moving with the arrows", async () => {
        const { picked, field } = mount();
        fireEvent.change(field, { target: { value: "fix" } });
        await screen.findByRole("option", { name: /Refused Person/ });
        // Up from the first row wraps to the refused one, so it lands on the row above it.
        fireEvent.keyDown(field, { key: "ArrowUp" });
        fireEvent.keyDown(field, { key: "Enter" });
        expect(picked).toEqual([expect.objectContaining({ kind: "org", id: "org-fixture" })]);
    });

    it("finds a fixed option by a ranked fuzzy match, typo and all", async () => {
        const { field } = mount(vi.fn(async () => ({ results: [] })));
        fireEvent.change(field, { target: { value: "my acount" } });
        expect(await screen.findByRole("option", { name: /My account/ })).toBeTruthy();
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

describe("DirectoryPicker, several people", () => {
    function mountMany(
        search = vi.fn(async () => ({
            results: [{ id: "user-fixture", name: "Fixture Person", username: "fixture" }],
            withheld: 0
        }))
    ) {
        const changes: (readonly { id: string; name: string }[])[] = [];
        const view = render(
            withMessages(
                <DirectoryPicker
                    mode="multiple"
                    picked={[{ id: "user-kept", name: "Kept Person" }]}
                    onChange={(next) => changes.push(next)}
                    exclude={["user-excluded"]}
                    label="Add people"
                    search={search}
                />
            )
        );
        return {
            search,
            changes,
            view,
            field: screen.getByRole("combobox", { name: "Add people" })
        };
    }

    it("adds a person to the ones already picked, drawn as chips", async () => {
        const { changes, field } = mountMany();
        expect(screen.getByText("Kept Person")).toBeTruthy();
        fireEvent.change(field, { target: { value: "fix" } });
        fireEvent.mouseDown(await screen.findByRole("option", { name: /Fixture Person/ }));
        expect(changes).toEqual([
            [
                { id: "user-kept", name: "Kept Person" },
                { id: "user-fixture", name: "Fixture Person" }
            ]
        ]);
    });

    it("does not offer the excluded or the already picked", async () => {
        const search = vi.fn(async () => ({
            results: [
                { id: "user-excluded", name: "Excluded Person" },
                { id: "user-kept", name: "Kept Person" },
                { id: "user-new", name: "New Person" }
            ]
        }));
        const { field } = mountMany(search);
        fireEvent.change(field, { target: { value: "per" } });
        expect(await screen.findByRole("option", { name: /New Person/ })).toBeTruthy();
        expect(screen.queryByRole("option", { name: /Excluded Person/ })).toBeNull();
        expect(screen.queryByRole("option", { name: /Kept Person/ })).toBeNull();
    });

    it("removes a chip", () => {
        const { changes } = mountMany();
        fireEvent.click(screen.getByRole("button", { name: /Kept Person/ }));
        expect(changes).toEqual([[]]);
    });

    it("shows a throttled search's sentence", async () => {
        const { field } = mountMany(
            vi.fn(async () => ({ error: "Too many searches, try again in 5 min." }))
        );
        fireEvent.change(field, { target: { value: "fix" } });
        await waitFor(() =>
            expect(screen.getByText("Too many searches, try again in 5 min.")).toBeTruthy()
        );
    });
});

describe("DirectoryPicker, as a text field", () => {
    it("writes the picked account's identity into the slot under the caret", async () => {
        const search = vi.fn(async () => ({
            results: [
                {
                    id: "user-fixture",
                    name: "Fixture Person",
                    username: null,
                    email: "fixture@example.test",
                    image: null
                }
            ]
        }));
        const picks: string[] = [];
        render(
            withMessages(
                <DirectoryPicker
                    mode="text"
                    multiple
                    name="accounts"
                    onPick={(account) => picks.push(account.id)}
                    search={search}
                    aria-label="Accounts"
                />
            )
        );
        const field = screen.getByRole("combobox", { name: "Accounts" }) as HTMLInputElement;
        fireEvent.change(field, { target: { value: "first, fix" } });
        await waitFor(() => expect(search).toHaveBeenCalledWith("fix"));
        fireEvent.mouseDown(await screen.findByRole("option", { name: /Fixture Person/ }));
        expect(field.value).toBe("first, fixture@example.test, ");
        expect(picks).toEqual(["user-fixture"]);
    });
});
