// @vitest-environment jsdom

/** Scribble Chain as a player's screen draws it, from writing to the reveal. */

import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as engine from "../../../../arcade/src/lib/party/engine";
import type { Action } from "../../../../arcade/src/lib/party/schema";
import { PartyCover } from "../../../../arcade/src/screens/party-covers";
import { MiniView } from "../../../../arcade/src/screens/party/mini-view";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("@polaris/app-host/client", () => ({ hostUi: {} }));
vi.mock("../../../../arcade/src/screens/i18n", () => ({
    useArcadeT: () => (key: string, values?: Record<string, unknown>) =>
        values ? `${key}:${Object.values(values).join(",")}` : key
}));

afterEach(cleanup);

const NOW = Date.now();

function started(): engine.Match {
    let match = engine.createMatch("telephone");
    for (const id of ["0", "1", "2"])
        match = engine.joinMatch(match, { id, name: `P${id}` }, NOW) ?? match;
    return engine.act(match, { host: true, playerId: null }, { type: "start" }, NOW)!;
}

const sent: Action[] = [];
function Seat({ first, id }: { first: engine.Match; id: string }) {
    const [match, setMatch] = useState(first);
    const actor = { host: true, playerId: id };
    return (
        <MiniView
            view={engine.viewFor(match, actor, NOW)}
            send={(action) => {
                sent.push(action);
                setMatch((current) => engine.act(current, actor, action, NOW) ?? current);
            }}
        />
    );
}

const press = (selector: string) => fireEvent.click(document.querySelector(selector)!);

describe("the screen of Scribble Chain", () => {
    it("writes a sentence, hands it in and waits for the others", () => {
        sent.length = 0;
        render(<Seat first={started()} id="0" />);
        const submit = document.querySelector<HTMLButtonElement>('[data-action="tell"]')!;
        expect(submit.disabled).toBe(true);
        fireEvent.click(screen.getByRole("button", { name: "party.telephone.idea" }));
        expect(submit.disabled).toBe(false);
        press('[data-action="tell"]');
        expect(sent.at(-1)).toMatchObject({ type: "tell", step: 0, done: true });
        expect(screen.getByText("party.telephone.waiting:P1, P2")).toBeTruthy();
    });

    it("offers a canvas to draw the sentence before, then reads the books", () => {
        let match = started();
        match = engine.tick(match, match.deadline!, () => 0)!;
        const { unmount } = render(<Seat first={match} id="1" />);
        expect(document.querySelector("p.font-bold")!.textContent).toBe("A cat running a bakery");
        expect(document.querySelector("canvas")).not.toBeNull();
        expect(document.querySelector('[data-action="tool-fill"]')).not.toBeNull();
        unmount();
        match = engine.tick(match, match.deadline!)!;
        match = engine.tick(match, match.deadline!)!;
        render(<Seat first={match} id="0" />);
        expect(screen.getByText("party.telephone.book:P0")).toBeTruthy();
        press('[data-action="advance"]');
        expect(document.querySelectorAll("figure")).toHaveLength(2);
        press('[data-like="1"]');
        expect(document.querySelector('[data-like="1"]')!.getAttribute("aria-pressed")).toBe(
            "true"
        );
    });

    it("has its own cover", () => {
        const { container } = render(<PartyCover party="telephone" />);
        expect(container.querySelector("svg")).not.toBeNull();
    });
});
