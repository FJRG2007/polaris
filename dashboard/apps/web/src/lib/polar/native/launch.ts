/**
 * How the `polaris-agent` process builds its session from the environment the
 * boot script (container) or the runner (computer) gives it: the session's id
 * and reporting token, this Polaris's address, the model, and where to work.
 *
 * The model is called through Polaris's own compatible API with the session
 * token (`compat/auth.ts`, `nativeSessionForToken`), so no provider key ever
 * enters the machine. Hooks go to the session's `events` and `permission`
 * routes with the same token, exactly as a CLI's hook relay does.
 *
 * Every value is validated before use; a missing or malformed one fails the
 * start naming the variable, never its value.
 */

import { z } from "zod";
import * as os from "node:os";
import * as path from "node:path";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { createAnthropic } from "@ai-sdk/anthropic";
import { modelFetch } from "@/lib/polar/native/patience";
import { COMPAT_PROVIDER, EFFORT_LEVELS, contextWindowFor, wireFor } from "@/lib/polar/native/model-wire";
import { httpHookSink, withTurnEndSync, type HookSink } from "@/lib/polar/native/hooks";
import { httpWebClient, type WebClient } from "@/lib/polar/native/web";
import { nodeWorkspace, type Workspace } from "@/lib/polar/native/workspace";
import { NativeSession, type NativeSessionOptions } from "@/lib/polar/native/engine";
import { AGENTS_AT_ONCE_MAX, AGENTS_AT_ONCE_MIN, WORKFLOW_SIZES } from "@/lib/polar/subagents/sizing";

/** The variables the engine reads, and what each must look like. */
export const launchEnvSchema = z.object({
    POLARIS_URL: z
        .string()
        .trim()
        .url()
        .refine((value) => /^https?:\/\//.test(value), "must be http(s)")
        .transform((value) => value.replace(/\/+$/, "")),
    POLARIS_SESSION_ID: z.string().trim().regex(/^[A-Za-z0-9_-]{1,100}$/),
    POLARIS_SESSION_TOKEN: z.string().trim().min(16).max(512),
    /** The model as the compatible API names it (`provider/model`, or a tier). */
    POLARIS_MODEL: z.string().trim().min(1).max(200),
    POLARIS_WORKDIR: z.string().trim().min(1).max(4096),
    POLARIS_PLACE: z.enum(["container", "computer"]).default("container"),
    POLARIS_BRANCH: z.string().trim().max(255).optional(),
    POLARIS_REPOSITORY: z.string().trim().max(255).optional(),
    /** Where the Claude-shaped JSONL transcript is written. */
    POLARIS_TRANSCRIPT: z.string().trim().min(1).max(4096).optional(),
    /** Polaris's own files for the session, where the boot wrote `mcp.json`.
     *  Optional: a session without it starts with no MCP servers. */
    POLARIS_STATE_DIR: z.string().trim().min(1).max(4096).optional().catch(undefined),
    /**
     * The person's subagent size guideline and how many subagents run at once
     * (`subagents/sizing.ts`). Optional with defaults in code, so a session a
     * dashboard from before them booted still starts; a value that does not
     * read is the default rather than a failed start.
     */
    POLARIS_WORKFLOW_SIZE: z.enum(WORKFLOW_SIZES).optional().catch(undefined),
    POLARIS_MAX_AGENTS: z.coerce.number().int().min(AGENTS_AT_ONCE_MIN).max(AGENTS_AT_ONCE_MAX).optional().catch(undefined),
    /** The session's reasoning effort (`/effort`); absent is the model's own
     *  default, and a value that does not read is too. */
    POLARIS_EFFORT: z.enum(EFFORT_LEVELS).optional().catch(undefined),
    /** JSON map of subagent type to model id (`nativeRoleModels`); absent or
     *  unreadable keeps every subagent on the session's model. */
    POLARIS_SUBAGENT_MODELS: z
        .string()
        .max(4096)
        .transform((value): Record<string, string> | undefined => {
            try {
                const raw: unknown = JSON.parse(value);
                if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
                const kept = Object.fromEntries(Object.entries(raw).filter((entry): entry is [string, string] => typeof entry[1] === "string" && /^[A-Za-z0-9][A-Za-z0-9._:/[\]-]{0,99}$/.test(entry[1])));
                return Object.keys(kept).length > 0 ? kept : undefined;
            } catch {
                return undefined;
            }
        })
        .optional()
        .catch(undefined)
});

export type LaunchConfig = z.infer<typeof launchEnvSchema>;

/** The config, or the names of the variables that are missing or malformed. */
export function readLaunchEnv(env: NodeJS.ProcessEnv): { config: LaunchConfig } | { invalid: string[] } {
    const parsed = launchEnvSchema.safeParse(env);
    if (parsed.success) return { config: parsed.data };
    return { invalid: [...new Set(parsed.error.issues.map((issue) => String(issue.path[0])))].sort() };
}

/** The session's routes on this Polaris. */
export function sessionRoutes(config: Pick<LaunchConfig, "POLARIS_URL" | "POLARIS_SESSION_ID">) {
    const base = `${config.POLARIS_URL}/api/agents/sessions/${encodeURIComponent(config.POLARIS_SESSION_ID)}`;
    return {
        events: `${base}/events`,
        permission: `${base}/permission`,
        tools: `${base}/tools`,
        hooks: `${base}/hooks`,
        web: `${base}/web`,
        models: `${config.POLARIS_URL}/api/v1`
    };
}

/** The transcript's path: the one given, or one beside the CLIs' own. */
export function transcriptPathOf(config: LaunchConfig, conversationId: string = config.POLARIS_SESSION_ID): string {
    return config.POLARIS_TRANSCRIPT ?? path.join(transcriptDir(), `${conversationId}.jsonl`);
}

/** Where every native conversation's transcript is kept, in the home that
 *  outlives the session (`readableTranscriptPath` accepts this shape). */
export function transcriptDir(): string {
    return path.join(os.homedir(), ".polaris-agent", "sessions");
}

/**
 * The model, called through Polaris's compatible API with the session token:
 * on its Anthropic Messages wire for a Claude model, so the cache breakpoints
 * and signed thinking reach Anthropic, and on its OpenAI-compatible one for
 * every other (`model-wire.ts`).
 */
export function launchModel(config: Pick<LaunchConfig, "POLARIS_URL" | "POLARIS_SESSION_TOKEN" | "POLARIS_MODEL">, fetchImpl?: typeof fetch) {
    if (wireFor(config.POLARIS_MODEL) === "anthropic") {
        return createAnthropic({
            baseURL: sessionRoutes({ ...config, POLARIS_SESSION_ID: "-" }).models,
            apiKey: config.POLARIS_SESSION_TOKEN,
            fetch: fetchImpl ?? modelFetch
        })(config.POLARIS_MODEL);
    }
    return createOpenAICompatible({
        name: COMPAT_PROVIDER,
        baseURL: sessionRoutes({ ...config, POLARIS_SESSION_ID: "-" }).models,
        apiKey: config.POLARIS_SESSION_TOKEN,
        fetch: fetchImpl ?? modelFetch
    })(config.POLARIS_MODEL);
}

/** The pieces a launch puts together; replaceable in tests. */
export interface LaunchParts {
    readonly ws?: Workspace;
    readonly hooks?: HookSink;
    readonly fetchImpl?: typeof fetch;
    readonly writeTranscript: (line: string) => void;
    /** Messages handed into the running turn from outside (`NativeSessionOptions.steerInbox`). */
    readonly steerInbox?: () => string | null;
    readonly checkpointStore?: NativeSessionOptions["checkpointStore"];
    readonly memory?: NativeSessionOptions["environment"]["memory"];
    readonly task?: string | null;
    /** The conversation's own id, as hooks report it; the session's when absent. */
    readonly conversationId?: string;
    /** The person's custom tools (`fetchCustomTools`), the MCP servers' and the
     *  Skill tool: everything beside the built-in ones. */
    readonly customTools?: NativeSessionOptions["customTools"];
    /** The person's own hooks (`user-hooks.ts`). */
    readonly userHooks?: NativeSessionOptions["userHooks"];
    readonly onHookNotice?: NativeSessionOptions["onHookNotice"];
    readonly web?: WebClient;
    readonly subagentTypes?: NativeSessionOptions["subagentTypes"];
    readonly pathRules?: NativeSessionOptions["pathRules"];
    readonly readRoots?: NativeSessionOptions["readRoots"];
    /** A one-turn run (`-p`). */
    readonly unattended?: boolean;
    readonly outputStyle?: NativeSessionOptions["outputStyle"];
    /** Run after each turn's `Stop` is posted: the repository memory's upload
     *  (`memory-sync.ts`), where the boot wrote one. */
    readonly afterTurn?: () => void;
}

/** A session ready to `start()`, from a validated config. */
export function launchSession(config: LaunchConfig, parts: LaunchParts): NativeSession {
    const routes = sessionRoutes(config);
    const conversationId = parts.conversationId ?? config.POLARIS_SESSION_ID;
    const sink =
        parts.hooks ??
        httpHookSink({
            eventsUrl: routes.events,
            permissionUrl: routes.permission,
            token: config.POLARIS_SESSION_TOKEN,
            ...(parts.fetchImpl ? { fetchImpl: parts.fetchImpl } : {})
        });
    return new NativeSession({
        sessionId: conversationId,
        ws: parts.ws ?? nodeWorkspace(config.POLARIS_WORKDIR),
        model: launchModel(config, parts.fetchImpl),
        modelName: config.POLARIS_MODEL,
        wire: wireFor(config.POLARIS_MODEL),
        effort: config.POLARIS_EFFORT ?? null,
        contextWindow: contextWindowFor(config.POLARIS_MODEL),
        modelFor: (name) => launchModel({ ...config, POLARIS_MODEL: name }, parts.fetchImpl),
        ...(config.POLARIS_SUBAGENT_MODELS ? { roleModels: config.POLARIS_SUBAGENT_MODELS } : {}),
        gitSnapshot: true,
        ...(parts.subagentTypes ? { subagentTypes: parts.subagentTypes } : {}),
        ...(parts.pathRules ? { pathRules: parts.pathRules } : {}),
        ...(parts.readRoots ? { readRoots: parts.readRoots } : {}),
        ...(parts.unattended ? { unattended: true } : {}),
        ...(parts.steerInbox ? { steerInbox: parts.steerInbox } : {}),
        ...(parts.checkpointStore ? { checkpointStore: parts.checkpointStore } : {}),
        ...(parts.outputStyle ? { outputStyle: parts.outputStyle } : {}),
        hooks: parts.afterTurn ? withTurnEndSync(sink, parts.afterTurn) : sink,
        writeTranscript: parts.writeTranscript,
        ...(parts.customTools ? { customTools: parts.customTools } : {}),
        ...(parts.userHooks ? { userHooks: parts.userHooks } : {}),
        ...(parts.onHookNotice ? { onHookNotice: parts.onHookNotice } : {}),
        web: parts.web ?? httpWebClient(routes.web, config.POLARIS_SESSION_TOKEN, parts.fetchImpl),
        workflowSize: config.POLARIS_WORKFLOW_SIZE ?? null,
        ...(config.POLARIS_MAX_AGENTS ? { maxAgents: config.POLARIS_MAX_AGENTS } : {}),
        transcriptPath: transcriptPathOf(config, conversationId),
        environment: {
            platform: process.platform,
            // What the Bash tool runs (`tools.ts`): bash on Windows, sh elsewhere.
            shell: process.platform === "win32" ? "bash (PowerShell through the PowerShell tool)" : "sh",
            branch: config.POLARIS_BRANCH || null,
            repository: config.POLARIS_REPOSITORY || null,
            place: config.POLARIS_PLACE,
            date: new Date().toISOString().slice(0, 10),
            osVersion: `${os.type()} ${os.release()}`,
            memory: parts.memory ?? [],
            task: parts.task ?? null
        }
    });
}
