// @vitest-environment jsdom

/**
 * The search over an account list held in full, through a real screen that
 * uses it (the privacy lists): instant, ranked by the shared matcher, by the
 * screen's own fields, offered only once a list is long enough, and saying so
 * when nothing matches.
 */

import { MessagesWrapper } from "../setup/i18n";
import type { PrivacyListView } from "@/lib/privacy-service";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
    useRouter: () => ({ push: () => undefined, refresh: () => undefined }),
    usePathname: () => "/account/privacy"
}));
vi.mock("@/app/(app)/account/privacy/actions", () => ({
    searchPeopleAction: async () => [],
    createPrivacyListAction: async () => ({}),
    updatePrivacyListAction: async () => ({}),
    deletePrivacyListAction: async () => ({})
}));

const { LIST_FILTER_FROM } = await import("@/components/list-filter");
const { ListsCard } = await import("@/app/(app)/account/privacy/lists-card");

afterEach(cleanup);

const lists = (count: number): PrivacyListView[] =>
    Array.from({ length: count }, (_, at) => ({
        id: `l${at}`,
        name: `Example List ${at}`,
        members: [{ id: `u${at}`, name: `Member Person${at}` }],
        usedBy: []
    }));

const names = () =>
    screen
        .queryAllByRole("listitem")
        .map((item) => item.querySelector("[title]")?.getAttribute("title"));

describe("the account list filter", () => {
    it("is not offered on a short list", () => {
        render(<ListsCard lists={lists(LIST_FILTER_FROM - 1)} />, { wrapper: MessagesWrapper });
        expect(screen.queryByRole("searchbox")).toBeNull();
        expect(screen.getAllByRole("listitem")).toHaveLength(LIST_FILTER_FROM - 1);
    });

    it("narrows a long list as the reader types, by name and by who is on it", () => {
        render(<ListsCard lists={lists(12)} />, { wrapper: MessagesWrapper });
        const box = screen.getByRole("searchbox", { name: "Search this list" });
        fireEvent.change(box, { target: { value: "Example List 11" } });
        expect(names()[0]).toBe("Example List 11");
        fireEvent.change(box, { target: { value: "Person7" } });
        expect(names()).toEqual(["Example List 7"]);
        fireEvent.change(box, { target: { value: "  " } });
        expect(screen.getAllByRole("listitem")).toHaveLength(12);
    });

    it("says when nothing matches, and keeps the box to change the words", () => {
        render(<ListsCard lists={lists(8)} />, { wrapper: MessagesWrapper });
        fireEvent.change(screen.getByRole("searchbox"), { target: { value: "zzzz" } });
        expect(screen.queryByRole("listitem")).toBeNull();
        expect(screen.getByText('Nothing matches "zzzz".')).toBeTruthy();
        expect(screen.getByRole("searchbox")).toBeTruthy();
    });

    it("tells an empty account it has no lists rather than that nothing matches", () => {
        render(<ListsCard lists={[]} />, { wrapper: MessagesWrapper });
        expect(screen.queryByRole("searchbox")).toBeNull();
        expect(screen.queryByText(/Nothing matches/)).toBeNull();
    });
});
