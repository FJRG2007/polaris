// @vitest-environment jsdom

/**
 * A run the server knows about stays on screen.
 *
 * The first minute of an update writes no log: the database is copied and the
 * updater's image is pulled. A page loaded then (or one whose request was lost
 * under it) read the previous run's log and offered "Update now" again. Pinned:
 * the server's run alone keeps the card updating, and a lost answer to the press
 * does not put the button back.
 */

import { withMessages } from "../setup/i18n";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const trigger = vi.fn(async (): Promise<{ status: string }> => ({ status: "started" }));
vi.mock("@/app/(app)/admin/updates/actions", () => ({
    securityUpdatePolicyAction: async () => ({
        policy: {
            critical: "immediate",
            high: "immediate",
            medium: "off",
            low: "off",
            riskAccepted: null
        },
        quietHour: 4
    }),
    saveSecurityUpdateAction: async () => ({}),
    updateChangelogAction: async () => null,
    ownVulnerabilitiesAction: async () => null,
    checkUpdatesAction: async () => null,
    saveAutoUpdateAction: async () => ({}),
    saveLegalContactAction: async () => ({}),
    saveUpdateSourceAction: async () => ({}),
    triggerHostUpdateAction: () => trigger(),
    updateReportAction: async () => ({ url: "" })
}));
vi.mock("@/app/(app)/admin/settings/transfer-actions", () => ({
    applyImportAction: async () => ({}),
    exportInstanceAction: async () => ({}),
    previewImportAction: async () => ({})
}));
vi.mock("@/app/(app)/admin/domains/actions", () => ({ removeAddressAction: async () => ({}) }));
vi.mock("@/lib/use-password-safety", () => ({ usePasswordSafety: () => null }));
vi.mock("@/lib/new-build", () => ({ checkForNewBuild: async () => false }));
vi.mock("@/app/(app)/account/step-up-actions", () => ({ proveStepUpAction: async () => ({}) }));

const { UpdatesView } = await import("@/app/(app)/admin/updates/updates-view");

/** The run the server reports, or none. */
let run: { startedAt: number; estimateMs: number } | null = null;

const status = {
    phase: "available",
    source: "image",
    current: "running-abc",
    latest: "newer-def",
    behindBy: 1,
    upToDate: false,
    buildingCount: null,
    publishedAt: null,
    checks: null,
    checksUrl: null,
    url: "https://example.invalid/commits",
    checkedAt: new Date().toISOString()
};

const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/api/admin/settings/overview"))
        return Response.json({ status, addresses: [], network: { publicIp: null, serverIp: null } });
    if (!url.includes("/api/updates/logs")) return new Response("no", { status: 502 });
    const now = Date.now();
    // What the previous run left behind: finished long ago, successfully.
    return Response.json({
        exists: true,
        content: "",
        nextOffset: 0,
        size: 0,
        done: true,
        exitCode: 0,
        finished: true,
        updatedAt: now - 86_400_000,
        now,
        build: "running-abc",
        run
    });
});

beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
    run = null;
    trigger.mockClear();
    trigger.mockResolvedValue({ status: "started" });
    vi.stubGlobal("fetch", fetchMock);
    vi.useFakeTimers();
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

async function open() {
    const view = render(
        withMessages(
            <UpdatesView
                initialPolicy={{ mode: "daily", at: "04:00" }}
                initialSource="image"
                quietHour={4}
                canInstall
                deployment={{ branch: "main", autoUpdate: true }}
            />
        )
    );
    await wait(100);
    return view;
}

async function wait(ms: number): Promise<void> {
    await act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
    });
}

function updateButton(container: HTMLElement): HTMLButtonElement | undefined {
    return [...container.querySelectorAll("button")].find((button) =>
        button.textContent?.includes("Update now")
    );
}

describe("an update the server knows about", () => {
    it("keeps a freshly loaded page updating before the updater writes anything", async () => {
        run = { startedAt: Date.now() - 20_000, estimateMs: 240_000 };
        const { container } = await open();
        await wait(20_000);
        expect(updateButton(container)).toBeUndefined();
        expect(container.textContent).toContain("waiting for it to report");
    });

    it("says so and gives the button back when the run is dropped unstarted", async () => {
        run = { startedAt: Date.now(), estimateMs: 240_000 };
        const { container } = await open();
        await wait(3_000);
        run = null;
        await wait(10_000);
        expect(container.textContent).toContain("The update did not start");
        expect(updateButton(container)?.disabled).toBe(false);
    });

    it("stays updating when the answer to the press is lost", async () => {
        const { container } = await open();
        trigger.mockImplementation(async () => {
            run = { startedAt: Date.now(), estimateMs: 240_000 };
            throw new Error("the dashboard was replaced");
        });
        fireEvent.click(updateButton(container)!);
        await wait(10_000);
        expect(updateButton(container)).toBeUndefined();
    });

    it("remembers the press before the server answers, for a reload meanwhile", async () => {
        trigger.mockImplementation(() => new Promise(() => {}));
        const { container } = await open();
        fireEvent.click(updateButton(container)!);
        await wait(2_000);
        expect(sessionStorage.getItem("polaris.update.startedAt")).not.toBeNull();
    });
});
