import { describe, expect, it, vi } from "vitest";
import { withMessages } from "../../setup/i18n";
import * as shape from "@/lib/polar/plan-usage/shape";
import { renderToStaticMarkup } from "react-dom/server";
import { sortRows, toCsv } from "@/lib/polar/usage-table";

vi.mock("@/app/(app)/polar/settings/usage/plan-actions", () => ({
    loadPlanUsageAction: async () => ({}),
    redeemCodexResetAction: async () => ({})
}));
vi.mock("@/components/logos", () => ({ IntegrationLogo: () => null }));

const { PlanAccountMeters } = await import("@/components/polar/plan-usage/plan-account");

const account = (reading: Partial<shape.PlanReading>): shape.PlanAccountUsage => ({
    id: "a",
    provider: "claude",
    name: "Fake account",
    reading: { ...shape.EMPTY_READING, ...reading },
    history: []
});

const draw = (reading: Partial<shape.PlanReading>) =>
    renderToStaticMarkup(
        withMessages(<PlanAccountMeters account={account(reading)} onChanged={() => {}} />)
    );

describe("an account's meters", () => {
    it("shows each window with its figure, reset and tone", () => {
        const markup = draw({
            status: "ok",
            readAt: Date.now(),
            windows: [
                {
                    kind: "session",
                    label: null,
                    usedPercent: 85,
                    resetsAt: Date.now() + 2 * 3_600_000 + 5 * 60_000
                }
            ]
        });
        expect(markup).toContain("5-hour limit");
        expect(markup).toContain("85% used");
        expect(markup).toContain("bg-warning");
        expect(markup).toContain("Resets in 2 h 5 m");
    });

    it("says why there is nothing, and marks old figures", () => {
        expect(draw({ status: "signed-out" })).toContain("Sign in to this account again");
        expect(draw({ status: "no-access" })).toContain("after Claude answers");
        const old = draw({
            status: "error",
            readAt: Date.now() - 3_600_000,
            windows: [{ kind: "weekly", label: null, usedPercent: 10, resetsAt: null }]
        });
        expect(old).toContain("Showing the last figures");
        expect(old).toContain("10% used");
    });
});

describe("the breakdown table", () => {
    const rows = [
        { id: "1", name: "beta", answers: 1, inputTokens: 5, outputTokens: 0, costUsd: 2 },
        { id: "2", name: '=SUM(A1), "x"', answers: 3, inputTokens: 1, outputTokens: 0, costUsd: 1 }
    ];

    it("sorts by any column, both ways", () => {
        expect(sortRows(rows, "answers", false).map((row) => row.id)).toEqual(["2", "1"]);
        expect(sortRows(rows, "costUsd", true).map((row) => row.id)).toEqual(["2", "1"]);
    });

    it("writes CSV that a spreadsheet cannot run", () => {
        expect(toCsv(["Name"], [rows[1]!])).toBe('Name\r\n"\'=SUM(A1), ""x""",3,1,0,1');
    });
});
