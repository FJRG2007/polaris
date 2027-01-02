import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { hookScript } from "@/lib/agents/session-hooks";
import {
    ACP_LAUNCH_SCRIPT,
    ACP_READ_BYTES,
    ACP_WINDOW,
    ACP_WRITE_BYTES,
    acpLaunchCommand,
    acpReadCommand,
    acpSignalCommand,
    acpWriteCommand,
    CLAUDE_CHAT_SCRIPT,
    conversationHandBackCommand,
    HAND_BACK_INTERACTIVE,
    parseAcpRead,
    terminalAgentStopCommand
} from "@/lib/agents/acp/pipe-commands";
import * as commands from "@/lib/agents/session-commands";
import { CAPTURE_BYTES, INTERFACE_WINDOW, RUNNER_READY_FILE, RUNNER_WINDOW, interruptTurnCommand } from "@/lib/agents/session-commands";

const STATE = "/session/polaris";

function decoded(command: string, file: string): string {
    const match = new RegExp(`printf %s ([A-Za-z0-9+/=]+) \\| base64 -d > "\\$a/${file}"`).exec(command);
    expect(match).not.toBeNull();
    return Buffer.from(match![1]!, "base64").toString("utf8");
}

describe("acpLaunchCommand", () => {
    it("writes the launch script and the quoted argv, then opens the window", () => {
        const command = acpLaunchCommand(STATE, ["npx", "it's", "--flag=$HOME"]);
        expect(decoded(command, "launch.sh")).toBe(ACP_LAUNCH_SCRIPT);
        expect(decoded(command, "argv")).toBe("'npx' 'it'\\''s' '--flag=$HOME'");
        expect(command).toContain(`-n ${ACP_WINDOW}`);
        // The old generation goes before the window is replaced.
        expect(command.indexOf('rm -f "$a/generation"')).toBeLessThan(command.indexOf("tmux kill-window"));
    });

    it("writes the script Claude Code runs through in Chat beside it", () => {
        const command = acpLaunchCommand(STATE, ["agent"]);
        expect(decoded(command, "claude-chat.sh")).toBe(CLAUDE_CHAT_SCRIPT);
        expect(command).toContain('chmod 0755 "$a/claude-chat.sh"');
    });

    // The adapter starts Claude Code itself and passes neither `--settings` nor
    // `--mcp-config`: in Chat a repository's rules were not checked, and the
    // agent had none of Polaris's tools.
    it.runIf(hasSh())("gives Claude Code in Chat the session's rules, tools and words", () => {
        const dir = mkdtempSync(join(tmpdir(), "polaris-claude-chat-"));
        const claude = join(dir, "claude");
        writeFileSync(
            claude,
            '#!/bin/sh\necho "chat=$POLARIS_HOOK_CHAT"\nfor a in "$@"; do echo "$a"; done\n'
        );
        chmodSync(claude, 0o755);
        const script = join(dir, "claude-chat.sh");
        writeFileSync(script, CLAUDE_CHAT_SCRIPT);
        writeFileSync(join(dir, "settings.json"), "{}");
        writeFileSync(join(dir, "mcp.json"), "{}");
        writeFileSync(join(dir, "git-identity"), "");
        const run = (...args: string[]) =>
            execFileSync("sh", [script, ...args], {
                encoding: "utf8",
                env: { ...process.env, POLARIS_STATE_DIR: dir, POLARIS_CLAUDE_BIN: claude }
            })
                .trim()
                .split("\n");

        // A hook script from before Chat was told apart would record each step twice.
        writeFileSync(join(dir, "hook.sh"), "curl https://x/events");
        expect(run("--input-format", "stream-json")).not.toContain("--settings");
        // Unless it holds the repository's rules, which come first.
        writeFileSync(join(dir, "hook.sh"), "curl https://x/permission?guard=1");
        expect(run("--input-format", "stream-json")).toContain("--settings");

        writeFileSync(join(dir, "hook.sh"), hookScript("https://x/events", "token"));
        const said = run("--input-format", "stream-json", "--resume", "a b");
        expect(said[0]).toBe("chat=1");
        expect(said).toContain("a b");
        expect(said[said.indexOf("--settings") + 1]).toBe(`${dir}/settings.json`);
        expect(said[said.indexOf("--mcp-config") + 1]).toBe(`${dir}/mcp.json`);
        expect(said).toContain("--append-system-prompt");
        // Anything that is not a conversation goes through untouched.
        expect(run("--version")).toEqual(["chat=", "--version"]);
        rmSync(dir, { recursive: true, force: true });
    });

    it("refuses an empty, unprintable or overlong launch line", () => {
        expect(() => acpLaunchCommand(STATE, [])).toThrow();
        expect(() => acpLaunchCommand(STATE, ["agent", "a\nb"])).toThrow();
        expect(() => acpLaunchCommand(STATE, ["agent", ""])).toThrow();
        expect(() => acpLaunchCommand(STATE, ["x".repeat(5000)])).toThrow();
        expect(() => acpLaunchCommand(STATE, Array.from({ length: 65 }, () => "a"))).toThrow();
    });

    it("drops root and clears what the setup cleared, as the interface window does", () => {
        expect(ACP_LAUNCH_SCRIPT).toContain('su -p "$POLARIS_RUNAS"');
        expect(ACP_LAUNCH_SCRIPT).toContain("unset GIT_AUTH_HEADER");
        expect(ACP_LAUNCH_SCRIPT).toContain('printf %s "$rc" > "$a/rc"');
    });

    // Session b4dc374a on lirio-0 (2026-11-18): the window's environment is
    // root's, `su -p` kept HOME=/root, and npx died on EACCES under /root/.npm
    // before the adapter started, so Chat never answered.
    it.runIf(hasSh())("runs the agent in its own home, not root's", () => {
        const home = mkdtempSync(join(tmpdir(), "polaris-acp-home-"));
        const lines = ACP_LAUNCH_SCRIPT.split("\n");
        const before = lines.indexOf('a="$POLARIS_STATE_DIR/acp"');
        expect(before).toBeGreaterThan(0);
        const prefix = [...lines.slice(0, before), 'printf "%s|%s|%s" "$HOME" "$NPM_CONFIG_PREFIX" "$PATH"'].join("\n");
        const output = execFileSync("sh", ["-c", prefix], {
            encoding: "utf8",
            env: { ...process.env, HOME: "/root", POLARIS_HOME: shPath(home), POLARIS_STATE_DIR: shPath(home) }
        });
        const [seenHome, prefixDir, path] = output.split("|");
        expect(seenHome).toBe(shPath(home));
        expect(prefixDir).toBe(`${shPath(home)}/.npm-global`);
        expect(path!.startsWith(`${shPath(home)}/.local/bin:${shPath(home)}/.npm-global/bin:`)).toBe(true);
    });

    // BUG-0074, session 6879e6dd (2026-11-28): Enigma's turn-end hook denied a
    // Chat reply that asked the person which speakers they would buy, and the
    // person saw a second answer arguing with the hook.
    it.runIf(hasSh())("hands the chat agent's hooks the marker that stands Enigma's turn-end check down", () => {
        const home = mkdtempSync(join(tmpdir(), "polaris-acp-gate-"));
        const lines = ACP_LAUNCH_SCRIPT.split("\n");
        const before = lines.indexOf('a="$POLARIS_STATE_DIR/acp"');
        // A child process, as the adapter, Claude and its hook each are: only an
        // exported value reaches the hook.
        const prefix = [...lines.slice(0, before), `sh -c 'printf %s "\${ENIGMA_GATE-unset}"'`].join("\n");
        const env: NodeJS.ProcessEnv = { ...process.env, POLARIS_HOME: shPath(home), POLARIS_STATE_DIR: shPath(home) };
        delete env.ENIGMA_GATE;
        expect(execFileSync("sh", ["-c", prefix], { windowsHide: true, encoding: "utf8", env })).toBe("1");
    });

    it("leaves the terminal's agent, and every Code session, to Enigma's turn-end check", () => {
        for (const script of [
            commands.LAUNCH_SCRIPT,
            commands.RUNNER_SCRIPT,
            commands.INTERFACE_SCRIPT,
            commands.RELAUNCH_SCRIPT,
            commands.LAUNCH_AGENT,
            commands.SESSION_SETUP,
            commands.SESSION_BOOT,
            commands.SESSION_BOOT_FOR_HOST
        ])
            expect([script].flat().join("\n")).not.toContain("ENIGMA_GATE");
    });
});

function hasSh(): boolean {
    try {
        execFileSync("sh", ["-c", "command -v base64"], { stdio: "ignore" });
        return true;
    } catch {
        return false;
    }
}

/** A path sh can open on this machine: Git Bash takes `/c/...` for `C:\\...`. */
function shPath(path: string): string {
    return path.replace(/\\/g, "/").replace(/^([A-Za-z]):/, (_all, drive: string) => `/${drive.toLowerCase()}`);
}

describe("acpReadCommand", () => {
    it("reads after the offset, bounded under what a command answers", () => {
        const command = acpReadCommand(STATE, 99);
        expect(command).toContain("tail -c +100");
        expect(command).toContain(`head -c ${ACP_READ_BYTES}`);
        expect(Math.ceil(ACP_READ_BYTES / 3) * 4).toBeLessThan(CAPTURE_BYTES);
    });
});

describe("acpWriteCommand", () => {
    it("writes only to the generation it was given", () => {
        const command = acpWriteCommand(STATE, "17-1", new TextEncoder().encode('{"a":1}\n'));
        expect(command).toContain("= '17-1' ]");
        expect(command).toContain(Buffer.from('{"a":1}\n').toString("base64"));
    });

    it("refuses more than one write carries", () => {
        expect(() => acpWriteCommand(STATE, "17-1", new Uint8Array(ACP_WRITE_BYTES + 1))).toThrow();
        // A full write is one command the host daemon accepts: it refuses an
        // argument over 16384 bytes, and a refused write was a lost prompt
        // (BUG-0136).
        const full = acpWriteCommand(STATE, "1700000000000000000-42", new Uint8Array(ACP_WRITE_BYTES).fill(0xe2));
        expect(Buffer.byteLength(full)).toBeLessThanOrEqual(commands.EXEC_ARG_MAX_BYTES);
    });
});

describe("parseAcpRead", () => {
    it("reads the generation, a running agent and its bytes", () => {
        const data = Buffer.from('{"jsonrpc":"2.0"}\n').toString("base64");
        const read = parseAcpRead(`1700000000000000000-42\n-\n${data}\n`);
        expect(read?.generation).toBe("1700000000000000000-42");
        expect(read?.exitCode).toBeNull();
        expect(Buffer.from(read!.bytes).toString("utf8")).toBe('{"jsonrpc":"2.0"}\n');
    });

    it("reads an exited agent with nothing left", () => {
        expect(parseAcpRead("17-1\r\n0\r\n\r\n")).toMatchObject({ exitCode: 0, bytes: new Uint8Array() });
    });

    it("refuses anything else", () => {
        expect(parseAcpRead("")).toBeNull();
        expect(parseAcpRead("not a generation\n-\n")).toBeNull();
        expect(parseAcpRead("17-1\nmaybe\n")).toBeNull();
        expect(parseAcpRead("17-1\n-\n***\n")).toBeNull();
    });
});

describe("terminalAgentStopCommand", () => {
    const command = terminalAgentStopCommand(STATE);

    it("stops a runner's turn the way Stop does, then closes the interface window", () => {
        const runner = command.indexOf(`[ -f "${STATE}/${RUNNER_READY_FILE}" ]`);
        const stop = command.indexOf(`(\n${interruptTurnCommand(STATE)}\n)`);
        const closed = command.indexOf(`kill-window -t 'polaris-agent:${INTERFACE_WINDOW}'`);
        const done = command.indexOf("  exit 0\nfi");
        expect(runner).toBeGreaterThanOrEqual(0);
        // The same stop as Stop's, in a subshell so its own exit skips nothing after it.
        expect(runner).toBeLessThan(stop);
        expect(stop).toBeLessThan(closed);
        // A runner session never reaches the process sweep.
        expect(closed).toBeLessThan(done);
        expect(done).toBeLessThan(command.indexOf("kill -TERM"));
    });

    it("ends the processes under the main window, never the protocol agent's", () => {
        expect(command).toContain(`grep -v '^${ACP_WINDOW} '`);
        expect(command).toContain('case "$p" in ""|*[!0-9]*) exit 0 ;; esac');
        expect(command).toContain('kill -TERM $kids');
        expect(command).not.toContain("kill -TERM $p");
    });
});

describe("acpSignalCommand", () => {
    it("signals every process under the protocol agent's window, never the window's own script", () => {
        const command = acpSignalCommand("INT");
        expect(command).toContain(`tmux list-panes -t 'polaris-agent:${ACP_WINDOW}'`);
        expect(command).toContain('case "$p" in ""|*[!0-9]*) exit 0 ;; esac');
        expect(command).toContain("kill -INT $kids");
        expect(command).not.toContain("kill -INT $p");
        expect(command).not.toContain("kill-window");
    });

    it("escalates with the signal it is given, in the session it is given", () => {
        const command = acpSignalCommand("TERM", "other");
        expect(command).toContain(`tmux list-panes -t 'other:${ACP_WINDOW}'`);
        expect(command).toContain("kill -TERM $kids");
        expect(command).not.toContain("kill -INT");
    });

    it.skipIf(!hasSh())("is a script sh reads, and does nothing where the window is gone", () => {
        execFileSync("sh", ["-n", "-c", acpSignalCommand("INT")]);
        // No tmux server, or no such window: an empty pane id ends it quietly.
        const output = execFileSync("sh", ["-c", acpSignalCommand("TERM", "polaris-test-none")], { encoding: "utf8" });
        expect(output).toBe("");
    });
});

describe("conversationHandBackCommand", () => {
    it("writes the id where the runner reads it, and tells an interactive terminal apart", () => {
        const command = conversationHandBackCommand(STATE, "abc-123_X");
        expect(command.indexOf(`exit ${HAND_BACK_INTERACTIVE}`)).toBeLessThan(command.indexOf("agent-session-id"));
        expect(command).toContain(`printf %s 'abc-123_X' > "${STATE}/agent-session-id"`);
    });

    it("refuses an id that is not one a launch line may read", () => {
        expect(() => conversationHandBackCommand(STATE, "a; rm -rf /")).toThrow();
        expect(() => conversationHandBackCommand(STATE, "")).toThrow();
    });
});
