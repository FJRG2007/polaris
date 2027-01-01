// @vitest-environment jsdom

/** The games played on one device, pressed the way a player presses them. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LocalMatch } from "../../../../arcade/src/screens/party/local-match";
import { defaultRules } from "../../../../arcade/src/lib/party/house-rules";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("@polaris/app-host/client", () => ({ hostUi: {} }));
vi.mock("../../../../arcade/src/screens/i18n", () => ({
    useArcadeT: () => (key: string, values?: Record<string, unknown>) =>
        values ? `${key}:${Object.values(values).join(",")}` : key
}));

const press = (name: string | RegExp) =>
    fireEvent.click(screen.getAllByRole("button", { name })[0]!);
const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe("playing on one device", () => {
    it("closes a question whose timer fired before the clock said so", () => {
        const quiz = {
            title: "T",
            questions: [
                { text: "Q?", options: ["yes", "no"], correct: [0], seconds: 10, image: null }
            ]
        };
        render(<LocalMatch kind="quiz" names={["Ana"]} quiz={quiz} />);
        press("party.ready");
        vi.setSystemTime(Date.now() - 2_000);
        wait(10_500);
        expect(screen.queryByText("party.leaderboard")).toBeNull();
        wait(2_000);
        expect(screen.getByText("party.leaderboard")).toBeTruthy();
    });

    it("has the computer answer a move in three and four in a row", () => {
        for (const kind of ["three", "four"] as const) {
            render(<LocalMatch kind={kind} names={["Ana", "Box"]} level="easy" />);
            const taken = () => document.querySelectorAll("[data-piece]").length;
            fireEvent.click(screen.getAllByRole("button")[0]!);
            expect(taken()).toBe(1);
            wait(1_000);
            expect(taken()).toBe(2);
            cleanup();
        }
    });

    it("hands the device over between two fleets and tells what each shot did", () => {
        // A hit would keep the turn: here every shot hands the device over
        render(
            <LocalMatch
                kind="sea"
                names={["Ana", "Ben"]}
                rules={{ ...defaultRules("sea"), hitAgain: false }}
            />
        );
        expect(screen.getByText("party.passTo:Ana")).toBeTruthy();
        press("party.ready");
        press("party.fleetReady");
        expect(screen.getByText("party.passTo:Ben")).toBeTruthy();
        press("party.ready");
        press("party.fleetReady");
        expect(screen.getByText("party.passTo:Ana")).toBeTruthy();
        press("party.ready");
        press(/^party\.shoot:1,1/);
        expect(screen.getByText("party.passTo:Ben")).toBeTruthy();
        expect(screen.getByText(/^party\.(hit|miss)$/)).toBeTruthy();
    });

    it("asks each player in turn and then shows who was right", () => {
        const quiz = {
            title: "T",
            questions: [
                { text: "Q?", options: ["yes", "no"], correct: [0], seconds: 10, image: null }
            ]
        };
        render(<LocalMatch kind="quiz" names={["Ana", "Ben"]} quiz={quiz} />);
        press("party.ready");
        press(/yes/);
        press("party.ready");
        wait(11_000);
        expect(screen.getByText("party.leaderboard")).toBeTruthy();
        press("party.next");
        expect(screen.getByText("party.finalResults")).toBeTruthy();
    });
});
