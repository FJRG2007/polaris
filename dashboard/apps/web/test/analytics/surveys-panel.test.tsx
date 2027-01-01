// @vitest-environment jsdom
/**
 * The surveys screen: writing one with its options checked as they are typed, and
 * what comes back added up beside what each person wrote.
 */

import analytics from "../../messages/en-US/analytics.json";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { I18nProvider } from "@/components/i18n/i18n-provider";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const calls = vi.hoisted(() => ({ surveys: [] as unknown[], save: vi.fn(async (_input: unknown) => ({ id: "n" })) }));

vi.mock("@/app/(app)/analytics/analytics-polls", () => ({
    analyticsReport: async ({ request }: { request: string }) => {
        const { kind } = JSON.parse(request) as { kind: string };
        if (kind === "surveys") return { kind, surveys: calls.surveys };
        if (kind === "survey")
            return { kind, counts: [{ question: "a", value: "10", count: 3 }, { question: "a", value: "2", count: 1 }] };
        const row = { id: "r", at: "2026-01-02T10:00:00Z", path: "/pricing", done: false, sessionId: "s1", answers: { a: 2, b: "Too slow" } };
        return { kind, rows: [row], next: null };
    }
}));
vi.mock("@/app/(app)/analytics/actions", () => ({ saveSurveyAction: calls.save, deleteSurveyAction: vi.fn() }));
vi.mock("@/app/(app)/analytics/recording-actions", () => ({}));
// The other reports reach the session; this one does not.
vi.mock("@/lib/auth", () => ({}));
vi.mock("next/navigation", () => ({
    useRouter: () => ({ refresh() {}, push() {}, replace() {} }),
    usePathname: () => "/analytics/reports",
    useSearchParams: () => new URLSearchParams()
}));

const { SurveysPanel } = await import("@/app/(app)/analytics/surveys-panel");

function draw(level = "own"): void {
    const data = { range: "7d", level, canExport: true, reports: [], site: { trackerEnabled: true } };
    const props = { data, scope: "external", siteId: "s", filtersParam: "", onSaved: () => {} };
    render(
        <I18nProvider locale="en-US" messages={{ analytics }}>
            <SurveysPanel {...(props as unknown as Parameters<typeof SurveysPanel>[0])} />
        </I18nProvider>
    );
}

beforeEach(() => {
    calls.surveys = [];
    calls.save.mockClear();
});
afterEach(cleanup);

it("writes one, and does not take a list with one option", async () => {
    draw();
    fireEvent.click(await screen.findByRole("button", { name: "New survey" }));
    const start = () => screen.getByRole("button", { name: "Save and start" }) as HTMLButtonElement;
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "After buying" } });
    expect(start().disabled).toBe(true);
    fireEvent.change(screen.getByRole("textbox", { name: "Question 1" }), { target: { value: "How was it?" } });
    expect(start().disabled).toBe(false);
    fireEvent.change(screen.getByLabelText("Visitors asked (%)"), { target: { value: "200" } });
    expect(screen.getByText("From 1 to 100.")).toBeTruthy();
    expect(start().disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/^Visitors asked/), { target: { value: "50" } });
    fireEvent.click(start());
    await waitFor(() => expect(calls.save).toHaveBeenCalled());
    expect(calls.save.mock.calls[0]![0]).toMatchObject({
        scopeId: "s",
        survey: {
            name: "After buying",
            state: "live",
            definition: { questions: [{ kind: "rating", text: "How was it?", required: true }], sample: 50, paths: [] }
        }
    });
});

it("adds up the scale and shows what somebody wrote with their visit", async () => {
    const definition = {
        questions: [
            { id: "a", kind: "recommend", text: "Would you recommend us?", required: true },
            { id: "b", kind: "text", text: "Why?", required: true }
        ],
        thanks: "",
        paths: [],
        when: { type: "seconds", value: 5 },
        sample: 100,
        side: "end"
    };
    calls.surveys = [{ id: "1", name: "Launch", state: "live", definition, shown: 40, dismissed: 2, answers: 4, createdAt: "" }];
    draw("view");
    fireEvent.click(await screen.findByRole("button", { name: /Launch/ }));
    expect(await screen.findByText("Score 50")).toBeTruthy();
    expect(screen.getByText(/10% of 40 asked/)).toBeTruthy();
    expect(await screen.findByText("Too slow")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open the visit" }).getAttribute("href")).toContain("session=s1");
    // Whoever may only read it is offered nothing that changes it.
    expect(screen.queryByRole("button", { name: "Finish" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
});
