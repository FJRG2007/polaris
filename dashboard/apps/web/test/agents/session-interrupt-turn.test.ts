/**
 * Stop on a session whose turns run without the agent's interface: the
 * command the dashboard sends (`interruptTurnCommand`), run for real against a
 * process tree shaped like the runner's, with `tmux` and `ps` stood in for.
 *
 * The bug this guards (BUG-0137): the turn ran under `su -c`, a session of
 * its own, so a Ctrl-C typed into the runner's window never reached the agent
 * and Stop did nothing. The stop now signals the turn's processes directly.
 */

import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import * as commands from "@/lib/agents/session-commands";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";

const dirs: string[] = [];
const panes: ChildProcess[] = [];
afterEach(() => {
    for (const pane of panes.splice(0)) pane.kill("SIGKILL");
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A state directory with a runner, and a `bin` holding the stand-ins. */
function session({ interfaceOpen = false } = {}) {
    const root = mkdtempSync(join(tmpdir(), "polaris-stop-")).replace(/\\/g, "/");
    dirs.push(root);
    const state = `${root}/state`;
    const bin = `${root}/bin`;
    mkdirSync(`${state}/prompts`, { recursive: true });
    mkdirSync(bin);
    writeFileSync(`${state}/${commands.RUNNER_READY_FILE}`, "");
    writeFileSync(`${state}/hook.sh`, `cat >> "${root}/hooks"\n`);
    const windows = [commands.RUNNER_WINDOW, ...(interfaceOpen ? [commands.INTERFACE_WINDOW] : [])];
    writeFileSync(
        `${bin}/tmux`,
        [
            "#!/bin/sh",
            'case "$1" in',
            `  list-windows) printf '%s\\n' ${windows.join(" ")} ;;`,
            `  list-panes) cat "${root}/pane.pid" 2>/dev/null ;;`,
            `  send-keys) echo "$*" >> "${root}/keys" ;;`,
            "esac",
            ""
        ].join("\n")
    );
    // `ps -o pid= --ppid N`, answered from /proc like procps does.
    writeFileSync(
        `${bin}/ps`,
        [
            "#!/bin/sh",
            'parent="$4"',
            // Git Bash reads /proc slowly; its own ps answers the same question.
            'if [ "$(uname -o 2>/dev/null)" = Msys ]; then /usr/bin/ps -e | awk -v want="$parent" "NR > 1 && \\$2 == want { print \\$1 }"; exit 0; fi',
            "cat /proc/[0-9]*/status 2>/dev/null | awk -v want=\"$parent\" '/^Pid:/{p=$2} /^PPid:/{ if ($2 == want) print p }'",
            ""
        ].join("\n")
    );
    spawnSync("chmod", ["+x", `${bin}/tmux`, `${bin}/ps`], { windowsHide: true });
    return { root, state, bin };
}

/**
 * The runner's pane: it runs one turn through `launch.sh --turn`, clears the
 * turn when it ends, and stays up, as the runner does. `agent` is what the
 * turn runs.
 */
async function runTurn(where: ReturnType<typeof session>, agent: string, beside = ""): Promise<void> {
    writeFileSync(`${where.state}/launch.sh`, `${agent}\n`);
    writeFileSync(`${where.state}/turn.txt`, "Fix the form");
    const pane = spawn(
        "sh",
        [
            "-c",
            `echo $$ > "${where.root}/pane.pid"; trap 'echo stopped' INT; ${beside} sh "${where.state}/launch.sh" --turn "${where.state}/turn.txt"; rm -f "${where.state}/turn.txt"; echo up > "${where.root}/runner"; sleep 60`
        ],
        { windowsHide: true, stdio: "ignore" }
    );
    panes.push(pane);
    // Up once the agent itself is running.
    for (let i = 0; i < 100 && !existsSync(`${where.root}/agent.up`); i++) await sleep(50);
}

function stop(where: ReturnType<typeof session>): { code: number; ms: number } {
    const began = Date.now();
    const result = spawnSync("sh", ["-s"], {
        input: commands.interruptTurnCommand(where.state),
        encoding: "utf8",
        env: { ...process.env, PATH: `${where.bin}:${process.env.PATH ?? ""}` }
    });
    return { code: result.status ?? -1, ms: Date.now() - began };
}

describe("Stop on a runner's turn", () => {
    it("ends a turn that stops on the interrupt, without going through the terminal", async () => {
        const where = session();
        await runTurn(
            where,
            `sh -c 'trap ": > ${where.root}/agent.int; exit 130" INT; : > "${where.root}/agent.up"; while :; do sleep 0.1; done'`
        );
        expect(existsSync(`${where.root}/agent.up`)).toBe(true);
        const { code } = stop(where);
        expect(code).toBe(0);
        expect(existsSync(`${where.state}/turn.txt`)).toBe(false);
        expect(existsSync(`${where.state}/interrupted`)).toBe(true);
        // Ended by the interrupt itself, as Ctrl-C ends it, not by what follows.
        expect(existsSync(`${where.root}/agent.int`)).toBe(true);
        // The runner itself is left up for the next prompt.
        for (let i = 0; i < 40 && !existsSync(`${where.root}/runner`); i++) await sleep(50);
        expect(existsSync(`${where.root}/runner`)).toBe(true);
        expect(existsSync(`${where.root}/keys`)).toBe(false);
    }, 90_000);

    it("ends a turn that ignores the interrupt, on the signals after it", async () => {
        const where = session();
        await runTurn(where, `sh -c 'trap "" INT; : > "${where.root}/agent.up"; while :; do sleep 0.1; done'`);
        const { code } = stop(where);
        expect(code).toBe(0);
        expect(existsSync(`${where.state}/turn.txt`)).toBe(false);
    }, 90_000);

    it("signals only the turn: a process beside it in the runner's pane keeps running", async () => {
        const where = session();
        // Started by the pane itself, not by the turn: whatever else the container runs.
        const beside = `sh -c 'trap "" INT; echo $$ > "${where.root}/beside.pid"; while :; do sleep 0.1; done' &`;
        await runTurn(where, `sh -c 'trap "" INT; : > "${where.root}/agent.up"; while :; do sleep 0.1; done'`, beside);
        const { code } = stop(where);
        expect(code).toBe(0);
        expect(existsSync(`${where.state}/turn.txt`)).toBe(false);
        const pid = readFileSync(`${where.root}/beside.pid`, "utf8").trim();
        const alive = spawnSync("sh", ["-c", `kill -0 ${pid}`], { windowsHide: true });
        expect(alive.status).toBe(0);
        spawnSync("sh", ["-c", `kill -9 ${pid}`], { windowsHide: true });
    }, 90_000);

    it("settles a session that shows a turn with none running", () => {
        const where = session();
        expect(stop(where).code).toBe(commands.NOT_INTERRUPTED.noTurn);
        expect(readFileSync(`${where.root}/hooks`, "utf8")).toContain('"hook_event_name":"Stop"');
    });

    it("leaves a queued prompt's session as it is", () => {
        const where = session();
        writeFileSync(`${where.state}/prompts/0001`, "next");
        expect(stop(where).code).toBe(commands.NOT_INTERRUPTED.noTurn);
        expect(existsSync(`${where.root}/hooks`)).toBe(false);
    });

    it("travels to the container as one exec step, never staged", () => {
        const stop = commands.interruptTurnCommand(`${commands.SESSION_ROOT}/polaris`);
        expect(commands.stagedCommands(stop, "stop-token-1")).toEqual([stop]);
    });

    it("stops the agent's own interface with its Escape while it is open", () => {
        const where = session({ interfaceOpen: true });
        expect(stop(where).code).toBe(0);
        expect(readFileSync(`${where.root}/keys`, "utf8")).toContain(`${commands.INTERFACE_WINDOW} Escape`);
    });
});
