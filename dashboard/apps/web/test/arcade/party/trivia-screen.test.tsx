// @vitest-environment jsdom

/** The trivia wheel as a screen draws it: the wheel first, then the question. */

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";

vi.mock("@polaris/app-host", () => ({ host: {} }));
vi.mock("@polaris/app-host/client", () => ({ hostUi: {} }));
vi.mock("../../../../arcade/src/screens/i18n", () => ({
    useArcadeT: () => (key: string) => key
}));
vi.mock("../../../../arcade/src/screens/kit/audio", () => ({ playSound: () => undefined }));

import * as engine from "../../../../arcade/src/lib/party/engine";
import { triviaBank } from "../../../../arcade/src/lib/party/trivia/bank";
import { SPIN_MS } from "../../../../arcade/src/lib/party/trivia/options";
import { QuizView } from "../../../../arcade/src/screens/party/quiz-view";

afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe("the trivia screen", () => {
    it("spins the wheel, then asks, and marks no answer as right", () => {
        vi.useFakeTimers();
        let game = engine.createMatch("trivia", { bank: triviaBank("en-US", null) });
        game = engine.joinMatch(game, { id: "0", name: "Ana" })!;
        game = engine.act(game, { host: true, playerId: "0" }, { type: "start" }, Date.now())!;
        const view = engine.viewFor(game, { host: true, playerId: "0" }, Date.now());
        const { container } = render(<QuizView view={view} send={() => undefined} />);
        expect(screen.getByRole("img", { name: "party.trivia.spinning" })).toBeTruthy();
        expect(container.querySelectorAll("[data-category]")).toHaveLength(6);
        expect(container.querySelector("[data-choice]")).toBeNull();
        act(() => void vi.advanceTimersByTime(SPIN_MS));
        expect(container.querySelectorAll("[data-choice]")).toHaveLength(4);
        expect(screen.queryByText("party.correct")).toBeNull();
    });
});
