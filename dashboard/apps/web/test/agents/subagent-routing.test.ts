/**
 * Where a session's subagent models come from: the agent definitions by task,
 * the env pair for one pinned model, and nothing at all when Enigma routes them.
 */

import { describe, expect, it } from "vitest";
import { DEFAULT_ENIGMA } from "@polaris/core";
import { subagentRouting } from "@/lib/agents/session-runtime";

const task = DEFAULT_ENIGMA.subagentModels;
const one = { mode: "one", model: "haiku" } as const;

describe("subagentRouting", () => {
    it("ships definitions by task on a Claude Code session", () => {
        expect(subagentRouting("claude", { ...DEFAULT_ENIGMA, enabled: false, subagentModels: task })).toEqual({
            definitions: true,
            env: false
        });
    });

    it("sets the env pair instead of definitions for one model", () => {
        expect(subagentRouting("claude", { ...DEFAULT_ENIGMA, enabled: false, subagentModels: one })).toEqual({
            definitions: false,
            env: true
        });
    });

    it("treats one model with no name as by task", () => {
        expect(
            subagentRouting("claude", { ...DEFAULT_ENIGMA, enabled: false, subagentModels: { mode: "one", model: "" } })
        ).toEqual({ definitions: true, env: false });
    });

    it("leaves other tools alone", () => {
        expect(subagentRouting("codex", { ...DEFAULT_ENIGMA, subagentModels: task })).toEqual({
            definitions: false,
            env: false
        });
    });
});
