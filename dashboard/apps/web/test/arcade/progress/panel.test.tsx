// @vitest-environment jsdom

/** The progress panel and its leaderboard: waiting, empty, failed, opted out and paged. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const call = vi.hoisted(() => vi.fn());

vi.mock("@polaris/app-host/client", () => ({ hostUi: {} }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {} }) }));
vi.mock("../../../../arcade/src/screens/party/api", () => ({ call }));
vi.mock("../../../../arcade/src/screens/i18n", () => ({
    useArcadeT: () => (key: string) => key
}));

import { Rankings } from "../../../../arcade/src/screens/rankings/rankings";
import { ProgressPanel } from "../../../../arcade/src/screens/progress/progress-panel";

const ok = <T,>(data: T) => ({ ok: true as const, data });
const no = { ok: false as const, error: "invalid" };
const level = { xp: 80, level: 1, from: 0, to: 100 };
const progress = {
    overall: { ...level, played: 1, wins: 1 },
    game: {
        ...level,
        played: 1,
        wins: 1,
        losses: 0,
        draws: 0,
        winRate: 100,
        streak: 1,
        bestStreak: 1,
        bestScore: null,
        fastestWinMs: 65_000
    },
    achievements: [
        { secret: true },
        {
            secret: false,
            id: "chess.scholar",
            words: "scholar",
            icon: "zap",
            unlockedAt: "2026-01-01T00:00:00.000Z",
            text: { title: "Unlocked title", body: "Unlocked body" }
        }
    ],
    shared: true
};
const row = (userId: string, you = false) => ({
    userId,
    name: userId,
    you,
    level: 1,
    xp: 10,
    wins: 1,
    played: 1,
    rank: 1,
    change: null,
    points: 10,
    streak: 0,
    best: null,
    guesses: null,
    durationMs: null
});

beforeEach(() => void call.mockReset());
afterEach(cleanup);

const busy = () => document.querySelector('[aria-busy="true"]');

describe("the progress panel", () => {
    it("waits, says it failed, and draws what a retry brings", async () => {
        call.mockResolvedValueOnce(no);
        render(<ProgressPanel kind="chess" />);
        expect(busy()).toBeTruthy();
        await screen.findByText("progress.failed");
        call.mockImplementation(async (path: string) =>
            ok(path.startsWith("progress/leaderboard") ? { rows: [], next: null } : progress)
        );
        fireEvent.click(screen.getByRole("button", { name: "progress.retry" }));
        await screen.findByText("progress.title");
        expect(screen.getByText("1:05")).toBeTruthy();
        expect(screen.getByText("progress.secret")).toBeTruthy();
        expect(screen.getByText("Unlocked title")).toBeTruthy();
    });
});

describe("the rankings", () => {
    it("waits, then says it is empty", async () => {
        call.mockResolvedValue(ok({ rows: [row("ana", true)], next: null }));
        render(<Rankings game="chess" gameId="chess" />);
        expect(busy()).toBeTruthy();
        await screen.findByText("progress.leaderboardEmpty");
        expect(busy()).toBeNull();
    });

    it("says it failed and loads on a retry", async () => {
        call.mockResolvedValueOnce(no);
        render(<Rankings game="chess" gameId="chess" />);
        await screen.findByText("progress.leaderboardFailed");
        call.mockResolvedValue(ok({ rows: [row("bea")], next: null }));
        fireEvent.click(screen.getByRole("button", { name: "progress.retry" }));
        await screen.findByText("bea");
        expect(screen.queryByText("progress.leaderboardFailed")).toBeNull();
    });

    it("adds the next page, keeping the first when it fails", async () => {
        call.mockResolvedValueOnce(ok({ rows: [row("bea")], next: "1:10:0:bea" }));
        render(<Rankings game="chess" gameId="chess" />);
        await screen.findByText("bea");
        call.mockResolvedValueOnce(no);
        fireEvent.click(screen.getByRole("button", { name: "progress.more" }));
        await screen.findByText("progress.leaderboardFailed");
        expect(screen.getByText("bea")).toBeTruthy();
        call.mockResolvedValueOnce(ok({ rows: [row("cleo")], next: null }));
        fireEvent.click(screen.getByRole("button", { name: "progress.retry" }));
        await screen.findByText("cleo");
        expect(call).toHaveBeenLastCalledWith("progress/leaderboard?game=chess&span=all&cursor=1%3A10%3A0%3Abea");
        expect(screen.getAllByRole("listitem")).toHaveLength(2);
        expect(screen.queryByRole("button", { name: "progress.more" })).toBeNull();
    });

    it("opts out at once and goes back when the server refuses", async () => {
        call.mockResolvedValue(ok({ rows: [], next: null }));
        render(<Rankings game="chess" gameId="chess" />);
        const toggle = screen.getByRole("switch", { name: "progress.share" });
        fireEvent.click(toggle);
        expect(toggle.getAttribute("aria-checked")).toBe("false");
        expect(call).toHaveBeenCalledWith("progress", "PUT", { shared: false });
        call.mockResolvedValue(no);
        fireEvent.click(toggle);
        await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("false"));
    });
});
