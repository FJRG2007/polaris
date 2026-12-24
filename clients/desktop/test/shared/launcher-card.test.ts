import { describe, expect, it } from "vitest";
import { quickAnswer } from "@/shared/quick-answer";
import { launcherKeyAction, type LauncherRow } from "@/shared/launcher";

/** The launcher's own panel answers on the dashboard's calculator card, and Tab asks Polar (the Quick AI hint). */

const answerRow: LauncherRow = { id: "0", kind: "answer", title: "40", subtitle: "12*3+4 - Enter copies it", use: "40" };
const appRow: LauncherRow = { id: "1", kind: "app", title: "Notepad", subtitle: "" };
const key = (name: string, held: { ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean; altKey?: boolean; } = {}) => ({
    key: name,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    ...held
});

describe("the calculator card", () => {
    it("is the dashboard's: the question by word with the connectors dimmed, the answer and both pills", () => {
        expect(quickAnswer("12*3+4")?.card).toEqual({
            question: [{ text: "12*3+4", dim: false }],
            answer: "40",
            questionPill: "12 × 3+4",
            answerPill: "Answer"
        });
        const units = quickAnswer("5 km to mi")?.card;
        expect(units?.question.filter((word) => word.dim).map((word) => word.text)).toEqual(["to"]);
        expect(units?.answerPill).toBe("miles");
        expect(units?.questionPill).toBe("5 kilometers");
    });

    it("says a missing rate on the card too", () => {
        const card = quickAnswer("100 usd in gbp", { rates: null })?.card;
        expect(card?.answer).toBe("No rate");
        expect(card?.answerPill).toBe("No USD -> GBP rate right now");
    });

    it("writes a time's moment and zone in the pills", () => {
        const card = quickAnswer("time in tokyo", { now: Date.UTC(2026, 10, 29, 12, 0) })?.card;
        expect(card?.answerPill).toMatch(/November 29.*GMT\+9/);
    });
});

describe("the panel's keys", () => {
    it("asks Polar on Tab when there is a question and Polar to ask", () => {
        expect(launcherKeyAction(key("Tab"), { mac: false, row: appRow, quickAi: true })).toBe("quick-ai");
        expect(launcherKeyAction(key("Tab"), { mac: false, row: appRow, quickAi: false })).toBeNull();
        expect(launcherKeyAction(key("Tab", { shiftKey: true }), { mac: false, row: appRow, quickAi: true })).toBeNull();
    });

    it("pastes the answer on Ctrl+Enter, Cmd+Enter on a Mac; plain Enter is the open (copy)", () => {
        expect(launcherKeyAction(key("Enter", { ctrlKey: true }), { mac: false, row: answerRow, quickAi: false })).toBe("paste-answer");
        expect(launcherKeyAction(key("Enter", { metaKey: true }), { mac: true, row: answerRow, quickAi: false })).toBe("paste-answer");
        expect(launcherKeyAction(key("Enter", { metaKey: true }), { mac: false, row: answerRow, quickAi: false })).toBeNull();
        expect(launcherKeyAction(key("Enter"), { mac: false, row: answerRow, quickAi: false })).toBeNull();
        expect(launcherKeyAction(key("Enter", { ctrlKey: true }), { mac: false, row: appRow, quickAi: false })).toBeNull();
        // An answer waiting on a rate has nothing to paste.
        expect(launcherKeyAction(key("Enter", { ctrlKey: true }), { mac: false, row: { ...answerRow, use: undefined }, quickAi: false })).toBeNull();
    });

    it("puts the answer in the search on Ctrl+Shift+Enter", () => {
        expect(launcherKeyAction(key("Enter", { ctrlKey: true, shiftKey: true }), { mac: false, row: answerRow, quickAi: false })).toBe("use-answer");
        expect(launcherKeyAction(key("Enter", { metaKey: true, shiftKey: true }), { mac: true, row: answerRow, quickAi: false })).toBe("use-answer");
    });

    it("copies the answer unformatted on Ctrl+Alt+C and the question with it on Ctrl+Alt+Shift+C", () => {
        expect(launcherKeyAction(key("c", { ctrlKey: true, altKey: true }), { mac: false, row: answerRow, quickAi: false })).toBe("copy-plain");
        expect(launcherKeyAction(key("C", { ctrlKey: true, altKey: true, shiftKey: true }), { mac: false, row: answerRow, quickAi: false })).toBe("copy-both");
        expect(launcherKeyAction(key("c", { ctrlKey: true, altKey: true }), { mac: false, row: appRow, quickAi: false })).toBeNull();
    });

    it("shows the history on Ctrl+Y from any row", () => {
        expect(launcherKeyAction(key("y", { ctrlKey: true }), { mac: false, row: appRow, quickAi: false })).toBe("history");
        expect(launcherKeyAction(key("y", { metaKey: true }), { mac: true, row: answerRow, quickAi: false })).toBe("history");
    });
});
