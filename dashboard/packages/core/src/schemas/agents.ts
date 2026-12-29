/**
 * What an operator may ask a coding agent to do in one of their repositories.
 *
 * Everything here crosses a boundary twice: once from the form into Polaris, and
 * again from Polaris into the run context the runtime reads on a machine that is
 * about to check out somebody's code and run a model against it. Both directions
 * are validated against these schemas, so what the screen accepts and what a run
 * is handed can never drift.
 *
 * The instructions field is the one worth being careful about. It is operator
 * prose that ends up inside the agent's prompt, so it is bounded but deliberately
 * not sanitized: an operator writing instructions for their own repository is
 * entitled to say anything a prompt can say. What must never join it is text from
 * an issue or a comment, which is a different trust level entirely and is handled
 * where those are read, not here.
 */

import { z } from "zod";
import { reviewSettingsSchema } from "../review.js";
import { enigmaSettingsSchema } from "./agent-sessions.js";
import { githubLoginSchema, githubRepoSchema } from "./runners.js";
import {
    AGENT_EXECUTIONS,
    AGENT_FALLBACK_MAX,
    AGENT_GATE_MODES,
    AGENT_PUSH_POLICIES,
    AGENT_RUN_STATES,
    AGENT_SHELL_POLICIES,
    AGENT_TRIGGERS
} from "../agents.js";

export const agentExecutionSchema = z.enum(AGENT_EXECUTIONS);
export const agentTriggerSchema = z.enum(AGENT_TRIGGERS);
export const agentRunStateSchema = z.enum(AGENT_RUN_STATES);
export const agentPushPolicySchema = z.enum(AGENT_PUSH_POLICIES);
export const agentShellPolicySchema = z.enum(AGENT_SHELL_POLICIES);
export const agentGateModeSchema = z.enum(AGENT_GATE_MODES);

/** The named reasoning levels the form offers. Stored by name and turned into the
 *  runtime's position on the running model's own ladder when a run is dispatched,
 *  because a name survives a model changing its published range and a number does
 *  not. */
export const AGENT_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type AgentEffort = (typeof AGENT_EFFORTS)[number];
export const agentEffortSchema = z.enum(AGENT_EFFORTS);

/** "owner/repo", the form every GitHub API path and every stored row uses. */
export const repoFullNameSchema = z
    .string()
    .trim()
    .min(3, "Pick a repository")
    .max(140)
    .refine(
        (value) => {
            const [owner, repo, ...rest] = value.split("/");
            if (rest.length > 0 || !owner || !repo) return false;
            return (
                githubLoginSchema.safeParse(owner).success &&
                githubRepoSchema.safeParse(repo).success
            );
        },
        { message: "Not a repository name" }
    );

/**
 * A model slug, as the runtime names them: a curated alias like
 * `anthropic/claude-opus`, or a raw provider specifier. Checked for shape rather
 * than against a list, because the list lives in the runtime and moves with the
 * providers; an unknown slug fails at dispatch with a message naming it, which is
 * a better failure than a form that rejects a model the runtime just gained.
 */
export const agentModelSchema = z
    .string()
    .trim()
    .min(1, "Pick a model")
    .max(120)
    .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*(\/[A-Za-z0-9][A-Za-z0-9._-]*)*$/, "Not a model name");

/**
 * How one repository runs.
 *
 * `poolId` is only meaningful for `runners` execution and is checked against the
 * chosen execution rather than left as a loose optional, so a repository cannot
 * be stored claiming to run on a pool it does not name.
 */
/** The longest the agent's notes on one repository may grow, as the runtime caps them. */
export const AGENT_LEARNINGS_MAX = 100_000;

export const agentRepoConfigSchema = z
    .object({
        execution: agentExecutionSchema,
        poolId: z.string().uuid().nullable().default(null),
        model: agentModelSchema,
        effort: agentEffortSchema.default("medium"),
        push: agentPushPolicySchema,
        shell: agentShellPolicySchema,
        enabled: z.boolean().default(true),
        // Null is "inherit from the organization, or from the instance". Storing
        // the inherited value instead would freeze it the moment somebody changed
        // the tier above, which is the whole thing the tiers exist to avoid.
        pullRequests: z.boolean().nullable().default(null),
        issues: z.boolean().nullable().default(null),
        gate: agentGateModeSchema.nullable().default(null),
        /** Which pull requests are reviewed on their own; null inherits. */
        review: reviewSettingsSchema.nullable().default(null),
        /** What the agent has noted about the repository, as edited here. Null
         *  leaves the stored notes alone; empty clears them. */
        learnings: z.string().max(AGENT_LEARNINGS_MAX).nullable().default(null)
    })
    .refine((value) => value.execution !== "runners" || value.poolId !== null, {
        message: "Pick the runner pool this repository should use",
        path: ["poolId"]
    });

export type AgentRepoConfigInput = z.infer<typeof agentRepoConfigSchema>;

/**
 * What one tier above a repository decides.
 *
 * Every field is nullable for the same reason the repository's own overrides
 * are: a tier that says nothing about a setting must not vote on it. The scope
 * is either the whole instance or one GitHub account, and which of the two it is
 * comes from the `scope` field rather than from which endpoint was called, so
 * one action serves both screens.
 */
export const agentDefaultsSchema = z.object({
    /** Empty for the instance-wide row; a GitHub account or organization login
     *  otherwise. */
    scope: z.union([z.literal(""), githubLoginSchema]).default(""),
    execution: agentExecutionSchema.nullable().default(null),
    poolId: z.string().uuid().nullable().default(null),
    model: agentModelSchema.nullable().default(null),
    /** Where to go when the chosen model's provider will not serve the run,
     *  most preferred first. Null inherits; an empty list is a deliberate
     *  "nowhere", which is a different answer and has to survive being saved. */
    fallback: z.array(agentModelSchema).max(AGENT_FALLBACK_MAX).nullable().default(null),
    effort: agentEffortSchema.nullable().default(null),
    push: agentPushPolicySchema.nullable().default(null),
    shell: agentShellPolicySchema.nullable().default(null),
    publicRepos: z.boolean().nullable().default(null),
    privateRepos: z.boolean().nullable().default(null),
    pullRequests: z.boolean().nullable().default(null),
    issues: z.boolean().nullable().default(null),
    gate: agentGateModeSchema.nullable().default(null),
    /** The rest of Enigma at this tier - whether it runs at all, how much of it
     *  is installed, which version, and any of its own settings the operator
     *  wants set. `gate` stays its own field above because the dispatch path has
     *  always read it there. */
    enigma: enigmaSettingsSchema.nullable().default(null),
    /** Which pull requests are reviewed on their own, at this tier. */
    review: reviewSettingsSchema.nullable().default(null)
});

export type AgentDefaultsInput = z.infer<typeof agentDefaultsSchema>;

/** Enabling a repository: its identity, plus how it should run. */
export const enableAgentRepoSchema = z.object({
    repoFullName: repoFullNameSchema,
    installationId: z.string().trim().min(1).max(40),
    config: agentRepoConfigSchema
});

/**
 * What narrows a trigger to the cases an operator actually wants.
 *
 * Every field is a list, and an empty list means "do not narrow on this" rather
 * than "match nothing" - the alternative reads as a filter that silently disables
 * the automation it belongs to. `labels` is what makes `issue.labeled` usable at
 * all; `branches` keeps a pull-request automation off release branches; `authors`
 * is how an operator stops the agent answering itself or a bot.
 */
export const agentConditionSchema = z.object({
    labels: z.array(z.string().trim().min(1).max(80)).max(20).default([]),
    branches: z.array(z.string().trim().min(1).max(200)).max(20).default([]),
    authors: z.array(githubLoginSchema).max(20).default([])
});

export type AgentConditionInput = z.infer<typeof agentConditionSchema>;

/**
 * One rule: when this happens in this repository, run the agent with these
 * instructions.
 *
 * `mode` is the runtime's own vocabulary (Build, Review, and so on) and is
 * optional: left unset, the agent picks the mode that fits what it was handed,
 * which is the right default for a mention and the wrong one for an automation
 * whose whole purpose is to always review.
 */
export const agentAutomationSchema = z.object({
    trigger: agentTriggerSchema,
    condition: agentConditionSchema.default({ labels: [], branches: [], authors: [] }),
    mode: z.string().trim().max(40).nullable().default(null),
    instructions: z.string().trim().max(8000).default(""),
    enabled: z.boolean().default(true),
    /** What it starts: a headless run, or a session somebody can steer. */
    target: z.enum(["run", "session"]).default("run")
});

export type AgentAutomationInput = z.infer<typeof agentAutomationSchema>;

/**
 * A run somebody started by hand.
 *
 * The prompt is required and bounded. `issueNumber` attaches the run to an issue
 * or pull request so its output lands there instead of nowhere; without one the
 * result comes back to Polaris only.
 */
export const manualAgentRunSchema = z.object({
    repoFullName: repoFullNameSchema,
    prompt: z.string().trim().min(1, "Say what the agent should do").max(8000),
    issueNumber: z.number().int().positive().max(1_000_000).nullable().default(null),
    mode: z.string().trim().max(40).nullable().default(null)
});

export type ManualAgentRunInput = z.infer<typeof manualAgentRunSchema>;

/**
 * A provider key somebody stores under their own account.
 *
 * The name is the whole reason these are nameable: an account with three OpenAI
 * keys needs to tell them apart in a table, and "the second one" is not a name.
 * It is bounded to what fits a column and restricted to characters that survive
 * being read aloud, pasted into a shell, and shown in a log.
 */
export const MODEL_KEY_NAME_HINT = "3-20 characters. Letters, numbers, hyphens, and underscores.";

export const modelKeyNameSchema = z
    .string()
    .trim()
    .min(3, MODEL_KEY_NAME_HINT)
    .max(20, MODEL_KEY_NAME_HINT)
    .regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/, MODEL_KEY_NAME_HINT);

/** A provider's integration slug. Which slugs are real is settled where the
 *  registry is, not here - this only rules out the shapes that never are. */
export const modelProviderSlugSchema = z
    .string()
    .trim()
    .min(2)
    .max(60)
    .regex(/^[a-z0-9][a-z0-9-]*$/, "Pick a provider");

/**
 * How long a provider key may be, and how long an agent sign-in may be.
 *
 * Apart because a sign-in can be a whole credential file - Codex's auth.json,
 * Gemini CLI's oauth_creds.json - kept as base64, and those run to kilobytes. A
 * provider's key never does, so it keeps the short bound.
 */
export const PROVIDER_KEY_MAX = 500;
const MODEL_KEY_SECRET_MAX = 12_000;

/**
 * The secret itself.
 *
 * Providers do not agree on a shape, so this checks that something was pasted
 * rather than what it is. What proves a key works is the provider being asked,
 * which happens before it is stored, and after that a run.
 */
export const modelKeySecretSchema = z
    .string()
    .trim()
    .min(8, "Paste the key")
    .max(MODEL_KEY_SECRET_MAX, "That is longer than a key");

/** A gateway needs more than a key: an endpoint, a model, and the two limits an
 *  OpenAI-compatible endpoint publishes no catalog for. */
export const gatewayKeyConfigSchema = z.object({
    // http(s) only, and no user:password in it: the dashboard calls this address
    // with the stored key, so anything else is not an endpoint it should talk to.
    baseUrl: z
        .string()
        .trim()
        .url("Not a URL")
        .max(500)
        // Runs even after .url() failed: answers false for what does not parse.
        .refine((value) => {
            if (!URL.canParse(value)) return false;
            const url = new URL(value);
            return (url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password;
        }, "Use an http or https address"),
    model: z.string().trim().min(1, "Name the model your endpoint serves").max(200),
    context: z.number().int().min(0).max(100_000_000),
    maxOutput: z.number().int().min(0).max(100_000_000)
});

/**
 * The Anthropic workspace a key acts in, for a key that is not tied to one.
 *
 * A personal or service account key can be granted several workspaces, and then
 * every request has to name one in the `anthropic-workspace-id` header or the API
 * answers 400. Workspace IDs carry the `wrkspc_` prefix, e.g.
 * `wrkspc_01JwQvzr7rXLA5AGx3HKfFUJ`.
 * https://platform.claude.com/docs/en/manage-claude/authentication#select-a-workspace
 * https://platform.claude.com/docs/en/manage-claude/workspaces
 */
export const anthropicWorkspaceIdSchema = z
    .string()
    .trim()
    .regex(/^wrkspc_[A-Za-z0-9]{1,64}$/, "A workspace ID starts with wrkspc_");

/**
 * The day the key stops working, as its owner set it at the provider.
 *
 * Null is the common case and means no end. A date already gone is refused: a
 * key somebody wants stopped now is a key they should delete, and accepting it
 * here would create a row that was dead before the dialog closed.
 */
export const modelKeyExpirySchema = z
    .string()
    .datetime({ message: "Not a date" })
    .refine((value) => new Date(value).getTime() > Date.now(), {
        message: "Pick a date in the future"
    })
    .nullable()
    .default(null);

export const createModelKeySchema = z.object({
    provider: modelProviderSlugSchema,
    name: modelKeyNameSchema,
    secret: modelKeySecretSchema,
    config: gatewayKeyConfigSchema.optional(),
    /** Anthropic only: the workspace a key not tied to one acts in. */
    workspaceId: anthropicWorkspaceIdSchema.optional(),
    /**
     * Whose account a credential turned out to belong to.
     *
     * Kept apart from `config`, which is the gateway's own shape and is read
     * through the gateway's own reader. This is a different fact about a
     * different kind of row - an agent sign-in, where an account may hold two
     * subscriptions and the address is the only thing telling them apart - and
     * folding it into one field would mean one reader guessing which it had.
     *
     * Bounded and optional throughout: it comes from asking somebody else's
     * program a question it was not obliged to answer.
     */
    identity: z
        .object({
            email: z.string().trim().email().max(320).optional(),
            organization: z.string().trim().min(1).max(200).optional()
        })
        .optional(),
    expiresAt: modelKeyExpirySchema
}).refine(
    (input) => input.provider.startsWith("agent-signin-") || input.secret.length <= PROVIDER_KEY_MAX,
    { message: "That is longer than a key", path: ["secret"] }
);

export type CreateModelKeyInput = z.infer<typeof createModelKeySchema>;

/** Renaming one, replacing its key, moving its end date, or all three. An absent
 *  secret leaves the stored one alone - the field is write-only, so blank has to
 *  mean "unchanged" rather than "erase it". */
export const updateModelKeySchema = z.object({
    id: z.string().uuid(),
    name: modelKeyNameSchema,
    secret: modelKeySecretSchema.optional(),
    config: gatewayKeyConfigSchema.optional(),
    /** Anthropic only. Absent leaves the stored one alone; null clears it. */
    workspaceId: anthropicWorkspaceIdSchema.nullable().optional(),
    expiresAt: modelKeyExpirySchema
});

/** The whole list, in the order it should now be tried. */
export const reorderModelKeysSchema = z.object({
    ids: z.array(z.string().uuid()).max(200)
});

/** Narrowing the run list. Every field is optional: no filter is the common case. */
export const agentRunFilterSchema = z.object({
    repoFullName: repoFullNameSchema.optional(),
    state: agentRunStateSchema.optional(),
    trigger: agentTriggerSchema.optional(),
    limit: z.number().int().min(1).max(200).default(50),
    cursor: z.string().uuid().optional()
});

export type AgentRunFilterInput = z.infer<typeof agentRunFilterSchema>;

// ---------------------------------------------------------------------------
// Signing an agent in, with Polaris supplying the machine
// ---------------------------------------------------------------------------

/**
 * The variable being signed in.
 *
 * Shaped like an environment variable and nothing else, because it is one: it
 * goes on to name a row in a catalog, and a value shaped like a path or a flag
 * is a value that had no business arriving here. Which variables are real is
 * settled by the catalog, not by this - it only rules out the shapes that
 * never are.
 */
export const agentSigninEnvSchema = z
    .string()
    .trim()
    .min(3)
    .max(64)
    .regex(/^[A-Z][A-Z0-9_]*$/, "Pick a sign-in");

/** An attempt's id. A uuid, since that is what the row is keyed by, and it names
 *  a container - so anything else must not reach the daemon. */
export const agentSigninIdSchema = z.string().uuid("That sign-in is no longer open.");

/**
 * A line typed into a login's terminal.
 *
 * Bounded because it is pasted into a terminal that a person is watching: what
 * belongs here is a code copied out of a browser, and something the length of a
 * document is either a mistake or somebody trying to write a script into
 * somebody else's shell. The control characters are stripped further down, where
 * every prompt Polaris sends to a terminal is.
 */
export const agentSigninAnswerSchema = z.object({
    id: agentSigninIdSchema,
    text: z.string().trim().min(1, "Type something").max(4000, "That is longer than a code")
});
