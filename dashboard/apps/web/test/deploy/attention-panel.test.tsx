// @vitest-environment jsdom
/**
 * The list on Deploy's first screen of what needs a look: absent while nothing
 * does, and each line leading to the very thing it names.
 */

import { MessagesWrapper } from "../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AttentionItem } from "@/lib/deploy/attention-overview";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const attentionOverview = vi.fn();
vi.mock("@/app/(app)/apps/deploy/deploy-polls", () => ({ attentionOverview }));
const { AttentionPanel, attentionHref } = await import("@/app/(app)/apps/deploy/attention-panel");

const item = (id: string, more: Partial<AttentionItem> = {}): AttentionItem => ({
    id,
    kind: "application",
    name: id,
    projectId: "p1",
    project: "Shop",
    environmentId: "e1",
    environment: "production",
    isDefault: true,
    reasons: ["deployFailed"],
    ...more
});
const open = (items: AttentionItem[], total = items.length) => {
    attentionOverview.mockResolvedValue({ items, total });
    return render(
        <MessagesWrapper>
            <AttentionPanel />
        </MessagesWrapper>
    );
};

afterEach(() => {
    cleanup();
    sessionStorage.clear();
    vi.clearAllMocks();
});

describe("what needs a look", () => {
    it("is not there while nothing does", async () => {
        const { container } = open([]);
        await waitFor(() => expect(attentionOverview).toHaveBeenCalled());
        expect(container.querySelector("section")).toBeNull();
    });

    it("says what is wrong with each, and leads to it", async () => {
        open([
            item("web", { reasons: ["deployFailed", "domainDown"] }),
            item("main", { kind: "database", isDefault: false, environmentId: "e2", environment: "staging" })
        ]);
        expect(await screen.findByText("2 things need a look")).toBeTruthy();
        expect(screen.getByText("The last deploy failed · An address is down")).toBeTruthy();
        expect(screen.getByText("Shop / staging")).toBeTruthy();
        expect(screen.getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual([
            "/apps/deploy/p1?service=web",
            "/apps/deploy/p1?env=e2&service=main"
        ]);
    });

    it("shows a few, then the rest, and says how many are past them", async () => {
        open(["a", "b", "c", "d", "e", "f"].map((id) => item(id)), 60);
        await screen.findByText("60 things need a look");
        expect(screen.getAllByRole("link")).toHaveLength(4);
        fireEvent.click(screen.getByRole("button", { name: "Show 2 more" }));
        expect(screen.getAllByRole("link")).toHaveLength(6);
        expect(screen.getByText("And 54 more, on their own projects.")).toBeTruthy();
    });

    it("encodes what it links to", () => {
        expect(attentionHref(item("a&b"))).toBe("/apps/deploy/p1?service=a%26b");
    });
});
