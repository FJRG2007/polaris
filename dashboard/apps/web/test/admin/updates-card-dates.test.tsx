// @vitest-environment jsdom

/**
 * The update card says when this deployment was last updated.
 *
 * It used to show only the running commit, so nobody could tell from it whether
 * the last update was this morning or a month ago. Pinned: the card shows when
 * the running build arrived and which build it replaced, when it was built, when
 * the build on offer was published and when updates were last checked - each as
 * a relative time with the full date on hover - and says "not recorded" or
 * "previous build not recorded" rather than inventing a date or a build.
 */

import { withMessages } from "../setup/i18n";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/app/(app)/admin/updates/actions", () => ({
    securityUpdatePolicyAction: async () => ({
        policy: { critical: "immediate", high: "immediate", medium: "off", low: "off", riskAccepted: null },
        quietHour: 4
    }),
    saveSecurityUpdateAction: async () => ({}),
    updateChangelogAction: async () => null,
    installedChangelogAction: async () => ({ from: null, to: null, changelog: null }),
    ownVulnerabilitiesAction: async () => null,
    checkUpdatesAction: async () => null,
    saveAutoUpdateAction: async () => ({}),
    saveUpdateSourceAction: async () => ({}),
    triggerHostUpdateAction: async () => ({ status: "started" }),
    updateReportAction: async () => ({ url: "" })
}));
vi.mock("@/lib/new-build", () => ({ checkForNewBuild: vi.fn(async () => false) }));
vi.mock("@/app/(app)/account/step-up-actions", () => ({ proveStepUpAction: async () => ({}) }));

const { UpdatesView } = await import("@/app/(app)/admin/updates/updates-view");

const SINCE = "2026-11-30T08:15:00.000Z";
const BUILT = "2026-11-29T20:00:00.000Z";
const PUBLISHED = "2026-12-01T09:00:00.000Z";
const CHECKED = "2026-12-01T10:00:00.000Z";

let running: Record<string, unknown> | undefined;

function overview() {
    return {
        status: {
            phase: "available",
            source: "image",
            current: "bbbbbbb",
            latest: "ccccccc",
            behindBy: 3,
            upToDate: false,
            buildingCount: null,
            publishedAt: PUBLISHED,
            checks: "passed",
            checksUrl: null,
            url: "https://example.invalid/compare",
            checkedAt: CHECKED,
            ...(running ? { running } : {})
        },
        addresses: null,
        network: null
    };
}

beforeEach(() => {
    sessionStorage.clear();
    vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL) =>
            String(input).includes("/api/admin/settings/overview")
                ? new Response(JSON.stringify(overview()), { headers: { "content-type": "application/json" } })
                : new Response(JSON.stringify({ text: "", offset: 0, result: null }), {
                      headers: { "content-type": "application/json" }
                  })
        )
    );
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval"] });
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

async function view() {
    render(
        withMessages(
            <UpdatesView
                initialPolicy={{ mode: "off", at: "04:00" }}
                initialSource="image"
                quietHour={4}
                canInstall
                deployment={{ branch: "main", autoUpdate: true }}
            />
        )
    );
    await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
    });
}

/** The value beside a label in the card's facts. */
function fact(label: string): HTMLElement {
    const term = screen.getByText(label, { selector: "dt" });
    return term.nextElementSibling as HTMLElement;
}

function dated(cell: HTMLElement, iso: string): void {
    const time = cell.querySelector("relative-time");
    expect(time?.getAttribute("datetime")).toBe(iso);
    // The full date is on hover, written the reader's way.
    expect(time?.getAttribute("title")).toBeTruthy();
}

describe("the dates on the update card", () => {
    it("shows when the running build arrived, what it replaced, and when it was built", async () => {
        running = { since: SINCE, from: "aaaaaaa", builtAt: BUILT };
        await view();
        const installed = fact("Installed");
        dated(installed, SINCE);
        expect(installed.textContent).toContain("from aaaaaaa");
        dated(fact("Built"), BUILT);
        const published = fact("Published build");
        expect(published.textContent).toContain("ccccccc");
        dated(published, PUBLISHED);
        dated(fact("Last checked"), CHECKED);
    });

    it("says the previous build is not recorded instead of guessing one", async () => {
        running = { since: SINCE, from: null, builtAt: null };
        await view();
        const installed = fact("Installed");
        dated(installed, SINCE);
        expect(installed.textContent).toContain("previous build not recorded");
        expect(fact("Built").textContent).toBe("not recorded");
    });

    it("says not recorded for an answer that carries no dates", async () => {
        running = undefined;
        await view();
        expect(fact("Installed").textContent).toBe("not recorded");
        expect(fact("Installed").querySelector("relative-time")).toBeNull();
    });
});
