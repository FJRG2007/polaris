// @vitest-environment jsdom
/**
 * A monitor just added shows its first result where it is, without leaving the
 * page: the list asks again every couple of seconds while one is waiting.
 */

import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const monitorListAction = vi.hoisted(() => vi.fn());

vi.mock("../../src/app/(app)/watch/monitors/actions", () => ({ monitorListAction }));
vi.mock("../../src/app/(app)/watch/monitors/monitor-dialog", () => ({
    MonitorDialog: () => null
}));
vi.mock("next/navigation", () => ({
    useRouter: () => ({ replace: vi.fn() }),
    useSearchParams: () => new URLSearchParams()
}));
vi.mock("@/components/i18n/i18n-provider", () => ({
    useTranslations: () => (key: string) => key
}));
vi.mock("@/components/session-scope", () => ({ useSessionScope: () => "test" }));
vi.mock("@/components/shelf-scope", () => ({ useShelfScope: () => "test" }));

const { MonitorsView, FAST_POLL_MS } = await import(
    "../../src/app/(app)/watch/monitors/monitors-view"
);

const monitor = (lastCheckedAt: string | null) => ({
    id: "m1",
    name: "Shop",
    tags: [],
    kind: "http",
    target: "https://example.com",
    port: null,
    enabled: true,
    lastStatus: lastCheckedAt ? "up" : null,
    lastLatencyMs: lastCheckedAt ? 42 : null,
    lastError: null,
    lastCheckedAt,
    uptime: { "24h": null, "7d": null, "30d": null },
    beats: []
});
const list = (lastCheckedAt: string | null) => ({
    list: {
        monitors: [monitor(lastCheckedAt)],
        more: false,
        tags: [],
        down: 0,
        canCreate: true,
        manager: true
    }
});

beforeEach(() => {
    vi.useFakeTimers();
    sessionStorage.clear();
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe("a new monitor", () => {
    it("shows its first result without leaving the page", async () => {
        monitorListAction.mockResolvedValueOnce(list(null));
        monitorListAction.mockResolvedValue(list("2026-03-10T12:00:00Z"));
        render(<MonitorsView />);
        await act(() => vi.advanceTimersByTimeAsync(0));
        expect(screen.getByText(/monitors\.check\.waiting/)).toBeTruthy();

        // The poll is spread a little around its interval.
        await act(() => vi.advanceTimersByTimeAsync(FAST_POLL_MS * 2));

        expect(screen.queryByText(/monitors\.check\.waiting/)).toBeNull();
        expect(screen.getByText("42 ms")).toBeTruthy();
    });
});
