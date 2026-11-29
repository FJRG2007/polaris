/**
 * The person's subagent sizing reaches a session as boot variables. The daemon
 * refuses a container whose environment holds a control character, so every
 * value has to be a plain token or empty, and the native engine has to read
 * each one back - empty included - as its default.
 */

import * as core from "@polaris/core";
import { describe, expect, it, vi } from "vitest";

vi.mock("@polaris/db", () => ({ prisma: {}, Prisma: {} }));

const { guardEnv, sizingBoot, sizingEnv } = await import("@/lib/agents/session-runtime");
const { launchEnvSchema } = await import("@/lib/polar/native/launch");

const LAUNCH = {
    POLARIS_URL: "https://polaris.test/",
    POLARIS_SESSION_ID: "s_123",
    POLARIS_SESSION_TOKEN: "t".repeat(32),
    POLARIS_MODEL: "openai/gpt-5",
    POLARIS_WORKDIR: "/work/repo"
};

describe("the sizing a session boots with", () => {
    it("names the size and the count, and Claude Code's own variable for the count", () => {
        const env = sizingEnv(sizingBoot("claude", { workflowSize: "small", maxConcurrentAgents: 6 }));
        expect(env).toEqual({
            POLARIS_WORKFLOW_SIZE: "small",
            POLARIS_MAX_AGENTS: "6",
            CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS: "6"
        });
        expect(guardEnv(env)).toBe(env);
    });

    it("is empty for each default, and sets no tool variable", () => {
        for (const sizing of [null, { workflowSize: null, maxConcurrentAgents: null }]) {
            const env = sizingEnv(sizingBoot("claude", sizing));
            expect(env).toEqual({ POLARIS_WORKFLOW_SIZE: "", POLARIS_MAX_AGENTS: "" });
            expect(() => guardEnv(env)).not.toThrow();
        }
    });

    it("sets a tool variable only where the tool documents one", () => {
        const codex = sizingEnv(sizingBoot("codex", { workflowSize: "large", maxConcurrentAgents: 3 }));
        expect(codex).toEqual({ POLARIS_WORKFLOW_SIZE: "large", POLARIS_MAX_AGENTS: "3" });
        expect(core.agentConcurrencyArgs("codex", 3)).toEqual(["-c", "agents.max_concurrent_threads_per_session=3"]);
    });

    it("holds no control character for any size or count a person can choose", () => {
        for (const size of [null, "unrestricted", "small", "medium", "large"])
            for (const count of [null, 1, 4, 20]) {
                const env = sizingEnv(sizingBoot("claude", { workflowSize: size, maxConcurrentAgents: count }));
                for (const value of Object.values(env)) expect(core.hasControlCharacter(value)).toBe(false);
                expect(() => guardEnv(env)).not.toThrow();
            }
    });

    it("reads back in the native engine, empty as the default rather than a failed start", () => {
        const sized = launchEnvSchema.parse({
            ...LAUNCH,
            ...sizingEnv(sizingBoot("polar", { workflowSize: "small", maxConcurrentAgents: 6 }))
        });
        expect(sized).toMatchObject({ POLARIS_WORKFLOW_SIZE: "small", POLARIS_MAX_AGENTS: 6 });
        const defaults = launchEnvSchema.parse({ ...LAUNCH, ...sizingEnv(sizingBoot("polar", null)) });
        expect(defaults.POLARIS_WORKFLOW_SIZE).toBeUndefined();
        expect(defaults.POLARIS_MAX_AGENTS).toBeUndefined();
    });

    it("still refuses a value with a control character, naming the variable", () => {
        expect(() => guardEnv({ POLARIS_WORKFLOW_SIZE: "small\n" })).toThrow(/POLARIS_WORKFLOW_SIZE/);
    });
});
