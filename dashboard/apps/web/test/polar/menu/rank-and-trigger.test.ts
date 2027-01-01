import { describe, expect, it } from "vitest";
import { menuTrigger } from "@/lib/polar/menu/trigger";
import { ranked, rankMatch } from "@/lib/polar/menu/rank";
import {
    activeMentions,
    addMention,
    mentionRefSchema,
    mentionSpans,
    removeToken
} from "@/lib/polar/menu/mentions";

describe("menu ranking", () => {
    it("orders exact, name start, word start, inside, letters in order, then typos", () => {
        const score = (query: string, text: string) => rankMatch(query, text)?.score ?? null;
        expect(score("plan", "plan")).toBe(0);
        expect(score("plan", "planning")).toBe(1);
        expect(score("plan", "road-plan")).toBe(2);
        expect(score("plan", "roadPlan")).toBe(2);
        expect(score("plan", "airplane")).toBe(3);
        expect(score("pln", "plan")).toBe(4);
        expect(score("paln", "plan")).toBe(5);
        expect(score("revuew", "review")).toBe(5);
        expect(score("zzzz", "review")).toBeNull();
    });

    it("allows no typo in a short query", () => {
        expect(rankMatch("sec", "set")).toBeNull();
    });

    it("marks the matched letters, and none for a typo", () => {
        expect(rankMatch("rev", "code-review")!.ranges).toEqual([[5, 8]]);
        expect(rankMatch("cr", "code-review")!.ranges).toEqual([
            [0, 1],
            [5, 6]
        ]);
        expect(rankMatch("revuew", "review")!.ranges).toEqual([]);
    });

    it("ignores accents and keeps ties in their own order", () => {
        expect(rankMatch("resumen", "Resúmen diario")!.score).toBe(1);
        expect(ranked(["beta plan", "alpha plan"], (x) => x, "plan")).toEqual([
            "beta plan",
            "alpha plan"
        ]);
    });
});

describe("menu triggers", () => {
    it("opens / only as the lone first word", () => {
        expect(menuTrigger("/com")).toMatchObject({ kind: "slash", query: "com" });
        for (const text of ["/etc/hosts", "see /tmp", "/goal ship it", "a/b"]) {
            expect(menuTrigger(text)).toBeNull();
        }
    });

    it("opens @ where a word starts, never inside an address or code", () => {
        expect(menuTrigger("look at @ro")).toMatchObject({ kind: "at", query: "ro", start: 8 });
        expect(menuTrigger("(@ro")).toMatchObject({ query: "ro" });
        expect(menuTrigger("write to ana@example.com")).toBeNull();
        expect(menuTrigger("run `npm i @scope")).toBeNull();
        expect(menuTrigger("@ro done")).toBeNull();
    });

    it("reads the word at the caret and replaces all of it", () => {
        expect(menuTrigger("see @road now", 7)).toEqual({
            kind: "at",
            query: "ro",
            start: 4,
            end: 9
        });
    });
});

describe("mentions in the text", () => {
    const ref = (id: string) => ({ kind: "thread", id }) as const;
    const a = "018f4b00-0000-7000-8000-000000000001";
    const b = "018f4b00-0000-7000-8000-000000000002";

    it("tells two of one name apart and drops one whose words are gone", () => {
        const first = addMention([], ref(a), "Notes");
        const second = addMention(first.mentions, ref(b), "Notes");
        expect(second.mention.label).toBe("Notes (2)");
        const text = "@Notes (2) and @Notes";
        expect(mentionSpans(text, second.mentions).map((s) => s.mention.ref)).toEqual([
            ref(b),
            ref(a)
        ]);
        expect(activeMentions("only @Notes", second.mentions)).toEqual([first.mention]);
        expect(removeToken("go @Notes now", 3, 9)).toBe("go now");
    });

    it("refuses a reference of an unknown kind or shape", () => {
        expect(mentionRefSchema.safeParse({ kind: "mail", id: a }).success).toBe(false);
        expect(mentionRefSchema.safeParse({ kind: "thread", id: "x" }).success).toBe(false);
    });
});
