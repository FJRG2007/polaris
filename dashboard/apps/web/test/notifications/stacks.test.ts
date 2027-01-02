/** Which alerts are drawn as one, and how many that leaves to read. */

import { describe, expect, it } from "vitest";
import { stackHead, stackNotices, unreadStacks } from "@/lib/notifications/stacks";

const at = (hours: number) => new Date(Date.UTC(2026, 10, 30) + hours * 3_600_000).toISOString();
const base = { type: "runners.failed", title: "A run failed in example/repo", actionRequired: false, read: false, repeatCount: 1 };
const row = (id: string, hours: number, over: Partial<typeof base> = {}) => ({ ...base, id, createdAt: at(hours), ...over });
const ids = (stacks: { id: string }[][]) => stacks.map((stack) => stack.map((one) => one.id));

describe("stacking alerts", () => {
    it("folds the same kind and title together, whatever came between", () => {
        const rows = [row("c", 3), row("other", 2, { title: "Another repository" }), row("b", 1), row("a", 0)];
        expect(ids(stackNotices(rows))).toEqual([["c", "b", "a"], ["other"]]);
    });

    it("keeps two kinds with one title apart", () => {
        expect(stackNotices([row("b", 1), row("a", 0, { type: "deploy.failed" })])).toHaveLength(2);
    });

    it("keeps apart what came more than a day after the one before", () => {
        expect(ids(stackNotices([row("c", 50), row("b", 20), row("a", 0)]))).toEqual([["c"], ["b", "a"]]);
    });

    it("never folds one that waits for an answer", () => {
        const rows = [row("c", 2), row("ask", 1, { actionRequired: true }), row("a", 0)];
        expect(ids(stackNotices(rows))).toEqual([["c", "a"], ["ask"]]);
    });

    it("stacks alike whichever way round the list is read", () => {
        expect(ids(stackNotices([row("a", 0), row("b", 1)]))).toEqual([["b", "a"]]);
    });

    it("is unread while any of them is, and adds up their repeats", () => {
        const head = stackHead([row("b", 1, { read: true, repeatCount: 4 }), row("a", 0)]);
        expect(head).toMatchObject({ id: "b", read: false, repeatCount: 5 });
    });

    it("counts a stack once, and only what is unread", () => {
        expect(unreadStacks([row("c", 2), row("b", 1), row("x", 0, { title: "Read", read: true })])).toBe(1);
        expect(unreadStacks([])).toBe(0);
    });
});
