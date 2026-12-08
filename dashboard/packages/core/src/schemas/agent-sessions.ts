/**
 * What may be asked of a live agent session, from a screen, from the API, or from
 * the session itself reporting in.
 *
 * Three different callers cross this boundary and none of them is trusted the
 * same way. A person in the dashboard starts a session and steers it. A key
 * holder does the same over the API, which is how an agent already running gets
 * to start another one. And the machine a session runs on posts back what its
 * agent is doing, which is text from a program that is reading somebody's
 * repository - the least trusted of the three, and the one with the tightest
 * bounds below.
 */

import { z } from "zod";
import { ENIGMA_SCOPES, ENIGMA_SKILL_NAME, ENIGMA_SKILLS_OFF_MOST } from "../enigma.js";
import { AGENT_GATE_MODES } from "../agents.js";
import { isSafeModelId, SUBAGENT_MODES } from "../subagent-models.js";
import {
    AGENT_EFFORT_LEVELS,
    agentTakesModel,
    CUSTOM_AGENT_CLI,
    isKnownAgentCli,
    NATIVE_AGENT_CLI,
    SAFE_MODEL_ID,
    SESSION_PERMISSION_MODES
} from "../agent-clis.js";
import { AGENT_SESSION_EVENTS, AGENT_SESSION_PLACES } from "../agent-sessions.js";

export const agentSessionPlaceSchema = z.enum(AGENT_SESSION_PLACES);
export const agentSessionEventKindSchema = z.enum(AGENT_SESSION_EVENTS);

/** The id of a cataloged tool, or `custom` for one the operator named. */
export const agentCliIdSchema = z
    .string()
    .trim()
    .min(1, "Pick an agent")
    .max(40)
    .refine(isKnownAgentCli, "Not an agent Polaris knows");

/**
 * A command an operator supplied themselves.
 *
 * Deliberately permissive about what the command IS - the whole point of the
 * custom entry is that Polaris has not heard of it - and deliberately strict
 * about what it may contain. It is run as an argument vector rather than through
 * a shell, so shell metacharacters would not be interpreted anyway; they are
 * refused regardless, because a command carrying them is far more likely to be
 * somebody expecting a shell than somebody who meant it.
 */
export const customAgentCommandSchema = z
    .string()
    .trim()
    .min(1, "Enter the command that starts the agent")
    .max(200)
    .regex(/^[A-Za-z0-9][A-Za-z0-9 ._@/:=-]*$/, "Only a command and plain arguments");

/**
 * How Enigma is set up for whatever is being saved. Every field optional and
 * nullable on purpose: absent is "leave what was there", null is "inherit".
 */
export const enigmaSettingsSchema = z.object({
    enabled: z.boolean().nullable().default(null),
    scope: z.enum(ENIGMA_SCOPES).nullable().default(null),
    gate: z.enum(AGENT_GATE_MODES).nullable().default(null),
    version: z.string().trim().max(40).nullable().default(null),
    /** Bounded on both sides. These become a command line on a machine, and a
     *  thousand of them would be a thousand processes before the agent starts. */
    config: z
        .record(z.string().trim().min(1).max(60), z.string().trim().max(200))
        .refine((value) => Object.keys(value).length <= 40, "Too many settings")
        .nullable()
        .default(null),
    /** Enigma skills switched off at this tier, by name. */
    skillsOff: z
        .array(z.string().regex(ENIGMA_SKILL_NAME))
        .max(ENIGMA_SKILLS_OFF_MOST)
        .nullable()
        .default(null),
    /** Which model each subagent runs on: by task, or one model for all. */
    subagentModels: z
        .object({
            mode: z.enum(SUBAGENT_MODES),
            model: z.string().trim().max(100).refine((value) => value === "" || isSafeModelId(value))
        })
        .nullable()
        .default(null)
});

/** As many files as one prompt carries into a session, the same as a chat turn. */
export const SESSION_ATTACHMENTS_MOST = 6;

/**
 * Files attached to a prompt: ids of the person's own uploads (Polar's
 * attachment store). The server reads them back as that person, so an id that
 * is somebody else's is simply not found.
 */
export const sessionAttachmentsSchema = z
    .array(z.string().uuid())
    .max(SESSION_ATTACHMENTS_MOST, "Too many files")
    .default([]);

/**
 * The provider and model a multi-provider agent works with, from the same list
 * Polar's chat picks from. `payer` narrows whose key pays, as in the chat.
 */
export const sessionModelChoiceSchema = z.object({
    provider: z.string().trim().min(1).max(64),
    model: z.string().trim().min(1).max(200),
    payer: z.enum(["own", "instance"]).nullable().default(null)
});

export type SessionModelChoice = z.infer<typeof sessionModelChoiceSchema>;

/** The tools that can take a provider and model from Polaris rather than from
 *  their own login. */
export const MODEL_CHOICE_AGENT_CLIS: readonly string[] = ["opencode", NATIVE_AGENT_CLI];

/**
 * Starting a session.
 *
 * `repoId` names a repository already registered with the Agents app, which is
 * what carries the GitHub installation the checkout needs - a session does not
 * get to name an arbitrary URL to clone, because the credential that would clone
 * it is the instance's rather than the caller's.
 *
 * `prompt` is optional. A session with one starts working immediately, which is
 * what "assign this task to an agent" means; a session without one comes up idle
 * at its prompt, which is what "open me a Claude on this branch" means. Both are
 * ordinary, so neither is the special case.
 */
export const startAgentSessionSchema = z
    .object({
        /**
         * The repository it works in, or null to open a workspace.
         *
         * Null is somebody asking for an agent on a machine of their own with
         * nothing checked out - no task, no repository, no branch. It is what a
         * person does on their own laptop, and it was the one shape this could
         * not express.
         */
        repoId: z.string().uuid().nullable().default(null),
        title: z.string().trim().min(1, "Give the session a name").max(80),
        cli: agentCliIdSchema,
        command: customAgentCommandSchema.optional(),
        place: agentSessionPlaceSchema.default("local"),
        /** The enrolled server, for `host`. Checked against the place below. */
        hostId: z.string().uuid().nullable().default(null),
        /** The paired computer, for `computer`. Checked against the place below. */
        runnerId: z.string().uuid().nullable().default(null),
        /**
         * A folder on that computer to work in, instead of a clone. Empty for
         * none. The runner only works in a folder the person chose there, so
         * this is checked again on the computer itself.
         */
        localFolder: z.string().trim().max(1000).default(""),
        /** What the worktree branches from. Empty takes the repository's default. */
        baseRef: z
            .string()
            .trim()
            .max(200)
            .regex(/^[A-Za-z0-9._\/-]*$/, "Not a branch name")
            .default(""),
        prompt: z.string().trim().max(20_000).default(""),
        /** The task this session is doing, when it was started from one. */
        taskId: z.string().uuid().nullable().default(null),
        /**
         * Whether the agent may run commands without asking.
         *
         * Null means "nobody said", and what that resolves to depends on where
         * the session runs - a container Polaris made is a sandbox, somebody's
         * own server is their machine. See `agentRunsUnattended`.
         */
        unattended: z.boolean().nullable().default(null),
        /**
         * How the agent asks before it acts, for a tool whose prompt Polaris
         * answers (Claude Code). Null leaves it to the place and to Enigma.
         */
        permissionMode: z.enum(SESSION_PERMISSION_MODES).nullable().default(null),
        /**
         * How hard the agent thinks, for a tool with an effort flag (Claude
         * Code). Null leaves it to the tool's own default.
         */
        effort: z.enum(AGENT_EFFORT_LEVELS).nullable().default(null),
        /**
         * Which stored account signs the agent in.
         *
         * Null takes whatever would resolve - the first of their own that works,
         * then the deployment's - which is what a session started before the
         * picker offered a choice does.
         */
        accountId: z.string().uuid().nullable().default(null),
        /**
         * Sign it in with nothing, and let the machine's own login answer.
         *
         * Not the same as a null `accountId`, which is "whichever of mine
         * resolves". This is "none of them": the machine is signed in already,
         * in the home that outlives the session, and a stored token injected
         * over that is how a credential revoked months ago comes to beat a
         * login that works.
         */
        useMachineLogin: z.boolean().default(false),
        /**
         * Whether it opens on the machine everybody shares rather than on this
         * account's own.
         *
         * Only ever true when an administrator has turned that on, which the
         * server checks - a form cannot talk its way onto a machine holding
         * other people's logins.
         */
        sharedHome: z.boolean().default(false),
        enigma: enigmaSettingsSchema.optional(),
        /** The provider and model, for a tool that takes them from Polaris. */
        modelChoice: sessionModelChoiceSchema.nullable().default(null),
        /** Files for the first prompt, placed in the working directory. */
        attachments: sessionAttachmentsSchema,
        /**
         * The Code environment it runs in: an id, "none" for no environment,
         * or null for whichever applies - the one kept for this repository,
         * else the person's default. Only a container session takes one.
         */
        environmentId: z.union([z.string().uuid(), z.literal("none")]).nullable().default(null)
    })
    .refine((value) => value.cli !== CUSTOM_AGENT_CLI || Boolean(value.command), {
        message: "Enter the command that starts the agent",
        path: ["command"]
    })
    .refine((value) => value.place !== "host" || Boolean(value.hostId), {
        message: "Pick the server it runs on",
        path: ["hostId"]
    })
    .refine((value) => value.place !== "computer" || Boolean(value.runnerId), {
        message: "Pick the computer it runs on",
        path: ["runnerId"]
    })
    // A folder is on one computer, so it means nothing anywhere else.
    .refine((value) => !value.localFolder || (value.place === "computer" && Boolean(value.runnerId)), {
        message: "A folder on a computer needs a session on that computer",
        path: ["localFolder"]
    })
    // A branch is a thing a checkout has. Asking for one without a repository is
    // a form filled in wrong rather than a value to quietly drop, and dropping it
    // would be a session that started somewhere the person did not mean.
    .refine((value) => Boolean(value.repoId) || !value.baseRef, {
        message: "A workspace has nothing checked out, so it starts from no branch",
        path: ["baseRef"]
    })
    // Same reasoning, and it matters more: a task is work in a repository, and a
    // session with no checkout cannot do it.
    .refine((value) => Boolean(value.repoId) || !value.taskId, {
        message: "Pick the repository this task's work happens in",
        path: ["repoId"]
    })
    // The shared machine is one of Polaris's own containers. An enrolled server
    // is already somebody's machine with its own home, so asking for both is
    // asking for two different things at once.
    .refine((value) => !value.sharedHome || value.place === "local", {
        message: "A server already has a home of its own",
        path: ["sharedHome"]
    })
    // Picking an account and asking for none of them are two different answers
    // to one question, and a form that sent both would have the server choose.
    .refine((value) => !value.useMachineLogin || !value.accountId, {
        message: "Pick an account or the machine's own login, not both",
        path: ["accountId"]
    })
    // A model is a thing only some tools take from outside: a multi-provider
    // tool from Polaris's keys, and a tool whose documentation names the flag
    // or variable for it. Anything else would ignore it.
    .refine(
        (value) =>
            !value.modelChoice ||
            MODEL_CHOICE_AGENT_CLIS.includes(value.cli) ||
            agentTakesModel(value.cli),
        { message: "This agent picks its own model", path: ["modelChoice"] }
    )
    // A model handed to a tool's own flag or variable goes on its command line.
    .refine(
        (value) =>
            !value.modelChoice ||
            MODEL_CHOICE_AGENT_CLIS.includes(value.cli) ||
            SAFE_MODEL_ID.test(value.modelChoice.model),
        { message: "That is not a model id", path: ["modelChoice"] }
    )
    .refine((value) => value.attachments.length === 0 || Boolean(value.prompt), {
        message: "Say something with the files",
        path: ["prompt"]
    });

export type StartAgentSessionInput = z.infer<typeof startAgentSessionSchema>;

/**
 * Sending a session something.
 *
 * The ceiling is the same as a starting prompt because a follow-up is routinely
 * the larger of the two - a stack trace, a diff, the output somebody pasted - and
 * a limit that only the second message hits is a limit that will be discovered at
 * the worst moment.
 */
export const agentSessionPromptSchema = z.object({
    sessionId: z.string().uuid(),
    text: z.string().trim().min(1, "Say something").max(20_000),
    attachments: sessionAttachmentsSchema
});

export type AgentSessionPromptInput = z.infer<typeof agentSessionPromptSchema>;

/**
 * What a machine posts back when its agent did something.
 *
 * The bounds here are the tight ones. `detail` is a line of text from a program
 * running against a repository, so it is truncated rather than rejected - an
 * event that arrived is worth keeping even when its description is a megabyte of
 * somebody's log - and the batch is capped so one machine cannot spend the
 * instance's database on a loop.
 */
export const agentSessionEventSchema = z.object({
    kind: agentSessionEventKindSchema,
    detail: z.string().max(2_000).default(""),
    /** The tool or subagent the event is about, where the event has one. */
    subject: z.string().max(200).default("")
});

export const agentSessionEventBatchSchema = z.object({
    events: z.array(agentSessionEventSchema).min(1).max(50)
});

export type AgentSessionEventInput = z.infer<typeof agentSessionEventSchema>;
