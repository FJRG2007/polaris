/** Who answers in a chat with more than one agent, and the home conversation. */

import { describe, expect, it } from "vitest";
import { pickSpeaker } from "@/lib/polar/agents/group";
import { homeThreadId } from "@/lib/polar/always-on/home-thread";

const lead = { id: "1", name: "Sales" };
const eu = { id: "2", name: "Sales EU" };
const ops = { id: "3", name: "Ops" };

describe("who answers", () => {
    it.each([
        ["no name", "hello", lead],
        ["a member", "@ops look", ops],
        ["the longer of two names", "ask @Sales EU", eu],
        ["the first named", "@Ops then @Sales EU", ops],
        ["the first named, over a later longer one", "@Sales and @Sales EU", lead],
        ["an address is not a name", "mail me@ops.example", lead]
    ])("%s", (_case, text, expected) => {
        expect(pickSpeaker(lead, [eu, ops], text)).toBe(expected);
    });
});

describe("the conversation of an agent's schedule", () => {
    it("is one per agent and person, shaped as an id", () => {
        expect(homeThreadId("a", "u")).toBe(homeThreadId("a", "u"));
        expect(homeThreadId("a", "u")).not.toBe(homeThreadId("a", "v"));
        expect(homeThreadId("a", "u")).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
    });
});
