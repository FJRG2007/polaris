// @vitest-environment jsdom

/** Solitaire drawn, drawn from and taken back. */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { defaultRules } from "../../../../arcade/src/lib/party/house-rules";
import { LocalMatch } from "../../../../arcade/src/screens/party/local-match";

vi.mock("@polaris/app-host/client", () => ({ hostUi: {} }));
vi.mock("../../../../arcade/src/screens/i18n", () => ({
    useArcadeT: () => (key: string, values?: Record<string, unknown>) =>
        values ? `${key}:${Object.values(values).join(",")}` : key
}));

const faceUp = () => document.querySelectorAll('[data-target^="card-"]').length;

afterEach(cleanup);

describe("solitaire on screen", () => {
    it("draws from the stock, takes it back and hints", () => {
        render(
            <LocalMatch
                kind="solitaire"
                names={["Ana"]}
                rules={{ ...defaultRules("solitaire"), winnable: false }}
            />
        );
        expect(faceUp()).toBe(7);
        expect(screen.getByText("party.solitaire.moves:0")).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "party.solitaire.draw" }));
        expect(faceUp()).toBe(8);
        expect(screen.getByText("party.solitaire.moves:1")).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "party.solitaire.undo" }));
        expect(faceUp()).toBe(7);
        fireEvent.click(screen.getByRole("button", { name: "party.solitaire.hint" }));
        expect(screen.getByRole("status").textContent).toMatch(/^party\.solitaire\.hint/);
    });
});
