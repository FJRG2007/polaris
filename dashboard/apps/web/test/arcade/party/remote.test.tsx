// @vitest-environment jsdom

/** A phone's way in and out of a match, and what a bad connection does to it. */

import { useRef } from "react";
import { JoinScreen } from "../../../../arcade/src/screens/party/join";
import type { MatchView } from "../../../../arcade/src/lib/party/engine";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QuizView } from "../../../../arcade/src/screens/party/quiz-view";
import { QuizLibrary } from "../../../../arcade/src/screens/party/quiz-library";
import { followMatch } from "../../../../arcade/src/screens/party/match-stream";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useGameInput } from "../../../../arcade/src/screens/party/use-game-input";

vi.mock("@polaris/app-host/client", () => ({
    hostUi: {
        confirmDialog: { useConfirm: () => [async () => true, null] },
        i18nProvider: { useLocale: () => "en-US" },
        filePicker: { useChooseFiles: () => [async () => [], null] }
    }
}));
vi.mock("../../../../arcade/src/screens/i18n", () => ({
    useArcadeT: () => (key: string, values?: Record<string, unknown>) =>
        values ? `${key}:${Object.values(values).join(",")}` : key
}));

class FakeSource {
    static readonly CLOSED = 2;
    static opened: FakeSource[] = [];
    readyState = 1;
    onmessage: ((message: { data: string }) => void) | null = null;
    onerror: (() => void) | null = null;
    constructor(readonly url: string) {
        FakeSource.opened.push(this);
    }
    close() {
        this.readyState = FakeSource.CLOSED;
    }
    refuse() {
        this.close();
        this.onerror?.();
    }
}

const TOKEN = "a".repeat(32);
const reply = (status: number, body: unknown) =>
    new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
const fetched = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
const settle = (ms = 0) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

beforeEach(() => {
    vi.useFakeTimers();
    FakeSource.opened = [];
    fetched.mockReset();
    vi.stubGlobal("EventSource", FakeSource);
    vi.stubGlobal("fetch", fetched);
    sessionStorage.clear();
    window.history.replaceState(null, "", "/play");
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe("a match's stream", () => {
    const follow = () => {
        const closed = vi.fn();
        const stop = followMatch(
            { code: "ABC123", token: TOKEN },
            { view: () => undefined, lost: () => undefined, closed }
        );
        return { closed, stop };
    };

    it("opens again after an answer that says nothing about the seat", async () => {
        const { closed, stop } = follow();
        fetched.mockImplementation(async () => reply(502, "Bad gateway"));
        FakeSource.opened[0]!.refuse();
        await settle(1_000);
        FakeSource.opened[1]!.refuse();
        await settle(2_000);
        expect(FakeSource.opened).toHaveLength(3);
        expect(closed).not.toHaveBeenCalled();
        stop();
    });

    it("ends once the server says the seat is gone", async () => {
        const { closed } = follow();
        fetched.mockImplementation(async () => reply(404, { error: "missing" }));
        FakeSource.opened[0]!.refuse();
        await settle(10_000);
        expect(closed).toHaveBeenCalledTimes(1);
        expect(FakeSource.opened).toHaveLength(1);
    });
});

describe("joining from a phone", () => {
    const fill = () => {
        const [code, name] = screen.getAllByRole("textbox");
        fireEvent.change(code!, { target: { value: "abc123" } });
        fireEvent.change(name!, { target: { value: "Ana" } });
        fireEvent.click(screen.getByRole("button", { name: "party.join" }));
    };

    it("puts a typed code in the address, where a reload finds the seat, and can leave", async () => {
        render(<JoinScreen code="" />);
        fetched.mockImplementation(async () => reply(200, { token: TOKEN }));
        fill();
        await settle();
        expect(window.location.pathname).toBe("/play/ABC123");
        cleanup();
        render(<JoinScreen code="ABC123" />);
        await settle();
        expect(FakeSource.opened.at(-1)!.url).toContain(TOKEN);
        fireEvent.click(screen.getByRole("button", { name: "party.leave" }));
        await settle();
        expect(String(fetched.mock.calls.at(-1)![1]!.body)).toContain('"leave"');
        expect(screen.getByRole("button", { name: "party.join" })).toBeTruthy();
        expect(sessionStorage).toHaveLength(0);
    });

    it("goes straight to signing in, and comes back to this game", async () => {
        const replace = vi.fn();
        vi.stubGlobal("location", { ...window.location, replace });
        render(<JoinScreen code="" />);
        fetched.mockImplementation(async () => reply(401, { error: "signin" }));
        fill();
        await settle();
        expect(replace).toHaveBeenCalledWith("/oauth/login?redirect=%2Fplay%2FABC123");
        vi.unstubAllGlobals();
    });

    it("sends a link that needs an account to signing in before anything is typed", async () => {
        const replace = vi.fn();
        vi.stubGlobal("location", { ...window.location, replace });
        fetched.mockImplementation(async () => reply(200, { signIn: true }));
        render(<JoinScreen code="ABC123" />);
        await settle();
        expect(replace).toHaveBeenCalledWith("/oauth/login?redirect=%2Fplay%2FABC123");
        vi.unstubAllGlobals();
    });
});

describe("answering a question", () => {
    const view = (phase: MatchView["phase"]): MatchView => ({
        kind: "quiz",
        rules: {},
        chess: null,
        position: null,
        race: null,
        shed: null,
        brisca: null,
        chinchon: null,
        seats: 8,
        phase,
        turns: false,
        title: "T",
        players: [{ id: "a", name: "Ana", score: 0, computer: false }],
        playerCount: 1,
        you: { host: false, playerId: "a", seat: null, choice: null, gain: 0, place: null },
        question:
            phase === "over"
                ? null
                : {
                      index: 0,
                      total: 1,
                      text: "Q?",
                      options: ["yes", "no"],
                      image: null,
                      seconds: 10,
                      remainingMs: 10_000,
                      answered: 0,
                      correct: null,
                      counts: null
                  },
        answering: 0,
        board: [],
        sides: null,
        turn: 0,
        winner: null,
        line: [],
        last: null,
        strike: null,
        clock: null,
        timedOut: false,
        trivia: null
    });

    it("takes back a choice that never arrived", async () => {
        let done = (_sent: boolean) => {};
        const send = vi.fn(() => new Promise<boolean>((resolve) => (done = resolve)));
        render(<QuizView view={view("question")} send={send} />);
        fireEvent.click(screen.getByRole("button", { name: /yes/ }));
        expect(screen.getByText("party.answerSent")).toBeTruthy();
        done(false);
        await settle();
        expect(screen.queryByText("party.answerSent")).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: /no/ }));
        expect(send).toHaveBeenCalledTimes(2);
    });

    it("starts the next game with nothing chosen", () => {
        const send = () => undefined;
        const { rerender } = render(<QuizView view={view("question")} send={send} />);
        fireEvent.click(screen.getByRole("button", { name: /yes/ }));
        rerender(<QuizView view={view("over")} send={send} />);
        rerender(<QuizView view={view("question")} send={send} />);
        expect(screen.queryByText("party.answerSent")).toBeNull();
    });
});

describe("back and focus", () => {
    beforeEach(() => {
        vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([
            {}
        ] as unknown as DOMRectList);
    });
    afterEach(() => void vi.restoreAllMocks());

    it("presses the innermost way back, and outlines what an arrow reaches", () => {
        const outer = vi.fn();
        const inner = vi.fn();
        function Page() {
            const root = useRef<HTMLDivElement>(null);
            useGameInput(root);
            return (
                <div ref={root}>
                    <button data-back onClick={outer}>
                        outer
                    </button>
                    <button data-back onClick={inner}>
                        inner
                    </button>
                </div>
            );
        }
        render(<Page />);
        fireEvent.keyDown(document.body, { key: "Escape" });
        expect(inner).toHaveBeenCalledTimes(1);
        expect(outer).not.toHaveBeenCalled();
        fireEvent.keyDown(document.body, { key: "ArrowDown" });
        const focused = document.activeElement as HTMLElement;
        expect(focused.textContent).toBe("outer");
        expect(focused.style.outline).not.toBe("");
        fireEvent.blur(focused);
        expect(focused.style.outline).toBe("");
    });

    it("tells the page while the quiz editor is open", async () => {
        fetched.mockImplementation(async () => reply(200, { quizzes: [] }));
        const inside = vi.fn();
        const nothing = () => undefined;
        render(
            <QuizLibrary
                together
                busy={false}
                onOpen={nothing}
                onLocal={nothing}
                onInside={inside}
            />
        );
        await settle();
        fireEvent.click(screen.getByRole("button", { name: "party.newQuiz" }));
        expect(inside).toHaveBeenLastCalledWith(true);
        fireEvent.click(screen.getByRole("button", { name: "party.cancel" }));
        await settle();
        expect(inside).toHaveBeenLastCalledWith(false);
    });
});
