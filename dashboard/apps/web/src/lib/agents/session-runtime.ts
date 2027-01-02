/**
 * Starting, steering and stopping the process behind a session.
 *
 * The half that touches a machine. Everything it sends is built in
 * `session-commands.ts`, which is pure and tested; this file decides which
 * machine to send it to and carries the credentials there.
 *
 * Two places, one vocabulary. A `local` session is a container on the Polaris box
 * reached through the host daemon, exactly as a deployed service or an agent run
 * is - the web container has no shell on the host and gets a validated compose
 * project or nothing. A `host` session is an enrolled server reached over the
 * same SSH path every other part of Polaris uses to reach one, with the same
 * pinned host key. Neither of them is a new way onto a machine.
 *
 * Every credential travels out of band. The clone token and the session's own
 * reporting token go through the container's environment or a command's standard
 * input, never on a command line - which sshd runs through a shell and which
 * anything able to list processes can read.
 */

import { extraCloneLines } from "./extra-repos";
import { githubTokenForUser } from "@/lib/github-access";
import { carryOnAfterReopen } from "@/lib/agents/carry-on";
import { savedImageFor } from "./machine/saved-image";
import { pausedSessionIds } from "./machine/db";
import { wakeMachine } from "./machine/pause";
import { fitMachine } from "./machine/fit";
import { repoRules } from "@/lib/rules/enforce";
import { cliPolicyFile, POLICY_PATHS } from "@/lib/polar/agents/cli-policies";
import * as toolsMcp from "@/lib/agents/session-tools-mcp";
import * as browserMcp from "@/lib/agents/session-browser-mcp";
import * as browserProtocol from "@/lib/agents/session-browser-protocol";
import { browserKey } from "@/lib/agents/session-browser-link";
import {
    claudePermissionSettings,
    configFromRules,
    rulesOf,
    type PermissionRule
} from "@/lib/polar/agents/permissions";
import { repoAgentFiles, sessionAgentFiles } from "@/lib/polar/agents/repo-agents";
import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import { execCommand } from "@polaris/ssh";
import * as commands from "./session-commands";
import { cliQuirkEnv, ROOT_ASKS_NOTE } from "./session-quirks";
import * as accountHomes from "./account-homes";
import * as accountFolders from "./account-folders";
import * as acpPipe from "./acp/pipe-commands";
import * as acpTransport from "./acp/transport";
import * as acpProviders from "./acp/providers";
import * as acpDrivers from "./acp/session-drivers";
import * as handoff from "./acp/handoff";
import * as carried from "./session-carry";
import { AcpRefusal } from "./acp/session-driver";
import { CodexAppServerMissing, CodexNotInstalled } from "./codex/session-driver";
import { touchSession } from "./session-live";
import { borrowSsh } from "@/lib/connection-pool";
import { appBaseUrl } from "@/lib/domain-service";
import { containerState, withContainerPorts } from "./session-ports";
import { runStaged } from "./session-exec";
import { getHostConnectionUnscoped } from "@/lib/host-service";
import { randomBytes } from "node:crypto";
import { Readable } from "node:stream";
import { keepPlanLoginFresh, sessionCredentials } from "@/lib/agents/agent-readiness";
import { ANTHROPIC_HEADERS_ENV } from "@/lib/agents/agent-providers";
import { chatCredentialFor, secretForAccount, sessionSecretsFor } from "@/lib/agents/model-keys";
import { machineLoginChosen } from "@/lib/agents/machine-logins";
import { opencodeModelEnv } from "@/lib/agents/opencode-model";
import { GATEWAY_SLUG } from "@/lib/agents/agent-providers";
import { sessionGroupToken } from "@/lib/agents/session-group-key";
import { MODEL_GROUP_PROVIDER } from "@/lib/polar/groups/shared";
import { nativeLaunchEnv, nativeModelId } from "@/lib/agents/native-launch";
import { readerWords } from "@/lib/i18n/reader-words";
import * as attachments from "@/lib/agents/session-attachments";
import { cloneAuthHeader } from "@/lib/github-service";
import { RepositoryTokenRefusal, sessionRepositoryToken } from "@/lib/agents/repository-token";
import * as scoping from "@/lib/github-installation-scope";
import {
    claudeHookSettings,
    gitCredentialScript,
    hookScript,
    mcpConfig,
    shellQuote
} from "./session-hooks";
import * as fork from "./session-fork";
import * as memory from "./session-memory";
import { gitIdentityFor } from "./session-git-identity-source";
import type { GitIdentity, GitIdentityScope } from "./session-git-identity";
import { skillsSyncScript } from "./session-skills";
import { endShellsCommand } from "./session-shells";
import { endContainerSession, type SaveOutcome } from "./session-work";
import { clearSessionWaiting, noticeSessionEnded } from "./agent-notices";
import { syncFinalSessionHistory } from "./session-history";
import { totalCeiling } from "./session-capacity";
import { startContainer } from "./session-container";
import { claimSpare } from "./session-spares";
import { previewBase } from "./session-preview-link";
import * as placement from "./session-placement";
import * as startDeadline from "./session-start-deadline";
import * as snapshots from "./session-snapshots";
import * as computer from "@/lib/computers/computer-sessions";
import { withCues } from "@/lib/agents/session-cues";
import { asksToSignIn, SignInNeeded } from "@/lib/agents/signin-prompts";
import { polarPreferences } from "@/lib/polar/preferences";
import { hookSourcesFor } from "@/lib/polar/user-hooks/store";
import { EnvironmentRefusal, environmentForBoot } from "@/lib/agents/environments/store";
import {
    egressSessionEnv,
    environmentBoot,
    environmentEnv,
    needsEgressProxy,
    type EnvironmentBoot
} from "@/lib/agents/environments/apply";
import { launchOptionsForBoot } from "@/lib/agents/launch-options-store";
import { getCapabilities } from "@polaris/config";
import { computerSessionRunner, runComputerSnapshot } from "@/lib/computers/computer-workspace";
import {
    addSessionMessage,
    changeSessionAgent,
    recordSessionEvents,
    finishSession,
    forkSource,
    sessionVendorId,
    markSessionStarted,
    failureDetail,
    readableFailure,
    reissueSessionToken,
    resolveSessionEnigma,
    restoreSessionAgent,
    SessionRefusal,
    sessionPlacement,
    sessionViewById,
    type SessionAgentChange,
    type SessionView
} from "./session-service";

/** Where a `local` session's worktree used to live inside its own container,
 *  for every repository alike. Still what a repository name Polaris cannot key
 *  falls back to; every other checkout is `memory.repoCheckoutDir`, a path of
 *  the repository's own, so the stores the agent keys by its path are that
 *  repository's (see session-memory.ts). Both sit on the session's own
 *  directory on the box, so they outlive the container. See
 *  `sessionCheckoutSource`. */
const CONTAINER_WORKDIR = `${commands.SESSION_ROOT}/repo`;

/**
 * Where a WORKSPACE works, which is inside the home that is kept.
 *
 * Deliberately not `/session/repo`. A checkout is disposable - the next session
 * clones it again - and a workspace is the opposite: it is somebody's own
 * directory on their own machine, and files they made there have to still be
 * there tomorrow. The home is the only thing in a session that outlives it, so
 * that is where it goes.
 */
const CONTAINER_WORKSPACE = `${commands.AGENT_HOME}/workspace`;

/** Where a `host` session's worktree lives on an enrolled server. Under one
 *  directory with everything else Polaris puts on a machine, so removing a server
 *  from Polaris leaves one thing to delete. */
function hostWorkdir(sessionId: string): string {
    return `$HOME/.polaris/sessions/${sessionId}/repo`;
}

/**
 * Where Polaris keeps its own files for a session: the hook script, the hook
 * settings and the MCP registration, two of which carry the session's token.
 *
 * Never inside the checkout, where a tracked `.mcp.json` would be overwritten
 * and the token would be one `git add -A` from a push, and never in the home,
 * which on a server is somebody's own. Per session, so two sessions of one
 * account never read each other's token.
 */
function stateDirFor(session: { id: string; place: string }): string {
    return session.place === "host"
        ? `$HOME/.polaris/sessions/${session.id}/polaris`
        : `${commands.SESSION_ROOT}/polaris`;
}

/** What the machine needs to know to bring a session up. Assembled once and used
 *  by both places, so the two cannot drift on what a session actually is. */
interface Bootstrap {
    readonly repoFullName: string;
    readonly branch: string;
    readonly baseRef: string;
    readonly workdir: string;
    /** Polaris's own files for the session. See `stateDirFor`. */
    readonly stateDir: string;
    /** `claude` when the agent takes its hooks and MCP servers from flags. */
    readonly agentConfig: string;
    readonly agentBinary: string;
    readonly agentCommand: string;
    readonly agentInstall: string;
    /** What starts the agent, where something other than the shell should.
     *  `enigma` when Enigma is in the session and starts this tool; empty
     *  otherwise, and the boot script falls back to empty on a machine where
     *  the launcher did not install. See `enigmaLaunches`. */
    readonly agentLauncher: string;
    /** The person's subagent size guideline and "agents at once", empty for
     *  each default (`subagents/sizing.ts`): read by the native engine, and
     *  by Claude Code from its settings and its own variable below. */
    readonly workflowSize: string;
    readonly maxAgents: string;
    readonly concurrencyEnv: Record<string, string>;
    /** How the tool draws its screen. See `agentScreenEnv`. */
    readonly screenEnv: Record<string, string>;
    /** How the tool reopens a conversation, or empty. See `agentResumeStyle`. */
    readonly agentResume: string;
    /** The flags that run one turn without the tool's interface, or empty for a
     *  tool that keeps its interactive terminal. See `AgentCli.headless`. */
    readonly agentHeadless: string;
    /** The parent's transcript a fork reopens, or empty. See `forkTranscript`. */
    readonly agentFork: string;
    /** The conversation a session started again reopens (`--resume <id>`), or
     *  empty: only a session whose agent already reported one has it. */
    readonly agentResumeId: string;
    /** The arguments that load the activity hook the first run wrote, added by
     *  the launch script unless the boot found the build refuses them. Empty
     *  where nothing was written. See `AgentCli.hookArgs`. */
    readonly agentHookArgs: string;
    /** The flag the boot checks the tool's help for first, or empty to add
     *  them unchecked. See `AgentCli.hookProbe`. */
    readonly agentHookProbe: string;
    /** A hook configuration of the session's own, written into the state
     *  directory at boot, and the variable that points the tool at it. Null
     *  for every tool but the ones that read one. See `sessionHookConfig`. */
    readonly agentHookConfig: {
        readonly path: string;
        readonly env: string;
        readonly contents: string;
    } | null;
    /** The whole of what installing Enigma means, base64 so it survives the
     *  daemon's rule about control characters. Empty when Enigma is off. */
    readonly enigmaSetup: string;
    /** The half that writes into the agent's own home, run as the agent's own
     *  account. Empty when Enigma is off. */
    readonly enigmaConfigure: string;
    /** The tool's own first-run wizard, answered in advance. Empty where the
     *  home is not Polaris's to write into, or where nothing has been sourced
     *  about what the tool asks. See `firstRunScript`. */
    readonly firstRun: string;
    readonly hookScript: string;
    readonly hookSettings: string;
    readonly memorySync: string;
    /** The script that fetches the person's Polar skills into the home before
     *  the agent starts (`session-skills.ts`). Empty where the home is not one
     *  person's for Polaris to write into. */
    readonly skillsSync: string;
    /** `ENV=relative/path` pairs, space separated: which of `credentials` are
     *  a file the tool keeps, and where. Names and paths from the catalog. */
    readonly credentialFiles: string;
    readonly mcpConfig: string;
    /** `mcpConfig` with the custom tools' server beside Polaris's own. The
     *  boot writes it instead where the machine has `node` to run it with. */
    readonly mcpToolsConfig: string;
    /** The custom tools' stdio MCP server (session-tools-mcp.ts). */
    readonly toolsServer: string;
    /** The worker browser's stdio MCP server (session-browser-mcp.ts), or
     *  empty where the session is not a container Polaris can dial. */
    readonly browserServer: string;
    /** Lines for the other repositories to clone, or empty. */
    readonly extraClones?: string;
    /** Their folders, space separated. */
    readonly extraDirs?: string;
    readonly cloneHeader: string;
    /** The credential helper script, or empty for a workspace. */
    readonly gitCredential: string;
    /** Who the agent commits as, or null where Polaris knows nobody to name. */
    readonly gitIdentity: GitIdentity | null;
    readonly gitIdentityScope: GitIdentityScope;
    /** The repository's own setup script, encoded, or empty for none. */
    readonly repoSetup: string;
    /** Whether a failing setup script stops the session before the agent starts. */
    readonly repoSetupRequired: boolean;
    /** The Code environment the session runs in, made into boot values
     *  (`environments/apply.ts`), or null for none. */
    readonly environment: EnvironmentBoot | null;
    /** The owner's own arguments and variables for this tool. */
    readonly ownLaunch: { args: string; variables: Record<string, string> };
    /** The proxy variables of a session whose network is restricted. */
    readonly proxyEnv: Record<string, string>;
    /** The repository's .polaris/agents as the coding tools' own agent files
     *  (`sessionAgentFiles`), JSON in base64, or empty for none. */
    readonly repoAgents: string;
    /** The agent's permission rules as the tool's own policy file in its home
     *  (`cliPolicyFile`), base64, or empty for none; the path is the tool's
     *  fixed one, set for Codex and Gemini even without rules, so a file an
     *  earlier session left there is taken away. */
    readonly agentPolicy: string;
    readonly agentPolicyPath: string;
    /** The path on Polaris's address a web server in the container is previewed
     *  under, a port after it. Empty where there is no preview: a session on
     *  somebody's own account on a server. See `session-preview`. */
    readonly previewBase: string;
    /** What signs the agent in, narrowed to the variables its own tool reads.
     *  Empty on a machine where the tool is already signed in, and empty for a
     *  tool Polaris holds no sourced credential for. */
    readonly credentials: Record<string, string>;
    /** What stops it waiting on a menu, where the tool reads a variable for that
     *  rather than taking a flag. */
    readonly autonomyEnv: Record<string, string>;
    /** The unprivileged account the agent runs as, or empty where Polaris does
     *  not own the machine and choosing one would not be its call. */
    readonly runAs: string;
    /** The home that survives this session, or empty on a server - where the
     *  home is the person's own and moving Polaris into it would hijack every
     *  agent they ever start there. See `AGENT_HOME`. */
    readonly home: string;
    /** The native agent's launch variables (`native-launch.ts`), empty for
     *  every other tool. */
    readonly nativeEnv: Record<string, string>;
    /** The Claude Code variables that pin every subagent to one model
     *  ("One model"), empty otherwise (`subagentRouting`). */
    readonly subagentEnv: Record<string, string>;
}

/**
 * What Polaris will run, and how it will watch it.
 *
 * The command is the bare binary for a cataloged tool and whatever the operator
 * typed for a custom one. Nothing per-vendor is appended: a session talks to the
 * agent the way a person would, so the flags are the agent's business and stay
 * out of a list here that would rot in a month.
 */
function agentCommandFor(
    session: SessionView,
    enigmaActive: boolean,
    /** The person's "agents at once", when they chose one (`sizing.ts`). */
    maxAgents: number | null = null
): {
    cli: core.AgentCli;
    binary: string;
    command: string;
    install: string;
    launcher: string;
} {
    if (session.cli === core.CUSTOM_AGENT_CLI) {
        const command = (session.command ?? "").trim();
        const cli = core.customAgentCli(command);
        return { cli, binary: cli.binaries[0] ?? "", command, install: "", launcher: "" };
    }
    const cli = core.agentCliById(session.cli);
    if (!cli) throw new SessionRefusal(`Polaris no longer knows an agent called ${session.cli}.`);
    const binary = cli.binaries[0] ?? "";
    // The startup flags decide whether a session does anything at all: without
    // them the tool comes up on its own "do you trust the files in this folder?"
    // menu and waits forever, because the menu reads single keystrokes and the
    // prompt Polaris pastes is not one.
    //
    // But they are also the flags named "dangerously", and where that matters is
    // decided by WHERE this runs rather than by which tool it is. A container
    // Polaris made is a sandbox; somebody's own server is their machine, beside
    // their keys and their Docker socket. `agentRunsUnattended` is that rule, and
    // on a server it says no unless somebody said otherwise on purpose.
    // Not when Enigma is in the session: installing it installs the policies an
    // account keeps for its agents, and what the agent may run without asking is
    // one of the things those settle. Adding a flag on top would be Polaris
    // overruling settings somebody keeps so they do not have to say it twice.
    // A mode somebody picked for this session wins over both: it is the one
    // thing here that was chosen for this work rather than for every session.
    // With bypass allowed but not on, so a mode changed mid-session can reach
    // every one Polaris offers (see `permissionModeCommand`).
    const picked = core.permissionModeArgs(cli.id, session.permissionMode);
    const chosen = picked ? [...picked, "--allow-dangerously-skip-permissions"] : null;
    const args =
        chosen ??
        (core.polarisAppliesAutonomy(
            session.place,
            session.unattended,
            enigmaActive && core.enigmaSettlesAutonomy(cli.id)
        )
            ? cli.autonomyArgs
            : []);
    // Through Enigma where Enigma starts this tool, because that launcher is
    // what makes the settings Polaris just stepped aside for actually apply -
    // and what lets one machine hold several logins. See `enigmaLaunches`. The
    // boot script falls back to the bare binary if Enigma is not there, since
    // installing it is best effort and a missing launcher would otherwise be an
    // agent that exits in the same second it starts.
    const launcher = enigmaActive && core.enigmaLaunches(cli.id) ? "enigma" : "";
    // The model picked for this session, on the flag the tool documents. Held
    // to SAFE_MODEL_ID again there: the command is one line of words.
    const modelArgs = core.agentModelArgs(cli.id, session.modelChoice?.model);
    // The effort picked for this session, on the flag the tool documents; only
    // a level that tool lists ever reaches the line.
    const effortArgs = core.agentEffortArgs(cli.id, session.effort);
    // The subcommand its interactive session starts with, first whatever else
    // is on the line.
    const launchArgs = cli.launchArgs ?? [];
    // How many subagents it runs at once, on the setting the tool documents.
    const concurrencyArgs = core.agentConcurrencyArgs(cli.id, maxAgents);
    return {
        cli,
        binary,
        command: [
            binary,
            ...launchArgs,
            ...args,
            ...modelArgs,
            ...effortArgs,
            ...concurrencyArgs
        ].join(" "),
        install: cli.install ?? "",
        launcher
    };
}

/**
 * Where the agent works.
 *
 * Three answers rather than two: a checkout on a server, a checkout in a
 * container, and - for a session with no repository - a directory inside the
 * home that is kept, so it is still there the next time.
 */
function workdirFor(session: SessionView): string {
    if (session.place === "host") {
        // On somebody's own server the home already persists, so a workspace
        // there is one directory rather than one per session - otherwise every
        // session would open on an empty one and leave another behind.
        return session.repoFullName ? hostWorkdir(session.id) : "$HOME/.polaris/workspace";
    }
    if (!session.repoFullName) return CONTAINER_WORKSPACE;
    return memory.memoryKey(session.repoFullName)
        ? memory.repoCheckoutDir(session.repoFullName)
        : CONTAINER_WORKDIR;
}

/**
 * Whether a session carries its agent's memory of the repository between
 * boxes, and where that memory lives. Only where Polaris owns the home and it
 * is one person's: a server's home is already its owner's own, and a machine
 * everybody shares would hand one person's memory to the next. Must agree
 * with `sessionMemoryScope`, which is what the endpoint authorizes by.
 */
function memoryDirFor(session: SessionView): string {
    if (
        session.place !== "local" ||
        session.sharedHome ||
        !session.ownerId ||
        !session.repoFullName
    )
        return "";
    return memory.memoryKey(session.repoFullName) ? memory.repoMemoryDir(session.repoFullName) : "";
}

/** The parent's transcript a forked session reopens, or empty for any other. */
async function forkTranscriptFor(session: SessionView, cli: string): Promise<string> {
    if (!session.parentId) return "";
    const parent = await forkSource(session.parentId);
    if (!parent) return "";
    return fork.forkTranscript({ ...session, cli }, parent);
}

/** Whether a fork's own agent reopens its parent's conversation, so it needs
 *  no handoff note to know it. */
export async function reopensParentConversation(session: SessionView): Promise<boolean> {
    return (await forkTranscriptFor(session, session.cli)) !== "";
}

/**
 * The conversation a session started again reopens on its new machine, or
 * empty. A session only has one once its agent reported it, so a first start
 * (and a fork, which is a new record) never resumes anything; one whose agent
 * changed since would be handed an id another tool never wrote.
 */
async function resumeIdFor(session: SessionView, cli: string): Promise<string> {
    if (core.agentResumeStyle(cli) === "" || cli !== session.cli) return "";
    return (await sessionVendorId(session.id)) ?? "";
}

async function bootstrapFor(session: SessionView, token: string): Promise<Bootstrap> {
    // Started first and read last: it may wait on GitHub for the display name,
    // which must not add to every start on top of the reads below.
    const gitIdentity = gitIdentityFor(session.ownerId, session.repoFullName).catch(() => null);
    // A workspace checks nothing out, so it needs no installation and asks for
    // no token. Refusing to start one because an organization has not connected
    // GitHub would be refusing over a repository nobody named.
    const githubToken = session.repoFullName ? await cloneToken(session.ownerId, session.repoFullName) : "";
    const setup = session.repoId ? await repoSetupFor(session.repoId) : null;
    // Whether the repository has rules to hold this session to. A list that
    // does not read stops the start rather than running without them.
    const rules = session.repoFullName ? await repoRules(session.repoFullName) : null;
    // Only the Claude Code hook can refuse a call. A tool that cannot be held
    // to a command or tool rule is not started under one.
    if (
        session.cli !== "claude" &&
        rules?.some((rule) => core.SESSION_ONLY_KINDS.includes(rule.kind))
    )
        throw new SessionRefusal(
            "This repository has rules on commands or tools, and only Claude Code can be held to them. Start the session with Claude Code."
        );
    const guarded = session.cli === "claude" && rules !== null;
    const enigma = await resolveSessionEnigma(session.id);
    // Per-role subagent models (Claude Code's `model` frontmatter), unless
    // Enigma already routes subagents for this session.
    const routing = subagentRouting(session.cli, enigma);
    const agentFiles = await repoAgentFilesFor(
        session,
        githubToken,
        routing.definitions
            ? core.subagentDefinitionFiles(
                  enigma.subagentModels,
                  session.modelChoice?.model ?? null
              )
            : {}
    );

    const base = (await appBaseUrl()).replace(/\/+$/, "");
    const ingest = `${base}/api/agents/sessions/${session.id}/events`;
    const mcp = `${base}/api/mcp`;
    const credential = `${base}/api/agents/sessions/${session.id}/git-credential`;
    // The person's subagent sizing; unreadable is every default.
    const sizing = session.ownerId
        ? await polarPreferences(session.ownerId).catch(() => null)
        : null;
    const maxAgents = sizing?.maxConcurrentAgents ?? null;
    const agent = agentCommandFor(session, enigma.enabled, maxAgents);
    // The person's own hooks, handed to Claude Code in the settings file it
    // already reads; unreadable is none, never a session that does not start.
    const userHooks =
        agent.cli.id === "claude" && session.ownerId
            ? await hookSourcesFor(session.ownerId, {
                  repository: session.repoFullName || null
              }).catch((error: unknown) => {
                  console.error(`[agent-session] ${session.id}: hooks not read:`, error);
                  return [];
              })
            : [];
    const credentials = await credentialEnvFor(session, agent.cli);
    const environment = environmentBoot(await environmentOf(session), {
        baseUrl: base,
        cli: agent.cli.id,
        install: agent.cli.install,
        agentEnv: credentials
    });
    const memoryDir = memoryDirFor(session);
    // Only the tools whose turn flags were checked against their own docs.
    const headless = agent.cli.headless?.join(" ") ?? "";

    return {
        repoFullName: session.repoFullName,
        branch: session.branch,
        baseRef: session.baseRef,
        workdir: workdirFor(session),
        stateDir: stateDirFor(session),
        // Claude takes its hooks and its MCP servers from flags, so Polaris's
        // own files never have to be written into the repository.
        // The native agent takes Claude Code's flags, and reads the MCP
        // registration from the state directory by itself.
        agentConfig:
            agent.cli.id === "claude"
                ? "claude"
                : agent.cli.id === core.NATIVE_AGENT_CLI
                  ? "native"
                  : "",
        agentBinary: agent.binary,
        agentCommand: agent.command,
        agentInstall: agent.install,
        agentLauncher: agent.launcher,
        ...sizingBoot(agent.cli.id, sizing),
        screenEnv: { ...cliQuirkEnv(agent.cli.id), ...core.agentScreenEnv(agent.cli.id) },
        agentResume: core.agentResumeStyle(agent.cli.id),
        agentHeadless: headless,
        agentFork: await forkTranscriptFor(session, agent.cli.id),
        agentResumeId: await resumeIdFor(session, agent.cli.id),
        // The extension or agent that reports this session's activity, for a
        // tool that only loads one it is pointed at. Only where the first run
        // wrote it: on somebody's own server it was never written, and a
        // missing extension is an agent that will not start.
        agentHookArgs: session.place === "host" ? "" : (agent.cli.hookArgs ?? []).join(" "),
        agentHookProbe: session.place === "host" ? "" : (agent.cli.hookProbe ?? ""),
        agentHookConfig:
            session.place === "host"
                ? null
                : sessionHookConfig(agent.cli.id, stateDirFor(session), {
                      webhook: `${base}/api/agents/sessions/${session.id}/codewhale?token=${encodeURIComponent(token)}`
                  }),
        // Empty when Enigma is off, which is what the boot script tests for.
        // One script rather than an argv and a second script: it installs the
        // package globally so the agent can invoke `enigma`, then makes the
        // config calls the resolution actually landed on. Neither used to happen
        // - npx threw the download away and every config line after it failed on
        // a command that was not there.
        enigmaSetup: enigma.enabled ? asFile(core.enigmaSetupScript(enigma)) : "",
        enigmaConfigure: enigma.enabled ? asFile(core.enigmaConfigureScript(enigma)) : "",
        // Only into a home Polaris made. A server's home is the person's own,
        // and the tool has been answering these questions there since long
        // before Polaris arrived.
        // Moved into the account's own folder when the session runs on a login
        // kept in one (`account-folders.ts`): the tool reads its configuration
        // from there.
        firstRun:
            session.place === "host"
                ? ""
                : asFile(
                      commands.firstRunScript(
                          accountFolders.sessionFirstRun(
                              agent.cli,
                              agent.cli.firstRun,
                              credentials,
                              commands.AGENT_HOME
                          )
                      )
                  ),
        credentialFiles: agent.cli.credentials
            .filter((credential) => credential.file)
            .map((credential) => `${credential.env}=${credential.file}`)
            .join(" "),
        // Only Claude Code's permission prompt is answered from Polaris: the
        // decision it prints back is Claude Code's own shape, and another
        // tool's hook would read it as something else.
        hookScript: hookScript(
            ingest,
            token,
            agent.cli.id === "claude"
                ? `${base}/api/agents/sessions/${session.id}/permission`
                : undefined,
            {
                memorySync: memoryDir !== "",
                guardUrl: guarded
                    ? `${base}/api/agents/sessions/${session.id}/permission?guard=1`
                    : ""
            }
        ),
        hookSettings: JSON.stringify(
            claudeHookSettings(`${stateDirFor(session)}/hook.sh`, {
                headless: headless !== "",
                reportLimits: agent.cli.id === "claude" && headless === "",
                memoryDir,
                workflowSize: sizing?.workflowSize ?? null,
                userHooks: userHooks.map((source) => source.config),
                permissions:
                    agent.cli.id === "claude"
                        ? claudePermissionSettings(await agentRulesFor(session.id))
                        : null
            })
        ),
        // The script that restores the repository's memory before the agent
        // starts and carries it back after each turn. Empty where none is kept.
        memorySync: memoryDir
            ? memory.memorySyncScript({
                  url: `${base}/api/agents/sessions/${session.id}/memory`,
                  token,
                  workdir: workdirFor(session),
                  memoryDir,
                  handoffDir: memory.HANDOFF_DIR
              })
            : "",
        // The person's skills as set up in Polar, edits included. Only where
        // Polaris owns the home and it is one person's, as with memory; must
        // agree with the endpoint, which authorizes by the same rule.
        skillsSync:
            session.place === "local" && !session.sharedHome && session.ownerId
                ? skillsSyncScript({
                      url: `${base}/api/agents/sessions/${session.id}/skills`,
                      token
                  })
                : "",
        mcpConfig: JSON.stringify(mcpConfig(mcp, token)),
        mcpToolsConfig: JSON.stringify(
            mcpConfig(
                mcp,
                token,
                {
                    script: `${toolsMcp.STATE_DIR_MARK}/${toolsMcp.TOOLS_SERVER_FILE}`,
                    url: `${base}/api/agents/sessions/${session.id}/tools`
                },
                session.place === "local"
                    ? {
                          script: `${toolsMcp.STATE_DIR_MARK}/${browserProtocol.BROWSER_SERVER_FILE}`,
                          key: browserKey(session.id),
                          install: true
                      }
                    : undefined
            )
        ),
        toolsServer: toolsMcp.toolsMcpScript(),
        // Only a container: the live view dials it on its private network
        // (session-preview.ts), which a server's own account does not have.
        browserServer: session.place === "local" ? browserMcp.browserMcpScript() : "",
        // Empty for a workspace, which clones nothing. A header built around an
        // empty token is a header git would send.
        cloneHeader: githubToken ? (cloneAuthHeader(githubToken) ?? "") : "",
        extraClones: await extraClones(session),
        extraDirs: (session.extraRepos ?? []).map((each) => each.dir).join(" "),
        // Not a token: a script that asks for one. The agent's environment holds
        // no GitHub credential at all.
        gitCredential: session.repoFullName ? gitCredentialScript(credential, token) : "",
        // Resolved on every start, so a session made before this existed gets
        // it the next time it starts.
        gitIdentity: await gitIdentity,
        gitIdentityScope:
            session.place === "host" ? "missing" : session.sharedHome ? "repo" : "global",
        repoSetup: setup?.setupScript.trim() ? asFile(setup.setupScript) : "",
        repoSetupRequired: setup?.setupRequired ?? false,
        environment,
        ownLaunch: await launchOptionsForBoot(session.ownerId, session.cli).catch((error) => {
            console.error(`polaris: session ${session.id}: launch options unreadable:`, error);
            throw new SessionRefusal(
                "Your saved launch variables for this tool could not be read. Save them again in Polar settings, Coding tools."
            );
        }),
        // Where the proxy is, and where its authority is fetched from when it
        // adds network secrets. The secrets themselves never come this way.
        proxyEnv: egressSessionEnv(environment, commands.egressServiceName(session.id)),
        repoAgents: agentFiles,
        // Only into a home Polaris made, as with the first run: a server's
        // home is the person's own, and its policies are theirs.
        ...agentPolicyFor(
            session.place === "host" ? null : agent.cli.id,
            await agentRulesFor(session.id)
        ),
        previewBase: session.place === "local" ? previewBase(session.id) : "",
        // The account the person picked wins over whatever would have resolved.
        // Somebody holding three subscriptions chose one of them on the form,
        // and a session that quietly used the first is a session doing the work
        // on a bill they did not pick.
        // Nothing at all when the machine is meant to answer for itself. It is
        // signed in already, in the home that outlives the session, and a stored
        // token injected over that is how a credential somebody revoked months
        // ago comes to beat a login that works - the tool reads the variable
        // first and never looks at the home.
        credentials,
        // The same decision, for the tools that take a variable rather than a
        // flag. Held to the same rule so the two halves cannot disagree.
        autonomyEnv:
            core.permissionModeArgs(agent.cli.id, session.permissionMode) === null &&
            core.polarisAppliesAutonomy(
                session.place,
                session.unattended,
                enigma.enabled && core.enigmaSettlesAutonomy(agent.cli.id)
            )
                ? { ...agent.cli.autonomyEnv }
                : {},
        runAs: session.place === "host" ? "" : commands.CONTAINER_USER,
        home: session.place === "host" ? "" : commands.AGENT_HOME,
        nativeEnv:
            agent.cli.id === core.NATIVE_AGENT_CLI
                ? nativeLaunchEnv({
                      baseUrl: base,
                      sessionId: session.id,
                      token,
                      modelChoice: session.modelChoice,
                      effort: session.effort,
                      place: session.place,
                      repoFullName: session.repoFullName,
                      ...(core.enigmaRoutesSubagents(enigma)
                          ? {}
                          : { subagentModels: enigma.subagentModels })
                  })
                : {},
        subagentEnv: routing.env ? core.subagentEnv(enigma.subagentModels) : {}
    };
}

/**
 * What the agent signs in with, resolved from the accounts as they are now: the
 * one the session picked, else whatever resolves, then the provider and model
 * picked on the form. Shared by the boot and by the refresh before every turn,
 * so the two cannot disagree on what a session is handed.
 */
async function credentialEnvFor(
    session: SessionView,
    cli: core.AgentCli
): Promise<Record<string, string>> {
    // The machine's own login, picked as an account or first in the owner's
    // order (`machine-logins.ts`), is handed nothing, exactly as a session
    // started on the machine's login is.
    const machineLogin =
        session.useMachineLogin ||
        (await machineLoginChosen(session.ownerId, cli.id, session.accountId));
    if (!machineLogin && session.ownerId)
        await keepPlanLoginFresh(session.ownerId, cli, session.accountId ?? undefined);
    const chosen =
        session.accountId && !machineLogin
            ? await secretForAccount(session.ownerId, session.accountId)
            : null;
    // Null is the store failing to answer, and it is not the same as an account
    // holding nothing. A session started on a blank environment because the
    // store blinked would come up at a login prompt and look, from every screen,
    // exactly like an agent thinking.
    // Not asked at all when the machine answers for itself: that session wants
    // nothing out of the store, so a store that blinked would be refusing it
    // over credentials the person deliberately declined.
    const available: Record<string, string> | null = machineLogin
        ? {}
        : await sessionSecretsFor(session.ownerId);
    if (available === null) {
        throw new SessionRefusal(
            "Polaris could not read the stored credentials just now. Try again in a moment."
        );
    }
    // A login kept in an account folder (`account-folders.ts`) is that folder,
    // which is only there in a container on this person's own home.
    const folderHome =
        session.place === "local" && !session.sharedHome ? commands.AGENT_HOME : null;
    return {
        ...accountFolders.withAccountFolders(
            cli,
            sessionCredentials(cli, available, chosen, machineLogin),
            folderHome
        ),
        // The provider and model picked on the form, last, so they win.
        ...withOpencodePermission(
            cli.id,
            await modelEnvFor(session),
            await agentRulesFor(session.id)
        )
    };
}

/** The boot's policy file for a tool that reads its rules from one. */
export function agentPolicyFor(
    cli: string | null,
    rules: readonly PermissionRule[]
): { agentPolicy: string; agentPolicyPath: string } {
    if (cli !== "codex" && cli !== "gemini") return { agentPolicy: "", agentPolicyPath: "" };
    const file = cliPolicyFile(cli, rules);
    return { agentPolicy: file ? asFile(file.contents) : "", agentPolicyPath: POLICY_PATHS[cli] };
}

/** The Polar agent's rules a session was started with; none when unreadable. */
async function agentRulesFor(sessionId: string): Promise<PermissionRule[]> {
    const row = await prisma.agentSession
        .findUnique({ where: { id: sessionId }, select: { agentPermission: true } })
        .catch(() => null);
    return rulesOf(row?.agentPermission);
}

/**
 * OpenCode reads the rules as its own `permission` config, in
 * `OPENCODE_CONFIG_CONTENT` beside the model when there is one. Other tools'
 * variables pass through untouched.
 */
export function withOpencodePermission(
    cli: string,
    env: Record<string, string>,
    rules: readonly PermissionRule[]
): Record<string, string> {
    if (cli !== "opencode" || rules.length === 0) return env;
    let config: Record<string, unknown> = { $schema: "https://opencode.ai/config.json" };
    try {
        if (env.OPENCODE_CONFIG_CONTENT)
            config = JSON.parse(env.OPENCODE_CONFIG_CONTENT) as Record<string, unknown>;
    } catch {
        // Ours, and always JSON; a broken one is replaced whole.
    }
    return {
        ...env,
        OPENCODE_CONFIG_CONTENT: JSON.stringify({ ...config, permission: configFromRules(rules) })
    };
}

/**
 * Hand the session's next turn the credentials as they are now.
 *
 * The boot environment is fixed when the machine starts, so without this a
 * session kept a credential somebody has since replaced or removed - and the
 * tool reads a stale API key before the sign-in it was meant to use. Resolved
 * through the same path as the boot, written into the state directory (see
 * `commands.CREDENTIALS_FILE`), and read by the launch script right before the
 * agent starts. Every variable the tool reads is cleared first, so one that is
 * gone does not survive from the boot. File-shaped credentials stay as the boot
 * wrote them: the tool reads those from its home, not from the environment -
 * except a pinned account of a tool with account homes (Codex), which runs in
 * that account's own home so a switch or a rotation reaches the next launch.
 *
 * Never fails the prompt it runs before: a store that blinked, a machine that
 * did not answer or a session that is still booting keeps the credentials it
 * has, and the reason goes to the log.
 */
export async function refreshCredentials(sessionId: string): Promise<void> {
    try {
        // Both reads at once: this runs before every prompt, ahead of the agent.
        const [session, placement] = await Promise.all([
            sessionViewById(sessionId),
            sessionPlacement(sessionId)
        ]);
        // A computer's tools use that machine's own sign-ins: nothing is sent.
        if (
            !session ||
            !placement ||
            placement.place === "computer" ||
            core.isSessionOver(placement.state)
        )
            return;
        const cli = agentCommandFor(session, false).cli;
        const fresh = await credentialEnvFor(session, cli);
        const files = new Set(
            cli.credentials.filter((entry) => entry.file).map((entry) => entry.env)
        );
        const env: Record<string, string> = Object.fromEntries(
            Object.entries(fresh).filter(([name]) => !files.has(name))
        );
        const stateDir = stateDirFor(placement);
        // A pinned account of a tool that keeps its sign-in in a file runs in
        // that account's own home (`account-homes.ts`), so a switch or a
        // rotation reaches the next launch. Only in a container: on somebody's
        // own server the tool's home is theirs and is never touched.
        const home = placement.place === "host" ? null : accountHomes.accountHomeFor(cli.id);
        const signin = home
            ? cli.credentials.find((entry) => entry.file && fresh[entry.env])
            : undefined;
        const pinned =
            home && signin && session.accountId && !session.useMachineLogin
                ? {
                      bytes: Buffer.from(fresh[signin.env]!, "base64"),
                      dir: accountHomes.accountHomeDir(
                          commands.AGENT_HOME,
                          cli.id,
                          session.accountId
                      )
                  }
                : null;
        if (pinned && home) env[home.env] = pinned.dir;
        const cleared = [
            ...cli.credentials.map((entry) => entry.env),
            ANTHROPIC_HEADERS_ENV,
            ...accountHomes.accountHomeEnvs(),
            ...accountFolders.folderEnvs(cli)
        ];
        const body = commands.credentialsFileBody(cleared, guardEnv(env));
        const part = `credentials.${randomBytes(8).toString("hex")}.part`;
        if (placement.place === "host") {
            const result = await runInSession(
                sessionId,
                commands.writeCredentialsCommand(stateDir, part, body)
            );
            if (result.code !== 0) throw new Error(`the server answered ${result.code}`);
            return;
        }
        const containerId = placement.containerId;
        if (!containerId) return;
        await withContainerPorts(placement.hostId, async (ports) => {
            // A daemon too old to write a file keeps the boot's credentials.
            if (!ports.writeFile) return;
            if (pinned && session.accountId) {
                const signinPart = `account.${randomBytes(8).toString("hex")}.part`;
                await ports.writeFile(
                    containerId,
                    `${stateDir}/${signinPart}`,
                    Readable.from([pinned.bytes]),
                    pinned.bytes.length
                );
                const prepared = await ports.runIn(
                    containerId,
                    commands.shellArgv(
                        accountHomes.accountHomeCommand({
                            cliId: cli.id,
                            userHome: commands.AGENT_HOME,
                            accountId: session.accountId,
                            stateDir,
                            part: signinPart,
                            digest: accountHomes.storedDigest(pinned.bytes)
                        })
                    )
                );
                if (prepared.code !== 0) throw new Error(`the container answered ${prepared.code}`);
            }
            const bytes = Buffer.from(body, "utf8");
            await ports.writeFile(
                containerId,
                `${stateDir}/${part}`,
                Readable.from([bytes]),
                bytes.length
            );
            const placed = await ports.runIn(
                containerId,
                commands.shellArgv(commands.installCredentialsCommand(stateDir, part))
            );
            if (placed.code !== 0) throw new Error(`the container answered ${placed.code}`);
        });
    } catch (error) {
        console.error(
            `[agent-session] ${sessionId}: kept the credentials it booted with:`,
            error instanceof Error ? error.message : "unknown"
        );
    }
}

/**
 * The provider, model and key a multi-provider tool was started with, as the
 * variables it reads. Resolved again at every boot through the same order a
 * chat uses (the person's own key, then the deployment's where it shares them,
 * narrowed by who pays), so a key removed since is not one a reopened session
 * keeps spending. Nothing for a session that picked no model.
 */
async function modelEnvFor(session: SessionView): Promise<Record<string, string>> {
    const choice = session.modelChoice;
    if (!choice) return {};
    // The native agent is told its model at launch (`POLARIS_MODEL`) and
    // calls it through Polaris: no key and no variable of a tool's.
    if (session.cli === core.NATIVE_AGENT_CLI) return {};
    // A tool that signs in its own way and only needs to be told the model:
    // the variable its documentation names, and nothing about keys.
    if (core.agentCliById(session.cli)?.model?.env)
        return core.agentModelEnv(session.cli, choice.model);
    if (!core.MODEL_CHOICE_AGENT_CLIS.includes(session.cli)) return {};
    // A model group has no key of its own: the tool calls Polaris, which picks
    // the member, with a key good for this session and this group only.
    if (choice.provider === MODEL_GROUP_PROVIDER) {
        return opencodeModelEnv({
            provider: GATEWAY_SLUG,
            model: `${MODEL_GROUP_PROVIDER}/${choice.model}`,
            secret: sessionGroupToken(session.id),
            baseUrl: `${(await appBaseUrl()).replace(/\/+$/, "")}/api/v1`,
            gatewayModel: null
        });
    }
    const credential = session.ownerId
        ? await chatCredentialFor(session.ownerId, choice.provider, choice.payer)
        : null;
    if (!credential) {
        throw new SessionRefusal(
            "There is no usable key for the provider this session was started with. Add one under AI keys, or start it on another model."
        );
    }
    return opencodeModelEnv({
        provider: choice.provider,
        model: choice.model,
        secret: credential.secret,
        baseUrl: credential.baseUrl,
        gatewayModel: credential.gatewayModel
    });
}

/**
 * Write a prompt's files into the session's working directory, each slice
 * insisted on, so a prompt never names a file that did not arrive.
 */
export async function placeAttachments(
    session: SessionView,
    userId: string,
    files: readonly attachments.SessionAttachment[]
): Promise<void> {
    if (files.length === 0) return;
    const total = files.reduce((sum, file) => sum + file.size, 0);
    if (total > attachments.SESSION_ATTACHMENTS_INLINE_BYTES) {
        await streamAttachments(session, userId, files);
        return;
    }
    const bytes = await attachments.attachmentBytes(userId, files);
    // Where this session actually checked out: one started before checkouts
    // moved to a path per repository is still where it began.
    const workdir = (await sessionPlacement(session.id))?.workdir || workdirFor(session);
    for (const command of attachments.attachmentCommands(workdir, bytes)) {
        await steer(session.id, command, "The attached files did not reach the session");
    }
}

/** Large files go into the checkout as they are read, never held whole. */
async function streamAttachments(
    session: SessionView,
    userId: string,
    files: readonly attachments.SessionAttachment[]
): Promise<void> {
    // Loaded here: both read this module.
    const { checkoutOf } = await import("./session-files");
    const checkout = await checkoutOf(session.id);
    if (!checkout)
        throw new SessionRefusal(
            "This session takes up to 10 MB of files with one message. Send fewer."
        );
    const [prepare = "", finish = ""] = attachments.attachmentCommands(checkout.workdir, []);
    const failed = "The attached files did not reach the session";
    await steer(session.id, prepare, failed);
    const machine = checkout.write ? null : await import("./session-machine");
    for (const file of files) {
        const { body, size } = await attachments.attachmentStream(userId, file);
        if (checkout.write) await checkout.write(file.path, body, size);
        else await machine!.writeFile(session.id, file.path, body, size);
    }
    await steer(session.id, finish, failed);
}

/**
 * The token the boot script clones with: one repository, read only, minted from
 * the installation on that repository's own owner, or the starter's own App
 * sign-in when that installation does not cover it.
 *
 * Refused rather than guessed. An owner the App is not installed on used to get
 * the FIRST installation's token - somebody else's account. A repository the
 * installation does not reach is GitHub refusing the scope (422), which only an
 * administrator can change; anything else GitHub or the network answers is
 * worth trying again rather than reconfiguring.
 */
async function cloneToken(userId: string | null, repoFullName: string): Promise<string> {
    try {
        return await sessionRepositoryToken(userId, repoFullName, scoping.CLONE_PERMISSIONS);
    } catch (error) {
        if (error instanceof RepositoryTokenRefusal) throw new SessionRefusal(error.sentence);
        throw error;
    }
}

/** The repository's setup script and whether it may fail. Null for a repository
 *  that is gone, which runs nothing rather than refusing the session. */
/**
 * The repository's own agents (`.polaris/agents`, OpenCode's format) as the
 * files Claude Code and OpenCode read in a checkout, encoded for the boot
 * environment. Empty for a workspace, a repository with none, or when GitHub
 * does not answer: the session starts either way.
 */
export async function repoAgentFilesFor(
    session: Pick<SessionView, "repoFullName" | "baseRef">,
    token: string,
    defaults: Record<string, string> = {}
): Promise<string> {
    const [owner, name] = session.repoFullName.split("/");
    if (!owner || !name) return "";
    const files = await repoAgentFiles(
        { owner, name, token: token || null },
        session.baseRef || null,
        [".polaris/agents"]
    ).catch(() => []);
    // Polaris's own role definitions first: the repository's win on a clash.
    const rendered = { ...defaults, ...sessionAgentFiles(files) };
    return Object.keys(rendered).length > 0 ? asFile(JSON.stringify(rendered)) : "";
}

/** The cues of the repository a session was started on. Empty for a workspace. */
async function repoCuesFor(sessionId: string): Promise<string> {
    const row = await prisma.agentSession
        .findUnique({ where: { id: sessionId }, select: { repo: { select: { cues: true } } } })
        .catch(() => null);
    return row?.repo?.cues ?? "";
}

/**
 * The session's environment, read as it is now. Only a container on this
 * Polaris takes one: a server or a computer is somebody's own machine, and
 * neither its network nor its setup is Polaris's to decide. A refusal from
 * the store (deleted, no longer the owner's, secrets that cannot be opened)
 * stops the start with its own sentence.
 */
async function environmentOf(session: SessionView) {
    let environment;
    try {
        environment = await environmentForBoot(session.id, session.ownerId);
    } catch (error) {
        if (error instanceof EnvironmentRefusal) throw new SessionRefusal(error.message);
        throw error;
    }
    if (environment && session.place !== "local") {
        throw new SessionRefusal(
            "Environments apply to sessions in Polaris's own containers. Pick no environment for a session on a server or a computer."
        );
    }
    return environment;
}

/**
 * Whether a restricted network can be enforced where the session is going,
 * or the sentence that says why not. Fail closed: a session whose environment
 * limits its network never starts where the limit cannot be applied - on a
 * pool server, or beside a host daemon too old to make a sealed network.
 */
export function egressRefusal(
    hostId: string | null,
    capabilities: { privateNetworks: boolean; sealedNetworks?: boolean }
): string | null {
    if (hostId)
        return "This session's environment limits its network, which only this Polaris's own machine can enforce.";
    if (!capabilities.privateNetworks || !capabilities.sealedNetworks)
        return "This session's environment limits its network, and this Polaris cannot enforce that yet. Install the latest update from Settings, or pick an environment with full network access.";
    return null;
}

async function repoSetupFor(
    repoId: string
): Promise<{ setupScript: string; setupRequired: boolean } | null> {
    return prisma.agentRepo.findUnique({
        where: { id: repoId },
        select: { setupScript: true, setupRequired: true }
    });
}

/**
 * A file's contents, as an environment value.
 *
 * The host daemon refuses any environment value carrying a control character,
 * and it is right to: these are rendered into a compose file, and a newline in
 * one of them writes YAML of its own. Every value below that is a FILE has
 * newlines by definition, so each one travels base64-encoded and the boot script
 * decodes it. See the note beside the decode in `session-commands.ts`.
 */
function asFile(contents: string): string {
    return Buffer.from(contents, "utf8").toString("base64");
}

/** The other repositories, each with the starter's own sign-in and no other:
 *  one whose sign-in is gone by now says so on the session. */
async function extraClones(session: SessionView): Promise<string> {
    const userId = session.ownerId;
    if (!userId || !session.extraRepos?.length) return "";
    const found = await Promise.all(
        session.extraRepos.map(async (each) => {
            const owner = each.repo.split("/")[0]!;
            const token = await githubTokenForUser(userId, owner).catch(() => null);
            const header = token ? cloneAuthHeader(token) : null;
            return { ...each, header };
        })
    );
    return extraCloneLines(found);
}

/**
 * The environment the boot script reads. One place, so the container and the
 * server are handed the same names for the same things.
 *
 * The agent's own credential goes in last and is allowed to be absent: a machine
 * where the tool is already signed in needs nothing, and a tool Polaris holds no
 * sourced credential for gets nothing rather than a guess.
 */
/** Telemetry opt-outs of the tools a session runs: Claude Code, the GitHub CLI, Next.js, Vercel, Astro, Wrangler and anything honoring DO_NOT_TRACK. */
const TELEMETRY_OFF: Record<string, string> = {
    DO_NOT_TRACK: "1",
    DISABLE_ERROR_REPORTING: "1",
    DISABLE_TELEMETRY: "1",
    NEXT_TELEMETRY_DISABLED: "1",
    VERCEL_TELEMETRY_DISABLED: "1",
    ASTRO_TELEMETRY_DISABLED: "1",
    WRANGLER_SEND_METRICS: "false",
    GH_TELEMETRY: "false"
};

function bootEnv(boot: Bootstrap): Record<string, string> {
    const env = guardEnv({
        // No tool the agent runs reports home. First, so an environment that
        // wants one of them on says so; the session image sets the same.
        ...TELEMETRY_OFF,
        // The images set no locale, and tmux draws every non-ASCII character as
        // an underscore without one. Not on somebody's server: see
        // SESSION_BOOT_FOR_HOST, which keeps theirs.
        ...(boot.home ? { LANG: "C.UTF-8" } : {}),
        // The environment's variables and secrets first, so every name of
        // Polaris's below wins (the schema keeps them from using those anyway).
        ...environmentEnv(boot.environment),
        // The owner's own, over the environment's, under Polaris's.
        ...boot.ownLaunch.variables,
        POLARIS_AGENT_EXTRA: boot.ownLaunch.args,
        GITHUB_REPOSITORY: boot.repoFullName,
        GIT_AUTH_HEADER: boot.cloneHeader,
        POLARIS_EXTRA_REPOS: boot.extraClones ? asFile(boot.extraClones) : "",
        POLARIS_EXTRA_DIRS: boot.extraDirs ?? "",
        POLARIS_WORKDIR: boot.workdir,
        POLARIS_STATE_DIR: boot.stateDir,
        POLARIS_AGENT_CONFIG: boot.agentConfig,
        POLARIS_BRANCH: boot.branch,
        POLARIS_BASE_REF: boot.baseRef,
        POLARIS_TMUX: commands.TMUX_SESSION,
        // Who the agent runs as where Polaris owns the machine. The stock Node
        // image ships this account, and every one of these tools refuses its own
        // skip-permissions flag while running as root. Empty on an enrolled
        // server: there we already are somebody, and choosing a different
        // account on their machine is not Polaris's to do.
        POLARIS_RUNAS: boot.runAs,
        // The home that is kept between sessions, so a sign-in done once is
        // done and the agent installs once rather than every time. Empty on an
        // enrolled server: there the home is somebody's own.
        POLARIS_HOME: boot.home,
        // Whether Polaris is carrying a credential of its own for this tool.
        // Only decides whether the terminal says a word about signing in - a
        // session with nothing linked still works, because the person can sign
        // in in that terminal and the home keeps it.
        POLARIS_SIGNED_IN: Object.keys(boot.credentials).length > 0 ? "1" : "",
        POLARIS_COLS: String(commands.TMUX_COLS),
        POLARIS_ROWS: String(commands.TMUX_ROWS),
        POLARIS_AGENT_BINARY: boot.agentBinary,
        POLARIS_AGENT_COMMAND: boot.agentCommand,
        POLARIS_AGENT_INSTALL: boot.agentInstall,
        POLARIS_AGENT_LAUNCHER: boot.agentLauncher,
        POLARIS_AGENT_RESUME: boot.agentResume,
        POLARIS_AGENT_HEADLESS: boot.agentHeadless,
        POLARIS_AGENT_FORK: boot.agentFork,
        POLARIS_AGENT_RESUME_ID: boot.agentResumeId,
        POLARIS_AGENT_HOOK_ARGS: boot.agentHookArgs,
        POLARIS_AGENT_HOOK_PROBE: boot.agentHookProbe,
        // Base64 like every other file here; the boot writes it to the path
        // named, which must be inside the state directory.
        POLARIS_AGENT_HOOK_FILE: boot.agentHookConfig ? asFile(boot.agentHookConfig.contents) : "",
        POLARIS_AGENT_HOOK_PATH: boot.agentHookConfig?.path ?? "",
        POLARIS_ENIGMA_SETUP: boot.enigmaSetup,
        POLARIS_ENIGMA_CONFIGURE: boot.enigmaConfigure,
        POLARIS_FIRST_RUN: boot.firstRun,
        POLARIS_HOOK_SCRIPT: asFile(boot.hookScript),
        POLARIS_HOOK_SETTINGS: asFile(boot.hookSettings),
        POLARIS_MEMORY_SYNC: boot.memorySync ? asFile(boot.memorySync) : "",
        POLARIS_SKILLS_SYNC: boot.skillsSync ? asFile(boot.skillsSync) : "",
        POLARIS_CREDENTIAL_FILES: boot.credentialFiles,
        POLARIS_MCP_CONFIG: asFile(boot.mcpConfig),
        POLARIS_MCP_TOOLS_CONFIG: asFile(boot.mcpToolsConfig),
        POLARIS_TOOLS_MCP: asFile(boot.toolsServer),
        POLARIS_BROWSER_MCP: boot.browserServer ? asFile(boot.browserServer) : "",
        POLARIS_GIT_CREDENTIAL: boot.gitCredential ? asFile(boot.gitCredential) : "",
        POLARIS_GIT_NAME: boot.gitIdentity?.name ?? "",
        POLARIS_GIT_EMAIL: boot.gitIdentity?.email ?? "",
        POLARIS_GIT_SCOPE: boot.gitIdentityScope,
        POLARIS_REPO_SETUP: boot.repoSetup,
        POLARIS_REPO_SETUP_REQUIRED: boot.repoSetupRequired ? "yes" : "",
        POLARIS_REPO_AGENTS: boot.repoAgents,
        POLARIS_AGENT_POLICY: boot.agentPolicy,
        POLARIS_AGENT_POLICY_PATH: boot.agentPolicyPath,
        // Told to the agent, so a framework that needs its base path can be
        // started under it (see PREVIEW_PROMPT).
        POLARIS_PREVIEW_BASE: boot.previewBase,
        ...sizingEnv(boot),
        ...boot.screenEnv,
        ...boot.nativeEnv,
        ...boot.subagentEnv,
        ...boot.autonomyEnv,
        // The egress proxy, where the network is restricted: after everything
        // of the environment's, so nothing it sets can point elsewhere.
        ...boot.proxyEnv,
        // The tool's own variable naming that file. Before the credentials, so
        // nothing Polaris sets for its hooks can take a credential's place.
        ...(boot.agentHookConfig ? { [boot.agentHookConfig.env]: boot.agentHookConfig.path } : {}),
        ...boot.credentials
    });
    return commands.withEnvNames(env);
}

/**
 * A session's subagent sizing from the person's Polar preferences (null when
 * they could not be read): each field empty for its default.
 */
export function sizingBoot(
    cliId: string,
    sizing: { workflowSize: string | null; maxConcurrentAgents: number | null } | null
): Pick<Bootstrap, "workflowSize" | "maxAgents" | "concurrencyEnv"> {
    const maxAgents = sizing?.maxConcurrentAgents ?? null;
    return {
        workflowSize: sizing?.workflowSize ?? "",
        maxAgents: maxAgents === null ? "" : String(maxAgents),
        concurrencyEnv: core.agentConcurrencyEnv(cliId, maxAgents)
    };
}

/**
 * How a session's subagent models are set, from the tier setting. Only Claude
 * Code takes either route, and neither when Enigma's own routing is on for the
 * session (it already picks them). "By task" ships agent definitions with a
 * model each; "One model" sets the tool's variables. Pure, so asserted.
 */
export function subagentRouting(
    cliId: string,
    enigma: Pick<core.ResolvedEnigma, "enabled" | "config" | "subagentModels">
): { definitions: boolean; env: boolean } {
    const open = cliId === "claude" && !core.enigmaRoutesSubagents(enigma);
    const pinned = core.pinnedSubagentModel(enigma.subagentModels) !== null;
    return { definitions: open && !pinned, env: open && pinned };
}

/**
 * The boot variables that carry it. Plain tokens ("medium", "6") or empty: the
 * native engine reads them with defaults in code (`native/launch.ts`), and the
 * tool's own variable is set only where it documents one. Pure, so asserted.
 */
export function sizingEnv(
    boot: Pick<Bootstrap, "workflowSize" | "maxAgents" | "concurrencyEnv">
): Record<string, string> {
    return {
        POLARIS_WORKFLOW_SIZE: boot.workflowSize,
        POLARIS_MAX_AGENTS: boot.maxAgents,
        ...boot.concurrencyEnv
    };
}

/**
 * The hook configuration of a session's own for a tool pointed at one through
 * a variable (`museSessionHooks`, `codewhaleSessionConfig`), at its path in
 * the state directory. Null for any other tool. Only where Polaris owns the
 * machine, which is also where the state directory is a fixed absolute path.
 */
export function sessionHookConfig(
    cliId: string,
    stateDir: string,
    { webhook }: { webhook: string }
): { path: string; env: string; contents: string } | null {
    const config =
        cliId === "muse"
            ? core.museSessionHooks(`${stateDir}/hook.sh`)
            : cliId === "codewhale"
              ? core.codewhaleSessionConfig(`${stateDir}/codewhale-lifecycle.jsonl`, webhook)
              : null;
    return config
        ? { path: `${stateDir}/${config.name}`, env: config.env, contents: config.contents }
        : null;
}

/**
 * Catch a value the daemon would refuse, here, where it can be said in a
 * sentence.
 *
 * The daemon's rejection names the variable, which is a name nobody outside this
 * file has ever seen, and it arrives as the reason a session failed. The three
 * file-shaped values above are encoded and cannot trip it; what remains is a
 * branch, a repository name or a command somebody typed, and if one of those
 * ever carries a newline the honest thing to say is which of them and that it is
 * a Polaris fault rather than something the reader can fix.
 */
export function guardEnv(env: Record<string, string>): Record<string, string> {
    for (const [key, value] of Object.entries(env)) {
        if (core.hasControlCharacter(value)) {
            throw new Error(
                `Polaris built an unusable value for ${key} and stopped rather than start a broken session.`
            );
        }
    }
    return env;
}

// ---------------------------------------------------------------------------
// Starting
// ---------------------------------------------------------------------------

/**
 * Bring a session up.
 *
 * Returns once the machine has a process, not once the agent is ready: the agent
 * reports its own readiness through the hooks, and holding this call open for an
 * npm install would tie a click to a minute of somebody else's network.
 */
export async function startSession(session: SessionView, token: string): Promise<void> {
    try {
        // Bounded, so no awaited step - a pull, a placement, a daemon that
        // accepted the call and never answered - can leave the session on
        // "Starting" with nothing to read (BUG-0279). What the abandoned work
        // starts later finds the session ended (`markSessionStarted`), and its
        // container is the leftover sweep's.
        await startDeadline.withDeadline(
            bringUp(session, token),
            startDeadline.START_TIMEOUT_MS,
            () => new SessionRefusal(startDeadline.START_TIMED_OUT)
        );
    } catch (error) {
        // What lands on the session is what somebody will read on it, so the
        // internals of a daemon or an SSH failure stop here. See `readableFailure`.
        // Both: the sentence goes on the session, and what actually happened
        // goes with it. See `failureDetail` - a reason removed from a screen
        // nobody can replace with a log is a reason nobody has.
        await finishSession(
            session.id,
            "failed",
            readableFailure(error, `starting ${session.id}`),
            failureDetail(error)
        );
        throw error;
    }
}

/** The start itself: the machine, then the note that it has one. */
async function bringUp(session: SessionView, token: string): Promise<void> {
    // Polaris's own agent on a computer is the desktop app's to fetch and
    // start; one from before it is refused there (`startOnComputer`).
    if (session.place === "computer") {
        await computer.startOnComputer(session, token);
        await markSessionStarted(session.id, "", "");
        return;
    }
    const boot = await bootstrapFor(session, token);
    // A queued fork or copy starts with its carried work already waiting.
    const carry = () =>
        void applyCarriedWork(session.id).catch((error: unknown) =>
            logDeliveryFailure(session.id, "carried work not applied", error)
        );
    if (session.place === "host") {
        await startOnHost(session, boot);
        await markSessionStarted(session.id, "", boot.workdir);
        carry();
        await noteRootServer(session);
    } else {
        await startPlaced(session, boot);
        await markSessionStarted(
            session.id,
            commands.sessionContainerName(session.id),
            boot.workdir
        );
        carry();
        // Loaded here: the notice reaches every channel, which this file has no other use for.
        void import("./machine/notices")
            .then((machine) => machine.noticeMachine(session.id, "ready"))
            .catch(() => undefined);
    }
}

/**
 * Place a container session on the pool and bring it up there.
 *
 * A server that will not take it (unreachable, its engine refusing) is left
 * out and the session is placed once more, on another server or this box,
 * rather than failed: one machine going away must not fail the sessions that
 * happened to be sent to it. A refusal Polaris wrote itself is not retried -
 * it would say the same thing anywhere.
 */
async function startPlaced(session: SessionView, boot: Bootstrap): Promise<void> {
    const box = await totalCeiling();
    // A restricted network is enforced only on this box, so the session is
    // placed nowhere else, and refused when this box cannot enforce it either.
    const sealed = boot.environment?.policy ? boot.environment.policy : null;
    if (sealed) {
        const refused = egressRefusal(null, getCapabilities());
        if (refused) throw new SessionRefusal(refused);
    }
    // Network secrets go to this box's own daemon and nowhere else, so a
    // session that carries them is placed here too.
    const boxOnly = needsEgressProxy(boot.environment);
    const place = async (current: SessionView, exclude: string[]) => {
        try {
            return await placement.placeSession(current, box, exclude, { boxOnly });
        } catch (error) {
            if (error instanceof placement.PoolFull) {
                throw new SessionRefusal(
                    "Every server Polar Code may use is full right now. Try again when a session finishes."
                );
            }
            throw error;
        }
    };
    // A session built from a saved machine runs where that one is. One already
    // placed elsewhere stays with its checkout, on the standard machine.
    const saved = await savedImageFor(session.id);
    if (saved && (!session.hostId || session.hostId === saved.hostId)) {
        if ((sealed || boxOnly) && saved.hostId)
            throw new SessionRefusal("That saved machine is on a server this environment cannot run on.");
        if (saved.hostId !== session.hostId)
            await prisma.agentSession.update({ where: { id: session.id }, data: { hostId: saved.hostId } });
        await startLocally({ ...session, hostId: saved.hostId }, boot);
        return;
    }
    const hostId = await place(session, []);
    try {
        await startLocally({ ...session, hostId }, boot);
    } catch (error) {
        if (!hostId || error instanceof SessionRefusal) throw error;
        console.error(
            `[agent-session] ${session.id}: server ${hostId} refused it, placing again:`,
            error
        );
        // Whatever it got as far as starting there - a spare, half a container -
        // goes, so nothing is left running under a name the session no longer
        // points at. Best effort: a server that refused may not answer this either.
        await withContainerPorts(hostId, (ports) =>
            ports.composeDown(commands.sessionContainerName(session.id))
        ).catch(() => undefined);
        const next = await place({ ...session, hostId: null }, [hostId]);
        await startLocally({ ...session, hostId: next }, boot);
    }
}

async function startLocally(session: SessionView, boot: Bootstrap): Promise<void> {
    const env = bootEnv(boot);
    const policy = boot.environment?.policy ?? null;
    const injection = boot.environment?.injection ?? [];
    if (needsEgressProxy(boot.environment)) {
        // Checked again where the container is made: never anywhere but here.
        const refused = policy
            ? egressRefusal(session.hostId, getCapabilities())
            : session.hostId
              ? (await readerWords("polar"))("environments.refusal.secretsOnlyHere")
              : null;
        if (refused) throw new SessionRefusal(refused);
        // Never a spare: it was started on an open network, with no proxy,
        // before anybody picked an environment.
        try {
            await startContainer(session, env, commands.SESSION_BOOT, policy, injection);
        } catch (error) {
            // Fail closed, in a sentence: the session never starts without the
            // proxy its environment needs. What the engine said is logged.
            if (error instanceof SessionRefusal) throw error;
            console.error(
                `[agent-session] ${session.id}: not started with its egress proxy:`,
                error
            );
            throw new SessionRefusal(
                (await readerWords("polar"))("environments.refusal.proxyFailed")
            );
        }
        return;
    }
    // A spare started while the message was typed already runs under this
    // session's name, past the slow part of a boot. See `session-spares`.
    if (!(await savedImageFor(session.id)) && (await claimSpare(session, env))) {
        // A spare was started before anybody picked a size.
        await fitMachine(session.id, session.hostId);
        return;
    }
    await startContainer(session, env, commands.SESSION_BOOT);
}

/**
 * Bring a session up on an enrolled server.
 *
 * The whole script, values and all, goes in on standard input. That is the same
 * choice the runner makes for the same reason: sshd runs a command line through a
 * shell where every user on the box can read it, and standard input is not
 * readable there. The values are shell-quoted because they are still going into a
 * shell, just a private one.
 */
/** Whether Claude Code meets root there, and so has no bypass mode. */
async function runsClaudeAsRoot(cliId: string, hostId: string | null): Promise<boolean> {
    if (cliId !== "claude" || !hostId) return false;
    return (await getHostConnectionUnscoped(hostId)).username === "root";
}

/** Says on the session, once it is up, that it will ask where it would not have. */
async function noteRootServer(session: SessionView): Promise<void> {
    try {
        if (await runsClaudeAsRoot(session.cli, session.hostId))
            await addSessionMessage(session.id, "system", ROOT_ASKS_NOTE);
    } catch (error) {
        console.error(`[agent-session] ${session.id} root note:`, error);
    }
}

async function startOnHost(session: SessionView, boot: Bootstrap): Promise<void> {
    if (!session.hostId) throw new Error("That session names no server to run on.");
    // Unscoped on purpose: which server a session may run on was settled when
    // the session was created, against the account that owns its repository.
    // Re-asking here would need an owner this call does not have, and taking
    // one from the row would be checking a value against itself.
    const host = await getHostConnectionUnscoped(session.hostId);
    const lease = await borrowSsh("exec", host.id, {
        host: host.address,
        port: host.port,
        username: host.username,
        auth: host.auth,
        pinnedHostKey: host.hostKey
    });
    try {
        const assignments = Object.entries(bootEnv(boot))
            .map(([key, value]) => `${key}=${shellQuote(value)}`)
            .join("\n");
        const script = [
            "set -eu",
            commands.hostSessionScope(session.id, true),
            assignments,
            `export ${Object.keys(bootEnv(boot)).join(" ")}`,
            'mkdir -p "$(dirname "$POLARIS_WORKDIR")"',
            commands.SESSION_BOOT_FOR_HOST
        ].join("\n");
        // Output is collected rather than returned: the SSH primitive reports the
        // exit code and streams the rest, so what a failure SAID is only knowable
        // if somebody kept it.
        let said = "";
        const keep = (chunk: Buffer): void => {
            if (said.length < 4000) said += chunk.toString("utf8");
        };
        const result = await execCommand(lease.client, "sh -s", {
            input: script,
            onStdout: keep,
            onStderr: keep
        });
        if (result.code !== 0) {
            // What the machine printed goes to the log, not to the screen: it is
            // a shell's stderr, and the one thing it reliably contains is paths.
            // The exception is the boot script's own refusals, which were written
            // to be read - they are the lines that begin `polaris:`.
            console.error(
                `[agent-session] ${session.id} would not start:`,
                said.trim().slice(-2000)
            );
            const spoken = said
                .split("\n")
                .map((line) => line.trim())
                .filter((line) => line.startsWith("polaris: "))
                .map((line) => line.slice("polaris: ".length))
                .at(-1);
            throw new SessionRefusal(
                spoken
                    ? spoken.charAt(0).toUpperCase() + spoken.slice(1)
                    : "The server refused to start the session."
            );
        }
    } finally {
        lease.release();
    }
}

// ---------------------------------------------------------------------------
// Steering
// ---------------------------------------------------------------------------

/** Run one of the built commands wherever the session lives. */
export async function runInSession(
    sessionId: string,
    command: string,
    /** Whether to reach a session Polaris has already written off. Only the
     *  teardown does: it records the stop before it takes the machine down, so
     *  the one command that has to run after that would otherwise be refused by
     *  the guard that exists to stop somebody steering a dead session. */
    { evenIfFinished = false }: { evenIfFinished?: boolean } = {}
): Promise<{ code: number; output: string }> {
    const placement = await sessionPlacement(sessionId);
    if (!placement) throw new Error("That session no longer exists.");
    if (!evenIfFinished && core.isSessionOver(placement.state))
        throw new Error("That session has ended.");
    // A computer's runner takes protocol frames, not shell commands. Callers
    // that reach here for one treat it like any machine that did not answer.
    if (placement.place === "computer")
        throw new Error("That session runs on a computer, which takes no commands.");

    if (placement.place === "host") {
        if (!placement.hostId) throw new Error("That session names no server to run on.");
        const host = await getHostConnectionUnscoped(placement.hostId);
        const lease = await borrowSsh("exec", host.id, {
            host: host.address,
            port: host.port,
            username: host.username,
            auth: host.auth,
            pinnedHostKey: host.hostKey
        });
        try {
            let output = "";
            const result = await execCommand(lease.client, "sh -s", {
                // Its own tmux server and temporary directory. See `hostSessionScope`.
                input: `${commands.hostSessionScope(sessionId)}\n${command}`,
                onStdout: (chunk) => {
                    if (output.length < 200_000) output += chunk.toString("utf8");
                }
            });
            return { code: result.code, output };
        } finally {
            lease.release();
        }
    }

    if (!placement.containerId)
        throw new Error("That session never got as far as having a container.");
    const containerId = placement.containerId;
    // A paused machine takes no commands: resumed first.
    await wakeMachine(sessionId);
    const result = await withContainerPorts(placement.hostId, (ports) =>
        runStaged(ports, containerId, command)
    );
    return { code: result.code, output: result.output };
}

/**
 * Whether the boot left the custom tools' server out of a session because its
 * machine had no `node` to run it with (see PREPARE_WORKTREE). False for a
 * computer's session, which never gets the server, and wherever the machine
 * cannot be asked: the tools screen only explains a skip it can see.
 */
export async function toolsServerSkipped(
    sessionId: string,
    run: typeof runInSession = runInSession
): Promise<boolean> {
    const placement = await sessionPlacement(sessionId);
    if (!placement || placement.place === "computer") return false;
    const marker = `${stateDirFor({ id: sessionId, place: placement.place })}/${toolsMcp.TOOLS_NO_NODE_FILE}`;
    const result = await run(sessionId, `if [ -f "${marker}" ]; then echo skipped; fi`).catch(
        () => null
    );
    return (result?.output ?? "").split("\n").some((line) => line.trim() === "skipped");
}

/**
 * Run one of the built commands and insist that it worked.
 *
 * Steering is fire-and-forget by nature - tmux says nothing back about what the
 * agent made of a paste - so the exit code is the only evidence there is that the
 * keystrokes reached a terminal at all. Dropping it makes a prompt that was never
 * delivered indistinguishable from one the agent is already working on, which is
 * the one failure a transcript cannot show.
 */
async function steer(sessionId: string, command: string, whatFor: string): Promise<void> {
    const result = await runInSession(sessionId, command);
    if (result.code === 0) return;
    const said = result.output.trim().slice(-300);
    throw new Error(said ? `${whatFor}: ${said}` : whatFor);
}

/** How long a first prompt waits for the agent to open its terminal. A session
 *  boots by cloning a repository and installing an agent, so the budget is a slow
 *  network's worth of that rather than a click's worth. */
const AGENT_READY_TIMEOUT_MS = 10 * 60 * 1000;
/** How often the first prompt asks whether the agent is up. Each ask is one
 *  short command; at 5 s the prompt sat for up to 5 s after the agent was ready. */
const AGENT_READY_POLL_MS = 1000;
/** How long one ask waits on the machine for the answer to become yes, so the
 *  prompt goes the moment the agent is up. Short enough that a session ended
 *  meanwhile is noticed. */
const AGENT_READY_HOLD_S = 8;

/** A first message waiting for the agent it was written for. */
interface PendingDelivery {
    /** The session has another agent by now, which is told by a note of its own. */
    replaced: boolean;
}

/** Kept on the process: a switch and the delivery it overtakes can come in
 *  through different routes, each with its own copy of this module. */
const deliveryHolder = globalThis as unknown as {
    polarisPendingDeliveries?: Map<string, Set<PendingDelivery>>;
};
const pendingDeliveries = (deliveryHolder.polarisPendingDeliveries ??= new Map<
    string,
    Set<PendingDelivery>
>());

/** Run a first delivery so that a change of agent can call it off. */
async function whilePending(
    sessionId: string,
    deliver: (delivery: PendingDelivery) => Promise<void>
): Promise<void> {
    const delivery: PendingDelivery = { replaced: false };
    const waiting = pendingDeliveries.get(sessionId) ?? new Set<PendingDelivery>();
    pendingDeliveries.set(sessionId, waiting.add(delivery));
    try {
        await deliver(delivery);
    } finally {
        waiting.delete(delivery);
        if (waiting.size === 0) pendingDeliveries.delete(sessionId);
    }
}

/** Call off what was waiting for the agent a session no longer has. */
export function dropPendingDeliveries(sessionId: string): void {
    for (const delivery of pendingDeliveries.get(sessionId) ?? []) delivery.replaced = true;
}

/**
 * Wait until there is a terminal to type into.
 *
 * `startSession` returns as soon as the machine has a process, which is minutes
 * before the agent exists: the boot still has a clone and an install in front of
 * it. Anything sent in that window goes to a tmux session that is not there yet,
 * so the paste fails and the prompt is simply lost. This is what a person does
 * instead - wait for the window to open, then type.
 */
async function waitForAgent(
    sessionId: string,
    delivery: PendingDelivery,
    timeoutMs = AGENT_READY_TIMEOUT_MS
): Promise<"ready" | "late" | "missing" | "replaced"> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        if (delivery.replaced) return "replaced";
        // A session that ended while this was waiting stops it, rather than
        // spending the whole budget on a machine that is gone.
        const placement = await sessionPlacement(sessionId);
        if (!placement) throw new Error("That session no longer exists.");
        if (core.isSessionOver(placement.state)) throw new Error("That session has ended.");
        // A machine part-way through its boot refuses the probe as often as it
        // answers no, and neither one is a reason to stop waiting.
        // Not `tmux has-session`: the setup runs inside that session now, so it
        // exists from the first second and answering on it delivered the prompt
        // into the middle of an install. Not the flag alone either: it is
        // written one line before the launch, and the launcher and the tool's
        // own startup are seconds in which it says yes and there is nothing to
        // type into - which is how a first prompt came to be echoed onto the
        // screen as text. The probe asks the terminal itself.
        const ready = await within(
            runInSession(
                sessionId,
                commands.unlessAgentMissing(
                    commands.untilReady(
                        `${commands.runnerReadyCommand(stateDirFor(placement))} || { ${commands.agentReadyCommand()}; }`,
                        AGENT_READY_HOLD_S
                    )
                )
            ),
            PROBE_TIMEOUT_MS,
            "the agent's machine"
        ).catch(() => null);
        if (delivery.replaced) return "replaced";
        if (ready?.code === 0) return "ready";
        if (ready?.code === commands.AGENT_MISSING_EXIT) return "missing";
        if (Date.now() + AGENT_READY_POLL_MS >= deadline) return "late";
        await new Promise((resolve) => setTimeout(resolve, AGENT_READY_POLL_MS));
    }
}

/**
 * Put the unpushed work a fork or a copy carries into its checkout, once the
 * checkout is there. Nothing for any other session. One that does not apply is
 * said on the session, which goes on with what was pushed.
 */
export async function applyCarriedWork(sessionId: string): Promise<void> {
    if (!(await carried.isWorkWaiting(sessionId))) return;
    if ((await waitForAgent(sessionId, { replaced: false })) !== "ready") return;
    if (await carried.applyStagedWork(sessionId, runInSession)) return;
    await addSessionMessage(sessionId, "system", carried.CARRY_PROBLEMS.failed).catch(
        (error: unknown) => logDeliveryFailure(sessionId, "could not say so on the session", error)
    );
}

/** The longest one delivery step may take before the person is told instead. A
 *  command that never answers would otherwise leave the session on "Starting"
 *  with nothing said. */
const PROBE_TIMEOUT_MS = 30 * 1000;
const ATTACHMENTS_TIMEOUT_MS = 5 * 60 * 1000;
const PROMPT_TIMEOUT_MS = 8 * 60 * 1000;

/** `work`, or a rejection naming `step` once `ms` has passed. The work itself is
 *  not canceled: there is no way to take a command back from the machine. */
function within<T>(work: Promise<T>, ms: number, step: string): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${step} did not answer in time`)), ms);
    });
    return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** How many times a first paste looks for the screen to stop changing. */
const SETTLE_POLLS = 30;
const PASTE_ATTEMPTS = 5;
const PASTE_SHOWS_POLLS = 6;
const PASTE_SHOWS_POLL_MS = 500;
const PASTE_RETRY_MS = 3000;

/** The visible end of a pane, or "" where it cannot be read. */
async function paneScreen(sessionId: string, target: string): Promise<string> {
    const result = await runInSession(sessionId, commands.captureCommand(50, target)).catch(
        () => null
    );
    return result?.code === 0 ? result.output : "";
}

/**
 * Paste into a full-screen tool that has only just started, and make sure it
 * took the text.
 *
 * A tool takes the terminal into raw mode before its input box exists (OpenCode
 * draws, loads its plugins and migrates its database first), and a paste in
 * that window is read and dropped while tmux reports success. So the screen is
 * let settle, and a paste that changes nothing on it is pasted again. A screen
 * that cannot be read is pasted to once, unchecked.
 */
async function pasteUntilShown(
    sessionId: string,
    cli: string,
    text: string,
    target: string
): Promise<void> {
    let seen = await paneScreen(sessionId, target);
    for (let poll = 0; seen && poll < SETTLE_POLLS; poll++) {
        await pause(AGENT_READY_POLL_MS);
        const now = await paneScreen(sessionId, target);
        const settled = now === seen && now.trim() !== "";
        seen = now;
        if (settled) break;
    }
    for (let attempt = 1; ; attempt++) {
        const before = await paneScreen(sessionId, target);
        // Pasting at a sign-in menu picks an option of it instead of asking anything.
        if (asksToSignIn(cli, before)) throw new SignInNeeded(cli);
        await steer(
            sessionId,
            commands.pastePromptCommand(text, target),
            "The agent's terminal did not take the prompt"
        );
        if (!before) return;
        for (let poll = 0; poll < PASTE_SHOWS_POLLS; poll++) {
            await pause(PASTE_SHOWS_POLL_MS);
            if ((await paneScreen(sessionId, target)) !== before) return;
        }
        if (attempt >= PASTE_ATTEMPTS)
            throw new Error("the agent's screen never showed the pasted text");
        await pause(PASTE_RETRY_MS);
    }
}

/** What a computer's runner said to a capture, in the scripts' words. */
function computerCapture(answer: core.SnapshotAnswer | null): snapshots.CaptureResult | null {
    switch (answer?.kind) {
        case "captured":
            return { kind: "captured", id: answer.id };
        case "kept":
            return { kind: "kept", id: answer.id, undoneLabel: answer.undoneLabel };
        case "nocheckout":
        case "failed":
            return { kind: answer.kind };
        default:
            return null;
    }
}

/** Take a turn's snapshot where the session runs: its container or server
 *  through the script, a computer through its runner (only one that keeps
 *  snapshots; an older desktop is skipped). Never longer than
 *  `CAPTURE_TIMEOUT_S`; null when it said nothing in time. */
async function captureTurn(
    sessionId: string,
    placement: { place: core.AgentSessionPlace; workdir: string },
    text: string
): Promise<snapshots.CaptureResult | null> {
    const capture = (async () => {
        if (placement.place !== "computer")
            return snapshots.parseCapture(
                (
                    await runInSession(
                        sessionId,
                        snapshots.captureScript({ workdir: placement.workdir, prompt: text })
                    )
                ).output
            );
        const runnerId = await computerSessionRunner(sessionId);
        if (!runnerId) return null;
        const label = text.replace(/\s+/g, " ").trim().slice(0, core.SNAPSHOT_LIMITS.labelChars);
        return computerCapture(
            await runComputerSnapshot({ id: sessionId, runnerId }, { kind: "capture", label })
        );
    })().catch((error: unknown) => {
        console.error(`polaris: could not snapshot session ${sessionId} before a turn:`, error);
        return null;
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), snapshots.CAPTURE_TIMEOUT_S * 1000);
    });
    return Promise.race([capture, late]).finally(() => clearTimeout(timer));
}

/**
 * Snapshot the checkout before a turn (`session-snapshots.ts`), so the turn can
 * be undone, and hand back the prompt to send. When an undo was in progress the
 * snapshot keeps it, and the agent is told which message was undone: its own
 * conversation cannot be cut from here. Never holds a prompt longer than
 * `CAPTURE_TIMEOUT_S`, and a snapshot that fails only loses the undo point.
 */
async function snapshotBeforeTurn(
    sessionId: string,
    placement: { place: core.AgentSessionPlace; workdir: string },
    text: string
): Promise<string> {
    const said = await captureTurn(sessionId, placement, text);
    return said?.kind === "kept"
        ? `${snapshots.undoneNote(said.undoneLabel)}

${text}`
        : text;
}

/**
 * Snapshot the checkout for a prompt somebody typed straight into the session's
 * terminal, which Polaris hears of only from the agent's prompt hook. Taken as
 * soon as the hook reports it, so the agent may already have begun; a prompt
 * Polaris sent itself was snapshotted before it went, and the script takes the
 * same files moments later as that same turn.
 */
export async function snapshotTypedPrompt(sessionId: string, text: string): Promise<void> {
    const placement = await sessionPlacement(sessionId).catch(() => null);
    if (!placement || core.isSessionOver(placement.state)) return;
    await captureTurn(sessionId, placement, text);
}

/**
 * Send a session something to work on.
 *
 * Two calls with a wait between them, and the wait is the point: the paste has to
 * have reached the agent before the newline that submits it means anything, and
 * sending both at once sends half a prompt. The text is recorded as a message
 * first, so what somebody asked for survives even if the machine has gone away.
 */
export async function promptSession(
    sessionId: string,
    text: string,
    options: {
        fromChat?: boolean;
        /** Held in Chat: a Chat that will not start hands the turn to the
         *  terminal instead of failing it (`remoteTurn`). Never hands off. */
        chatFallback?: boolean;
        /** For an agent that has only just started: check that a typed prompt
         *  reached its screen (`pasteUntilShown`). */
        confirmPaste?: boolean;
    } = {}
): Promise<void> {
    // A message resumes a paused machine, before anything is read or written.
    await wakeMachine(sessionId);
    // Work carried from another session is in the checkout before any turn.
    await applyCarriedWork(sessionId);
    // Before the prompt is queued, so the turn it starts reads the credentials
    // as they are now rather than as they were when the machine booted.
    // The placement is read alongside, rather than after, so a turn waits on one
    // round trip of reads instead of two.
    const [, stored] = await Promise.all([
        refreshCredentials(sessionId),
        sessionPlacement(sessionId)
    ]);
    // A session whose runner takes its prompts gets this one as a file in the
    // queue: nothing typed, nothing that has to look ready first.
    if (!stored) throw new Error("That session no longer exists.");
    const placement = await reconcileTerminalBack(sessionId, stored);
    if (placement.place === "computer")
        return computer.promptOnComputer(
            sessionId,
            await snapshotBeforeTurn(sessionId, placement, text)
        );
    const sent = await snapshotBeforeTurn(sessionId, placement, text);
    const viaChat = options.fromChat || (options.chatFallback && placement.surface === "chat");
    if (viaChat && (await remoteTurn(sessionId, placement, sent))) return;
    if (acpProviders.usesAcp(placement)) return acpPrompt(sessionId, placement.cli, sent);
    const queued = await runInSession(
        sessionId,
        commands.queuePromptCommand(stateDirFor(placement), sent)
    ).catch(() => null);
    if (queued?.code === 0) return;
    // The interface is open beside the runner: the prompt goes to it, typed.
    const target =
        queued?.code === commands.NOT_QUEUED.interfaceOpen
            ? `${commands.TMUX_SESSION}:${commands.INTERFACE_WINDOW}`
            : commands.TMUX_SESSION;
    if (
        queued &&
        queued.code !== commands.NOT_QUEUED.interactive &&
        target === commands.TMUX_SESSION
    )
        throw new Error("The agent's machine did not take the prompt");
    const since = new Date();
    if (options.confirmPaste) await pasteUntilShown(sessionId, placement.cli, sent, target);
    else
        await steer(
            sessionId,
            commands.pastePromptCommand(sent, target),
            "The agent's terminal did not take the prompt"
        );
    await new Promise((resolve) => setTimeout(resolve, commands.submitDelayMs(sent)));
    await steer(
        sessionId,
        commands.submitCommand(target),
        "The prompt was pasted but not submitted"
    );
    if (options.confirmPaste) await confirmTaken(sessionId, placement.cli, sent, target, since);
}

/** How often a hooked tool is asked whether it took the prompt, how many asks
 *  pass before Enter is pressed again, and how many times it is. */
const TAKEN_POLL_MS = 1000;
const TAKEN_POLLS_PER_ENTER = 8;
const TAKEN_ENTERS = 10;

/**
 * Make sure a hooked tool actually took its first prompt.
 *
 * A tool that is still booting draws its input box and accepts the paste, but
 * can drop the Enter (OpenCode on a cold machine): the text sits in the box,
 * tmux reports success and the session stays on "Starting". Its own prompt hook
 * is the proof; while there is none and the text is still on screen, Enter is
 * pressed again. Enter on an empty box does nothing, so a hook that is merely
 * late costs nothing. The text is never pasted again, which could run it twice.
 */
async function confirmTaken(
    sessionId: string,
    cli: string,
    text: string,
    target: string,
    since: Date
): Promise<void> {
    if (core.agentCliById(cli)?.observe !== "hooks") return;
    const snippet = (text.trim().split("\n")[0] ?? "").slice(0, 16);
    for (let enter = 0; ; enter++) {
        for (let poll = 0; poll < TAKEN_POLLS_PER_ENTER; poll++) {
            const heard = await prisma.agentSessionEvent.findFirst({
                where: {
                    sessionId,
                    kind: { in: ["prompt", "turn.end"] },
                    createdAt: { gte: since }
                },
                select: { id: true }
            });
            if (heard) return;
            await pause(TAKEN_POLL_MS);
        }
        const screen = await paneScreen(sessionId, target);
        // A collapsed long paste reads "[Pasted ...]" in place of the text.
        const held = screen.includes(snippet) || /\[pasted/i.test(screen);
        if (!held || enter >= TAKEN_ENTERS) break;
        await steer(
            sessionId,
            commands.submitCommand(target),
            "The prompt was pasted but not submitted"
        );
    }
    throw new Error("the agent never reported taking it");
}

/**
 * Send a turn again through the runner's queue only, after its credentials
 * were moved to another account. Never typed: an agent process already running
 * in the terminal keeps the variables it started with, so typing the turn into
 * it would meet the same limit and move the session through every account.
 * False when the session has no runner taking prompts, or its interface is
 * open; the turn then waits for the person.
 */
export async function queueTurnAgain(sessionId: string, text: string): Promise<boolean> {
    await wakeMachine(sessionId);
    const [, placement] = await Promise.all([
        refreshCredentials(sessionId),
        sessionPlacement(sessionId)
    ]);
    if (!placement) return false;
    const queued = await runInSession(
        sessionId,
        commands.queuePromptCommand(stateDirFor(placement), text)
    ).catch(() => null);
    return queued?.code === 0;
}

/**
 * A turn sent again to a session held in Chat, on the account its row now
 * names: the driver is closed so the next agent reads those credentials.
 * Null for a session that is not in Chat.
 */
export async function promptChatAgain(sessionId: string, text: string): Promise<boolean | null> {
    const placement = await sessionPlacement(sessionId);
    if (!placement || !acpProviders.usesAcp(placement)) return null;
    acpDrivers.closeAcpDriver(sessionId);
    await promptSession(sessionId, text, { fromChat: true });
    return true;
}

/**
 * The prompt somebody started a session with, delivered once there is an agent to
 * deliver it to.
 *
 * Separate from `promptSession` because the wait belongs to this one case: every
 * later prompt is typed at a session that is already running, and one of those
 * failing is worth hearing about immediately rather than after ten minutes of
 * polling. Failure is written into the transcript, because the person who typed
 * it has already been told the session started.
 */
export async function deliverFirstPrompt(
    sessionId: string,
    text: string,
    files: {
        session: SessionView;
        userId: string;
        files: readonly attachments.SessionAttachment[];
    } | null = null
): Promise<void> {
    await whilePending(sessionId, async (delivery) => {
        try {
            const agent = await waitForAgent(sessionId, delivery);
            if (agent === "missing") return await endWithoutAgent(sessionId);
            if (agent === "late") {
                throw new Error("its agent never opened a terminal to type into");
            }
            // Once the agent is up, the checkout is there to write into. An agent
            // that took over reads the prompt in its own note, and finds the files.
            if (files)
                await within(
                    placeAttachments(files.session, files.userId, files.files),
                    ATTACHMENTS_TIMEOUT_MS,
                    "writing the attached files"
                );
            if (delivery.replaced) return;
            // Cues are extra context: a slow or failed read never costs the prompt.
            const cues = await within(
                repoCuesFor(sessionId),
                PROBE_TIMEOUT_MS,
                "reading cues"
            ).catch((error: unknown) => {
                logDeliveryFailure(sessionId, "first prompt sent without cues", error);
                return "";
            });
            if (delivery.replaced) return;
            await beginInChat(sessionId);
            // A session held in Chat from its start (Polar Code holds Claude and
            // Codex there) whose Chat will not start falls back to its terminal
            // rather than losing the first prompt, as a later message does.
            await within(
                promptSession(sessionId, withCues(cues, text), {
                    chatFallback: true,
                    confirmPaste: true
                }),
                PROMPT_TIMEOUT_MS,
                "sending the prompt"
            );
        } catch (error) {
            if (delivery.replaced) return;
            logDeliveryFailure(sessionId, "first prompt not delivered", error);
            if (error instanceof SignInNeeded) return sayNeedsSignIn(sessionId, error.cli);
            await addSessionMessage(
                sessionId,
                "system",
                `Polaris could not send the first prompt: ${error instanceof Error ? error.message : "unknown"}. Its terminal may be asking a question: open it to answer, then send the prompt again from the box below.`
            ).catch((writeError: unknown) =>
                logDeliveryFailure(sessionId, "could not say so on the session", writeError)
            );
            // Nothing else moves a session off "Starting" once its agent is up, and
            // one left there holds a slot until somebody stops it. Idle is the truth:
            // nothing is running, and the queue may take the slot back.
            await prisma.agentSession
                .updateMany({ where: { id: sessionId, state: "starting" }, data: { state: "idle" } })
                .catch((writeError: unknown) =>
                    logDeliveryFailure(sessionId, "could not leave the starting state", writeError)
                );
        }
    });
}

/**
 * Hold a session in Chat before its first prompt, for an agent whose sessions
 * begin there (`startsInChat`). A session that cannot be moved keeps its
 * terminal, where the prompt is typed as before.
 */
async function beginInChat(sessionId: string): Promise<void> {
    const placement = await sessionPlacement(sessionId);
    if (!placement || placement.surface === "chat") return;
    if (!acpProviders.startsInChat(placement.cli, placement.place)) return;
    await switchSessionSurface(sessionId, "chat").catch((error: unknown) =>
        logDeliveryFailure(sessionId, "the session did not begin in Chat", error)
    );
}

/** Put a session whose tool is asking to sign in on "Needs you", saying what
 *  to connect. */
async function sayNeedsSignIn(sessionId: string, cli: string): Promise<void> {
    const agent = core.agentCliById(cli);
    const label = agent?.label ?? cli;
    const ways = agent?.credentials.map((credential) => credential.label).join(" or ");
    try {
        await recordSessionEvents(sessionId, [
            { kind: "signin.needed", detail: `${label} is asking to sign in`, subject: "" }
        ]);
        await addSessionMessage(
            sessionId,
            "system",
            `${label} is asking to sign in, so the prompt was not sent. Connect ${ways ? `your ${ways}` : "its account"} under AI providers, then start a new session.`
        );
    } catch (error) {
        logDeliveryFailure(sessionId, "could not say it needs signing in", error);
    }
}

function logDeliveryFailure(sessionId: string, what: string, error: unknown): void {
    console.error(
        `[agent-session] ${sessionId}: ${what}:`,
        error instanceof Error ? error.message : "unknown"
    );
}

/**
 * The first prompt of a session that took over from another agent, or carries
 * on a stopped one: the whole conversation is written into the working
 * directory first (`session-handoff`), then the note naming it is sent. A file
 * that does not arrive leaves the note to stand alone, said on the session.
 */
export async function deliverHandoff(
    session: SessionView,
    note: string,
    file: { path: string; text: string },
    /** The note without the file, sent when the file could not be written. */
    bare: string = note
): Promise<void> {
    await whilePending(session.id, async (delivery) => {
        try {
            let sent = note;
            const agent = await waitForAgent(session.id, delivery);
            if (agent === "replaced") return;
            if (agent === "missing") return await endWithoutAgent(session.id);
            if (agent === "late") {
                throw new Error("its agent never opened a terminal to type into");
            }
            try {
                const workdir =
                    (await sessionPlacement(session.id))?.workdir || workdirFor(session);
                const bytes = new TextEncoder().encode(file.text);
                for (const command of attachments.attachmentCommands(workdir, [
                    { path: file.path, bytes }
                ])) {
                    await steer(
                        session.id,
                        command,
                        "The conversation file did not reach the session"
                    );
                }
            } catch (error) {
                if (delivery.replaced) return;
                console.error(
                    `[agent-session] ${session.id}: conversation file not written:`,
                    error instanceof Error ? error.message : "unknown"
                );
                await addSessionMessage(
                    session.id,
                    "system",
                    "Polaris could not write the earlier conversation into this session. The agent was given a summary of it."
                ).catch(() => undefined);
                sent = bare;
            }
            if (delivery.replaced) return;
            await beginInChat(session.id);
            await within(
                promptSession(session.id, sent, { chatFallback: true, confirmPaste: true }),
                PROMPT_TIMEOUT_MS,
                "sending the prompt"
            );
        } catch (error) {
            if (delivery.replaced) return;
            logDeliveryFailure(session.id, "earlier conversation not delivered", error);
            if (error instanceof SignInNeeded) return sayNeedsSignIn(session.id, error.cli);
            await addSessionMessage(
                session.id,
                "system",
                `Polaris could not send the earlier conversation: ${error instanceof Error ? error.message : "unknown"}. Tell the agent where things stand from the box below.`
            ).catch(() => undefined);
        }
    });
}

/**
 * Change a running session's permission mode, as its picker does mid-session.
 * Only for a tool that takes one; `from` is the mode it last reported.
 */
export async function changeSessionMode(
    sessionId: string,
    cliId: string,
    from: core.SessionPermissionMode | null,
    to: core.SessionPermissionMode
): Promise<void> {
    await wakeMachine(sessionId);
    const args = core.permissionModeArgs(cliId, to);
    const placement = await reconcileTerminalBack(sessionId, await sessionPlacement(sessionId));
    if (placement?.place === "computer")
        return computer.settingsOnComputer(sessionId, { permissionMode: to });
    if (placement && acpProviders.usesAcp(placement))
        return acpCall(() => acpDrivers.acpDriver(sessionId, placement.cli).setMode(to));
    if (!args || !placement) throw new Error("That session no longer exists.");
    const rooted =
        placement.place === "host" &&
        (await runsClaudeAsRoot(placement.cli, placement.hostId));
    if (rooted && to === "full") throw new SessionRefusal(ROOT_ASKS_NOTE);
    await steer(
        sessionId,
        // The native agent switches with its own `/config mode=`, not with
        // Claude Code's Shift+Tab cycle.
        placement.cli === core.NATIVE_AGENT_CLI
            ? commands.nativeModeCommand(stateDirFor(placement), args[1]!)
            : commands.permissionModeCommand(
                  stateDirFor(placement),
                  args[1]!,
                  commands.modePresses(from, to, !rooted)
              ),
        "The agent's terminal did not take the mode"
    );
}

/**
 * Change a running Claude session's model, as the thread's picker does
 * mid-session: for its next turn, or at once in an open interface.
 */
export async function changeSessionModel(sessionId: string, model: string): Promise<void> {
    await wakeMachine(sessionId);
    const placement = await sessionPlacement(sessionId);
    if (!placement) throw new Error("That session no longer exists.");
    // The native agent names a model as the compatible API does, under the
    // provider the session was started on; "default" is Polar's Automatic.
    const named =
        placement.cli === core.NATIVE_AGENT_CLI
            ? nativeModelId({
                  provider: (await sessionViewById(sessionId))?.modelChoice?.provider ?? "",
                  model
              })
            : model;
    if (placement.place === "computer")
        return computer.settingsOnComputer(sessionId, { model: named });
    await steer(
        sessionId,
        commands.modelCommand(stateDirFor(placement), named, acpProviders.usesAcp(placement)),
        "The agent's terminal did not take the model"
    );
}

/**
 * Change how hard a running session thinks: for its next turn, or at once in
 * an open interface. Only for a tool with an effort command.
 */
export async function changeSessionEffort(
    sessionId: string,
    cliId: string,
    level: core.AgentEffortLevel
): Promise<void> {
    const support = core.agentCliById(cliId)?.effort;
    if (!support || !support.levels.includes(level))
        throw new Error("That tool takes no effort level.");
    await wakeMachine(sessionId);
    const placement = await sessionPlacement(sessionId);
    if (!placement) throw new Error("That session no longer exists.");
    if (placement.place === "computer")
        return computer.settingsOnComputer(sessionId, { effort: level });
    await steer(
        sessionId,
        commands.effortCommand(
            stateDirFor(placement),
            support.command,
            level,
            acpProviders.usesAcp(placement)
        ),
        "The agent's terminal did not take the effort"
    );
}

/** Switch a running Claude session's fast mode on or off. */
export async function changeSessionFast(sessionId: string, on: boolean): Promise<void> {
    await wakeMachine(sessionId);
    const placement = await sessionPlacement(sessionId);
    if (!placement) throw new Error("That session no longer exists.");
    await steer(
        sessionId,
        commands.fastCommand(stateDirFor(placement), on, acpProviders.usesAcp(placement)),
        "The agent's terminal did not take fast mode"
    );
}

/** Whether a session's turn takes a message mid-turn at all (`steerTurn`). */
function steerable(placement: NonNullable<Awaited<ReturnType<typeof sessionPlacement>>>): boolean {
    return !core.isSessionOver(placement.state) && acpProviders.steersMidTurn(placement);
}

/** Whether `steerTurn` can deliver into this session, asked before work that
 *  only a delivered message needs (placing its files). Never throws. */
export async function canSteerTurn(sessionId: string): Promise<boolean> {
    const placement = await sessionPlacement(sessionId).catch(() => null);
    return !!placement && steerable(placement);
}

/**
 * Deliver a message into the turn the agent is on, so it reads it at its next
 * step and answers without stopping (Claude Code's own behavior for a message
 * typed mid-turn). Chat can, through the ACP steering extension or Codex's
 * `turn/steer`, and so can Polaris's own agent in the runner, which reads the
 * message from its state dir before its next step (`steerPromptCommand`).
 * Another runner turn (`claude -p`) has no input to add to. False whenever it
 * was not delivered, so the caller queues it instead; never throws.
 */
export async function steerTurn(sessionId: string, text: string): Promise<boolean> {
    const placement = await sessionPlacement(sessionId).catch(() => null);
    if (!placement || !steerable(placement)) return false;
    if (!acpProviders.usesAcp(placement)) {
        const handed = await runInSession(
            sessionId,
            commands.steerPromptCommand(stateDirFor(placement), text)
        ).catch((error: unknown) => {
            console.error(
                `[agent-session] ${sessionId}: the message did not reach the running turn`,
                error
            );
            return null;
        });
        return handed?.code === 0;
    }
    return acpDrivers
        .acpDriver(sessionId, placement.cli)
        .steer(text)
        .catch((error: unknown) => {
            console.error(
                `[agent-session] ${sessionId}: the message did not reach the running turn`,
                error
            );
            return false;
        });
}

/** Stop what the agent is doing without ending the session. */
export async function interruptSession(sessionId: string): Promise<void> {
    const placement = await reconcileTerminalBack(sessionId, await sessionPlacement(sessionId));
    if (placement?.place === "computer") return computer.interruptOnComputer(sessionId);
    // Every place a turn can run in is asked, since the one holding it is not
    // always the one the session is set to: a Chat session's turn can be in
    // the runner after a fallback, and a turn a restarted dashboard started is
    // held by no driver in this process.
    let stopped = false;
    let chatFailed = false;
    if (placement && acpProviders.usesAcp(placement))
        stopped = await acpCall(() =>
            acpDrivers.acpDriver(sessionId, placement.cli).cancel()
        ).catch((error: unknown) => {
            console.error(`[agent-session] ${sessionId}: Chat did not take the stop`, error);
            chatFailed = true;
            return false;
        });
    const runner = placement
        ? await runInSession(
              sessionId,
              commands.interruptTurnCommand(stateDirFor(placement))
          ).catch(() => null)
        : null;
    if (runner?.code === 0) return;
    // No turn anywhere: the runner has told the session its turn ended, so a
    // stale "Working" settles and Stop has nothing left to do. Not when Chat
    // could not be asked, since its turn may be the one still running.
    if (runner?.code === commands.NOT_INTERRUPTED.noTurn && !chatFailed) return;
    // No runner (or none that answered): the agent runs typed in its
    // terminal, where Ctrl+C stops it.
    if (!runner || runner.code === commands.NOT_QUEUED.interactive) {
        const typed = await steer(
            sessionId,
            commands.interruptCommand(),
            "The agent's terminal did not take the interrupt"
        ).then(
            () => true,
            (error: unknown) => {
                if (!stopped) throw error;
                return false;
            }
        );
        if (typed) return;
    }
    if (!stopped)
        throw new SessionRefusal("The agent is not running a turn that can be stopped from here.");
}

/**
 * Whether the session's agent has exited and left its window at the shell.
 *
 * A machine that does not answer is "no": the button this feeds types into the
 * terminal, and typing on a guess is how a launch line ends up as a prompt.
 */
export async function agentHasExited(sessionId: string): Promise<boolean> {
    const placement = await sessionPlacement(sessionId);
    if (!placement) return false;
    const result = await runInSession(
        sessionId,
        commands.agentExitedCommand(commands.TMUX_SESSION, stateDirFor(placement))
    ).catch(() => null);
    return result?.code === 0;
}

/**
 * Open the agent's own interface beside the runner, on the same conversation.
 * "interactive" for a session whose terminal already is the interface, "busy"
 * while a turn is running.
 */
export async function openAgentInterface(
    sessionId: string
): Promise<"opened" | "interactive" | "busy"> {
    const placement = await sessionPlacement(sessionId);
    if (!placement) throw new Error("That session no longer exists.");
    await refreshCredentials(sessionId);
    const result = await runInSession(
        sessionId,
        commands.openInterfaceCommand(stateDirFor(placement))
    );
    if (result.code === 0) return "opened";
    if (result.code === commands.NOT_OPENED.interactive) return "interactive";
    if (result.code === commands.NOT_OPENED.turnRunning) return "busy";
    throw new Error("The session's terminal did not open the agent's interface");
}

/**
 * Start the session's agent in protocol mode: `argv` (a provider binding's
 * launch line) in its own window, its input and output on the pipe
 * `acp/pipe-commands` describes. Starting again replaces the agent that was
 * there, and a connection still open on the old one ends (`PipeClosedError`).
 */
export async function startAcpAgent(sessionId: string, argv: readonly string[]): Promise<void> {
    const placement = await sessionPlacement(sessionId);
    if (!placement) throw new Error("That session no longer exists.");
    await refreshCredentials(sessionId);
    const stateDir = stateDirFor(placement);
    // In Chat the terminal holds no agent of its own: one a boot or a resume
    // started there would work the same checkout as this one. Unless the
    // terminal took the session back since whoever asked for this looked:
    // then the agent there is the person's, and nothing starts.
    const launched = await runInSession(
        sessionId,
        acpPipe.acpLaunchCommand(
            stateDir,
            argv,
            commands.TMUX_SESSION,
            acpPipe.terminalAgentStopCommand(stateDir)
        )
    );
    if (launched.code === acpPipe.ACP_TERMINAL_BACK) throw new AcpRefusal(TERMINAL_HAS_IT);
    if (launched.code === 0) return;
    const said = launched.output.trim().slice(-300);
    const whatFor = "The session's machine did not start the agent";
    throw new Error(said ? `${whatFor}: ${said}` : whatFor);
}

/** What `reconcileTerminalBack` reads of a placement. */
interface TerminalBackPlacement {
    id: string;
    place: core.AgentSessionPlace;
    cli: string;
    surface: acpProviders.SessionSurface;
}

/** Why Chat did not start: the terminal has the session. */
const TERMINAL_HAS_IT = "The terminal took this session back. Send it again to reach it there.";

/**
 * Bring the stored surface up to what the session's terminal did: when its
 * waiting script took the session back from Chat on a key (`acp/handoff.ts`),
 * the Chat driver is closed, the session is recorded in Terminal and the page
 * is told. Returns the placement as it now stands, so the caller acts on the
 * terminal instead of on Chat. Called before anything that reaches the Chat
 * driver, and by the hook the script reports with; a machine that does not
 * answer leaves the record as it was.
 */
export async function reconcileTerminalBack<T extends TerminalBackPlacement | null>(
    sessionId: string,
    placement: T
): Promise<T> {
    if (
        !placement ||
        placement.surface !== "chat" ||
        !handoff.handsOff(placement.cli, placement.place)
    )
        return placement;
    const back = await runInSession(
        sessionId,
        handoff.terminalBackCommand(stateDirFor(placement))
    ).catch(() => null);
    if (back?.output.trim() !== handoff.TERMINAL_BACK) return placement;
    // The waiting script already stopped Chat's agent and resumed the
    // conversation in the terminal; only the record is behind.
    acpDrivers.closeAcpDriver(sessionId);
    await prisma.agentSession.update({
        where: { id: sessionId },
        data: { surface: "terminal" },
        select: { id: true }
    });
    touchSession(sessionId);
    return { ...placement, surface: "terminal" } as T;
}

/**
 * A prompt in Chat; see `acp/session-driver` and `codex/session-driver`. A
 * Codex too old to have an app-server sends the session back to its terminal,
 * the way it ran before Chat, and the message goes there instead of failing.
 */
async function acpPrompt(sessionId: string, cli: string, text: string): Promise<void> {
    try {
        return await acpCall(() => acpDrivers.acpDriver(sessionId, cli).prompt(text));
    } catch (error) {
        if (error instanceof CodexNotInstalled) {
            const placement = await sessionPlacement(sessionId);
            return refuseUninstalled(sessionId, placement ?? { place: "local", containerId: null });
        }
        if (!(error instanceof CodexAppServerMissing)) throw error;
        console.error(
            `[agent-session] ${sessionId}: this Codex has no app-server, back to the terminal`
        );
        await switchSessionSurface(sessionId, "terminal");
        return promptSession(sessionId, text);
    }
}

/** Sessions whose Chat would not start lately, and when, in this process. */
const chatFailures = new Map<string, number>();

/**
 * A message from Polar Code to a session that can be answered in Chat
 * (`acp/handoff.ts`): a Terminal session that is idle hands its conversation
 * to Chat first, so the answer streams; one the terminal took back since the
 * last message is put back in Terminal before that is decided. True when the
 * message was sent; false leaves it to the terminal, as before. A Chat that
 * will not start here (no npx, no network, an adapter that exits) is logged
 * and the message goes to the terminal instead, with nothing shown.
 */
async function remoteTurn(
    sessionId: string,
    placement: NonNullable<Awaited<ReturnType<typeof sessionPlacement>>>,
    text: string
): Promise<boolean> {
    // One already in Chat is answered there whatever its agent, and falls back
    // to its terminal the same way when Chat will not start.
    if (placement.surface !== "chat" && !handoff.handsOff(placement.cli, placement.place))
        return false;
    const surface = placement.surface;
    const row = await prisma.agentSession.findUnique({
        where: { id: sessionId },
        select: { vendorSessionId: true }
    });
    const failedAt = chatFailures.get(sessionId);
    const route = handoff.remoteTurnRoute({
        cli: placement.cli,
        place: placement.place,
        surface,
        state: placement.state,
        vendorSessionId: row?.vendorSessionId ?? null,
        chatFailedRecently: failedAt !== undefined && Date.now() - failedAt < handoff.CHAT_RETRY_MS
    });
    if (route === "terminal") return false;
    if (route === "hand-off") {
        try {
            await switchSessionSurface(sessionId, "chat");
        } catch (error) {
            console.error(
                `[agent-session] ${sessionId}: the terminal did not hand over to Chat`,
                error
            );
            return false;
        }
    }
    try {
        await acpDrivers.acpDriver(sessionId, placement.cli).prompt(text);
        chatFailures.delete(sessionId);
        return true;
    } catch (error) {
        // No Codex on the machine: the terminal has nothing to run either.
        if (error instanceof CodexNotInstalled) return refuseUninstalled(sessionId, placement);
        // A turn still running in Chat is the person's to wait for or stop.
        if (error instanceof AcpRefusal && acpDrivers.acpDriver(sessionId, placement.cli).busy)
            throw new SessionRefusal(error.message);
        // A key in the terminal between the check and the launch: nothing is
        // wrong with Chat, the terminal simply has the session.
        if (!(error instanceof AcpRefusal && error.message === TERMINAL_HAS_IT)) {
            console.error(
                `[agent-session] ${sessionId}: Chat did not start here, the terminal answers instead`,
                error
            );
            chatFailures.set(sessionId, Date.now());
        }
        await switchSessionSurface(sessionId, "terminal").catch((caught: unknown) =>
            console.error(
                `[agent-session] ${sessionId}: the terminal did not take the session back`,
                caught
            )
        );
        // The terminal is resuming the conversation; the message waits for it.
        if (await promptMovedAgent(sessionId, text)) return true;
        throw new Error("The agent's terminal did not take the prompt");
    }
}

/** An ACP call whose refusal is a sentence for the person, and whose other
 *  failures (the agent's own words, a machine's) stay in the log. */
async function acpCall<T>(work: () => Promise<T>): Promise<T> {
    try {
        return await work();
    } catch (error) {
        // Not Codex's missing install: the caller ends the start for that one.
        if (error instanceof AcpRefusal && !(error instanceof CodexNotInstalled))
            throw new SessionRefusal(error.message);
        throw error;
    }
}

/**
 * Hold the session's conversation in its terminal or in Chat. Leaving Chat
 * closes the connection and takes the protocol agent's window down; entering
 * it starts nothing until the next message, which starts the agent and reopens
 * its conversation.
 */
export async function switchSessionSurface(
    sessionId: string,
    surface: acpProviders.SessionSurface
): Promise<void> {
    await wakeMachine(sessionId);
    const placement = await reconcileTerminalBack(sessionId, await sessionPlacement(sessionId));
    if (!placement) throw new Error("That session no longer exists.");
    if (surface === "chat" && !acpProviders.chatAvailable(placement.cli, placement.place))
        throw new SessionRefusal("This agent cannot be used in Chat here.");
    const stateDir = stateDirFor(placement);
    const moving = placement.surface !== surface;
    // Two agents in one checkout would write over each other's work, so the
    // terminal's goes first; a machine that does not answer keeps the session
    // where it was.
    // Into Chat the last hand-back is forgotten first, or the launch would
    // refuse as though the terminal had just taken it back.
    if (surface === "chat" && moving)
        await steer(
            sessionId,
            `${handoff.chatEntryCommand(stateDir)}\n${acpPipe.terminalAgentStopCommand(stateDir)}`,
            "The agent in the session's terminal did not stop"
        );
    if (surface === "chat" && moving && handoff.handsOff(placement.cli, placement.place))
        await holdTerminal(sessionId, stateDir);
    if (surface === "terminal") {
        acpDrivers.closeAcpDriver(sessionId);
        if (moving)
            await runInSession(sessionId, handoff.chatHoldStopCommand()).catch(() => undefined);
        await runInSession(sessionId, acpPipe.acpStopCommand(stateDir)).catch(() => undefined);
    }
    await prisma.agentSession.update({
        where: { id: sessionId },
        data: { surface },
        select: { id: true }
    });
    touchSession(sessionId);
    if (surface === "terminal" && moving) await handConversationBack(sessionId, stateDir);
}

/**
 * Into Chat: the terminal's window waits for a key to take the conversation
 * back (`acp/handoff.ts`). Best effort - without it the window is left at its
 * shell, as a switch always left it, and Terminal is one click away.
 */
async function holdTerminal(sessionId: string, stateDir: string): Promise<void> {
    const row = await prisma.agentSession.findUnique({
        where: { id: sessionId },
        select: { vendorSessionId: true }
    });
    const id = row?.vendorSessionId;
    if (!id || !core.isVendorSessionId(id)) return;
    try {
        await steer(
            sessionId,
            handoff.chatHoldCommand(stateDir, id),
            "The terminal did not wait for Chat"
        );
    } catch (error) {
        console.error(
            `[agent-session] ${sessionId}: the terminal will not take the conversation back by itself`,
            error
        );
    }
}

/** Record the conversation Chat is on where the terminal's waiting script
 *  reads it. Best effort, like the script. */
export async function noteChatConversation(
    sessionId: string,
    vendorSessionId: string
): Promise<void> {
    const placement = await sessionPlacement(sessionId);
    if (!placement || !handoff.handsOff(placement.cli, placement.place)) return;
    await runInSession(
        sessionId,
        handoff.chatConversationCommand(stateDirFor(placement), vendorSessionId)
    ).catch(() => undefined);
}

/**
 * Back from Chat: the terminal carries on with the conversation Chat was on.
 * A runner's next turn reads its id; an interactive terminal, left at its
 * shell when Chat began, gets the agent typed back in on it. Best effort - the
 * switch has happened either way, and Resume is still there.
 */
async function handConversationBack(sessionId: string, stateDir: string): Promise<void> {
    const row = await prisma.agentSession.findUnique({
        where: { id: sessionId },
        select: { vendorSessionId: true }
    });
    const id = row?.vendorSessionId;
    try {
        // A Chat that never got as far as a conversation leaves a bare shell:
        // the agent starts afresh in it, or the turn waiting would be typed there.
        if (!id || !core.isVendorSessionId(id)) {
            if (await agentHasExited(sessionId)) await startAgentAgain(sessionId);
            return;
        }
        const handed = await runInSession(
            sessionId,
            acpPipe.conversationHandBackCommand(stateDir, id)
        );
        if (handed.code !== acpPipe.HAND_BACK_INTERACTIVE) return;
        if (await agentHasExited(sessionId)) await resumeAgent(sessionId, id);
    } catch (error) {
        console.error(
            `[agent-session] ${sessionId}: the terminal did not take the conversation back`,
            error
        );
    }
}

/** The session's protocol pipe, for `acp/transport`'s `pipeStream`. */
const RESUME_LOOK_MS = 2_000;

async function untilResumed(sessionId: string): Promise<void> {
    while ((await pausedSessionIds([sessionId])).size > 0)
        await new Promise((resolve) => setTimeout(resolve, RESUME_LOOK_MS));
}

export async function sessionAcpPipe(sessionId: string): Promise<acpTransport.PipeIo> {
    const placement = await sessionPlacement(sessionId);
    if (!placement) throw new Error("That session no longer exists.");
    return acpTransport.shellPipe(stateDirFor(placement), async (command) => {
        // The chat keeps listening while it is open, which is not use: it waits
        // out a pause rather than ending it. What is sent resumes it first.
        await untilResumed(sessionId);
        return runInSession(sessionId, command);
    });
}

/** The session's `mcp.json`, or null where its boot wrote none. It holds the
 *  session's token: never logged, never sent anywhere but to its own agent. */
export async function sessionMcpFile(sessionId: string): Promise<string | null> {
    const placement = await sessionPlacement(sessionId);
    if (!placement) return null;
    const read = await runInSession(
        sessionId,
        `cat "${stateDirFor(placement)}/mcp.json" 2>/dev/null`
    );
    return read.code === 0 && read.output ? read.output : null;
}

/** Bring the agent back on its conversation, typed into the shell it left. */
export async function resumeAgent(sessionId: string, vendorSessionId: string): Promise<void> {
    await wakeMachine(sessionId);
    await refreshCredentials(sessionId);
    await steer(
        sessionId,
        commands.resumeCommand(vendorSessionId),
        "The session's terminal did not take the resume"
    );
    await steer(sessionId, commands.submitCommand(), "The resume was typed but not submitted");
}

/** Start the agent in the shell its window fell back to, on a new conversation. */
async function startAgentAgain(sessionId: string): Promise<void> {
    const refused = "The session's terminal did not start the agent";
    await refreshCredentials(sessionId);
    await steer(sessionId, commands.clearReadyCommand(), refused);
    await steer(sessionId, commands.startAgainCommand(), refused);
    await steer(sessionId, commands.submitCommand(), refused);
}

/** What became of the agent when its session moved to another account. */
export type AgentMove = "next-turn" | "resumed" | "relaunched" | "stays";

/**
 * Put a running session's agent on the account its session now names.
 *
 * The credentials file is written first, which is all a runner session needs:
 * every turn starts afresh and reads it ("next-turn"). An agent that left its
 * terminal is brought back on its conversation ("resumed"). One running in its
 * own interface keeps the variables it started with, so its turn is ended
 * with Esc and it is restarted on the same conversation ("relaunched"), the way
 * the rotation resumes a Claude session. "stays" when there is no conversation
 * to come back to, which leaves the agent as it is rather than starting a new
 * one over it.
 */
export async function moveAgentToAccount(sessionId: string): Promise<AgentMove> {
    await wakeMachine(sessionId);
    const [, placement, row] = await Promise.all([
        refreshCredentials(sessionId),
        sessionPlacement(sessionId),
        prisma.agentSession.findUnique({
            where: { id: sessionId },
            select: { cli: true, vendorSessionId: true }
        })
    ]);
    if (!placement || !row) return "stays";
    const conversation =
        core.agentResumeStyle(row.cli) !== "" &&
        row.vendorSessionId &&
        core.isVendorSessionId(row.vendorSessionId)
            ? row.vendorSessionId
            : null;
    if (!conversation) return "stays";
    if (await agentHasExited(sessionId)) {
        await steer(
            sessionId,
            commands.clearReadyCommand(),
            "The session's terminal did not take the resume"
        );
        await steer(
            sessionId,
            commands.resumeCommand(conversation),
            "The session's terminal did not take the resume"
        );
        await steer(sessionId, commands.submitCommand(), "The resume was typed but not submitted");
        return "resumed";
    }
    const result = await runInSession(
        sessionId,
        commands.relaunchAgentCommand(stateDirFor(placement), conversation)
    );
    if (result.code === commands.NOT_RELAUNCHED.nextTurn) return "next-turn";
    if (result.code !== 0) throw new Error("The session's terminal did not restart the agent");
    return "relaunched";
}

/**
 * Put the session's terminal on another conversation its CLI kept, restarting
 * the agent on it. The caller has checked the session, its state and that
 * nothing else holds the conversation.
 */
export async function continueConversation(sessionId: string, vendorSessionId: string): Promise<void> {
    const placement = await sessionPlacement(sessionId);
    if (!placement) throw new Error("That session no longer exists.");
    const refused = "The session's terminal did not take the conversation";
    if (await agentHasExited(sessionId)) {
        await steer(sessionId, commands.clearReadyCommand(), refused);
        await steer(sessionId, commands.resumeCommand(vendorSessionId), refused);
        await steer(sessionId, commands.submitCommand(), refused);
        return;
    }
    const stateDir = stateDirFor(placement);
    const result = await runInSession(sessionId, commands.relaunchAgentCommand(stateDir, vendorSessionId));
    // A session that starts every turn afresh takes it from the file instead.
    if (result.code === commands.NOT_RELAUNCHED.nextTurn)
        return steer(sessionId, acpPipe.conversationHandBackCommand(stateDir, vendorSessionId), refused);
    if (result.code !== 0) throw new Error(refused);
}

/** How long a restarted agent is given to hold its terminal again before a
 *  turn is typed into it: a resume reads the whole conversation back. */
const RELAUNCH_READY_TIMEOUT_MS = 2 * 60 * 1000;

/**
 * Type a turn into an agent `moveAgentToAccount` restarted or resumed, once it
 * holds its terminal again. False when it never did in time; the turn is then
 * the person's to send.
 */
export async function promptMovedAgent(sessionId: string, text: string): Promise<boolean> {
    const placement = await sessionPlacement(sessionId);
    if (!placement) return false;
    const probe = commands.movedAgentReadyCommand(stateDirFor(placement));
    const deadline = Date.now() + RELAUNCH_READY_TIMEOUT_MS;
    for (;;) {
        const ready = await runInSession(sessionId, probe).catch(() => null);
        if (ready?.code === 0) break;
        if (Date.now() + AGENT_READY_POLL_MS >= deadline) return false;
        await new Promise((resolve) => setTimeout(resolve, AGENT_READY_POLL_MS));
    }
    // A tool that has only just drawn its box can drop what is pasted into it.
    await promptSession(sessionId, text, { confirmPaste: true });
    return true;
}

/**
 * Where a session answers once it changes agent: in Chat when it was there and
 * the new agent can be, in the terminal when the person moved it there, and
 * otherwise wherever a session of the new agent starts.
 */
export function surfaceAfterSwitch(
    session: { cli: string; place: core.AgentSessionPlace; surface: acpProviders.SessionSurface },
    cli: string
): acpProviders.SessionSurface {
    if (!acpProviders.chatAvailable(cli, session.place)) return "terminal";
    if (session.surface === "chat") return "chat";
    const moved = handoff.handsOff(session.cli, session.place);
    const begins =
        handoff.handsOff(cli, session.place) || acpProviders.startsInChat(cli, session.place);
    return !moved && begins ? "chat" : "terminal";
}

/** How long the container is given to close one agent and open the next one's
 *  terminal. What the next one then installs is watched, not waited for. */
const SWAP_TIMEOUT_MS = 60_000;

/**
 * Replace a running session's agent where it runs: same thread, container,
 * checkout and uncommitted work, another tool, account or model. The machine is
 * neither stopped nor started, so nothing is pushed, cloned or queued again.
 *
 * Null when this session's container cannot do it - it was made before Polaris
 * could, is not running or still being set up, or its network only lets the
 * first agent's provider through - and the caller continues the work in a new
 * one instead. Everything that can be refused is, before the agent that is
 * there is touched; from then on the session either has its new agent or says
 * why not, with the work still in its container.
 */
export async function swapSessionAgent(
    sessionId: string,
    target: Omit<SessionAgentChange, "surface">
): Promise<SessionView | null> {
    await wakeMachine(sessionId);
    const placement = await sessionPlacement(sessionId);
    const containerId = placement?.containerId;
    if (!placement || placement.place !== "local" || !containerId) return null;
    const able = await runInSession(
        sessionId,
        `${commands.SWAPPABLE_CHECK} && ${commands.launchedCheck(stateDirFor(placement))}`
    ).catch(() => null);
    if (able?.code !== 0) return null;
    // Read while the last agent's transcript is still the session's.
    await syncFinalSessionHistory(sessionId);
    const changed = await changeSessionAgent(sessionId, {
        ...target,
        surface: surfaceAfterSwitch(placement, target.cli)
    });
    if (!changed)
        throw new SessionRefusal("This session changed while its agent was being switched.");
    const { session, token, before } = changed;
    let touched = false;
    try {
        const boot = await bootstrapFor(session, token);
        // What its proxy lets out was settled when the container was made.
        if (needsEgressProxy(boot.environment)) {
            await restoreSessionAgent(sessionId, token, before);
            return null;
        }
        const env = commands.claimFileBody(bootEnv(boot));
        const stamp = randomBytes(8).toString("hex");
        const part = `${commands.CLAIM_FILE}.${stamp}.part`;
        const script = `${commands.SESSION_ROOT}/swap.${stamp}.sh`;
        const code = await withContainerPorts(placement.hostId, async (ports) => {
            if (!ports.writeFile) return null;
            for (const [file, text] of [
                [part, env],
                [script, commands.swapAgentScript(stateDirFor(placement), part)]
            ] as const) {
                const bytes = Buffer.from(text, "utf8");
                await ports.writeFile(containerId, file, Readable.from([bytes]), bytes.length);
            }
            acpDrivers.closeAcpDriver(sessionId);
            touched = true;
            const ran = await within(
                ports.runIn(
                    containerId,
                    commands.shellArgv(`sh ${script}; code=$?; rm -f ${script}; exit $code`)
                ),
                SWAP_TIMEOUT_MS,
                "switching the agent"
            );
            // Refused by the script before it closed anything.
            if (Object.values<number>(commands.NOT_SWAPPED).includes(ran.code)) touched = false;
            return ran.code;
        });
        if (code === 0) {
            dropPendingDeliveries(sessionId);
            await clearSessionWaiting(sessionId);
            return session;
        }
        if (!touched) {
            await restoreSessionAgent(sessionId, token, before);
            return null;
        }
        throw new Error(`the container answered ${code}`);
    } catch (error) {
        if (!touched) {
            // The agent that was there never noticed: it goes on as it was.
            await restoreSessionAgent(sessionId, token, before);
            throw error;
        }
        await finishSession(
            sessionId,
            "failed",
            readableFailure(error, `switching the agent of ${sessionId}`),
            failureDetail(error)
        );
        // What it had is saved to its branch, or kept, as any end does.
        await endContainerSession(sessionId).catch(() => undefined);
        throw error;
    }
}

/** What the agent's terminal currently shows. */
export async function captureSession(sessionId: string, lines = 200): Promise<string> {
    const result = await runInSession(sessionId, commands.captureCommand(lines));
    return result.output;
}

/**
 * End a session and take its machine with it.
 *
 * The container goes, but only after its work is saved: anything committed or
 * left uncommitted is pushed to the session's branch first, and a container
 * whose work could not be pushed is kept rather than removed (see
 * `session-work.ts`). On a server the tmux session is killed and the worktree is
 * left where it is - a directory on somebody's own server is theirs to remove.
 *
 * Returns what became of the work, or null where there was no container.
 */
export async function stopSession(sessionId: string): Promise<SaveOutcome | null> {
    const placement = await sessionPlacement(sessionId);
    if (!placement) return null;
    // The decision is recorded before the machine is touched, and that ordering
    // is the whole of why Stop appeared to need pressing twice.
    //
    // Taking a container down is not instant - a stop signal, the grace period
    // it is entitled to, then the network and the volumes - and while that ran,
    // the row still said the session was running. So the screen kept showing a
    // live session and a Stop button for another half a minute after somebody
    // had pressed it, and pressing again was the reasonable thing to do.
    //
    // Nothing is lost by going first. The teardown's failure was already
    // swallowed either way, so this changes when the person is answered rather
    // than whether the machine goes.
    await finishSession(sessionId, "stopped");
    acpDrivers.closeAcpDriver(sessionId);
    // Whoever pressed Stop has answered whatever it was waiting on.
    await clearSessionWaiting(sessionId);
    await syncFinalSessionHistory(sessionId);
    if (placement.place === "computer") {
        await computer.stopOnComputer(sessionId);
        return null;
    }
    if (placement.place === "host") {
        await runInSession(
            sessionId,
            `tmux kill-session -t ${shellQuote(commands.TMUX_SESSION)} || true`,
            { evenIfFinished: true }
        ).catch(() => undefined);
        return null;
    }
    if (!placement.containerId) return null;
    const outcome = await endContainerSession(sessionId);
    // A container removed took its kept shells with it; one kept for the work in
    // it has them ended here.
    if (outcome.kind === "kept")
        await runInSession(sessionId, endShellsCommand(), { evenIfFinished: true }).catch(
            () => undefined
        );
    return outcome;
}

/**
 * Sessions whose machine has gone quiet for long enough to ask whether it is
 * still there.
 *
 * Silence is not death. A session waiting on a permission prompt, one that
 * finished its turn overnight, and every agent that reports nothing at all
 * (anything but Claude) are all silent by nature, and failing them after six
 * hours ended work somebody was coming back to. So silence only earns a probe:
 * the runtime's own `aliveCommand` asks whether the terminal is still there,
 * and only a session whose terminal is gone is failed. One that answers is
 * left alone and not asked again for another stretch. See `sweepVerdict`.
 *
 * A server session is asked after a much shorter stretch (`hostSilentMs`): a
 * restart of its server takes the terminal and leaves nothing else to notice,
 * and it is only reopened when it is asked. It is still failed no sooner than
 * any other session.
 */
export async function sweepSilentSessions(
    maxSilentMs = 6 * 60 * 60 * 1000,
    hostSilentMs = Math.min(maxSilentMs, 15 * 60 * 1000)
): Promise<number> {
    const now = new Date();
    const quietSince = (cutoff: Date) => [
        {
            OR: [
                { lastEventAt: { lt: cutoff } },
                { lastEventAt: null, startedAt: { lt: cutoff } },
                { lastEventAt: null, startedAt: null, createdAt: { lt: cutoff } }
            ]
        },
        { OR: [{ lastAliveAt: null }, { lastAliveAt: { lt: cutoff } }] },
        { OR: [{ lastProbedAt: null }, { lastProbedAt: { lt: cutoff } }] }
    ];
    const quiet = await prisma.agentSession.findMany({
        where: {
            // A queued session has no machine to probe. It is the queue's.
            state: { notIn: ["stopped", "failed", "queued"] },
            OR: [
                {
                    place: { not: "host" },
                    AND: quietSince(new Date(now.getTime() - maxSilentMs))
                },
                { place: "host", AND: quietSince(new Date(now.getTime() - hostSilentMs)) }
            ]
        },
        select: {
            id: true,
            place: true,
            hostId: true,
            containerId: true,
            state: true,
            autoResume: true,
            goal: true,
            lastProbedAt: true,
            lastEventAt: true,
            startedAt: true,
            createdAt: true
        },
        orderBy: { lastProbedAt: { sort: "asc", nulls: "first" } },
        take: 200
    });
    let failed = 0;
    for (const session of quiet) {
        let probe = await probeSession(
            session.id,
            session.place,
            session.containerId,
            session.hostId
        );
        // A server that restarted took the terminal with it but kept the
        // checkout, so the session is reopened on it rather than failed.
        if (probe === "dead" && session.place === "host" && (await reopenOnHost(session.id))) {
            probe = "alive";
            await carryOnAfterReopen(session, promptMovedAgent);
        }
        // A reopened session counts from its new start, not the day it was made.
        const heard = session.lastEventAt ?? session.startedAt ?? session.createdAt;
        const silentFor = now.getTime() - heard.getTime();
        const early = session.place === "host" && silentFor <= maxSilentMs;
        const verdict = early ? "keep" : core.sweepVerdict(probe, silentFor, maxSilentMs);
        if (verdict === "keep") {
            await prisma.agentSession.update({
                where: { id: session.id },
                data:
                    probe === "alive"
                        ? { lastAliveAt: now, lastProbedAt: now }
                        : { lastProbedAt: now }
            });
            continue;
        }
        failed += 1;
        await finishSession(
            session.id,
            "failed",
            probe === "gone"
                ? "The container running this session was deleted."
                : "The machine running this session stopped reporting."
        );
        await clearSessionWaiting(session.id);
        await noticeSessionEnded(session.id, "silent");
        if (probe !== "gone") await syncFinalSessionHistory(session.id);
        // The same path as Stop: the work is pushed before the container goes,
        // and a container whose work could not be pushed stays. Nothing to do
        // for one that is already gone.
        if (session.place !== "host" && session.containerId && probe !== "gone")
            await endContainerSession(session.id).catch((error) => {
                console.error(
                    `polaris: could not end the container of session ${session.id}:`,
                    error
                );
            });
    }
    return failed;
}

/**
 * Sessions that have said "Starting" for longer than any start takes, ended
 * with the reason (BUG-0279).
 *
 * The silence sweep above waits hours and fails only a session whose terminal
 * is gone, which is right for a session that ran and went quiet and wrong for
 * one that never came up: a start lost to a restart of the dashboard and a boot
 * stuck inside its container both kept their terminal, or never had one, and
 * sat on "Starting" with nothing to read.
 *
 * - No machine past any start's own timeout: the start was lost, failed.
 * - A machine whose agent did not come up within the boot deadline: failed
 *   with the last step its boot printed, and its container ended like Stop's.
 * - An agent that is up and has simply not reported yet (a tool that says
 *   nothing before its first prompt) is left alone, and not asked again for
 *   another deadline.
 */
export async function sweepStalledStarts(now = new Date()): Promise<number> {
    const lost = await prisma.agentSession.findMany({
        where: {
            state: "starting",
            containerId: null,
            updatedAt: { lt: new Date(now.getTime() - startDeadline.ORPHANED_AFTER_MS) }
        },
        select: { id: true },
        take: 200
    });
    let failed = 0;
    for (const { id } of lost) {
        if (await failStart(id, startDeadline.START_LOST)) failed += 1;
    }
    const deadline = new Date(now.getTime() - startDeadline.BOOT_DEADLINE_MS);
    const stalled = await prisma.agentSession.findMany({
        where: {
            state: "starting",
            lastEventAt: null,
            containerId: { not: null },
            // A computer's desktop app reports its own preparing and failing
            // (`CodeBootLine`), and takes no commands to ask it with.
            place: { not: "computer" },
            startedAt: { lt: deadline },
            OR: [{ lastProbedAt: null }, { lastProbedAt: { lt: deadline } }]
        },
        select: { id: true, place: true, containerId: true },
        orderBy: { startedAt: "asc" },
        take: 200
    });
    for (const session of stalled) {
        let ready = false;
        let screen = "";
        try {
            ready = (await runInSession(session.id, commands.agentReadyCommand())).code === 0;
            if (!ready) screen = (await runInSession(session.id, commands.captureCommand())).output;
        } catch (error) {
            console.error(`[agent-session] ${session.id}: could not ask a stalled start:`, error);
        }
        if (ready) {
            await prisma.agentSession.update({
                where: { id: session.id },
                data: { lastProbedAt: now }
            });
            continue;
        }
        if (!(await failStart(session.id, startDeadline.bootStalled(screen)))) continue;
        failed += 1;
        await tearDownFailedStart(session);
    }
    return failed;
}

/** The same teardown as Stop's, for the place a failed start was on. */
async function tearDownFailedStart(session: {
    id: string;
    place: string;
    containerId: string | null;
}): Promise<void> {
    if (session.place === "host")
        await runInSession(
            session.id,
            `tmux kill-session -t ${shellQuote(commands.TMUX_SESSION)} || true`,
            {
                evenIfFinished: true
            }
        ).catch(() => undefined);
    else if (session.containerId)
        await endContainerSession(session.id).catch((error) => {
            console.error(`polaris: could not end the container of session ${session.id}:`, error);
        });
}

/**
 * A message for a Codex session whose machine has no Codex: say why on the
 * session, leave "Starting" and take the machine down, and refuse the
 * message with the same sentence. The terminal is no way out - its boot
 * ended at the same missing binary - so nothing falls back to it.
 *
 * Only a session still starting is failed; one that ran before keeps its
 * state and just refuses this message.
 */
async function refuseUninstalled(
    sessionId: string,
    placement: { place: string; containerId: string | null },
    missing = new CodexNotInstalled().message
): Promise<never> {
    const screen = await captureSession(sessionId).catch(() => "");
    const step = startDeadline.lastBootLine(screen);
    const reason = `${missing}${step ? ` Last step: ${step}` : ""} Send a message to try again.`;
    if (await failStart(sessionId, reason))
        await tearDownFailedStart({ id: sessionId, ...placement });
    throw new SessionRefusal(reason);
}

/** A boot that ended with no agent, whichever it is: the session says so now,
 *  rather than sitting on "Starting" until the sweep's deadline. */
async function endWithoutAgent(sessionId: string): Promise<void> {
    const placement = await sessionPlacement(sessionId);
    if (!placement) return;
    const missing =
        "The agent is not installed on this session's machine, and Polaris could not install it there.";
    await refuseUninstalled(sessionId, placement, missing).catch((error: unknown) => {
        if (!(error instanceof SessionRefusal)) throw error;
    });
}

/** Fail a session that is still starting, for the reason given. False when it
 *  moved on meanwhile - it reported, or somebody stopped it. */
async function failStart(sessionId: string, reason: string): Promise<boolean> {
    const { count } = await prisma.agentSession.updateMany({
        where: { id: sessionId, state: "starting" },
        // Both columns, as `finishSession` writes a refusal: the list shows
        // `detail`, the Code thread shows `error`.
        data: {
            state: "failed",
            error: reason,
            detail: reason,
            tokenHash: null,
            finishedAt: new Date()
        }
    });
    if (count === 0) return false;
    await clearSessionWaiting(sessionId);
    await noticeSessionEnded(sessionId, "failed");
    return true;
}

/**
 * Whether a session's terminal is still there: its tmux session answers, does
 * not, the machine could not be asked at all, or - for a container - the box
 * answered that there is no such container any more.
 *
 * A container that exists but is stopped is started again on the way: its boot
 * reopens on the checkout it kept, so the next probe finds it alive.
 */
async function probeSession(
    sessionId: string,
    place: string,
    containerId: string | null,
    hostId: string | null
): Promise<core.SessionProbe> {
    try {
        // Asleep on purpose, and asking it anything would wake it.
        if ((await pausedSessionIds([sessionId])).size > 0) return "alive";
        const result = await runInSession(sessionId, commands.aliveCommand());
        return result.code === 0 ? "alive" : "dead";
    } catch (error) {
        console.error(`[agent-session] ${sessionId}: liveness probe failed:`, error);
    }
    if (place === "host" || !containerId) return "unreachable";
    try {
        return await withContainerPorts(hostId, async (ports) => {
            const state = await containerState(ports, containerId);
            if (state === "stopped") await ports.container(containerId, "start");
            return state === "gone" ? "gone" : "unreachable";
        });
    } catch {
        return "unreachable";
    }
}

/**
 * Take a running session's machine down and make it again, on the same
 * checkout and conversation, from whatever it is now built from. False when it
 * has no machine to remake or has ended.
 */
export async function rebuildSessionMachine(sessionId: string): Promise<boolean> {
    await wakeMachine(sessionId);
    const placement = await sessionPlacement(sessionId);
    if (!placement || placement.place !== "local" || !placement.containerId) return false;
    await syncFinalSessionHistory(sessionId);
    const reissued = await reissueSessionToken(sessionId);
    if (!reissued) return false;
    const boot = await bootstrapFor(reissued.session, reissued.token);
    await withContainerPorts(placement.hostId, (ports) =>
        ports.composeDown(commands.sessionContainerName(sessionId))
    );
    await startLocally(reissued.session, boot);
    return true;
}

/**
 * Bring a server session's terminal back after the server restarted under it.
 *
 * The same boot as the first start, with a new reporting token: the checkout is
 * still there, so the boot reopens on it instead of cloning (see
 * PREPARE_WORKTREE) and starts the agent on the conversation it was in. False
 * when it could not, which leaves the sweep to fail the session as before.
 */
async function reopenOnHost(sessionId: string): Promise<boolean> {
    try {
        const reissued = await reissueSessionToken(sessionId);
        if (!reissued) return false;
        const boot = await bootstrapFor(reissued.session, reissued.token);
        await startOnHost(reissued.session, boot);
        await addSessionMessage(
            sessionId,
            "system",
            "The server restarted, so Polaris reopened this session on its checkout."
        ).catch(() => undefined);
        return true;
    } catch (error) {
        console.error(`[agent-session] ${sessionId}: could not reopen on its server:`, error);
        return false;
    }
}
