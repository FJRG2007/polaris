// @vitest-environment jsdom

/** Five keys on one device: typed by keyboard and by its own keys. */

import { afterEach, describe, expect, it, vi } from "vitest";
import { parseRules } from "../../../../arcade/src/lib/party/house-rules";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { LocalMatch } from "../../../../arcade/src/screens/party/local-match";

vi.mock("@polaris/app-host/client", () => ({ hostUi: {} }));
vi.mock("../../../../arcade/src/screens/i18n", () => ({ useArcadeT: () => (key: string) => key }));

afterEach(cleanup);

const marked = () => document.querySelectorAll("[data-row] [data-mark]").length;
const type = (word: string) => {
    for (const key of word) fireEvent.keyDown(document.body, { key });
};

describe("the word screen", () => {
    it("takes a row from the keyboard, and from the keys on screen", () => {
        const rules = parseRules("word", { players: 1, daily: false })!;
        render(<LocalMatch kind="word" names={["Ana"]} rules={rules} />);
        type("cra");
        fireEvent.keyDown(document.body, { key: "Enter" });
        expect(screen.getByRole("alert").textContent).toBe("party.word.short");
        fireEvent.keyDown(document.body, { key: "Backspace" });
        type("ane");
        fireEvent.keyDown(document.body, { key: "Enter" });
        expect(marked()).toBe(5);
        for (const key of ["m", "o", "u", "n", "t", "enter"])
            fireEvent.click(document.querySelector(`[data-key="${key}"]`)!);
        expect(marked()).toBe(10);
    });
});
