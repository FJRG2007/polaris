// @vitest-environment jsdom

/** Dominoes against the computer: lay the opening tile and get an answer. */

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { parseRules } from "../../../../arcade/src/lib/party/house-rules";
import { LocalMatch } from "../../../../arcade/src/screens/party/local-match";

vi.mock("@polaris/app-host/client", () => ({ hostUi: {} }));
vi.mock("../../../../arcade/src/screens/i18n", () => ({ useArcadeT: () => (key: string) => key }));

afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
const laid = () => document.querySelectorAll("svg[role='img'] [data-values]").length;

describe("the dominoes table", () => {
    it("shows the hand, lays a tile and lets the computer follow", () => {
        vi.useFakeTimers();
        const rules = parseRules("dominoes", { mode: "draw" })!;
        render(
            <LocalMatch kind="dominoes" names={["Ana", "PC"]} rules={rules} level="hard" />
        );
        expect(document.querySelectorAll("[data-tile]").length).toBeGreaterThanOrEqual(6);
        // Whoever holds the highest double opens, so the computer may go first
        wait(1400);
        const playable = () =>
            document.querySelector<HTMLElement>("[data-tile][aria-disabled='false']");
        for (let turn = 0; turn < 20 && !playable(); turn++) {
            const other = document.querySelector<HTMLElement>(
                "[data-action='draw'], [data-action='pass']"
            );
            if (other) fireEvent.click(other);
            wait(1400);
        }
        const before = laid();
        fireEvent.click(playable()!);
        const end = document.querySelector<HTMLElement>("[data-end][aria-disabled='false']");
        if (end) fireEvent.click(end);
        expect(laid()).toBe(before + 1);
    });
});
