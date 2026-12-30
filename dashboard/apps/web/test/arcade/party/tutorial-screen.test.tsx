// @vitest-environment jsdom

/** The tutorials played through on screen, and the offer made once. */

import { PARTY_KINDS } from "../../../../arcade/src/lib/party/schema";
import { TUTORIALS, hasTutorial } from "../../../../arcade/src/lib/party/tutorials";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Tutorial } from "../../../../arcade/src/screens/kit/party/tutorial";
import { LocalMatch } from "../../../../arcade/src/screens/party/local-match";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { useTutorialOffer } from "../../../../arcade/src/screens/kit/party/use-tutorial-offer";

vi.mock("@polaris/app-host/client", () => ({ hostUi: {} }));
vi.mock("../../../../arcade/src/screens/i18n", () => ({
    useArcadeT: () => (key: string, values?: Record<string, unknown>) =>
        values ? `${key}:${Object.values(values).join(",")}` : key
}));

const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const tap = (selector: string) => {
    const found = document.querySelector<HTMLElement>(selector);
    expect(found, selector).toBeTruthy();
    fireEvent.click(found!);
};

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    window.localStorage.clear();
});

describe("a tutorial on screen", () => {
    it.each(PARTY_KINDS.filter(hasTutorial))("%s: every step can be played by pressing what is shown", (kind) => {
        const onPlay = vi.fn();
        render(<Tutorial kind={kind} onClose={() => undefined} onPlay={onPlay} />);
        for (const step of TUTORIALS[kind]!) {
            expect(screen.getByText(`party.tutorial.steps.${kind}.${step.id}.text`)).toBeTruthy();
            expect(document.querySelector("[data-spotlight]")).toBeTruthy();
            for (const target of step.targets) tap(target);
            expect(screen.getByText(`party.tutorial.steps.${kind}.${step.id}.done`)).toBeTruthy();
            expect(screen.queryByRole("button", { name: "party.again" })).toBeNull();
            press("party.tutorial.next");
        }
        expect(screen.getByText("party.tutorial.finished")).toBeTruthy();
        press("party.tutorial.playComputer");
        expect(onPlay).toHaveBeenCalledOnce();
    });

    it("hints on a wrong press, open or shut, and stays on the step", () => {
        render(<Tutorial kind="three" onClose={() => undefined} />);
        tap('[data-target="0"]');
        expect(screen.getByRole("alert").textContent).toBe("party.tutorial.hint");
        expect(document.querySelectorAll("[data-piece]")).toHaveLength(0);
        tap('[data-target="4"]');
        expect(screen.queryByRole("alert")).toBeNull();
    });

    it("opens from a match and gives the game back as it was", () => {
        render(<LocalMatch kind="three" names={["Ana", "Ben"]} />);
        tap('[data-target="0"]');
        press("party.tutorial.title");
        expect(screen.getByText("party.tutorial.steps.three.mark.text")).toBeTruthy();
        press("party.tutorial.skip");
        expect(screen.queryByText("party.tutorial.steps.three.mark.text")).toBeNull();
        expect(document.querySelectorAll("[data-piece]")).toHaveLength(1);
    });
});

describe("offering the tutorial", () => {
    const answer = (seen: boolean) =>
        vi.fn(async (_url: string, init?: RequestInit) =>
            init?.method === "PUT"
                ? new Response(null, { status: 204 })
                : Response.json({ seen })
        );
    const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 0))));

    it("is made the first time only, and recorded on the account", async () => {
        const fetched = answer(false);
        vi.stubGlobal("fetch", fetched);
        const first = renderHook(() => useTutorialOffer("four"));
        await settle();
        expect(first.result.current[0]).toBe(true);
        expect(fetched.mock.calls[1]![1]).toMatchObject({
            method: "PUT",
            body: JSON.stringify({ kind: "four" })
        });
        act(() => first.result.current[1]());
        expect(first.result.current[0]).toBe(false);
        first.unmount();
        fetched.mockClear();
        const again = renderHook(() => useTutorialOffer("four"));
        await settle();
        expect(again.result.current[0]).toBe(false);
        expect(fetched).not.toHaveBeenCalled();
    });

    it("is not made where the account has had it on another device", async () => {
        vi.stubGlobal("fetch", answer(true));
        const hook = renderHook(() => useTutorialOffer("sea"));
        await settle();
        expect(hook.result.current[0]).toBe(false);
    });

    beforeEach(() => window.localStorage.clear());

    it("falls back to the browser where the account cannot be asked", async () => {
        vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new Error("offline"))));
        const hook = renderHook(() => useTutorialOffer("quiz"));
        await settle();
        expect(hook.result.current[0]).toBe(true);
        expect(window.localStorage.getItem("polaris.arcade.tutorials")).toBe('["quiz"]');
    });
});
