/**
 * BUG-0136: a long prompt (15-20 KB, box-drawing tables, accents, quotes) was
 * refused by the host daemon before it reached the agent, because every
 * command to a container is one argument and the daemon refuses one over
 * 16384 bytes. These run the real shell commands in `sh`, so what the agent's
 * input file holds at the end is compared byte for byte with what was sent.
 */

import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it, vi } from "vitest";
import { runStaged } from "@/lib/agents/session-exec";
import * as commands from "@/lib/agents/session-commands";
import { execFileSync, spawnSync } from "node:child_process";
import { pipeStream, shellPipe } from "@/lib/agents/acp/transport";
import { acpReadCommand, ACP_WRITE_BYTES } from "@/lib/agents/acp/pipe-commands";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";

const GENERATION = "1700000000000000000-42";

/** About `bytes` of what the owner pastes: a box-drawing table, Spanish
 *  accents, quotes of both kinds, lines ending in LF and in CRLF. */
function longPrompt(bytes: number): string {
    const rows = [
        "\u250c\u2500\u2500\u2500\u2500\u2500\u252c\u2500\u2500\u2500\u2500\u2500\u2510\n",
        "\u2502  Petici\u00f3n   \u2502  C\u00f3mo queda: \"a\u00f1o\" 'se\u00f1al' \u2502\r\n",
        "\u251c\u2500\u2500\u2500\u2500\u2500\u253c\u2500\u2500\u2500\u2500\u2500\u2524\n",
        "OBJETIVO: detector propio, recall >= 95% y FPR <= 1% `c\u00f3digo` $HOME \\n\r\n"
    ];
    let text = "";
    for (let index = 0; Buffer.byteLength(text) < bytes; index++) text += rows[index % rows.length];
    return `${text}\u2514\u2500\u2518 fin`;
}

function hasSh(): boolean {
    try {
        execFileSync("sh", ["-c", "command -v base64"], { windowsHide: true, stdio: "ignore" });
        return true;
    } catch {
        return false;
    }
}

/** A path sh can open on this machine: Git Bash takes `/c/...` for `C:\\...`. */
function shPath(path: string): string {
    return path.replace(/\\/g, "/").replace(/^([A-Za-z]):/, (_all, drive: string) => `/${drive.toLowerCase()}`);
}

/** Runs a command the way the daemon would: refused over its argument cap. */
function daemonRun(env: NodeJS.ProcessEnv) {
    const seen: number[] = [];
    const run = async (command: string) => {
        const bytes = Buffer.byteLength(command, "utf8");
        seen.push(bytes);
        if (bytes > commands.EXEC_ARG_MAX_BYTES) throw new Error("argv element too long or contains a NUL");
        // On standard input rather than as `-c`: Windows cuts a long argument
        // to a child at about 8 KiB, which Linux does not. The cap the daemon
        // holds a command to is checked above.
        const result = spawnSync("sh", ["-s"], { input: command, encoding: "utf8", env, windowsHide: true });
        return { code: result.status ?? -1, output: `${result.stdout}${result.stderr}` };
    };
    return { run, seen };
}

describe.runIf(hasSh())("a long prompt reaches the agent byte for byte", () => {
    it("writes a 200 KB prompt frame through the pipe in commands the daemon accepts", async () => {
        const root = mkdtempSync(join(tmpdir(), "polaris-long-acp-"));
        const stateDir = shPath(root);
        mkdirSync(join(root, "acp"));
        writeFileSync(join(root, "acp", "generation"), GENERATION);
        writeFileSync(join(root, "acp", "in"), "");
        const { run, seen } = daemonRun(process.env);
        const io = shellPipe(stateDir, async (command) =>
            // The agent says nothing back here; only the read that pins the
            // generation is answered, the way an idle agent answers.
            command === acpReadCommand(stateDir, 0) ? { code: 0, output: `${GENERATION}\n-\n\n` } : run(command)
        );
        const controller = new AbortController();
        const stream = pipeStream(io, { signal: controller.signal, sleep: () => Promise.resolve() });
        const reader = stream.readable.getReader();
        void reader.read().catch(() => undefined);
        const text = longPrompt(200 * 1024);
        const frame = {
            jsonrpc: "2.0" as const,
            id: 7,
            method: "session/prompt",
            params: { sessionId: "s", prompt: [{ type: "text", text }] }
        };
        const writer = stream.writable.getWriter();
        await writer.write(frame);
        controller.abort();

        const written = readFileSync(join(root, "acp", "in"));
        const line = written.toString("utf8");
        expect(line.endsWith("\n")).toBe(true);
        const received = JSON.parse(line) as typeof frame;
        expect(received.params.prompt[0]!.text).toBe(text);
        expect(received.params.prompt[0]!.text).toContain("\r\n");
        expect(Buffer.from(received.params.prompt[0]!.text, "utf8").equals(Buffer.from(text, "utf8"))).toBe(true);
        const writes = seen.filter((bytes) => bytes > 200);
        expect(writes.length).toBeGreaterThan(Math.floor(written.byteLength / ACP_WRITE_BYTES));
        expect(Math.max(...seen)).toBeLessThanOrEqual(commands.EXEC_ARG_MAX_BYTES);
    }, 60_000);

    it("stages a command over the daemon's cap and answers with its own exit code", async () => {
        const root = mkdtempSync(join(tmpdir(), "polaris-long-stage-"));
        const out = shPath(join(root, "queued"));
        const text = longPrompt(200 * 1024);
        const command = `printf %s ${Buffer.from(text, "utf8").toString("base64")} | base64 -d > "${out}"\necho staged-ran\nexit 7`;
        expect(Buffer.byteLength(command)).toBeGreaterThan(commands.EXEC_ARG_MAX_BYTES);
        const env = { ...process.env, TMPDIR: shPath(root) };
        const { run, seen } = daemonRun(env);
        const ports = { runIn: (_container: string, argv: readonly string[]) => run(argv[2]!) };

        const result = await runStaged(ports, "c1", command);

        expect(result.code).toBe(7);
        expect(result.output).toContain("staged-ran");
        expect(readFileSync(join(root, "queued")).equals(Buffer.from(text, "utf8"))).toBe(true);
        expect(Math.max(...seen)).toBeLessThanOrEqual(commands.EXEC_ARG_MAX_BYTES);
        // Nothing of the staged command is left behind.
        expect(readdirSync(root).filter((name) => name.startsWith("polaris-cmd-"))).toEqual([]);
    }, 60_000);

    it("queues a long runner prompt and pastes a long terminal prompt in commands the daemon accepts", () => {
        const text = longPrompt(200 * 1024);
        for (const command of [
            commands.queuePromptCommand("/session/polaris", text),
            commands.pastePromptCommand(text)
        ]) {
            const steps = commands.stagedCommands(command, "token-0123456789");
            expect(steps.length).toBeGreaterThan(1);
            for (const step of steps) expect(Buffer.byteLength(step)).toBeLessThanOrEqual(commands.EXEC_ARG_MAX_BYTES);
        }
    });
});

describe("stagedCommands", () => {
    it("leaves a command that fits as it is", () => {
        expect(commands.stagedCommands("echo hi", "token-0123456789")).toEqual(["echo hi"]);
        const edge = "x".repeat(commands.EXEC_ARG_MAX_BYTES);
        expect(commands.stagedCommands(edge, "token-0123456789")).toEqual([edge]);
    });

    it("refuses a token that is not a plain name", () => {
        expect(() => commands.stagedCommands("x".repeat(20_000), "$(rm -rf /)")).toThrow();
    });
});

describe("runStaged", () => {
    it("cleans up and fails when a piece is refused", async () => {
        const runIn = vi
            .fn()
            .mockResolvedValueOnce({ code: 0, output: "" })
            .mockResolvedValueOnce({ code: 1, output: "disk full" })
            .mockResolvedValue({ code: 0, output: "" });
        await expect(runStaged({ runIn }, "c1", `echo ${"x".repeat(40_000)}`)).rejects.toThrow(
            "could not be written"
        );
        const last = runIn.mock.calls.at(-1)![1] as string[];
        expect(last[2]).toMatch(/^rm -f "\$\{TMPDIR:-\/tmp\}\/polaris-cmd-[0-9a-f]{24}"/);
    });
});
