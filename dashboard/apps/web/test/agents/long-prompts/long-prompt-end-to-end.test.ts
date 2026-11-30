/**
 * BUG-0135, end to end: a long pasted prompt - a box-drawing table, several
 * lines, accents and quotes, over 16 KiB - sent the three ways a Polar Code
 * turn reaches a container's agent, through the real `runInSession`, the real
 * pipe transport and the real shell commands, with only the host daemon's exec
 * stood in for. The stand-in holds a command to what `deploy_exec_run`
 * (`crates/polaris-hostd/src/handlers.rs`) accepts - 1-32 arguments, none over
 * 16384 bytes or holding a NUL, output cut at 16 KiB - and runs it in `sh`, so
 * what the agent's input ends up holding is compared byte for byte with what
 * was typed. Before the fix every one of these was refused by the daemon: the
 * Chat agent's pipe closed (read as its process dying), and a goal or a resume,
 * which send their text the same way, failed with it.
 */

import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync, spawnSync } from "node:child_process";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync, appendFileSync } from "node:fs";

/** Mirrors hostd's `deploy_exec_run` and `EXEC_RUN_MAX_OUTPUT`. */
const DAEMON = vi.hoisted(() => ({ argMax: 16_384, outputMax: 16 * 1024, env: {} as NodeJS.ProcessEnv, argv: [] as number[] }));

vi.mock("@polaris/db", () => ({ prisma: { agentSession: { findUnique: vi.fn(async () => null) } } }));
vi.mock("@/lib/agents/session-service", () => ({
    sessionPlacement: vi.fn(async () => ({
        id: "s1",
        place: "local",
        hostId: null,
        containerId: "c1",
        workdir: "/workspace",
        state: "working",
        cli: "claude",
        surface: "chat"
    })),
    SessionRefusal: class SessionRefusal extends Error {}
}));
vi.mock("@/lib/agents/session-ports", () => ({
    containerState: vi.fn(),
    withContainerPorts: vi.fn(async (_host: unknown, work: (ports: unknown) => unknown) =>
        work({
            runIn: async (_container: string, argv: readonly string[]) => {
                if (argv.length === 0 || argv.length > 32) throw new Error("host daemon: argv must have 1-32 elements");
                for (const arg of argv) {
                    const bytes = Buffer.byteLength(arg, "utf8");
                    DAEMON.argv.push(bytes);
                    if (bytes > DAEMON.argMax || arg.includes("\u0000"))
                        throw new Error("host daemon: argv element too long or contains a NUL");
                }
                // The command goes to `sh` on standard input rather than as
                // `-c`: Windows cuts a long argument to a child process, which
                // Linux does not. Its length was held to the daemon's above.
                if (argv[0] !== "sh" || argv[1] !== "-c") throw new Error("host daemon stand-in runs sh -c only");
                const ran = spawnSync("sh", ["-s"], { input: argv[2], env: DAEMON.env, windowsHide: true });
                const output = Buffer.concat([ran.stdout ?? Buffer.alloc(0), ran.stderr ?? Buffer.alloc(0)]);
                return { code: ran.status ?? -1, output: output.subarray(0, DAEMON.outputMax).toString("utf8") };
            }
        })
    )
}));
vi.mock("@/lib/agents/acp/session-drivers", () => ({ acpDriver: vi.fn(), closeAcpDriver: vi.fn() }));
vi.mock("@/lib/agents/session-live", () => ({ touchSession: vi.fn() }));
vi.mock("@/lib/agents/agent-readiness", () => ({ sessionCredentials: vi.fn(async () => []) }));

import * as commands from "@/lib/agents/session-commands";
import { runInSession } from "@/lib/agents/session-runtime";
import { pipeStream, shellPipe } from "@/lib/agents/acp/transport";
import { agentSessionPromptSchema, sanitizeAgentPrompt } from "@polaris/core";

const GENERATION = "1700000000000000000-42";

/** What the owner pasted: a box-drawing table of several KB, lines ending in LF
 *  and CRLF, Spanish accents, both kinds of quote, a backtick and a `$`. */
function pastedTable(bytes: number): string {
    const rows = [
        "\u250c\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u252c\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2510\n",
        "\u2502  Petici\u00f3n  \u2502  C\u00f3mo queda: \"a\u00f1o\" 'se\u00f1al'  \u2502\r\n",
        "\u251c\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u253c\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2524\n",
        "\u2502 recall >= 95% \u2502 FPR <= 1% `c\u00f3digo` $HOME \\n \u2502\n"
    ];
    let text = "OBJETIVO: la tabla entera, sin cortar.\n";
    for (let index = 0; Buffer.byteLength(text) < bytes; index++) text += rows[index % rows.length];
    return `${text}\u2514\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2518 fin`;
}

function hasSh(): boolean {
    try {
        execFileSync("sh", ["-c", "command -v base64 && command -v tail"], { windowsHide: true, stdio: "ignore" });
        return true;
    } catch {
        return false;
    }
}

/** A path `sh` opens on this machine: Git Bash takes `/c/...` for `C:\\...`. */
function shPath(path: string): string {
    return path.replace(/\\/g, "/").replace(/^([A-Za-z]):/, (_all, drive: string) => `/${drive.toLowerCase()}`);
}

/** A `tmux` that keeps what it is given, refusing a command over the 16 KiB
 *  its client sends its server in one message, as the real one does. */
const TMUX_STUB = [
    "#!/bin/sh",
    'd="$TMUX_STUB_DIR"',
    'case "$1" in',
    "  list-windows) exit 1 ;;",
    '  load-buffer) cat > "$d/buffer" ;;',
    '  set-buffer) shift 3; [ "$(printf %s "$1" | wc -c)" -gt 16000 ] && { echo "command too long" >&2; exit 1; }; printf %s "$1" > "$d/buffer" ;;',
    '  paste-buffer) cp "$d/buffer" "$d/pasted" ;;',
    "  *) exit 0 ;;",
    "esac"
].join("\n");

let root = "";
beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "polaris-long-e2e-"));
    const bin = join(root, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "tmux"), `${TMUX_STUB}\n`, { mode: 0o755 });
    const separator = process.platform === "win32" ? ";" : ":";
    DAEMON.env = { ...process.env, TMPDIR: shPath(root), TMUX_STUB_DIR: shPath(root), PATH: `${bin}${separator}${process.env.PATH ?? ""}` };
    DAEMON.argv = [];
});

describe.runIf(hasSh())("a long pasted prompt reaches a container's agent whole (BUG-0135)", () => {
    const text = pastedTable(24 * 1024);

    it("is a prompt the composer accepts, and longer than one daemon argument", () => {
        expect(agentSessionPromptSchema.safeParse({ sessionId: "6f1c2a52-58f2-4f8e-9d0e-3a0f0b0f0a11", text, attachments: [] }).success).toBe(true);
        expect(Buffer.byteLength(text)).toBeGreaterThan(16 * 1024);
        expect(text).toContain("\n");
        expect(text).toContain("\u2502");
    });

    it("Chat: the prompt frame goes down the agent's pipe whole, and the agent's answer comes back on the same pipe", async () => {
        const stateDir = shPath(root);
        mkdirSync(join(root, "acp"));
        writeFileSync(join(root, "acp", "generation"), GENERATION);
        writeFileSync(join(root, "acp", "in"), "");
        writeFileSync(join(root, "acp", "out"), "");
        const controller = new AbortController();
        const stream = pipeStream(
            shellPipe(stateDir, (command) => runInSession("s1", command)),
            { signal: controller.signal, sleep: (ms) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, 20))) }
        );
        const reader = stream.readable.getReader();
        const answer = reader.read();
        const frame = {
            jsonrpc: "2.0" as const,
            id: 7,
            method: "session/prompt",
            params: { sessionId: "s", prompt: [{ type: "text", text }] }
        };
        try {
            await stream.writable.getWriter().write(frame);

            const line = readFileSync(join(root, "acp", "in")).toString("utf8");
            expect(line.endsWith("\n")).toBe(true);
            const received = JSON.parse(line) as typeof frame;
            expect(Buffer.from(received.params.prompt[0]!.text, "utf8").equals(Buffer.from(text, "utf8"))).toBe(true);

            // The agent is still there to answer: the turn ends normally.
            appendFileSync(join(root, "acp", "out"), `${JSON.stringify({ jsonrpc: "2.0", id: 7, result: { stopReason: "end_turn" } })}\n`);
            const read = await answer;
            expect(read.done).toBe(false);
            expect(read.value).toMatchObject({ id: 7, result: { stopReason: "end_turn" } });
        } finally {
            controller.abort();
        }
        expect(Math.max(...DAEMON.argv)).toBeLessThanOrEqual(DAEMON.argMax);
    }, 60_000);

    it("Runner: the prompt is queued as one whole file", async () => {
        writeFileSync(join(root, commands.RUNNER_READY_FILE), "");
        const queued = await runInSession("s1", commands.queuePromptCommand(shPath(root), text));

        expect(queued.code).toBe(0);
        const files = readdirSync(join(root, "prompts"));
        expect(files).toHaveLength(1);
        expect(readFileSync(join(root, "prompts", files[0]!)).equals(Buffer.from(text, "utf8"))).toBe(true);
        // Nothing staged is left behind.
        expect(readdirSync(root).filter((name) => name.startsWith("polaris-cmd-"))).toEqual([]);
    }, 60_000);

    it("Terminal: the prompt is pasted whole", async () => {
        const pasted = await runInSession("s1", commands.pastePromptCommand(text));

        expect(pasted.code).toBe(0);
        expect(readFileSync(join(root, "pasted")).toString("utf8")).toBe(sanitizeAgentPrompt(text));
    }, 60_000);

    it("a command that fails after staging answers with its own exit code and output", async () => {
        const result = await runInSession("s1", `: ${"x".repeat(20_000)}\necho reached-the-end\nexit 9`);

        expect(result).toEqual({ code: 9, output: "reached-the-end\n" });
    }, 60_000);
});
