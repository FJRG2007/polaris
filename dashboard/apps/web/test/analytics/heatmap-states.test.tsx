// @vitest-environment jsdom

/** The states of the heatmap screen, its figures, and the setup variants a detected stack picks. */

import { afterEach, describe, expect, it, vi } from "vitest";
import { screenKind } from "@/app/(app)/analytics/client-mark";
import { cleanup, render, screen } from "@testing-library/react";
import { HeatmapsPanel } from "@/app/(app)/analytics/heatmaps-panel";
import { averageDepth, halfReach, shareAt } from "@/app/(app)/analytics/heatmap-stats";
import { frameworkFromDetected, TRACKER_FRAMEWORKS, trackerSnippet } from "@/app/(app)/analytics/site-input";

const actions = vi.hoisted(() => ({
    getRecordingStateAction: vi.fn(),
    listHeatmapPagesAction: vi.fn(),
    readHeatmapAction: vi.fn()
}));

vi.mock("@/app/(app)/analytics/recording-actions", () => actions);
vi.mock("@/app/(app)/analytics/turn-on-recording", () => ({ CollectingOff: () => null, TurnOnRecording: () => null }));
vi.mock("@/components/i18n/i18n-provider", () => ({ useTranslations: () => (key: string) => key }));

afterEach(cleanup);

const ON = { heatmaps: true, replay: false, collecting: true, origin: null };
const READ = {
    clicks: [[10, 10, 4]],
    moves: [],
    targets: [{ hash: "0a1b2c3d", tag: "button", count: 3 }],
    reach: [
        { percent: 0, views: 10 },
        { percent: 50, views: 6 },
        { percent: 100, views: 2 }
    ],
    views: 10,
    height: 900,
    sample: "/pricing"
};

function draw(siteId: string) {
    return render(<HeatmapsPanel {...({ scope: "external", siteId, filtersParam: "", data: {} } as never)} />);
}

describe("heatmap screen", () => {
    it("says so when no page has counts yet", async () => {
        actions.getRecordingStateAction.mockResolvedValue({ state: ON });
        actions.listHeatmapPagesAction.mockResolvedValue({ rows: [], next: null });
        draw("empty");
        expect(await screen.findByText("heatmaps.emptyTitle")).toBeTruthy();
    });

    it("says so when the switches cannot be read", async () => {
        actions.getRecordingStateAction.mockResolvedValue({ error: "no" });
        draw("broken");
        expect(await screen.findByRole("alert")).toBeTruthy();
    });

    it("opens the first page on its device and draws its figures", async () => {
        actions.getRecordingStateAction.mockResolvedValue({ state: ON });
        actions.listHeatmapPagesAction.mockResolvedValue({
            rows: [{ path: "/pricing", viewport: "mobile", views: 10, clicks: 4, sample: "/pricing", lastAt: "2026-12-01T00:00:00Z" }],
            next: null
        });
        actions.readHeatmapAction.mockResolvedValue({ heatmap: READ });
        draw("full");
        expect(await screen.findByText("heatmaps.statDepth")).toBeTruthy();
        expect(screen.getByText("0a1b2c3d")).toBeTruthy();
        expect(actions.readHeatmapAction).toHaveBeenLastCalledWith(expect.objectContaining({ path: "/pricing", viewport: "mobile" }));
    });

    it("offers a retry when a page cannot be read", async () => {
        actions.getRecordingStateAction.mockResolvedValue({ state: ON });
        actions.listHeatmapPagesAction.mockResolvedValue({
            rows: [{ path: "/a", viewport: "desktop", views: 1, clicks: 0, sample: "/a", lastAt: "2026-12-01T00:00:00Z" }],
            next: null
        });
        actions.readHeatmapAction.mockResolvedValue({ error: "no" });
        draw("unreadable");
        expect(await screen.findByText("sessions.retry")).toBeTruthy();
    });
});

describe("heatmap figures", () => {
    it("reads depth out of the reach counts", () => {
        expect(averageDepth(READ.reach)).toBe(40);
        expect(shareAt(READ.reach, 75)).toBe(60);
        expect(halfReach(READ.reach)).toBe(50);
        expect(averageDepth([])).toBe(0);
    });
});

describe("setup variants", () => {
    it("maps a detected stack and writes a tag for every variant", () => {
        expect(frameworkFromDetected("Next.js")).toBe("nextjs");
        expect(frameworkFromDetected("Express")).toBeNull();
        for (const framework of TRACKER_FRAMEWORKS) expect(trackerSnippet(framework, "https://polaris.example", "k1"), framework).toContain("k1");
    });

    it("sorts screens by width", () => {
        expect(screenKind("390x844")).toBe("mobile");
        expect(screenKind("820x1180")).toBe("tablet");
        expect(screenKind("1920x1080")).toBe("desktop");
        expect(screenKind("")).toBe("unknown");
    });
});
