/**
 * The real CLIs that install without an account, in the session image, on the
 * scripts a session boots with: they install, report a version, and start
 * without a question nobody can answer. Claude Code also answers from the stub
 * model, in its interface and as root. No provider key is used.
 *
 * Needs Docker and `SESSION_IMAGE`; see .github/workflows/polar-code-e2e.yml.
 */

import * as core from "@polaris/core";
import { fileURLToPath } from "node:url";
import * as commands from "@/lib/agents/session-commands";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SESSION_ANSWERS_PROGRAM } from "@/lib/agents/session-answers";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";

const IMAGE = process.env.SESSION_IMAGE ?? "";
const NAME = "polaris-e2e-clis";
const PORT = 4011;
const STUB = `http://host.docker.internal:${PORT}`;
const PATH = "/home/node/.npm-global/bin:/home/node/.local/bin:/usr/local/bin:/usr/bin:/bin";
const KEY = "e2e-fixture-key-0123456789abcdefghij";

let stub: ChildProcess | null = null;

function sh(script: string, env: Record<string, string> = {}, user = "root"): string {
    const vars = Object.entries(env).flatMap(([name, value]) => ["-e", `${name}=${value}`]);
    return execFileSync("docker", ["exec", "-i", "-u", user, ...vars, NAME, "sh", "-s"], {
        windowsHide: true,
        input: `exec 2>&1\n${script}\n`,
        encoding: "utf8",
        timeout: 8 * 60_000,
        maxBuffer: 16 * 1024 * 1024
    });
}

const asNode = (script: string, env: Record<string, string> = {}): string =>
    sh(script, { HOME: "/home/node", PATH, ...env }, "node");

function put(path: string, text: string): void {
    sh(`mkdir -p "$(dirname ${path})" && printf %s ${Buffer.from(text).toString("base64")} | base64 -d > ${path}`);
}

/** The catalog's install, on the boot's own lines. */
function install(id: string): void {
    const cli = core.agentCliById(id)!;
    sh([commands.AGENT_ACCOUNT_SETUP, ...commands.INSTALL_AGENT].join("\n"), {
        POLARIS_RUNAS: "node",
        POLARIS_HOME: "/home/node",
        POLARIS_AGENT_BINARY: cli.binaries[0]!,
        POLARIS_AGENT_INSTALL: cli.install!
    });
}

/** The launch script in a terminal, as a session runs it. */
function open(id: string, command: string, env: Record<string, string>): void {
    const state = `/tmp/state-${id}`;
    const workdir = `/tmp/work-${id}`;
    put(`${state}/launch.sh`, commands.LAUNCH_SCRIPT);
    put(`${state}/session-answers.cjs`, SESSION_ANSWERS_PROGRAM);
    put(`${state}/settings.json`, "{}");
    put(`${state}/mcp.json`, '{"mcpServers":{}}');
    sh(`mkdir -p ${workdir} && chown -R node:node ${workdir} ${state} /home/node`);
    const vars = {
        HOME: "/home/node",
        PATH,
        LANG: "C.UTF-8",
        POLARIS_HOME: "/home/node",
        POLARIS_RUNAS: "node",
        POLARIS_AS_ROOT: "yes",
        POLARIS_STATE_DIR: state,
        POLARIS_WORKDIR: workdir,
        POLARIS_AGENT_BINARY: id,
        POLARIS_AGENT_COMMAND: command,
        POLARIS_AGENT_CONFIG: id === "claude" ? "claude" : "",
        ...env
    };
    const firstRun = commands.firstRunScript(core.agentCliById(id)!.firstRun);
    if (firstRun) asNode(firstRun, vars);
    sh(`tmux -L ${id} new-session -d -x 200 -y 50 "sh ${state}/launch.sh; sleep 600"`, vars);
}

const screen = (id: string): string => sh(`tmux -L ${id} capture-pane -p -S -200 -t 0`);

async function waitFor(id: string, done: (text: string) => boolean, ms = 90_000): Promise<string> {
    const until = Date.now() + ms;
    for (;;) {
        const text = screen(id);
        if (done(text)) return text;
        if (Date.now() > until) throw new Error(`${id} never got there; its screen:\n${text}`);
        await new Promise((resolve) => setTimeout(resolve, 1000));
    }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20_000));

beforeAll(() => {
    stub = spawn(process.execPath, [fileURLToPath(new URL("./stub/model-stub.mjs", import.meta.url))], {
        env: { ...process.env, E2E_STUB_PORT: String(PORT), E2E_STUB_LOG: "" },
        stdio: "inherit"
    });
    execFileSync("docker", [
        "run", "-d", "--name", NAME, "--add-host", "host.docker.internal:host-gateway", IMAGE, "sleep", "3600"
    ], { windowsHide: true });
});

afterAll(() => {
    stub?.kill();
    try {
        execFileSync("docker", ["rm", "-f", NAME], { windowsHide: true });
    } catch {
        // Never started.
    }
});

describe("the CLIs that install without an account", () => {
    it.each(["claude", "codex", "opencode", "gemini", "copilot", "qwen", "vibe"])("%s installs and reports its version", (id) => {
        install(id);
        const binary = core.agentCliById(id)!.binaries[0]!;
        expect(asNode(`timeout 60 ${binary} --version </dev/null`)).toMatch(/\d+\.\d+/);
    });

    it("Claude Code opens on its prompt with an API key, and answers", async () => {
        open("claude", "claude --dangerously-skip-permissions", { ANTHROPIC_API_KEY: KEY, ANTHROPIC_BASE_URL: STUB });
        await settle();
        const first = screen("claude");
        expect(first).not.toMatch(/use this API key|text style|Yes, I trust|Select login method/i);
        sh('tmux -L claude send-keys -t 0 -l "E2E-TUI hola" && sleep 1 && tmux -L claude send-keys -t 0 Enter');
        await waitFor("claude", (text) => text.includes("E2E-ACK E2E-TUI"));
    });

    it("Claude Code answers as root, without the flag it refuses there", () => {
        put("/tmp/state-root/launch.sh", commands.LAUNCH_SCRIPT);
        put("/tmp/state-root/settings.json", "{}");
        put("/tmp/state-root/mcp.json", '{"mcpServers":{}}');
        put("/tmp/state-root/turn", "E2E-ROOT hola");
        const said = sh("mkdir -p /tmp/work-root && timeout 120 sh /tmp/state-root/launch.sh --turn /tmp/state-root/turn", {
            HOME: "/root",
            PATH,
            POLARIS_AS_ROOT: "no",
            POLARIS_STATE_DIR: "/tmp/state-root",
            POLARIS_WORKDIR: "/tmp/work-root",
            POLARIS_AGENT_BINARY: "claude",
            POLARIS_AGENT_COMMAND: "claude --dangerously-skip-permissions",
            POLARIS_AGENT_HEADLESS: "-p",
            POLARIS_AGENT_CONFIG: "claude",
            ANTHROPIC_API_KEY: KEY,
            ANTHROPIC_BASE_URL: STUB
        });
        expect(said).toContain("so it asks before it acts");
        expect(said).toContain("E2E-ACK E2E-ROOT");
    });

    it("Codex does not stop to ask about the folder", async () => {
        put("/home/node/.codex/config.toml", `openai_base_url = "${STUB}/v1"\n`);
        sh("chown -R node:node /home/node/.codex");
        asNode(`printf %s ${KEY} | codex login --with-api-key`);
        open("codex", "codex -c check_for_update_on_startup=false", {});
        await settle();
        expect(screen("codex")).not.toMatch(/do you trust|sign in with/i);
    });

    it("Gemini CLI does not stop to ask how to sign in", async () => {
        open("gemini", "gemini", { GEMINI_API_KEY: KEY });
        await settle();
        const first = screen("gemini");
        expect(first).not.toMatch(/Existing API key detected|How would you like to authenticate|trust (the files in )?this folder/i);
        // What it does with a message typed at it is what a session lives on.
        sh('tmux -L gemini send-keys -t 0 -l "E2E-GEMINI-TYPED"');
        await waitFor("gemini", (text) => text.includes("E2E-GEMINI-TYPED"), 20_000);
    });
});
