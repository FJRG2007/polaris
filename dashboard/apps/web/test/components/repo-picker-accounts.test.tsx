// @vitest-environment jsdom

/**
 * The repository picker shared by Deploy and Code review: with repositories of
 * more than one account it offers a switcher that narrows the list and the
 * GitHub search to one owner, and it offers the last repositories picked first.
 */

import { MessagesWrapper } from "../setup/i18n";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
vi.mock("@/components/brand-icons", () => ({ GitHubMark: () => null }));
vi.mock("@/components/logos", () => ({ IntegrationLogo: () => null }));

import { forgetPickerCache, RepoPicker, type PickerRepo } from "@/components/repo-picker";

const repo = (fullName: string): PickerRepo => ({ fullName, defaultBranch: "main", private: false });
const mine = [repo("acme/api"), repo("acme/web"), repo("zeta/lib")];

function draw(repos: PickerRepo[], onPick = vi.fn(), search = vi.fn(async () => ({ repos: [] as PickerRepo[] }))) {
    render(
        <RepoPicker
            cacheKey="test-picker"
            list={async () => ({ connected: true, repos })}
            search={search}
            onPick={onPick}
        />,
        { wrapper: MessagesWrapper }
    );
    return { onPick, search };
}

const store = new Map<string, string>();
Object.defineProperty(window, "localStorage", {
    configurable: true,
    value: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => void store.set(key, value),
        removeItem: (key: string) => void store.delete(key),
        clear: () => store.clear()
    }
});

beforeEach(() => {
    window.localStorage.clear();
    forgetPickerCache("test-picker");
});
afterEach(cleanup);

describe("RepoPicker accounts", () => {
    it("offers no switcher when there is one account", async () => {
        draw([repo("acme/api"), repo("acme/web")]);
        await screen.findByRole("button", { name: /acme\/api/ });
        expect(screen.queryByRole("button", { name: "Account" })).toBeNull();
    });

    it("narrows the list to the chosen account", async () => {
        draw(mine);
        await screen.findByRole("button", { name: /zeta\/lib/ });
        await userEvent.setup().click(screen.getByRole("button", { name: "Account" }));
        await userEvent.setup().click(await screen.findByRole("menuitem", { name: /zeta/ }));
        await waitFor(() => expect(screen.queryByRole("button", { name: /acme\/api/ })).toBeNull());
        expect(screen.getByRole("button", { name: /zeta\/lib/ })).toBeTruthy();
    });

    it("asks GitHub only about the chosen account", async () => {
        const { search } = draw(mine);
        await screen.findByRole("button", { name: /zeta\/lib/ });
        await userEvent.setup().click(screen.getByRole("button", { name: "Account" }));
        await userEvent.setup().click(await screen.findByRole("menuitem", { name: /acme/ }));
        fireEvent.change(screen.getByPlaceholderText("Search repositories, or paste a repo URL"), {
            target: { value: "polaris" }
        });
        await waitFor(() => expect(search).toHaveBeenCalledWith("polaris", "acme"), { timeout: 2000 });
    });

    it("keeps apart two repositories with one name on different servers", async () => {
        const own = { ...repo("acme/api"), url: "https://git.example.com/acme/api", host: "gitea" as const };
        const { onPick } = draw([repo("acme/api"), own]);
        const rows = await screen.findAllByRole("button", { name: /acme\/api/ });
        expect(rows).toHaveLength(2);
        fireEvent.click(rows[1]!);
        expect(onPick).toHaveBeenCalledWith(own);
    });

    it("puts the repository picked last at the top, under Recent, and remembers it", async () => {
        const { onPick } = draw(mine);
        fireEvent.click(await screen.findByRole("button", { name: /zeta\/lib/ }));
        expect(onPick).toHaveBeenCalledWith(mine[2]);
        expect(JSON.parse(window.localStorage.getItem("polaris:repo-picker:recent:test-picker")!)).toEqual([mine[2]]);
        cleanup();
        forgetPickerCache("test-picker");
        draw(mine);
        expect(await screen.findByText("Recent")).toBeTruthy();
    });
});
