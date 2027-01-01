import { createHash } from "node:crypto";
import * as pins from "@polaris/core/toolchain";
import { describe, expect, it } from "vitest";
import * as server from "@/lib/polar/claude-subscription/claude-agent";
import * as desktop from "../../../../../clients/desktop/src/main/claude-chat";
import { chatPrompt as desktopPrompt } from "../../../../../clients/desktop/src/main/runner/chat";
import { downloadsFor, matchesIntegrity, PLATFORM_PINS, serverPlatform } from "@/lib/polar/claude-subscription/server-runtime";

describe("the server runs Claude Code the way the desktop runner does", () => {
    const turn = {
        claudePath: "/opt/claude",
        cwd: "/tmp/turn",
        model: "opus",
        system: "Be brief.",
        effort: "high" as const,
        mcp: { url: "https://polaris.example/api/mcp", token: "pct_x" },
        env: { HOME: "/tmp/turn" }
    };

    it("hands the SDK the same options", () => {
        expect(server.claudeChatOptions(turn)).toEqual(desktop.claudeChatOptions(turn));
        expect(server.claudeChatOptions({ ...turn, model: null, effort: null, mcp: null })).toEqual(
            desktop.claudeChatOptions({ ...turn, model: null, effort: null, mcp: null })
        );
    });

    it("reads what the SDK streams the same way", () => {
        const messages = [
            { type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "Hi" } } },
            { type: "stream_event", event: { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "Hmm" } } },
            { type: "assistant", message: { content: [{ type: "text", text: "Hi" }, { type: "tool_use", id: "t1", name: "mcp__polaris__notes_list", input: { q: 1 } }] } },
            { type: "assistant", message: { content: [{ type: "text", text: "Unstreamed" }] } },
            { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: [{ type: "text", text: "ok" }], is_error: true }] } },
            { type: "assistant", parent_tool_use_id: "t1", message: { content: [{ type: "text", text: "subagent" }] } },
            { type: "result", subtype: "error_max_turns" },
            { type: "result", subtype: "error_during_execution" },
            { type: "result", subtype: "success", usage: { input_tokens: 3, output_tokens: 4 } }
        ];
        const a = { streamed: false };
        const b = { streamed: false };
        for (const message of messages) expect(server.mapClaudeMessage(message, a)).toEqual(desktop.mapClaudeMessage(message, b));
    });

    it("reads a refused request as an error, never as the answer", () => {
        const text = [{ type: "text", text: "Invalid API key. Please run /login" }];
        for (const [message, code] of [
            [{ type: "assistant", error: "authentication_failed", message: { content: text } }, "signed-out"],
            [{ type: "assistant", error: "rate_limit", message: { content: text } }, "rate-limited"],
            [{ type: "result", subtype: "success", is_error: true, api_error_status: 401, result: "API Error: 401" }, "signed-out"],
            [{ type: "result", subtype: "success", is_error: true, api_error_status: 404, result: "model not found" }, "failed"]
        ] as const) {
            expect(server.mapClaudeMessage(message, { streamed: false })).toEqual([{ kind: "error", code }]);
            expect(desktop.mapClaudeMessage(message, { streamed: false })).toEqual([{ kind: "error", code }]);
        }
    });

    it("names a failure with the same word and quotes history the same way", () => {
        for (const text of ["spawn claude ENOENT", "429 rate limit", "API Error: 401 Invalid bearer token", "boom"]) {
            expect(server.claudeFailureCode(new Error(text))).toBe(desktop.claudeFailureCode(new Error(text)));
        }
        const history = [
            { role: "user" as const, text: "a" },
            { role: "assistant" as const, text: "b" },
            { role: "user" as const, text: "c" }
        ];
        expect(server.chatPrompt(history)).toBe(desktopPrompt(history));
        expect(server.chatPrompt(history.slice(0, 1))).toBe(desktopPrompt(history.slice(0, 1)));
    });
});

describe("server-runtime", () => {
    it("pins the Claude Code binary for the SDK release the toolchain pins", () => {
        const version = pins.TOOLCHAIN_CLAUDE_AGENT_SDK.version;
        expect(Object.keys(PLATFORM_PINS[version] ?? {}).sort()).toEqual(["linux-arm64", "linux-x64"]);
        expect(downloadsFor("linux-x64")).toEqual([
            { name: "@anthropic-ai/claude-agent-sdk", url: pins.npmTarballUrl("@anthropic-ai/claude-agent-sdk", version), integrity: pins.TOOLCHAIN_CLAUDE_AGENT_SDK.integrity },
            {
                name: "@anthropic-ai/claude-agent-sdk-linux-x64",
                url: pins.npmTarballUrl("@anthropic-ai/claude-agent-sdk-linux-x64", version),
                integrity: PLATFORM_PINS[version]!["linux-x64"]
            }
        ]);
        expect(downloadsFor("linux-x64", { ...pins.TOOLCHAIN_CLAUDE_AGENT_SDK, version: "0.0.1" })).toBeNull();
    });

    it("serves glibc Linux on x64 and arm64 only", () => {
        expect(serverPlatform("linux", "x64", true)).toBe("linux-x64");
        expect(serverPlatform("linux", "arm64", true)).toBe("linux-arm64");
        expect(serverPlatform("linux", "x64", false)).toBeNull();
        expect(serverPlatform("win32", "x64", true)).toBeNull();
        expect(serverPlatform("darwin", "arm64", true)).toBeNull();
    });

    it("accepts a tarball only when it matches its pinned integrity", () => {
        const bytes = new TextEncoder().encode("package");
        const integrity = `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
        expect(matchesIntegrity(bytes, integrity)).toBe(true);
        expect(matchesIntegrity(new TextEncoder().encode("tampered"), integrity)).toBe(false);
        expect(matchesIntegrity(bytes, integrity.replace("sha512", "sha1"))).toBe(false);
    });
});
