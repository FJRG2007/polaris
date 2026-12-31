// @vitest-environment jsdom

/**
 * The Recommended list: a fix says what will change before it is made, what
 * cannot be fixed from here says how, and one can be put off.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.setConfig({ testTimeout: 30_000 });

const ID = "00000000-0000-4000-8000-000000000001";
const item = (code: string, fixable: boolean, severity = "high") => ({
    id: code,
    code,
    severity,
    names: ["winbox"],
    values: {},
    fixable,
    place: null
});
const routers = [
    {
        routerId: ID,
        routerName: "Office",
        scannedAt: 1,
        items: [item("noInputFirewall", false), item("wanManagement", true)],
        dismissed: []
    }
];
const fixRecommendationAction = vi.fn(async () => ({ routers }));
const dismissRecommendationAction = vi.fn(async () => ({}));
vi.mock("@/app/(app)/router/recommendations/actions", () => ({
    listRecommendationsAction: async () => ({ routers }),
    rescanAction: async () => ({ routers }),
    fixRecommendationAction,
    dismissRecommendationAction
}));

afterEach(cleanup);

describe("the Recommended list", () => {
    it("confirms a fix, explains the rest and puts one off", async () => {
        const { MessagesWrapper } = await import("../../setup/i18n");
        const { RecommendationsList } = await import(
            "@/app/(app)/router/recommendations/recommendations-list"
        );
        render(<RecommendationsList />, { wrapper: MessagesWrapper });

        await screen.findByText("The router can be managed from the internet");
        expect(screen.getByText(/Add the allow rules you need/)).toBeTruthy();
        expect(screen.getAllByRole("button", { name: "Fix it" })).toHaveLength(1);

        fireEvent.click(screen.getByRole("button", { name: "Fix it" }));
        await screen.findByText(/A firewall rule blocks winbox from the internet/);
        expect(fixRecommendationAction).not.toHaveBeenCalled();
        const confirm = screen.getAllByRole("button", { name: "Fix it" }).at(-1)!;
        fireEvent.click(confirm);
        await waitFor(() =>
            expect(fixRecommendationAction).toHaveBeenCalledWith({
                routerId: ID,
                code: "wanManagement"
            })
        );

        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        fireEvent.click(screen.getAllByRole("button", { name: "In 7 days" })[0]!);
        await waitFor(() =>
            expect(dismissRecommendationAction).toHaveBeenCalledWith(
                expect.objectContaining({ routerId: ID, days: 7 })
            )
        );
    });
});
