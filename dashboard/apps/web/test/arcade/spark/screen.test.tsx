// @vitest-environment jsdom

/** Spark on screen: arm, wait for the light, press. */

import { afterEach, describe, expect, it, vi } from "vitest";
import { parseRules } from "../../../../arcade/src/lib/party/house-rules";
import { LocalMatch } from "../../../../arcade/src/screens/party/local-match";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("@polaris/app-host/client", () => ({ hostUi: {} }));
vi.mock("../../../../arcade/src/screens/i18n", () => ({ useArcadeT: () => (key: string) => key }));

afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

const pad = () => document.querySelector<HTMLButtonElement>('[data-target="pad"]')!;
const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

describe("the signal pad", () => {
    it("shows the light after a while, and calls an early press a foul", () => {
        vi.useFakeTimers();
        const rules = parseRules("reaction", { players: 1 })!;
        render(<LocalMatch kind="reaction" names={["Ana"]} rules={rules} />);
        fireEvent.click(pad());
        expect(pad().dataset.signal).toBe("wait");
        fireEvent.click(pad());
        expect(screen.getAllByText("party.reaction.early").length).toBeGreaterThan(0);
        fireEvent.click(pad());
        wait(5000);
        expect(pad().dataset.signal).toBe("go");
        wait(250);
        fireEvent.pointerDown(pad(), { button: 0 });
        expect(screen.getAllByText("party.reaction.ms").length).toBeGreaterThan(0);
    });
});
