// @vitest-environment jsdom
/**
 * Comparing the versions of a page: what the pages already report is offered by
 * name, and the answer says which version did better in words.
 */

import { afterEach, expect, it, vi } from "vitest";
import analytics from "../../messages/en-US/analytics.json";
import { I18nProvider } from "@/components/i18n/i18n-provider";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const asked = vi.hoisted(() => [] as Record<string, unknown>[]);

vi.mock("@/app/(app)/analytics/analytics-polls", () => ({
    analyticsReport: async ({ request }: { request: string }) => {
        const parsed = JSON.parse(request) as { kind: string };
        asked.push(parsed);
        if (parsed.kind === "properties")
            return { kind: "properties", name: "experiment", rows: [{ key: "experiment", value: "checkout", events: 4 }] };
        return {
            kind: "experiment",
            mixed: 2,
            results: [
                { variant: "blue", people: 1000, reached: 100, rate: 0.1, lift: null, verdict: "control", confidence: null },
                { variant: "green", people: 1000, reached: 150, rate: 0.15, lift: 0.5, verdict: "better", confidence: 0.99 }
            ]
        };
    }
}));
vi.mock("@/app/(app)/analytics/actions", () => ({ saveAnalyticsReportAction: vi.fn(), deleteAnalyticsReportAction: vi.fn() }));
vi.mock("@/app/(app)/analytics/recording-actions", () => ({}));
// The other reports reach the session; this one does not.
vi.mock("@/lib/auth", () => ({}));
vi.mock("next/navigation", () => ({
    useRouter: () => ({ refresh() {}, push() {}, replace() {} }),
    usePathname: () => "/analytics/reports",
    useSearchParams: () => new URLSearchParams()
}));

const { ExperimentsPanel } = await import("@/app/(app)/analytics/experiments-panel");

afterEach(cleanup);

it("offers the names the site reports, and says which version did better", async () => {
    const props = { data: { range: "7d", level: "own", reports: [] }, scope: "external", siteId: "s", filtersParam: "", onSaved: () => {} };
    render(
        <I18nProvider locale="en-US" messages={{ analytics }}>
            <ExperimentsPanel {...(props as unknown as Parameters<typeof ExperimentsPanel>[0])} />
        </I18nProvider>
    );
    const compare = screen.getByRole("button", { name: "Compare" }) as HTMLButtonElement;
    expect(compare.disabled).toBe(true);
    fireEvent.click(await screen.findByRole("button", { name: "checkout" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Goal" }), { target: { value: "purchase" } });
    expect(compare.disabled).toBe(false);
    fireEvent.click(compare);
    expect(await screen.findByText("Better")).toBeTruthy();
    expect(screen.getByText("+50%")).toBeTruthy();
    expect(screen.getByText(/Sure at 99%/)).toBeTruthy();
    expect(screen.getByText(/2 people saw more than one version/)).toBeTruthy();
    expect(asked.at(-1)).toEqual({
        kind: "experiment",
        definition: { key: "checkout", goal: { type: "event", value: "purchase" } }
    });
});
