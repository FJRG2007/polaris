/**
 * What `@polaris/core` names in English for the Agents app, in the reader's words.
 *
 * Core keeps a label and a note for every execution place, trigger, run state and
 * policy, because the service and the model's own instructions read them too.
 * The screens say them through the `agents` catalog instead, keyed by the same
 * ids: `labels.<group>.<id>`, with a dotted or underscored id written in camel
 * case. An id core adds before the catalog has words for it shows as core names it.
 */

import {
    AGENT_EXECUTION_LABELS,
    AGENT_EXECUTION_NOTES,
    AGENT_GATE_MODE_LABELS,
    AGENT_GATE_MODE_NOTES,
    AGENT_PUSH_POLICY_LABELS,
    AGENT_PUSH_POLICY_NOTES,
    AGENT_RUN_STATE_LABELS,
    AGENT_SESSION_PLACE_LABELS,
    AGENT_SESSION_STATE_LABELS,
    AGENT_SHELL_POLICY_LABELS,
    AGENT_SHELL_POLICY_NOTES,
    AGENT_TRIGGER_LABELS,
    AGENT_TRIGGER_NOTES,
    shownSessionState,
    type AgentSessionState
} from "@polaris/core";
import type { NamespaceKey, NamespaceTranslator } from "@/lib/i18n/types";

/** Every group of words, with the English core holds for it. */
export const AGENT_WORD_GROUPS = {
    execution: AGENT_EXECUTION_LABELS,
    executionNote: AGENT_EXECUTION_NOTES,
    trigger: AGENT_TRIGGER_LABELS,
    triggerNote: AGENT_TRIGGER_NOTES,
    runState: AGENT_RUN_STATE_LABELS,
    pushPolicy: AGENT_PUSH_POLICY_LABELS,
    pushPolicyNote: AGENT_PUSH_POLICY_NOTES,
    shellPolicy: AGENT_SHELL_POLICY_LABELS,
    shellPolicyNote: AGENT_SHELL_POLICY_NOTES,
    gateMode: AGENT_GATE_MODE_LABELS,
    gateModeNote: AGENT_GATE_MODE_NOTES,
    sessionState: AGENT_SESSION_STATE_LABELS,
    sessionPlace: AGENT_SESSION_PLACE_LABELS
} as const;

export type AgentWordGroup = keyof typeof AGENT_WORD_GROUPS;

/** `pr.review_requested` -> `prReviewRequested`, the form the catalog keys take. */
function keyOf(id: string): string {
    return id.replace(/[._-](\w)/g, (_, letter: string) => letter.toUpperCase());
}

/** What one id of a group is called, in the reader's words. */
export function agentWord(
    t: NamespaceTranslator<"agents">,
    group: AgentWordGroup,
    id: string
): string {
    const english: Readonly<Record<string, string>> = AGENT_WORD_GROUPS[group];
    if (!Object.hasOwn(english, id)) return id;
    return t(`labels.${group}.${keyOf(id)}` as NamespaceKey<"agents">);
}

/**
 * A sentence the agent services or the shared schemas wrote in English, in the
 * reader's words: a refusal, a run's reason for stopping, a repository's
 * problem. Matched exactly, or by its shape for one that names an account, a
 * number or a status. Anything else - GitHub's own answer, what a program
 * printed - passes through.
 */
const EXACT: Readonly<Record<string, NamespaceKey<"agents">>> = {
    "Canceled before it started.": "text.queueCancelled",
    "This server signs in as root, and Claude Code does not skip its permission checks as root, so it asks before it acts. Answer it here.":
        "text.rootAsks",
    // Why a review failed, as `publicRunReason` words it.
    "The model provider refused the request because of a rate limit.": "text.reviewRateLimited",
    "The model provider refused the key or sign-in the review uses.": "text.reviewKeyRefused",
    "The model account has no credit or budget left.": "text.reviewOutOfCredit",
    "The configured model is not available to this account.": "text.reviewModelUnavailable",
    "The keys the review needs were not available to it.": "text.reviewNoKeys",
    "The change is too large for the model to read.": "text.reviewTooLarge",
    "The agent stopped responding.": "text.reviewHung",
    "The model provider was unavailable.": "text.reviewProviderDown",
    // The spelling runs finished before the catalogs moved to US English were stored with.
    "Cancelled before it started.": "text.queueCancelled",
    "The agent could not reopen this conversation, so it was given a summary of it.":
        "text.resumeSummary",
    "Polaris could not write the earlier conversation into this session. The agent was given a summary of it.":
        "text.handoffFileFailed",
    "The agent is still on the last message. Stop it or wait for it to finish.": "text.acpBusy",
    "This agent has no such mode in Chat.": "text.acpNoMode",
    "The agent exited as soon as it started.": "text.acpExited",
    "The agent did not start in time.": "text.acpSlow",
    "This agent's version here is too old for Chat. Use Terminal for this session.":
        "text.acpTooOld",
    "This agent cannot be used in Chat here.": "text.acpUnavailable",
    "The agent stopped before it answered.": "text.acpTurnFailed",
    "The agent declined to carry on.": "text.acpRefused",
    "That task is not waiting on a decision.": "text.runGateGone",
    "That question has been answered.": "text.runAnswered",
    "No question with that id in this run.": "text.runAnswered",
    "That task is not one of several variants.": "text.runNotVariant",
    "The session ended before it reported.": "text.runSessionEnded",
    "Rejected at its gate.": "text.runRejected",
    "The run was canceled.": "text.runCancelled",
    // The spelling runs finished before the catalogs moved to US English were stored with.
    "The run was cancelled.": "text.runCancelled",
    "Polaris could not start a session for it.": "text.runNoSession",
    "That run is not going any more.": "text.runOver",
    "Pick a repository": "text.pickRepository",
    "Not a repository name": "text.notRepository",
    "Pick a model": "text.pickModel",
    "Not a model name": "text.notModel",
    "Pick the runner pool this repository should use": "text.pickPool",
    "Say what the agent should do": "text.sayWhat",
    "Pick a provider": "text.pickProvider",
    "Paste the key": "text.pasteKey",
    "Not a URL": "text.notUrl",
    "Name the model your endpoint serves": "text.nameModel",
    "Not a date": "text.notDate",
    "Pick a date in the future": "text.futureDate",
    "Pick a sign-in": "text.pickSignIn",
    "That sign-in is no longer open.": "text.signInClosed",
    "Type something": "text.typeSomething",
    "That is longer than a code": "text.tooLongForCode",
    "A usage limit stopped this run.": "text.limitStopped",
    "No AI provider is connected, so there is no model to run on.": "text.noProvider",
    "This model runs through Polaris, and GitHub's runners cannot reach this Polaris from the internet. Pick a model from an API key, or run this repository on your own runners.":
        "text.instanceModelUnreachable",
    "The run could not be started": "text.runNotStarted",
    "Automatic runs are paused.": "text.pausedStopped",
    "Canceled from Polaris.": "text.cancelled",
    "Replaced by the review of a newer commit.": "text.superseded",
    // The spelling runs finished before the catalogs moved to US English were stored with.
    "Cancelled from Polaris.": "text.cancelled",
    "The run stopped reporting and was closed out. Its logs, if any, are on the job it ran as.":
        "text.stoppedReporting",
    "The run was still going past its time limit, so Polaris stopped it.": "text.runOverran",
    "The run reported a failure without saying why. Its log is on the run in GitHub Actions.":
        "text.reportedFailure",
    "Could not write the workflow file": "text.workflowWrite",
    "GitHub has not registered the workflow file yet. It was just written, so try again in a moment.":
        "text.workflowUnregistered",
    "GitHub could not find the agent workflow in this repository.": "text.workflowMissing",
    "Polaris could not start this session. Nothing was left running.": "text.sessionFailed",
    "Polaris could not read the stored credentials just now. Try again in a moment.":
        "text.credentialsUnread",
    "The server refused to start the session.": "text.serverRefused",
    "This Polaris is running as many agent sessions as it is set to allow. Try again when one finishes, or ask an administrator to raise the limit.":
        "text.instanceFull",
    "That server already has a workspace session open, and a workspace is one directory. Stop that session and this will start.":
        "text.hostWorkspaceTaken",
    "Somebody already has a session open on the shared machine, and it has one workspace. Wait for that to finish, or open this one on your own machine.":
        "text.sharedWorkspaceTaken",
    "You already have a workspace session open, and it is the same directory this one would use. Stop that session and this will start.":
        "text.ownWorkspaceTaken",
    "its agent never opened a terminal to type into": "text.noTerminal",
    "The machine running this session stopped reporting.": "text.machineSilent",
    "The container running this session was deleted.": "text.containerDeleted",
    "This session never got a machine: Polaris was interrupted while starting it. Send a message to start it again.":
        "text.startLost",
    "Polaris was closed on the computer running this session. Send a message to carry on.":
        "text.computerClosed",
    "The server restarted, so Polaris reopened this session on its checkout.":
        "text.serverReopened",
    "Preparing your machine": "boot.workspace",
    "Fetching the repository": "boot.fetch",
    "Opening your workspace": "boot.opening",
    "Reopening the checkout": "boot.reopening",
    "Installing Enigma": "boot.enigma",
    "Installing the agent": "boot.agent",
    "The agent is already here": "boot.agentHere",
    "Starting the agent": "boot.start",
    "A GitHub-hosted runner has to reach this Polaris instance, and it has no public address yet.":
        "advice.noPublicAddress",
    "This Polaris instance cannot start containers, so it cannot run an agent itself.":
        "advice.noContainers",
    "No runner pool covers this repository yet. Add one under Apps > Runners.": "advice.noPool",
    "This repository is public, so GitHub-hosted runners are free and nothing runs on your hardware.":
        "advice.public",
    "A runner pool already covers this repository, so it runs on your own machine instead of a hosted one.":
        "advice.pool",
    "This repository is private, and running it here spends no GitHub Actions minutes.":
        "advice.private",
    "This instance has no public address, so the run happens here rather than on a hosted machine.":
        "advice.noAddress",
    "Nothing here can run it, so it falls to GitHub-hosted runners. A private repository is billed per minute.":
        "advice.hostedPrivate",
    "GitHub-hosted runners are free for this repository.": "advice.hostedFree",
    "Nothing can run this repository yet. Fix one of the reasons below.": "advice.nothing"
};

const SHAPED: readonly (readonly [RegExp, NamespaceKey<"agents">, readonly string[]])[] = [
    [/^Switched from (.+) to (.+)\.$/, "text.switchedAgent", ["from", "to"]],
    [/^Model changed to (.+)\.$/, "text.modelChanged", ["model"]],
    [/^Installing Enigma (\d+(?:\.\d+){1,3})$/, "boot.enigmaVersion", ["version"]],
    [
        /^Polaris has no GitHub App installation for (.+), so it cannot write the workflow file\.$/,
        "text.noInstallationWorkflow",
        ["owner"]
    ],
    [
        /^Polaris has no GitHub App installation for (.+)\. An administrator connects one under Integrations\.$/,
        "text.noInstallationRun",
        ["owner"]
    ],
    [
        /^Polaris has no GitHub App installation for (.+), so it cannot check the repository out\.$/,
        "text.noInstallationCheckout",
        ["owner"]
    ],
    [
        /^Polaris has no GitHub App installation for (.+), so it cannot check the repository out\. Connect it again under Agents settings\.$/,
        "text.noInstallationSession",
        ["owner"]
    ],
    [
        /^Polaris cannot read (.+) as a GitHub repository name\.$/,
        "text.badRepositoryName",
        ["repo"]
    ],
    [
        /^The GitHub App installed on (.+?) does not reach (.+)\. The administrators have to add it to the installation\.$/,
        "text.installationMissesRepository",
        ["owner", "repo"]
    ],
    [
        /^GitHub did not hand Polaris a token for (.+)\. Try again in a moment\.$/,
        "text.cloneTokenFailed",
        ["repo"]
    ],
    [
        /^You already have (\d+) sessions running, which is the most one account may have at once\. Stop one and this will start\.$/,
        "text.accountFull",
        ["count"]
    ],
    [
        /^You already have (\d+) sessions waiting to start, which is as many as one account may queue\. Cancel one, or wait for one to start\.$/,
        "text.queueFull",
        ["count"]
    ],
    [
        /^You already have (\d+) runs going, which is as many as one account may have at once\. Finish or cancel one first\.$/,
        "text.runsFull",
        ["count"]
    ],
    [/^Pick between 2 and (\d+) agents to compare\.$/, "text.runVariants", ["max"]],
    [
        /^This run already has (\d+) tasks, and it was created to hold at most (\d+)\.$/,
        "text.runTasksFull",
        ["count", "max"]
    ],
    [
        /^That would put the task (\d+) steps down a chain of dependencies, and this run allows (\d+)\.$/,
        "text.runTooDeep",
        ["depth", "max"]
    ],
    [/^Polaris no longer knows an agent called (.+)\.$/, "text.unknownAgent", ["cli"]],
    [/^GitHub returned (\d+) starting the workflow$/, "text.githubStart", ["status"]],
    [/^GitHub returned (\d+) reading the repository$/, "text.githubRead", ["status"]],
    [
        /^The workflow finished as (.+)\. Its log is on the run in GitHub Actions\.$/,
        "text.workflowFinished",
        ["conclusion"]
    ],
    // A session moving between accounts on a usage limit (`account-rotation.ts`).
    [
        /^Switched to (.+) - (.+) hit its limit, resets at (\S+)\.$/,
        "text.accountSwitched",
        ["to", "from", "at"]
    ],
    [
        /^Switched to (.+) - (.+) hit its limit, back in rotation at (\S+)\.$/,
        "text.accountSwitchedBack",
        ["to", "from", "at"]
    ],
    [
        /^Switched to (.+) - (.+) is out of credits, tried again at (\S+)\.$/,
        "text.accountOutOfCredits",
        ["to", "from", "at"]
    ],
    [
        /^Every account for this agent is at its limit \((.+)\)\. The session waits and carries on at (\S+) on (.+)\.$/,
        "text.accountsCooling",
        ["accounts", "at", "account"]
    ],
    [
        /^Every account for this agent is at its limit or refused \((.+)\)\. The session waits until one is linked again or put back in rotation\.$/,
        "text.accountsOut",
        ["accounts"]
    ],
    [/^Carrying on with (.+) now that its limit has reset\.$/, "text.accountResumed", ["account"]],
    [/^Moved to (.+) from (.+)\.$/, "text.accountMoved", ["to", "from"]],
    [/^Moved to (.+)\.$/, "text.accountMovedFresh", ["to"]],
    [/^Send your last message again to carry on\.$/, "text.resendYourself", []],
    // A start that never came up (`session-start-deadline.ts`, BUG-0279).
    [
        /^The machine for this session took more than (\d+) minutes to come up, so Polaris stopped waiting\. Send a message to try again\.$/,
        "text.startTimedOut",
        ["minutes"]
    ],
    [
        /^The container for this run took more than (\d+) minutes to come up, so Polaris stopped waiting\.$/,
        "text.runStartTimedOut",
        ["minutes"]
    ],
    [
        /^The agent did not come up within (\d+) minutes, so Polaris stopped the session\. Send a message to try again\.$/,
        "text.bootStalled",
        ["minutes"]
    ],
    [
        /^The agent did not come up within (\d+) minutes, so Polaris stopped the session\. Send a message to try again\. Last step: (.+)$/,
        "text.bootStalledStep",
        ["minutes", "step"]
    ],
    [
        /^The provider is overloaded\. Polaris sends the turn again in (\d+) seconds\.$/,
        "text.overloadedRetry",
        ["count"]
    ]
];

/** The usage-limit refusal, which names whose limit, what and over what window. */
const LIMIT =
    /^(This repository|This account|Repositories under (.+)) has used (\d+) of the (\d+) (runs|tokens) allowed in (1 day|1 week|30 days)\. An administrator sets these under Admin > Agents\.$/;
const PERIODS: Readonly<Record<string, string>> = {
    "1 day": "day",
    "1 week": "week",
    "30 days": "month"
};

/** The sentence in the reader's words, or null when it is not one of these. */
export function knownAgentText(t: NamespaceTranslator<"agents">, message: string): string | null {
    const exact = EXACT[message];
    if (exact) return t(exact);
    for (const [pattern, key, names] of SHAPED) {
        const match = pattern.exec(message);
        if (!match) continue;
        const params: Record<string, string | number> = {};
        names.forEach((name, index) => {
            const value = match[index + 1] ?? "";
            params[name] = name === "status" || name === "count" ? Number(value) : value;
        });
        return t(key, params);
    }
    // The first prompt that never arrived, with why - which may be one of these too.
    const prompt =
        /^Polaris could not send the first prompt: (.+)\. Send it again from the box below\.$/s.exec(
            message
        );
    if (prompt?.[1]) {
        const reason = prompt[1] === "unknown" ? t("text.unknownReason") : agentText(t, prompt[1]);
        return t("text.firstPrompt", { reason });
    }
    const limit = LIMIT.exec(message);
    if (limit) {
        const whose =
            limit[1] === "This repository"
                ? "repo"
                : limit[1] === "This account"
                  ? "account"
                  : "org";
        return t("text.limit", {
            whose,
            org: limit[2] ?? "",
            used: Number(limit[3]),
            amount: Number(limit[4]),
            metric: limit[5] ?? "runs",
            period: PERIODS[limit[6] ?? ""] ?? "day"
        });
    }
    return null;
}

export function agentText(t: NamespaceTranslator<"agents">, message: string): string {
    return knownAgentText(t, message) ?? message;
}

/** A session's state as the list shows it: one that has never reported is still
 *  starting, whatever its row says. The same rule as core's `sessionStateLabel`. */
export function sessionStateWord(
    t: NamespaceTranslator<"agents">,
    state: string,
    hasReported: boolean
): string {
    return agentWord(
        t,
        "sessionState",
        shownSessionState(state as AgentSessionState, hasReported)
    );
}

/** How each event reads on a session's activity strip - its own page and Polar's
 *  Code view. Written as what happened rather than as the event's own name,
 *  because nobody outside this codebase knows what `tool.start` is and everybody
 *  knows what "ran" means. */
export const SESSION_EVENT_KEYS: Readonly<Record<string, NamespaceKey<"agents">>> = {
    "session.start": "session.events.sessionStart",
    prompt: "session.events.prompt",
    "tool.start": "session.events.toolStart",
    "tool.end": "session.events.toolEnd",
    "tool.failed": "session.events.toolFailed",
    permission: "session.events.permission",
    question: "session.events.question",
    "subagent.start": "session.events.subagentStart",
    "subagent.end": "session.events.subagentEnd",
    compact: "session.events.compact",
    "turn.end": "session.events.turnEnd",
    "turn.failed": "session.events.turnFailed",
    "signin.needed": "session.events.signinNeeded",
    "session.clear": "session.events.sessionClear",
    "session.end": "session.events.sessionEnd",
    error: "session.events.error"
};
