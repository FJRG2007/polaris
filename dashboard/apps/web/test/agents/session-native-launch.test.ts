// @vitest-environment node
/**
 * Starting a Polar Code session on Polaris's own agent (`polaris-native`):
 * the launch variables the boot hands it and the agent reads back, the boot's
 * fetch of the bundle, the launch line the runner and the interface run, and
 * the commands that steer it mid-session. The container itself is not
 * exercised here (no Docker on this machine): the shell pieces are run as
 * they are, against a temporary folder.
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as core from "@polaris/core";
import { describe, expect, it, vi } from "vitest";

vi.mock("@polaris/db", () => ({ prisma: {}, Prisma: {} }));

const { guardEnv, sizingBoot, sizingEnv } = await import("@/lib/agents/session-runtime");
const { nativeLaunchEnv, nativeModelId, NATIVE_AUTOMATIC_MODEL } = await import("@/lib/agents/native-launch");
const { readLaunchEnv, launchEnvSchema } = await import("@/lib/polar/native/launch");
const { parseArgs, rememberConversation } = await import("@/lib/polar/native/main");
const commands = await import("@/lib/agents/session-commands");
const { NATIVE_BUNDLE_ROUTE } = await import("@/lib/polar/native/bundle");
const { nextHookSeq } = await import("@/lib/polar/native/hooks");

const TOKEN = "Zt3x9QmJ0vK2pLs8RwYb4NcEaUdHfGiO1kM5nT7qV6w";

/** What every session's boot sets under the agent's own names, beside the
 *  native variables (`bootEnv`). */
function bootShared(sizing: { workflowSize: string | null; maxConcurrentAgents: number | null } | null) {
    return {
        POLARIS_WORKDIR: "/home/node/.polaris/repos/acme/web",
        POLARIS_STATE_DIR: "/session/polaris",
        POLARIS_BRANCH: "polaris/fix-login",
        ...sizingEnv(sizingBoot(core.NATIVE_AGENT_CLI, sizing))
    };
}

const input = {
    baseUrl: "https://polaris.example/",
    sessionId: "6f1c1b0e-5a7d-4c55-9a43-1f8f0c2a9d11",
    token: TOKEN,
    modelChoice: { provider: "anthropic", model: "claude-sonnet-5-5" },
    effort: "high",
    place: "local" as const,
    repoFullName: "acme/web"
};

describe("the native agent's launch variables", () => {
    it("names every variable the agent reads, passes the daemon's guard, and reads back whole", () => {
        const env = guardEnv({ ...bootShared({ workflowSize: "small", maxConcurrentAgents: 6 }), ...nativeLaunchEnv(input) });
        const read = readLaunchEnv(env);
        expect(read).toEqual({
            config: {
                POLARIS_URL: "https://polaris.example",
                POLARIS_SESSION_ID: input.sessionId,
                POLARIS_SESSION_TOKEN: TOKEN,
                POLARIS_MODEL: "anthropic/claude-sonnet-5-5",
                POLARIS_WORKDIR: "/home/node/.polaris/repos/acme/web",
                POLARIS_PLACE: "container",
                POLARIS_BRANCH: "polaris/fix-login",
                POLARIS_REPOSITORY: "acme/web",
                POLARIS_STATE_DIR: "/session/polaris",
                POLARIS_WORKFLOW_SIZE: "small",
                POLARIS_MAX_AGENTS: 6,
                POLARIS_EFFORT: "high"
            }
        });
        // Every name the schema knows is set, except the transcript, which is
        // one file per conversation under the agent's home on purpose.
        const set = new Set(Object.keys(env));
        const missing = Object.keys(launchEnvSchema.shape).filter((name) => !set.has(name));
        expect(missing).toEqual(["POLARIS_TRANSCRIPT"]);
        for (const value of Object.values(env)) expect(core.hasControlCharacter(value)).toBe(false);
    });

    it("reads a workspace, no model, no effort and default sizing as the agent's own defaults", () => {
        const env = guardEnv({
            ...bootShared(null),
            ...nativeLaunchEnv({ ...input, modelChoice: null, effort: null, repoFullName: "", place: "host" })
        });
        const read = readLaunchEnv(env);
        expect("config" in read).toBe(true);
        if (!("config" in read)) return;
        expect(read.config.POLARIS_MODEL).toBe(NATIVE_AUTOMATIC_MODEL);
        expect(read.config.POLARIS_EFFORT).toBeUndefined();
        expect(read.config.POLARIS_WORKFLOW_SIZE).toBeUndefined();
        expect(read.config.POLARIS_MAX_AGENTS).toBeUndefined();
        expect(read.config.POLARIS_REPOSITORY).toBe("");
        expect(read.config.POLARIS_PLACE).toBe("container");
    });

    it("drops an effort the agent does not take rather than failing the start", () => {
        expect(nativeLaunchEnv({ ...input, effort: "turbo" }).POLARIS_EFFORT).toBe("");
    });

    it("points the boot at this Polaris's bundle", () => {
        expect(nativeLaunchEnv(input).POLARIS_NATIVE_BUNDLE).toBe(`https://polaris.example${NATIVE_BUNDLE_ROUTE}`);
    });

    it("names the model as the compatible API routes it", () => {
        expect(nativeModelId({ provider: "openai", model: "gpt-5" })).toBe("openai/gpt-5");
        expect(nativeModelId({ provider: "openrouter", model: "openrouter/qwen/qwen3" })).toBe("openrouter/qwen/qwen3");
        expect(nativeModelId({ provider: "", model: "claude-opus-5-5" })).toBe("claude-opus-5-5");
        expect(nativeModelId({ provider: "anthropic", model: "default" })).toBe("auto");
        expect(nativeModelId(null)).toBe("auto");
    });
});

describe("the native agent in the session catalog", () => {
    const native = core.agentCliById(core.NATIVE_AGENT_CLI)!;

    it("is a session engine, and not a tool the agent screens find or sign in", () => {
        expect(core.isKnownAgentCli(core.NATIVE_AGENT_CLI)).toBe(true);
        expect(core.AGENT_CLIS.some((cli) => cli.id === core.NATIVE_AGENT_CLI)).toBe(false);
        expect(native.credentials).toEqual([]);
        expect(native.install).toBeNull();
        expect(native.observe).toBe("hooks");
    });

    it("runs each prompt as a turn and reopens its conversation as Claude Code does", () => {
        expect(native.headless).toEqual(["-p"]);
        expect(core.agentResumeStyle(core.NATIVE_AGENT_CLI)).toBe("flag");
        expect(core.agentEffortArgs(core.NATIVE_AGENT_CLI, "xhigh")).toEqual(["--effort", "xhigh"]);
        expect(core.takesPermissionMode(core.NATIVE_AGENT_CLI)).toBe(true);
        expect(core.permissionModeArgs(core.NATIVE_AGENT_CLI, "edits")).toEqual(["--permission-mode", "acceptEdits"]);
        expect(core.MODEL_CHOICE_AGENT_CLIS).toContain(core.NATIVE_AGENT_CLI);
    });

    it("may be started with a Polar model, which a plain CLI may not", () => {
        const parsed = core.startAgentSessionSchema.safeParse({
            repoId: "6f1c1b0e-5a7d-4c55-9a43-1f8f0c2a9d12",
            cli: core.NATIVE_AGENT_CLI,
            place: "local",
            title: "Fix the login",
            modelChoice: { provider: "openrouter", model: "qwen/qwen3-coder" }
        });
        expect(parsed.success).toBe(true);
    });

    it("takes every word the session's launch line can carry", () => {
        const line = [
            "--dangerously-skip-permissions",
            "--effort",
            "high",
            "-p",
            "--resume",
            "5f2c-a1_b",
            "--permission-mode",
            "plan",
            "--model",
            "openai/gpt-5",
            "--effort",
            "low",
            "--append-system-prompt",
            "This machine has passwordless sudo."
        ];
        expect(parseArgs(line)).toMatchObject({
            oneTurn: true,
            resume: "5f2c-a1_b",
            mode: "plan",
            model: "openai/gpt-5",
            effort: "low",
            appendSystemPrompt: "This machine has passwordless sudo."
        });
        expect(parseArgs(["--dangerously-skip-permissions"])).toMatchObject({ mode: "bypassPermissions" });
        expect(parseArgs(["--permission-mode", "default", "--allow-dangerously-skip-permissions"])).toMatchObject({ mode: "default" });
        expect(parseArgs(["--append-system-prompt", ""])).toHaveProperty("error");
    });
});

describe("the boot's fetch of the agent", () => {
    const script = commands.INSTALL_NATIVE.join("\n");

    /** Runs the block with a stand-in `curl` serving `body` with `digest`,
     *  and a `node` that is only there to be found. */
    function install(body: string | null, digest: string | null, extra: Record<string, string> = {}) {
        const root = mkdtempSync(join(tmpdir(), "polaris-native-"));
        const bin = join(root, "bin");
        const state = join(root, "state");
        mkdirSync(bin);
        mkdirSync(state);
        const curl = [
            "#!/bin/sh",
            'h=""; o=""',
            'while [ $# -gt 0 ]; do case "$1" in -D) h="$2"; shift 2 ;; -o) o="$2"; shift 2 ;; *) shift ;; esac; done',
            body === null ? "exit 22" : `printf '%s' '${body}' > "$o"`,
            digest === null ? 'printf "HTTP/1.1 200 OK\\r\\n\\r\\n" > "$h"' : `printf "HTTP/1.1 200 OK\\r\\nx-content-sha256: ${digest}\\r\\n\\r\\n" > "$h"`
        ].join("\n");
        writeFileSync(join(bin, "curl"), curl);
        writeFileSync(join(bin, "node"), "#!/bin/sh\nexit 0\n");
        chmodSync(join(bin, "curl"), 0o755);
        chmodSync(join(bin, "node"), 0o755);
        const result = spawnSync("/bin/sh", ["-c", `${script}\nprintf 'PATH=%s\\n' "$PATH"`], {
            encoding: "utf8",
            env: {
                PATH: `${bin}:/usr/bin:/bin`,
                POLARIS_STATE_DIR: state,
                POLARIS_AS_ROOT: "",
                POLARIS_NATIVE_BUNDLE: "https://polaris.example/api/agents/native/bundle",
                ...extra
            }
        });
        return { result, state };
    }

    const sha = (text: string) => createHash("sha256").update(text).digest("hex");

    it.runIf(process.platform !== "win32")("installs a bundle whose digest matches, behind a launcher first on the PATH", () => {
        const body = "console.log(1)";
        const { result, state } = install(body, sha(body));
        expect(result.stdout).toContain("polaris: the Polaris agent is ready");
        expect(readFileSync(join(state, "polaris-agent.mjs"), "utf8")).toBe(body);
        expect(readFileSync(join(state, "bin", "polaris-agent"), "utf8")).toBe(
            `#!/bin/sh\nexec node "${join(state, "polaris-agent.mjs")}" "$@"\n`
        );
        expect(result.stdout).toContain(`PATH=${join(state, "bin")}:`);
        expect(existsSync(join(state, "polaris-agent.mjs.headers"))).toBe(false);
    });

    it.runIf(process.platform !== "win32")("refuses a bundle that did not arrive whole, or came with no digest", () => {
        const wrong = install("console.log(1)", sha("something else"));
        expect(wrong.result.stdout).toContain("polaris: the Polaris agent did not arrive whole");
        expect(existsSync(join(wrong.state, "polaris-agent.mjs"))).toBe(false);
        expect(existsSync(join(wrong.state, "bin", "polaris-agent"))).toBe(false);
        const unsigned = install("console.log(1)", null);
        expect(existsSync(join(unsigned.state, "polaris-agent.mjs"))).toBe(false);
    });

    it.runIf(process.platform !== "win32")("says so when this Polaris could not be reached", () => {
        const { result, state } = install(null, null);
        expect(result.status).toBe(0);
        expect(result.stdout).toContain("polaris: could not fetch the Polaris agent from this Polaris");
        expect(existsSync(join(state, "polaris-agent.mjs.part"))).toBe(false);
    });

    it.runIf(process.platform !== "win32")("does nothing for any other tool", () => {
        const { result, state } = install("x", sha("x"), { POLARIS_NATIVE_BUNDLE: "" });
        expect(result.stdout).not.toContain("polaris:");
        expect(existsSync(join(state, "bin", "polaris-agent"))).toBe(false);
    });

    it("runs before the agent is required, so the check finds it", () => {
        const setup = commands.SESSION_SETUP;
        const at = setup.indexOf('if [ -n "$POLARIS_NATIVE_BUNDLE" ]; then');
        expect(at).toBeGreaterThan(0);
        expect(at).toBeLessThan(setup.indexOf('command -v "$POLARIS_AGENT_BINARY" >/dev/null 2>&1 || {'));
    });
});

describe("the native agent's launch line", () => {
    /** Runs the launch script with a stand-in agent that prints its words. */
    function launch(args: string[], files: Record<string, string> = {}) {
        const root = mkdtempSync(join(tmpdir(), "polaris-launch-"));
        const state = join(root, "state");
        const work = join(root, "work");
        mkdirSync(state);
        mkdirSync(work);
        for (const [name, contents] of Object.entries(files)) writeFileSync(join(state, name), contents);
        writeFileSync(join(state, "launch.sh"), commands.LAUNCH_SCRIPT);
        writeFileSync(join(state, "turn.txt"), "Fix the login");
        return spawnSync("/bin/sh", [join(state, "launch.sh"), ...args.map((arg) => arg.replace("<state>", state))], {
            encoding: "utf8",
            env: {
                PATH: "/usr/bin:/bin",
                TMPDIR: root,
                POLARIS_STATE_DIR: state,
                POLARIS_WORKDIR: work,
                POLARIS_AS_ROOT: "",
                POLARIS_AGENT_CONFIG: "native",
                POLARIS_AGENT_BINARY: "polaris-agent",
                POLARIS_AGENT_COMMAND: "printf %s\\\\n polaris-agent --dangerously-skip-permissions --effort high",
                POLARIS_AGENT_HEADLESS: "-p",
                POLARIS_AGENT_RESUME: "flag",
                POLARIS_PREVIEW_BASE: "/api/agents/preview/x/sig",
                POLARIS_AGENT_POLICY_PATH: "",
                POLARIS_HOME: ""
            }
        });
    }

    it.runIf(process.platform !== "win32")("runs a turn on the conversation its id file names, with what changed since the boot last", () => {
        const result = launch(["--turn", "<state>/turn.txt"], {
            "agent-session-id": "5f2c-a1_b",
            "permission-mode": "plan",
            model: "openai/gpt-5",
            effort: "low"
        });
        const words = result.stdout.trim().split("\n");
        expect(words.slice(0, 4)).toEqual(["polaris-agent", "--dangerously-skip-permissions", "--effort", "high"]);
        const after = words.slice(4);
        expect(after).toEqual([
            "-p",
            "--resume",
            "5f2c-a1_b",
            "--permission-mode",
            "plan",
            "--model",
            "openai/gpt-5",
            "--effort",
            "low",
            "--append-system-prompt",
            commands.PREVIEW_PROMPT.replace("${POLARIS_PREVIEW_BASE}", "/api/agents/preview/x/sig")
        ]);
        // What the agent would be handed parses as one command line.
        expect(parseArgs(words.slice(1))).toMatchObject({ oneTurn: true, mode: "plan", model: "openai/gpt-5", effort: "low" });
        // Never Claude Code's own settings or MCP flags, which it does not take.
        expect(result.stdout).not.toContain("--settings");
        expect(result.stdout).not.toContain("--mcp-config");
    });

    it.runIf(process.platform !== "win32")("ignores a state file that is not a mode, a model or a level", () => {
        const result = launch([""], { "permission-mode": "yolo", model: "a b;c", effort: "turbo" });
        expect(result.stdout).not.toContain("--permission-mode");
        expect(result.stdout).not.toContain("--model");
        expect(result.stdout.trim().split("\n").filter((word) => word === "--effort")).toHaveLength(1);
    });
});

describe("steering a native session", () => {
    it("switches the mode with the agent's own command, never Claude Code's Shift+Tab", () => {
        const command = commands.nativeModeCommand("/session/polaris", "acceptEdits");
        expect(command).toContain('printf %s acceptEdits > "/session/polaris/permission-mode"');
        expect(command).toContain("'/config mode=acceptEdits'");
        expect(command).not.toContain("BTab");
        expect(() => commands.nativeModeCommand("/session/polaris", "plan; rm -rf /")).toThrow();
    });

    it("keeps the conversation id where the runner and a restart read it", () => {
        const state = mkdtempSync(join(tmpdir(), "polaris-state-"));
        rememberConversation(state, "/home/node", "8a2d0f6e-1111-4c1e-9b0a-2b5d3c4e5f60");
        expect(readFileSync(join(state, "agent-session-id"), "utf8")).toBe("8a2d0f6e-1111-4c1e-9b0a-2b5d3c4e5f60");
        // Nothing for a session without a state folder, or an id that is not one.
        expect(() => rememberConversation(undefined, "/home/node", "x")).not.toThrow();
        rememberConversation(state, "/home/node", "../escape");
        expect(readFileSync(join(state, "agent-session-id"), "utf8")).toBe("8a2d0f6e-1111-4c1e-9b0a-2b5d3c4e5f60");
    });
});

describe("the order of a native session's events", () => {
    it("sends wall-clock nanoseconds, as a CLI's hook script does, so a later turn's process is never stale", () => {
        const first = nextHookSeq(0n, 1_764_000_000_000);
        expect(first).toBe(1_764_000_000_000_000_000n);
        expect(core.parseHookSequence(String(first))).toBe(first);
        // A second process starts from nothing and still sorts after the first.
        expect(nextHookSeq(0n, 1_764_000_060_000) > first).toBe(true);
    });

    it("never goes backwards within a process, even when the clock does", () => {
        const last = 1_764_000_000_000_000_000n;
        expect(nextHookSeq(last, 1_764_000_000_000)).toBe(last + 1n);
        expect(nextHookSeq(last, 1_700_000_000_000)).toBe(last + 1n);
    });
});
