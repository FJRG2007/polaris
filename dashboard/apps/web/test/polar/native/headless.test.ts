import { describe, expect, it } from "vitest";
import { TranscriptWriter } from "@/lib/polar/native/transcript";
import { initMessage, resultMessage, transcriptMessage } from "@/lib/polar/native/headless";

const SESSION = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";

function lines(write: (writer: TranscriptWriter) => void, sidechain = false): string[] {
    const out: string[] = [];
    write(new TranscriptWriter(SESSION, () => "/work", (line) => out.push(line), sidechain));
    return out;
}

describe("native headless output", () => {
    it("maps the transcript to Claude Code's assistant and user messages, without echoing the prompt", () => {
        const written = lines((writer) => {
            writer.user("Fix the build");
            writer.assistant([{ type: "text", text: "Running the tests." }, { type: "tool_use", id: "call-1", name: "Bash", input: { command: "npm test" } }], "anthropic/claude-sonnet-4-5");
            writer.toolResults([{ type: "tool_result", tool_use_id: "call-1", content: "1 failed", is_error: true }]);
            writer.interrupted();
            writer.compacted("summary");
        });
        const messages = written.map((line) => transcriptMessage(line, SESSION)).filter(Boolean) as Record<string, any>[];
        expect(messages.map((message) => message.type)).toEqual(["assistant", "user"]);
        expect(messages[0]).toMatchObject({ session_id: SESSION, parent_tool_use_id: null });
        expect(messages[0]!.message.content[1]).toEqual({ type: "tool_use", id: "call-1", name: "Bash", input: { command: "npm test" } });
        expect(messages[1]!.message.content[0]).toMatchObject({ type: "tool_result", tool_use_id: "call-1", is_error: true });
    });

    it("leaves a subagent's sidechain and anything unreadable out", () => {
        const side = lines((writer) => writer.assistant([{ type: "text", text: "inside" }], "m"), true);
        expect(transcriptMessage(side[0]!, SESSION)).toBeNull();
        expect(transcriptMessage("not json", SESSION)).toBeNull();
    });

    it("opens with init and closes with a result whose subtype says how the turn ended", () => {
        expect(initMessage({ sessionId: SESSION, cwd: "/work", model: "m", tools: ["Read"], mcpServers: ["github"], permissionMode: "default" })).toMatchObject({
            type: "system",
            subtype: "init",
            session_id: SESSION,
            tools: ["Read"],
            mcp_servers: [{ name: "github", status: "connected" }]
        });
        const done = { text: "Fixed.", interrupted: false, stepLimit: false, steps: 3 };
        expect(resultMessage({ sessionId: SESSION, durationMs: 12.4, turn: done })).toMatchObject({
            type: "result",
            subtype: "success",
            is_error: false,
            result: "Fixed.",
            num_turns: 3,
            duration_ms: 12,
            session_id: SESSION
        });
        expect(resultMessage({ sessionId: SESSION, durationMs: 0, turn: { ...done, stepLimit: true } })).toMatchObject({ subtype: "error_max_turns", is_error: true });
        expect(resultMessage({ sessionId: SESSION, durationMs: 0, turn: { ...done, interrupted: true } })).toMatchObject({ subtype: "error_during_execution" });
        expect(resultMessage({ sessionId: SESSION, durationMs: 0, error: "no key" })).toMatchObject({ subtype: "error_during_execution", errors: ["no key"], is_error: true });
    });
});
