// @vitest-environment jsdom
/** The phone terminal's own keys, command history and the row they are in. */

import { useState } from "react";
import * as own from "@/lib/polar/phone/terminal";
import { MessagesWrapper } from "../../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PhoneTerminalBar } from "@/components/terminal/phone-terminal-bar";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

afterEach(cleanup);

describe("what the phone terminal remembers", () => {
    it("follows a typed line and drops one it cannot know", () => {
        expect(own.typedLine("", "ls -l\u007fa\r").sent).toEqual(["ls -a"]);
        // A history key or a completion: the line is not what was typed.
        expect(own.typedLine("", "gi\u001b[A\r").sent).toEqual([]);
        expect(own.typedLine("", "\u001b[200~npm test\u001b[201~\r").sent).toEqual(["npm test"]);
        expect(own.typedLine("rm -rf", "\u0003ls\r").sent).toEqual(["ls"]);
    });

    it("keeps only what the screen showed, so a password stays out", () => {
        expect(own.remember([], "hunter2", "Password: ")).toEqual([]);
        expect(own.remember([], " secret-thing", "$  secret-thing")).toEqual([]);
        expect(own.remember(["ls"], "git status", "$ git status")).toEqual(["git status", "ls"]);
        expect(own.remember(["ls", "pwd"], "pwd", "$ pwd")).toEqual(["pwd", "ls"]);
    });

    it("sends a key's text, with Enter or held with Ctrl", () => {
        expect(own.keySends({ id: "a", label: "x", send: "git status", enter: true, ctrl: false })).toBe("git status\r");
        expect(own.keySends({ id: "b", label: "x", send: "r", enter: false, ctrl: true })).toBe("\u0012");
    });

    it("reads back nothing from a damaged store", () => {
        expect(own.parsePrefs("{")).toEqual(own.NO_PREFS);
        expect(own.parsePrefs(JSON.stringify({ keys: [{ id: 1 }], font: 99, history: ["ls"] }))).toEqual({
            ...own.NO_PREFS,
            history: ["ls"]
        });
    });
});

function Bar({ typed, first }: { typed: (data: string) => void; first?: Partial<own.TerminalPrefs> }) {
    const [prefs, setPrefs] = useState<own.TerminalPrefs>({ ...own.NO_PREFS, ...first });
    return (
        <PhoneTerminalBar
            inset={0}
            ctrl={false}
            prefs={prefs}
            onPrefs={(change) => setPrefs((now) => ({ ...now, ...change }))}
            onKey={(key) => typed(key)}
            onType={typed}
            onPaste={() => undefined}
            screenText={() => "on screen"}
            onCopy={(text) => typed(`copied ${text}`)}
        />
    );
}

const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));

describe("the phone terminal's key row", () => {
    it("adds, reorders, edits and removes the person's own keys", () => {
        const typed = vi.fn();
        render(<Bar typed={typed} />, { wrapper: MessagesWrapper });
        const add = (label: string, send: string) => {
            press("Add key");
            fireEvent.change(screen.getByRole("textbox", { name: "Name on the key" }), { target: { value: label } });
            fireEvent.change(screen.getByRole("textbox", { name: "Text it types" }), { target: { value: send } });
            press("Save");
        };
        press("More terminal actions");
        press("My keys");
        add("st", "git status");
        add("ll", "ls -l");
        press("Move ll earlier");
        expect(screen.getAllByRole("listitem").map((row) => row.textContent)).toEqual(["llls -l", "stgit status"]);
        press("Edit st");
        fireEvent.change(screen.getByRole("textbox", { name: "Name on the key" }), { target: { value: "status" } });
        press("Save");
        press("Remove ll");
        fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
        press("status");
        expect(typed).toHaveBeenLastCalledWith("git status");
    });

    it("searches the history and types the command picked", () => {
        const typed = vi.fn();
        render(<Bar typed={typed} first={{ history: ["npm run build", "git log"] }} />, { wrapper: MessagesWrapper });
        press("More terminal actions");
        press("Command history");
        fireEvent.change(screen.getByRole("textbox", { name: "Search commands" }), { target: { value: "git" } });
        expect(screen.queryByRole("button", { name: "npm run build" })).toBeNull();
        press("git log");
        expect(typed).toHaveBeenLastCalledWith("git log");
    });

    it("sends its keys", () => {
        const typed = vi.fn();
        render(<Bar typed={typed} />, { wrapper: MessagesWrapper });
        press("Escape");
        press("Up arrow");
        expect(typed.mock.calls.map(([key]) => key)).toEqual(["esc", "up"]);
    });
});
