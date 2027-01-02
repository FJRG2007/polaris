// @vitest-environment jsdom

/**
 * What an update carries appears by itself (BUG-0567). A list that could not be
 * read is asked for again while it is on screen, and a read that fails never
 * takes away a list already drawn: neither needs the page reloaded.
 */

import { buildChangelog } from "@polaris/core";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/components/i18n/i18n-provider", () => ({
    useTranslations: () => Object.assign((key: string) => key, { rich: (key: string) => key })
}));

const list = {
    base: "bbbbbbb",
    head: "ccccccc",
    entries: buildChangelog([{ sha: "1".repeat(40), message: "✨ feat(mail): a new thing" }]).entries,
    more: 0,
    hidden: 0,
    plugins: 0,
    security: null,
    fixes: [],
    url: "https://github.com/example/repo/compare/bbbbbbb...ccccccc"
};
const availableChangelog = vi.hoisted(() => vi.fn());
vi.mock("@/app/(app)/admin/updates/update-polls", () => ({ availableChangelog, installedChangelog: vi.fn() }));

import { UpdateChangelog } from "@/app/(app)/admin/updates/update-changelog";

beforeEach(() => {
    vi.useFakeTimers();
    vi.resetAllMocks();
    window.sessionStorage.clear();
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

describe("the list of an update on offer", () => {
    it("arrives by itself after a refused read and an empty one, for the build on the card", async () => {
        availableChangelog
            .mockRejectedValueOnce(new Error("restarting"))
            .mockResolvedValueOnce(null)
            .mockResolvedValue(list);
        render(<UpdateChangelog head="ccccccc" base="bbbbbbb" />);
        await pass(0);
        expect(screen.getByText("settings.changelog.unavailable")).toBeTruthy();
        await pass(3_000);
        expect(screen.queryByText("A new thing")).toBeNull();
        await pass(10_000);
        expect(screen.getByText("A new thing")).toBeTruthy();
        expect(availableChangelog).toHaveBeenLastCalledWith("ccccccc");
        await pass(300_000);
        expect(availableChangelog).toHaveBeenCalledTimes(3);
    });

    it("stays on screen when a later check cannot read it", async () => {
        availableChangelog.mockResolvedValueOnce({ ...list, head: "ddddddd" }).mockResolvedValue(null);
        const view = render(<UpdateChangelog head="ddddddd" base="bbbbbbb" checkedAt="1" />);
        await pass(0);
        view.rerender(<UpdateChangelog head="ddddddd" base="bbbbbbb" checkedAt="2" />);
        await pass(0);
        expect(availableChangelog).toHaveBeenCalledTimes(2);
        expect(screen.getByText("A new thing")).toBeTruthy();
    });

    it("stops asking once the card is gone, and after the last try", async () => {
        availableChangelog.mockResolvedValue(null);
        const view = render(<UpdateChangelog head="eeeeeee" />);
        await pass(600_000);
        expect(availableChangelog).toHaveBeenCalledTimes(5);
        view.unmount();
        render(<UpdateChangelog head="fffffff" />).unmount();
        await pass(600_000);
        expect(availableChangelog).toHaveBeenCalledTimes(6);
    });
});
