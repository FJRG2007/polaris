import { describe, expect, it } from "vitest";
import * as sizing from "@/lib/polar/subagents/sizing";

describe("readPromptBudget", () => {
    it.each([
        ["use at most 5 agents for this", 5],
        ["Use at most 3 subagents", 3],
        ["no more than two agents please", 2],
        ["max 4 agents", 4],
        ["maximum of 6 sub-agents", 6],
        ["up to 7 agents", 7],
        ["8 agents max", 8],
        ["only 1 agent", 1],
        ["do it without subagents", 0],
        ["usa como máximo 5 agentes", 5],
        ["usa como mucho cinco agentes", 5],
        ["máximo 3 agentes", 3],
        ["Máximo 3 agentes", 3],
        ["no más de dos subagentes", 2],
        ["hasta diez agentes", 10],
        ["hazlo sin subagentes", 0]
    ])("reads %j as %i", (text, max) => {
        expect(sizing.readPromptBudget(text)?.max).toBe(max);
    });

    it("ignores a phrase in backticks or a code fence", () => {
        expect(sizing.readPromptBudget("find files that say `use at most 5 agents`")).toBeNull();
        expect(sizing.readPromptBudget("```\nuse at most 5 agents\n```")).toBeNull();
    });

    it("returns the span, keeps the last phrase, and clamps", () => {
        const text = "please use at most 5 agents";
        const found = sizing.readPromptBudget(text)!;
        expect(text.slice(found.start, found.end)).toBe("use at most 5 agents");
        expect(sizing.readPromptBudget("up to 5 agents, actually at most 2 agents")?.max).toBe(2);
        expect(sizing.readPromptBudget("up to 999999 agents")?.max).toBe(sizing.RUN_AGENTS_MAX);
        expect(sizing.readPromptBudget("fix the agents page")).toBeNull();
    });
});

describe("effectiveBudget", () => {
    it("lets the prompt win and keeps the setting as advice", () => {
        expect(sizing.effectiveBudget({ prompt: "use at most 3 agents", setting: "large" })).toMatchObject({
            cap: 3,
            aim: 3,
            source: "prompt"
        });
        expect(sizing.effectiveBudget({ prompt: "go", setting: null })).toMatchObject({
            size: "medium",
            aim: 10,
            cap: null,
            source: "default"
        });
        expect(sizing.effectiveBudget({ prompt: "go", setting: "unrestricted" }).aim).toBeNull();
    });

    it("moves the Large workflow threshold only for a chosen size", () => {
        expect(sizing.largeThreshold({ size: "medium", chosen: false })).toBe(25);
        expect(sizing.largeThreshold({ size: "small", chosen: true })).toBe(5);
    });

    it("reads /config changes", () => {
        expect(sizing.readConfigChange("workflow-size=small")).toEqual({ key: "workflowSize", value: "small" });
        expect(sizing.readConfigChange("workflowSizeGuideline=default")).toEqual({ key: "workflowSize", value: null });
        expect(sizing.readConfigChange("agents-at-once=6")).toEqual({ key: "maxConcurrentAgents", value: 6 });
        expect(sizing.readConfigChange("agents-at-once=99")).toBeNull();
    });
});
