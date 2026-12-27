/**
 * The answer a hook carries is stored as the agent's message, once, and only
 * for a tool Polaris reads no transcript of.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const store = vi.hoisted(() => vi.fn(async () => 1));
vi.mock("@/lib/agents/session-history", () => ({ storeHistoryRows: store }));

const { hookReply, storeHookReply } = await import("@/lib/agents/session-hook-reply");
const { MAX_TEXT_CHARS } = await import("@/lib/agents/transcript-decoders");

const stop = { hook_event_name: "Stop", last_assistant_message: " hola " };

describe("a hook's answer", () => {
    beforeEach(() => vi.clearAllMocks());

    it("is stored as the agent's text, keyed by when the hook ran", async () => {
        await storeHookReply({ id: "s-1", cli: "opencode" }, stop, 42n);
        expect(store).toHaveBeenCalledWith("s-1", [
            { vendorId: "reply:42", role: "agent", kind: "text", subject: "", ref: "", body: "hola", at: null }
        ]);
    });

    it("is read from Cursor's own event", () => {
        expect(hookReply({ hook_event_name: "AgentResponse", text: "done" })).toBe("done");
    });

    it("is left to the transcript of a tool that has a decoder", async () => {
        for (const cli of ["claude", "codex", "gemini", "polaris-native"])
            await storeHookReply({ id: "s-1", cli }, stop, 1n);
        expect(store).not.toHaveBeenCalled();
    });

    it("is nothing for a subagent's end, an empty turn or a shape it does not know", async () => {
        for (const payload of [
            { ...stop, hook_event_name: "SubagentStop" },
            { hook_event_name: "Stop", last_assistant_message: "" },
            { hook_event_name: "Stop", last_assistant_message: 7 },
            null
        ])
            await storeHookReply({ id: "s-1", cli: "qwen" }, payload, 1n);
        expect(store).not.toHaveBeenCalled();
    });

    it("is bounded", () => {
        const long = { ...stop, last_assistant_message: "x".repeat(MAX_TEXT_CHARS * 2) };
        expect(hookReply(long)).toHaveLength(MAX_TEXT_CHARS);
    });
});
