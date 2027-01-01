// @vitest-environment jsdom

/** The drawing game's screen, for the one drawing and the one guessing. */

import { afterEach, describe, expect, it, vi } from "vitest";
import * as engine from "../../../../arcade/src/lib/party/engine";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("../../../../arcade/src/screens/i18n", () => ({
    useArcadeT: () => (key: string) => (key === "party.drawing.wordLanguage" ? "es" : key)
}));

const { DrawBoard } = await import("../../../../arcade/src/screens/party/draw/view");

afterEach(cleanup);

function match() {
    let next = engine.createMatch("draw");
    for (const id of ["a", "b"]) next = engine.joinMatch(next, { id, name: id })!;
    return engine.act(next, { host: true, playerId: "a" }, { type: "start" }, Date.now(), () => 0)!;
}

const seen = (held: engine.Match, playerId: string) =>
    engine.viewFor(held, { host: false, playerId }, Date.now());

describe("the drawing screen", () => {
    it("offers the drawer words in their own language", () => {
        const send = vi.fn();
        render(<DrawBoard view={seen(match(), "a")} send={send} />);
        expect(screen.getByText("gato")).toBeTruthy();
        fireEvent.click(screen.getByText("gato"));
        expect(send).toHaveBeenCalledWith({ type: "pick", choice: 0 });
    });

    it("draws for the drawer and only shows the blanks to the other", () => {
        const picked = engine.act(
            match(),
            { host: false, playerId: "a" },
            { type: "pick", choice: 0 },
            Date.now()
        )!;
        const send = vi.fn();
        const drawer = render(<DrawBoard view={seen(picked, "a")} send={send} />);
        fireEvent.click(screen.getByLabelText("party.drawing.tools.fill"));
        fireEvent.click(screen.getByRole("img", { name: "party.drawing.canvas" }));
        expect(send).toHaveBeenCalledWith({
            type: "ink",
            turn: 1,
            change: { do: "fill", color: 1, x: 500, y: 375 }
        });
        drawer.unmount();

        const { container } = render(<DrawBoard view={seen(picked, "b")} send={vi.fn()} />);
        expect(container.querySelector("[data-word]")!.textContent).toBe("____");
        expect(screen.queryByLabelText("party.drawing.tools.fill")).toBeNull();
    });
});
