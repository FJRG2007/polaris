/**
 * Running an agent on the box Polaris itself runs on, without GitHub Actions.
 *
 * This is the execution that makes private repositories cheap: nothing is
 * scheduled by GitHub, so nothing is metered, and the repository needs no
 * workflow file at all. What it costs instead is that Polaris has to do the parts
 * a runner would otherwise do - fetch the code, fetch the runtime, and hold the
 * job.
 *
 * One run is one compose project of one container, the same shape a runner pool
 * uses on this machine and for the same reason: the web container reaches the box
 * only through polaris-hostd, which starts validated compose projects and
 * forwards a short allowlist of read calls. There is no shell on the host here,
 * and a run gets a container or it gets nothing.
 *
 * Two things ride in through the environment rather than the command line. A
 * container's command is readable by anything that can list processes on the box,
 * and both the clone credential and the run token are credentials.
 */

import { availableParallelism } from "node:os";
import { RUNNER_FENCE_WAIT } from "@polaris/core";
import { callbackRoute } from "@/lib/runners/callback-route";
import { appBaseUrl } from "@/lib/domain-service";
import { HostdPorts } from "@/lib/deploy/ports-hostd";
import * as scoping from "@/lib/github-installation-scope";
import { markRunStarted } from "@/lib/agents/agent-run-service";
import {
    START_TIMEOUT_MINUTES,
    START_TIMEOUT_MS,
    withDeadline
} from "@/lib/agents/session-start-deadline";
import { cloneAuthHeader } from "@/lib/github-service";
import { repositoryToken } from "@/lib/agents/repository-token";
import { linkedReadToken, linkedRepositories, runRepository } from "@/lib/agents/run-token";

/**
 * The image a run happens in.
 *
 * The full Node image rather than a slim one: the agent clones with git, fetches
 * its runtime with curl, and installs its own CLI with npm, and an image missing
 * any of those turns into an apt-get on every single run. It is pulled once and
 * cached by the engine after that.
 */
const IMAGE = "node:24";

/**
 * Tells the agent CLIs this is a sandbox. The run's container is root (the
 * image's default, and what setup scripts that install packages need), and
 * Claude Code refuses `--dangerously-skip-permissions` as root unless it is told
 * it is sandboxed - every server review died in its first second with "cannot be
 * used with root/sudo privileges". The container is that sandbox: thrown away
 * after one run, never restarted, its credentials unset before the agent starts.
 * The terminal sets the same variable for the same reason (`IS_SANDBOX` in
 * `clients/terminal/app/src/ai/agent_sdk/driver.rs`). docs/bugs BUG-0503.
 */
export const SANDBOX_ENV = { IS_SANDBOX: "1" } as const;

/** Stamped on every container a run starts, so the sweep finds them by label
 *  rather than by matching names it does not own. */
const LABEL_KEY = "polaris.agent-run";

/** How much of a container's log is read back at once, counted from its end. */
const MAX_LOG = 200_000;

/** How long the engine gets to say what state a container is in. */
const STATE_TIMEOUT_MS = 15 * 1000;

/** How long taking a run's container down may take. */
const STOP_TIMEOUT_MS = 60 * 1000;

/** On a run whose container was not up within `START_TIMEOUT_MS`. */
// i18n-ignore stored with the run and said in the reader's words by lib/agents/words.ts
export const RUN_START_TIMED_OUT = `The container for this run took more than ${START_TIMEOUT_MINUTES} minutes to come up, so Polaris stopped waiting.`;

/** The project, and therefore the container, one run gets. */
export function containerNameFor(runId: string): string {
    return `polaris-agent-${runId}`;
}

export interface StartServerRunInput {
    runId: string;
    /** Handed to the container once, through the environment. */
    runToken: string;
    repoId: string;
    repoFullName: string;
    prompt: string;
    /** The pull request the run is about, when it is about one. */
    prNumber?: number | null;
}

/**
 * Start the container a run happens in.
 *
 * Returns as soon as the container is up: the run reports its own progress
 * through the control plane from inside, and holding this call open for an hour
 * would tie a request to the length of a run. Refused, and the daemon's command
 * ended, when that takes longer than `START_TIMEOUT_MS`.
 */
/** What one run may take, so a burst of reviews cannot starve the machine the
 *  dashboard runs on. A CPU limit above the machine's own count is refused. */
const RUN_MEMORY_MB = 6144;
const RUN_CPUS = 2;

export async function startServerRun(input: StartServerRunInput): Promise<void> {
    const controller = new AbortController();
    await withDeadline(bringUp(input, controller.signal), START_TIMEOUT_MS, () => {
        const refusal = new Error(RUN_START_TIMED_OUT);
        controller.abort(refusal);
        return refusal;
    });
    await markRunStarted(input.runId, { containerId: containerNameFor(input.runId) });
}

async function bringUp(input: StartServerRunInput, signal: AbortSignal): Promise<void> {
    const repo = await runRepository(input.repoId);
    if (!repo) throw new Error("The run could not be started");
    const token = await repositoryToken(input.repoFullName, scoping.runPermissions(repo.push));
    const readToken = await linkedRepositories(repo)
        .then((linked) => linkedReadToken(input.repoFullName, linked))
        .catch((error) => {
            console.error(`[agent-run] linked repositories of ${input.repoFullName}:`, error);
            return null;
        });

    const apiUrl = (await appBaseUrl()).replace(/\/+$/, "");
    const name = containerNameFor(input.runId);
    const ports = new HostdPorts(signal);

    // Room for this one: a burst of runs ends faster than the clock sweeps them.
    const { reapLeftoverContainers } = await import("@/lib/agents/leftover-containers");
    await reapLeftoverContainers(new Date(), { only: "run", graceMs: 60_000 }).catch((error) =>
        console.error("polaris: could not clear finished runs:", error)
    );

    // The agent reads a stranger's pull request and holds a shell, so it is
    // fenced off from this machine and the LAN, Polaris's own address excepted.
    const callback = await callbackRoute(apiUrl);
    await ports.composeUp({
        project: name,
        services: [
            {
                name,
                image: IMAGE,
                env: {
                    POLARIS_API_URL: apiUrl,
                    POLARIS_RUN_ID: input.runId,
                    ...SANDBOX_ENV,
                    // The pull request's status comment is written from here
                    // (`run-status-comment`), so the run does not post a failure
                    // comment of its own beside it. An issue run has no such
                    // comment and keeps its own.
                    ...(input.prNumber ? { POLARIS_STATUS_COMMENT: "1" } : {}),
                    // The runtime reads its inputs the way a GitHub Action does, so
                    // one entrypoint serves all three executions. The prompt carries
                    // a pull request's body, line breaks and all, and the host daemon
                    // refuses any environment value holding a control character, so
                    // it travels encoded and the boot script turns it back.
                    INPUT_PROMPT_B64: encodePrompt(input.prompt),
                    // What the run authenticates its callbacks with. It arrives as
                    // INPUT_TOKEN because that is the first place the runtime looks
                    // for the credential it presents to its control plane, which on
                    // a GitHub-scheduled job is the job's own token. This is the
                    // whole reason the command below is a fixed script and the
                    // credentials are environment: a command line is readable.
                    INPUT_TOKEN: input.runToken,
                    GIT_AUTH_HEADER: cloneAuthHeader(token) ?? "",
                    GITHUB_REPOSITORY: input.repoFullName,
                    // The runtime's git tooling reads this for pushes; it is the
                    // same installation token the clone uses.
                    GH_TOKEN: token,
                    ...(readToken ? { POLARIS_LINKED_READ_TOKEN: readToken } : {})
                },
                ports: [],
                volumes: [],
                labels: { [LABEL_KEY]: input.runId },
                command: ["sh", "-c", `${RUNNER_FENCE_WAIT}; ${BOOT}`],
                networks: [],
                fenced: true,
                fenceAllow: callback.allow,
                extraHosts: callback.hosts,
                // Never restarted. A run exists once; bringing it back would replay
                // whatever it had already done with a token that no longer works.
                restart: "no",
                cpus: Math.min(RUN_CPUS, availableParallelism()),
                memoryMb: RUN_MEMORY_MB
            }
        ],
        volumes: [],
        networks: []
    });
}

/**
 * What the container does.
 *
 * Fixed rather than assembled per run, so nothing from a repository name or a
 * prompt is ever interpolated into a shell. Every value it needs is read from the
 * environment, and the credentials are unset before the agent starts so the
 * process it runs cannot read them back out of its own environment.
 */
/** The prompt as the container's environment can hold it. */
export function encodePrompt(prompt: string): string {
    return Buffer.from(prompt, "utf8").toString("base64");
}

export const BOOT = [
    "set -eu",
    // Decoded before anything else runs, so the runtime finds INPUT_PROMPT where
    // a GitHub Action would put it. Command substitution drops trailing line
    // breaks, which a prompt does not need.
    'INPUT_PROMPT=$(printf %s "$INPUT_PROMPT_B64" | base64 -d)',
    "export INPUT_PROMPT",
    "unset INPUT_PROMPT_B64",
    // The clone credential goes to git through a config value read from the
    // environment, never as part of the URL, which would put it in the reflog and
    // in every error message git prints.
    'git clone --depth 1 -c http.extraHeader="$GIT_AUTH_HEADER" "https://github.com/$GITHUB_REPOSITORY.git" /workspace',
    "cd /workspace",
    // The runtime comes from the instance the run reports to, and its digest is
    // checked before it is executed.
    'curl -fsSL --retry 3 -D /tmp/headers -o /tmp/agent.mjs "$POLARIS_API_URL/api/agents/runtime/bundle"',
    'expected=$(awk \'tolower($1) == "x-content-sha256:" { print $2 }\' /tmp/headers | tr -d "\\r")',
    'actual=$(sha256sum /tmp/agent.mjs | cut -d " " -f 1)',
    '[ -n "$expected" ] && [ "$expected" = "$actual" ] || { echo "runtime digest mismatch"; exit 1; }',
    // The clone is done, so the credential that did it goes away before the agent
    // starts. GH_TOKEN stays: the agent's own git and GitHub tools need it.
    "unset GIT_AUTH_HEADER",
    "exec node /tmp/agent.mjs"
    // One line: the host daemon refuses a command argument holding a line break,
    // and a remote server's compose file folds one into a space.
].join("; ");

/** A container's log as it may be shown: the runtime's `::add-mask::` lines
 *  carry the very secrets they ask a GitHub runner to hide, and nothing hides
 *  them here, so they are dropped, and anything shaped like a GitHub token is
 *  blanked in what is left. */
export function redactRunLog(text: string): string {
    return text
        .split("\n")
        .filter((line) => !line.includes("::add-mask::"))
        .join("\n")
        .replace(/\b(gh[pousr]_[A-Za-z0-9_.-]{8,}|github_pat_[A-Za-z0-9_]{8,})/g, "[redacted]");
}

/** A log's lines as the runtime printed them: they arrive with the engine's
 *  timestamp in front and may carry color. */
function plainLines(log: string): string[] {
    return log.split("\n").map((line) =>
        line
            .replace(/\x1b\[[0-9;]*m/g, "")
            .replace(/^\S*\d{4}-\d{2}-\d{2}T[\d:.]+Z\s+/, "")
            .trim()
    );
}

/** Whether a stopped run's log shows it finished its work: the runtime prints
 *  "Task complete." only on the paths that delivered a result, and its
 *  entrypoint prints "::error::run failed" for anything that failed after. */
export function finishedCleanly(log: string): boolean {
    const lines = plainLines(log);
    const completed = lines.some((line) => /(^|\s)Task complete\.$/.test(line));
    return completed && !lines.some((line) => line.startsWith("::error::run failed"));
}

/** The last error a run's log marks as one, or null when it marks none. */
export function markedErrorOf(log: string): string | null {
    const lines = plainLines(redactRunLog(log)).reverse();
    const marked = lines.find((line) => line.startsWith("::error::"));
    return marked?.replace("::error::", "").slice(0, 300) || null;
}

/** The last line a run's log says went wrong, for a run that died before it
 *  could report. */
export function lastErrorOf(log: string): string | null {
    const last = plainLines(redactRunLog(log)).reverse().find(Boolean);
    return markedErrorOf(log) ?? last?.slice(0, 300) ?? null;
}

/** What the container has printed so far. Polled by the run screen while a run is
 *  in flight; the same call answers after it ends, which is what makes a finished
 *  run's log readable at all. */
export async function serverRunLog(runId: string): Promise<string> {
    const ports = new HostdPorts();
    let collected = "";
    let truncated = false;
    await ports
        .logs(
            containerNameFor(runId),
            (chunk) => {
                collected += chunk.toString("utf8");
                if (collected.length <= MAX_LOG) return;
                collected = collected.slice(-MAX_LOG);
                truncated = true;
            },
            { tail: 2000 }
        )
        .catch(() => undefined);
    if (!truncated) return redactRunLog(collected);
    const firstBreak = collected.indexOf("\n");
    return firstBreak === -1 ? "" : redactRunLog(collected.slice(firstBreak + 1));
}

/** What the engine says of a run's container, or null when it did not answer. */
export async function serverRunState(
    runId: string
): Promise<"running" | "stopped" | "gone" | null> {
    return withDeadline(
        new HostdPorts().containerState(containerNameFor(runId)),
        STATE_TIMEOUT_MS,
        () => new Error("The engine did not answer in time")
    ).catch(() => null);
}

/** Stop a run and take its container with it. */
export async function stopServerRun(runId: string): Promise<void> {
    await new HostdPorts(AbortSignal.timeout(STOP_TIMEOUT_MS))
        .composeDown(containerNameFor(runId))
        .catch(() => undefined);
}
