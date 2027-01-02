/**
 * The wire protocol between Polaris and a runner on somebody's own computer.
 *
 * A runner is the small daemon that lets Polar Code drive the Claude Code,
 * Codex or opencode installed on the operator's PC from a phone or the web. It
 * dials out to Polaris over one WebSocket and never listens on a port, the
 * shape Claude Code Remote Control, Omnara's `omnarad` and Happy's relay
 * converged on. Everything both ends say to each other is a JSON text frame
 * described here, validated on arrival by these schemas, so the daemon and the
 * server agree on one definition. `docs/runner-protocol.md` is the prose
 * version of this file.
 *
 * Every frame carries `v` (the protocol version it was written for) and `type`.
 * A frame that does not parse is answered with an `error` and otherwise
 * ignored; a frame larger than `RUNNER_LIMITS.frameBytes` closes the
 * connection, since it was never going to be read.
 */

import { z } from "zod";
import { AGENT_SESSION_EVENTS } from "./agent-sessions.js";
import {
    AGENT_CONCURRENCY_MAX,
    AGENT_EFFORT_LEVELS,
    SESSION_PERMISSION_MODES,
    WORKFLOW_SIZE_GUIDELINES
} from "./agent-clis.js";
import {
    hfRefSchema,
    localHardwareSchema,
    localTurnOptionsSchema,
    ollamaTagSchema,
    pullableRefSchema
} from "./local-models/index.js";
import { computerAnswerSchema, computerOpSchema } from "./computer-control.js";

/** The protocol version this build speaks. A runner announces the range it
 *  speaks in `hello`; the server refuses one that does not include this. */
export const RUNNER_PROTOCOL_VERSION = 1;

/** The path the runner dials, under the prefix the edge already forwards to the
 *  WebSocket sidecar (`/api/deploy/ws`, router priority 100), so an existing
 *  install needs no new route. */
export const RUNNER_SOCKET_PATH = "/api/deploy/ws/runner";

/** Every size and rate the relay enforces, in one place the runner can read. */
export const RUNNER_LIMITS = {
    /** Largest frame either side may send, in bytes. */
    frameBytes: 1024 * 1024,
    /** Largest prompt, in characters. */
    promptChars: 100_000,
    /** Largest raw hook payload, in bytes once serialized. Same as the HTTP
     *  hook route's body limit. */
    hookBytes: 256 * 1024,
    /** Largest terminal chunk, in bytes before base64. */
    terminalChunkBytes: 64 * 1024,
    /** How often the runner sends `heartbeat`, in milliseconds. */
    heartbeatMs: 20_000,
    /** Silence after which the server drops the connection. */
    heartbeatTimeoutMs: 60_000,
    /** How long the runner has to send `hello` after the socket opens. */
    helloTimeoutMs: 10_000,
    /** Frames per second a runner may send, averaged over `burst`. */
    framesPerSecond: 200,
    /** How many frames may arrive at once before the rate applies. */
    burst: 400,
    /** Bytes the server will hold unsent for one runner before it stops
     *  forwarding terminal output to it (back-pressure). */
    bufferedBytes: 4 * 1024 * 1024,
    /** Sessions one runner may hold. */
    sessions: 32
} as const;

/** Why the server closed the socket. 4000-4999 is the application range. */
export const RUNNER_CLOSE = {
    /** The credential is missing, wrong, or was revoked. Do not retry with it. */
    unauthorized: 4001,
    /** The runner's protocol range does not include the server's version, or it
     *  never said `hello`. Update the runner. */
    protocol: 4002,
    /** A newer connection of the same runner replaced this one. Do not
     *  reconnect from this process. */
    replaced: 4003,
    /** Nothing was heard for `heartbeatTimeoutMs`. Reconnect. */
    heartbeat: 4004,
    /** The runner was removed from the person's account. Forget the credential. */
    revoked: 4005,
    /** Too many frames. Reconnect after a pause. */
    rateLimited: 4008,
    /** A frame larger than `frameBytes`. */
    tooLarge: 4009
} as const;

const id = z.string().uuid();
const shortText = (max: number) => z.string().max(max);
/** A base64 chunk no larger than the terminal limit once decoded. */
const base64Chunk = z
    .string()
    .max(Math.ceil(RUNNER_LIMITS.terminalChunkBytes / 3) * 4)
    .regex(/^[A-Za-z0-9+/]*={0,2}$/);
const dimension = z.number().int().min(1).max(1000);
/** An agent CLI id, as `agent-clis.ts` names them. Kept loose (a slug) so a
 *  runner reporting a tool this server does not know yet still parses. */
const cliId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/);

const frame = <T extends string, S extends z.ZodRawShape>(type: T, shape: S) =>
    z.object({ v: z.number().int().min(1).max(1000), type: z.literal(type), ...shape });

// ---------------------------------------------------------------------------
// Runner -> server
// ---------------------------------------------------------------------------

export const runnerHelloSchema = frame("hello", {
    /** The runner's own release, shown on the computers screen. */
    runnerVersion: shortText(40).regex(/^[0-9A-Za-z.+-]+$/),
    /** The protocol versions this runner speaks, inclusive. */
    protocol: z
        .object({ min: z.number().int().min(1), max: z.number().int().min(1) })
        .refine((range) => range.min <= range.max, { path: ["max"] })
});

export const RUNNER_PLATFORMS = ["win32", "darwin", "linux", "freebsd", "openbsd"] as const;
export const RUNNER_SIGNED_IN = ["yes", "no", "unknown"] as const;

/** The local model servers a runner looks for, and how much it reports. New
 *  kinds go at the end: a runner only reports one the server named in its
 *  `welcome` (`localServers`), so a server that predates it never sees it. */
export const LOCAL_MODEL_SERVERS = [
    "ollama",
    "lmstudio",
    "vllm",
    "llamacpp",
    "jan",
    "gpt4all",
    "koboldcpp",
    "localai",
    "textgen",
    "tabbyapi",
    "aphrodite",
    "sglang"
] as const;
/** The kinds every server reads, including one whose `welcome` names none. */
export const LOCAL_MODEL_SERVERS_BASE = [
    "ollama",
    "lmstudio",
    "vllm",
    "llamacpp"
] as const satisfies readonly (typeof LOCAL_MODEL_SERVERS)[number][];
export type LocalModelServer = (typeof LOCAL_MODEL_SERVERS)[number];
export const LOCAL_MODEL_LIMITS = { servers: 24, models: 100, lanHosts: 8, tools: 128 } as const;

/** Where installing the runtime or pulling one model stands (`local-install`).
 *  Machine words only; the dashboard says them in the reader's language. */
export const LOCAL_JOB_STEPS = [
    "download",
    "verify",
    "install",
    "pull",
    "paused",
    "failed",
    "done"
] as const;
export const LOCAL_JOB_FAILURES = [
    "offline",
    "checksum",
    "disk",
    "unsupported",
    "blocked",
    "install",
    "registry",
    "not-found"
] as const;
export const localJobSchema = z.object({
    /** `runtime` for the runtime itself, else the model's tag. */
    kind: z.enum(["runtime", "pull"]),
    tag: pullableRefSchema.optional(),
    step: z.enum(LOCAL_JOB_STEPS),
    received: z.number().int().min(0).optional(),
    total: z.number().int().min(0).optional(),
    code: z.enum(LOCAL_JOB_FAILURES).optional(),
    /** A finished Hub pull whose weights were compared with the SHA-256 the Hub publishes. */
    checked: z.boolean().optional()
});
export type LocalJob = z.infer<typeof localJobSchema>;
export const LOCAL_JOB_LIMIT = 8;

/** The engines a computer runs a model on (`local-engine`); `auto` is the desktop's choice. */
export const COMPUTER_ENGINES = ["ollama", "llamacpp"] as const;
export type ComputerEngine = (typeof COMPUTER_ENGINES)[number];
export const ENGINE_CHOICES = ["auto", ...COMPUTER_ENGINES] as const;
export type EngineChoice = (typeof ENGINE_CHOICES)[number];
/** Why a model runs on the engine it does, in words the dashboard has. */
export const ENGINE_REASONS = ["chosen", "faster", "default", "unreadable", "failed"] as const;
export type EngineReason = (typeof ENGINE_REASONS)[number];
export const LOCAL_ENGINE_LIMITS = { loaded: 16, models: 64, files: 2, variants: 4 } as const;
export const LLAMA_BUILD_TAG = /^b\d{3,7}$/;

/** How one model is loaded. Every field absent is the engine's own choice. */
export const computerLoadSettingsSchema = z.object({
    engine: z.enum(ENGINE_CHOICES),
    contextLength: z.number().int().min(512).max(1_048_576).optional(),
    gpuLayers: z.number().int().min(0).max(999).optional(),
    /** Minutes a model stays loaded after its last answer; 0 keeps it until unloaded. */
    keepAliveMinutes: z.number().int().min(0).max(10_080).optional()
});
export type ComputerLoadSettings = z.infer<typeof computerLoadSettingsSchema>;

/**
 * The llama.cpp build the dashboard offers this computer: for each way of
 * running it, best first, the release's file names with the SHA-256 GitHub
 * lists for them. No address travels: the desktop builds it from the build and
 * the name, under the official releases only.
 */
export const llamaOfferSchema = z.object({
    build: z.string().regex(LLAMA_BUILD_TAG),
    /** A build slower than this share of the last one, on the same model, is not kept. */
    slowerThan: z.number().min(0).max(1),
    variants: z
        .array(
            z.object({
                device: z.enum(["cuda", "vulkan", "metal", "cpu"]),
                files: z
                    .array(
                        z.object({
                            name: z
                                .string()
                                .max(160)
                                .regex(/^[a-z0-9][a-z0-9._-]*$/),
                            sha256: z.string().regex(/^[0-9a-f]{64}$/)
                        })
                    )
                    .min(1)
                    .max(LOCAL_ENGINE_LIMITS.files)
            })
        )
        .min(1)
        .max(LOCAL_ENGINE_LIMITS.variants)
});
export type LlamaOffer = z.infer<typeof llamaOfferSchema>;

const engineBytes = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

/** What a computer says about the engines it runs (`local-engine`). */
export const localEngineSchema = z.object({
    /** The person stopped the engines; a load or a turn starts them again. */
    stopped: z.boolean(),
    loaded: z
        .array(
            z.object({
                tag: pullableRefSchema,
                engine: z.enum(COMPUTER_ENGINES),
                reason: z.enum(ENGINE_REASONS),
                memoryBytes: engineBytes.optional(),
                contextLength: z.number().int().min(0).optional()
            })
        )
        .max(LOCAL_ENGINE_LIMITS.loaded),
    /** The llama.cpp it runs now (none before the first), and builds undone here. */
    llama: z.object({
        build: z.string().regex(LLAMA_BUILD_TAG).optional(),
        bad: z.array(z.string().regex(LLAMA_BUILD_TAG)).max(20)
    }),
    /** The load under way, or the last one that failed. */
    loading: z
        .object({ tag: pullableRefSchema, step: z.enum(["download", "load", "failed"]) })
        .optional(),
    settings: z
        .array(computerLoadSettingsSchema.extend({ tag: pullableRefSchema }))
        .max(LOCAL_ENGINE_LIMITS.models),
    speeds: z
        .array(
            z.object({
                tag: pullableRefSchema,
                engine: z.enum(COMPUTER_ENGINES),
                build: z.string().max(40).optional(),
                tokensPerSecond: z.number().min(0).finite(),
                ttftMs: z.number().int().min(0),
                memoryBytes: engineBytes.optional()
            })
        )
        .max(LOCAL_ENGINE_LIMITS.models)
});
export type LocalEngineState = z.infer<typeof localEngineSchema>;

export const runnerCapabilitiesSchema = frame("capabilities", {
    os: z.object({
        platform: z.enum(RUNNER_PLATFORMS),
        release: shortText(80),
        arch: shortText(20)
    }),
    /** The machine's name, offered as the default name on the screen. */
    hostname: shortText(120),
    shells: z
        .array(
            z.object({
                /** `pwsh`, `powershell`, `bash`, `zsh`, `sh`, `cmd`, `wsl`... */
                id: shortText(20),
                path: shortText(400),
                version: shortText(40).optional()
            })
        )
        .max(20),
    clis: z
        .array(
            z.object({
                id: cliId,
                version: shortText(60),
                path: shortText(400).optional(),
                /** Whether the tool is signed in on this machine. `unknown` is
                 *  a tool the runner cannot ask, and is never an error. */
                signedIn: z.enum(RUNNER_SIGNED_IN)
            })
        )
        .max(40),
    /** How many sessions this runner will hold at once. */
    maxSessions: z.number().int().min(0).max(RUNNER_LIMITS.sessions),
    /** What this runner can do beyond protocol 1's sessions (`RUNNER_FEATURES`).
     *  Absent on an older runner, which means none: the server never sends a
     *  frame a runner did not say it understands. Unknown names are kept. */
    features: z.array(shortText(40)).max(20).optional(),
    /** The tools Polaris installed on this machine itself (`toolchain/`), so
     *  the screen can tell "ready" from "will be prepared on first use". */
    toolchain: z
        .array(z.object({ tool: cliId, version: shortText(60) }))
        .max(20)
        .optional(),
    /** The model servers it found on this computer (`local-models`), each with
     *  the models it serves. Absent on a runner without the feature. */
    localModels: z
        .array(
            z.object({
                server: z.enum(LOCAL_MODEL_SERVERS),
                /** `loopback` or one of the private addresses the person added. */
                host: shortText(80),
                models: z
                    .array(
                        z.object({
                            id: shortText(200),
                            name: shortText(200).optional(),
                            /** The weights' size in bytes, where the server lists it (Ollama's `/api/tags`). */
                            size: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional()
                        })
                    )
                    .max(LOCAL_MODEL_LIMITS.models)
            })
        )
        .max(LOCAL_MODEL_LIMITS.servers)
        .optional(),
    /** The private addresses the person allowed it to look for model servers
     *  on (`local.config`). Empty or absent: loopback only. */
    lanHosts: z.array(shortText(80)).max(LOCAL_MODEL_LIMITS.lanHosts).optional(),
    /** This computer's memory, GPUs and free disk (`local-install`), so the
     *  screen can say which models fit. */
    hardware: localHardwareSchema.optional(),
    /** The Ollama Polaris installed here itself, when it did (`local-install`):
     *  one the person installed on their own is only seen in `localModels`. */
    localRuntime: z.object({ version: shortText(40), running: z.boolean() }).optional(),
    /** Installs and pulls under way or just ended, newest last. */
    localJobs: z.array(localJobSchema).max(LOCAL_JOB_LIMIT).optional(),
    /** Loaded models, their settings and measurements (`local-engine`). */
    localEngine: localEngineSchema.optional()
});

/**
 * Optional abilities a runner announces in `capabilities.features`. Additive on
 * protocol 1: a desktop that predates one simply never lists it.
 *
 * - `toolchain`: installs git, Node, gh, Enigma and the agent CLIs itself
 *   (`toolchain.prepare`, `toolchain.progress`), so a computer with nothing
 *   installed still runs sessions.
 * - `claude-chat`: runs a Polar Chat turn on the person's own Claude
 *   subscription through the Claude Agent SDK (`chat.turn`, `chat.event`).
 * - `workspace-read`: answers what a session screen reads from the checkout -
 *   its files, one file, the changes and one diff (`workspace.read`,
 *   `workspace.answer`).
 * - `transcript-read`: reads the agent's own transcript (Claude Code's JSONL
 *   under its projects folder) a chunk at a time from an offset, for the
 *   session's history (`transcript.read`, `transcript.answer`).
 * - `local-models`: finds Ollama, LM Studio, vLLM and llama.cpp servers on
 *   this computer, lists their models in `capabilities.localModels`, and runs
 *   a Polar Chat turn on one of them (`chat.turn` with `local`). It looks on the
 *   LAN only at the private addresses the person added (`local.config`).
 * - `workspace-snapshot`: keeps a snapshot of the checkout before each turn and
 *   puts the files back to one of them and forward again, with the same shadow
 *   git repository a container session uses (`snapshot.run`,
 *   `snapshot.answer`).
 * - `native-agent`: runs Polaris's own agent (`polaris-agent`, engine
 *   `polaris-native`): a `session.start` for it carries `native`, the bundle's
 *   path on this Polaris with its digest and the launch variables; the runner
 *   fetches the bundle from the address it dials, checks the digest, and runs
 *   it with Node in a terminal like any other agent. A runner without it is
 *   never sent such a start.
 * - `hf-pull`: pulls one quantization of a Hub GGUF repository into its own
 *   Ollama (`local.install` with `pull-hf`) and checks the weights against the
 *   SHA-256 the Hub publishes. A runner without it is never sent one.
 * - `local-engine`: loads and unloads models, keeps their load settings, stops
 *   the engines, and runs llama.cpp beside Ollama (`local.install` with `load`,
 *   `unload`, `stop-engine`; `capabilities.localEngine`).
 * - `computer-control`: the person turned on "Let Polar use this computer" at
 *   this computer; it takes `computer.run` and answers `computer.answer`. A
 *   runner without it is never sent one.
 * - `save-work`: commits what a session left in the worktree this computer
 *   made for it and pushes it to the session's branch with this computer's own
 *   git sign-in (`work.save`, `work.answer`).
 */
export const RUNNER_FEATURES = [
    "toolchain",
    "claude-chat",
    "workspace-read",
    "transcript-read",
    "local-models",
    "workspace-snapshot",
    "local-install",
    "native-agent",
    "hf-pull",
    "local-engine",
    "computer-control",
    "save-work"
] as const;
export type RunnerFeature = (typeof RUNNER_FEATURES)[number];

/** Whether a runner's capabilities announce `feature`. */
export function runnerHasFeature(
    capabilities: Pick<RunnerCapabilities, "features"> | null | undefined,
    feature: RunnerFeature
): boolean {
    return capabilities?.features?.includes(feature) ?? false;
}

export const runnerHeartbeatSchema = frame("heartbeat", {
    /** Sessions the runner is holding right now, so a session the server thinks
     *  is running and the runner lost is noticed. */
    sessions: z.array(id).max(RUNNER_LIMITS.sessions)
});

export const runnerSessionStartedSchema = frame("session.started", {
    sessionId: id,
    /** Where the agent runs, on the runner's machine. Shown, never used to
     *  build a command. */
    workdir: shortText(1000),
    branch: shortText(250).optional()
});

export const RUNNER_END_REASONS = ["exited", "stopped", "failed"] as const;

export const runnerSessionEndedSchema = frame("session.ended", {
    sessionId: id,
    reason: z.enum(RUNNER_END_REASONS),
    exitCode: z.number().int().optional(),
    /** One sentence for the session screen. */
    detail: shortText(500).optional()
});

/** A vendor hook payload, exactly as the CLI handed it to its hook, relayed
 *  instead of posted over HTTP. The server normalizes it the same way the
 *  session's HTTP hook route does (`session-hooks.ts`). */
export const runnerHookSchema = frame("hook", {
    sessionId: id,
    /** The hook's sequence number, decimal, so a late duplicate is dropped. */
    seq: z
        .string()
        .regex(/^\d{1,19}$/)
        .optional(),
    payload: z.record(z.string(), z.unknown())
});

/** An event the runner observed itself, for a CLI without hooks: already in
 *  the normalized vocabulary of `agent-sessions.ts`. */
export const runnerEventSchema = frame("event", {
    sessionId: id,
    kind: z.enum(AGENT_SESSION_EVENTS),
    detail: shortText(500)
});

/** A permission or question hook waiting on a person. Answered with
 *  `permission.decision` carrying the same `requestId`. */
export const runnerPermissionRequestSchema = frame("permission.request", {
    requestId: id,
    sessionId: id,
    payload: z.record(z.string(), z.unknown())
});

export const runnerTerminalOutputSchema = frame("terminal.output", {
    sessionId: id,
    /** Increases by one per chunk per session, so a gap is visible. */
    seq: z.number().int().min(0),
    data: base64Chunk
});

/** Where preparing the toolchain stands, one frame per change. `code` is a
 *  machine word the dashboard turns into a translated sentence; the runner
 *  never sends prose for this, so every language reads it in its own words. */
export const TOOLCHAIN_STEPS = ["download", "verify", "install", "ready", "failed"] as const;
export const TOOLCHAIN_FAILURES = [
    "offline",
    "checksum",
    "disk",
    "unsupported",
    "blocked",
    "install"
] as const;

export const runnerToolchainProgressSchema = frame("toolchain.progress", {
    /** The `toolchain.prepare` this answers, or a session being prepared. */
    requestId: id,
    sessionId: id.optional(),
    tool: cliId,
    step: z.enum(TOOLCHAIN_STEPS),
    /** Bytes so far and in all, while downloading. */
    received: z.number().int().min(0).optional(),
    total: z.number().int().min(0).optional(),
    code: z.enum(TOOLCHAIN_FAILURES).optional()
});

/** One piece of a chat turn's stream, already in Polar's vocabulary. */
export const runnerChatEventSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("text"), text: z.string().max(64_000) }),
    z.object({ kind: z.literal("reasoning"), text: z.string().max(64_000) }),
    z.object({
        kind: z.literal("tool-call"),
        callId: shortText(200),
        name: shortText(200),
        input: z.record(z.string(), z.unknown())
    }),
    z.object({
        kind: z.literal("tool-result"),
        callId: shortText(200),
        output: z.string().max(256_000),
        isError: z.boolean()
    }),
    /** A tool waiting on the person. Answered with `chat.approval`. */
    z.object({
        kind: z.literal("approval"),
        approvalId: id,
        callId: shortText(200),
        name: shortText(200),
        input: z.record(z.string(), z.unknown())
    }),
    z.object({
        kind: z.literal("finish"),
        reason: z.enum(["stop", "length", "cancelled", "tool-calls"]),
        usage: z
            .object({ input: z.number().int().min(0), output: z.number().int().min(0) })
            .optional()
    }),
    /** `code` only, for the same reason as `toolchain.progress`. A turn on a
     *  local model server adds `unreachable` (nothing answers at its port)
     *  and `model-missing` (the server does not have that model loaded). */
    z.object({
        kind: z.literal("error"),
        code: z.enum([
            "signed-out",
            "rate-limited",
            "not-installed",
            "failed",
            "unreachable",
            "model-missing"
        ])
    })
]);
export type RunnerChatEvent = z.infer<typeof runnerChatEventSchema>;

export const runnerChatFrameSchema = frame("chat.event", {
    turnId: id,
    /** Increases by one per event per turn, so a gap or a replay is visible. */
    seq: z.number().int().min(0),
    event: runnerChatEventSchema
});

/** What `workspace.answer` may carry at most, so it fits the runner bus
 *  (`computer-bus.ts`) after JSON escaping. */
export const WORKSPACE_LIMITS = {
    /** Paths in a file list. */
    files: 20_000,
    /** Bytes of path names in a file list; past it the list says it was cut. */
    listBytes: 192 * 1024,
    /** Bytes of one file's text. A larger file is named, not sent. */
    fileBytes: 192 * 1024,
    /** Changed files in one page of the changes. */
    changesPage: 500,
    /** Bytes of one file's diff. A larger one is named with its size. */
    diffBytes: 160_000
} as const;

const workspacePath = z.string().min(1).max(4096);
const changeCount = z.number().int().min(0).nullable();

/** What a runner found, one variant per `workspace.read` query. `missing` is
 *  a session or a checkout the runner does not have. */
export const workspaceAnswerSchema = z.discriminatedUnion("kind", [
    z.object({
        kind: z.literal("files"),
        paths: z.array(workspacePath).max(WORKSPACE_LIMITS.files),
        truncated: z.boolean()
    }),
    z.object({
        kind: z.literal("text"),
        path: workspacePath,
        text: z.string().max(WORKSPACE_LIMITS.fileBytes)
    }),
    z.object({ kind: z.literal("binary"), path: workspacePath }),
    z.object({ kind: z.literal("tooLarge"), path: workspacePath, bytes: z.number().int().min(0) }),
    z.object({ kind: z.literal("gone"), path: workspacePath }),
    z.object({
        kind: z.literal("changes"),
        base: z.string().regex(/^[0-9a-f]{7,64}$/),
        total: z.number().int().min(0),
        files: z
            .array(z.object({ path: workspacePath, added: changeCount, removed: changeCount }))
            .max(WORKSPACE_LIMITS.changesPage),
        next: z.number().int().min(0).nullable()
    }),
    z.object({ kind: z.literal("diff"), text: z.string().max(WORKSPACE_LIMITS.diffBytes) }),
    z.object({ kind: z.literal("diffLarge"), size: z.number().int().min(0) }),
    z.object({ kind: z.literal("nocheckout") }),
    z.object({ kind: z.literal("nobase") }),
    z.object({ kind: z.literal("missing") })
]);
export type WorkspaceAnswer = z.infer<typeof workspaceAnswerSchema>;

export const runnerWorkspaceAnswerSchema = frame("workspace.answer", {
    requestId: id,
    sessionId: id,
    answer: workspaceAnswerSchema
});

/** What one `transcript.answer` carries at most. */
export const TRANSCRIPT_LIMITS = {
    /** Raw bytes of one chunk; base64 makes it four thirds as long. */
    chunkBytes: 96 * 1024,
    /** The longest transcript path a runner is asked to open. */
    pathLength: 1024
} as const;

const byteCount = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

/** What a runner read of a transcript. `chunk` is the file's size and up to
 *  `TRANSCRIPT_LIMITS.chunkBytes` from the offset asked, in base64; `line` the
 *  length of the line starting there, newline included (0 when it has none
 *  yet); `missing` a file that is not there, a path refused, or a session this
 *  computer does not hold. */
export const transcriptAnswerSchema = z.discriminatedUnion("kind", [
    z.object({
        kind: z.literal("chunk"),
        size: byteCount,
        data: z
            .string()
            .max(Math.ceil(TRANSCRIPT_LIMITS.chunkBytes / 3) * 4)
            .regex(/^[A-Za-z0-9+/]*={0,2}$/)
    }),
    z.object({ kind: z.literal("line"), size: byteCount, length: byteCount }),
    z.object({ kind: z.literal("missing") })
]);
export type TranscriptAnswer = z.infer<typeof transcriptAnswerSchema>;

export const runnerTranscriptAnswerSchema = frame("transcript.answer", {
    requestId: id,
    sessionId: id,
    answer: transcriptAnswerSchema
});

/** What snapshot frames carry at most. */
export const SNAPSHOT_LIMITS = {
    /** Characters of a prompt kept as its turn's label. */
    labelChars: 160,
    /** Turns one listing names, newest first. */
    turns: 40
} as const;

/** A commit name in a sha1 or sha256 repository. */
const snapshotCommit = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);
const snapshotLabel = z.string().max(SNAPSHOT_LIMITS.labelChars);

/** What a runner did with one `snapshot.run`. `missing` is a session this
 *  computer does not hold; the rest mean what the container scripts say
 *  (`session-snapshots.ts`). */
export const snapshotAnswerSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("captured"), id: snapshotCommit }),
    z.object({ kind: z.literal("kept"), id: snapshotCommit, undoneLabel: snapshotLabel }),
    z.object({
        kind: z.literal("list"),
        turns: z
            .array(
                z.object({ id: snapshotCommit, at: z.number().int().min(0), label: snapshotLabel })
            )
            .max(SNAPSHOT_LIMITS.turns),
        undone: snapshotCommit.nullable()
    }),
    z.object({ kind: z.literal("undone"), id: snapshotCommit }),
    z.object({ kind: z.literal("restored") }),
    z.object({ kind: z.literal("empty") }),
    z.object({ kind: z.literal("stale") }),
    z.object({ kind: z.literal("nocheckout") }),
    z.object({ kind: z.literal("failed") }),
    z.object({ kind: z.literal("missing") })
]);
export type SnapshotAnswer = z.infer<typeof snapshotAnswerSchema>;

export const runnerSnapshotAnswerSchema = frame("snapshot.answer", {
    requestId: id,
    sessionId: id,
    answer: snapshotAnswerSchema
});

/** What became of a session's work on a computer. `noauth` is a push that never
 *  reached the branch: that computer's git is not signed in, or has no network. */
const workCommits = z.number().int().min(0);
export const workSaveAnswerSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("clean") }),
    z.object({ kind: z.literal("pushed"), commits: workCommits }),
    z.object({ kind: z.literal("refused"), commits: workCommits }),
    z.object({ kind: z.literal("rejected"), commits: workCommits }),
    z.object({ kind: z.literal("noauth"), commits: workCommits }),
    z.object({ kind: z.literal("failed") }),
    z.object({ kind: z.literal("missing") })
]);
export type WorkSaveAnswer = z.infer<typeof workSaveAnswerSchema>;

export const runnerWorkAnswerSchema = frame("work.answer", {
    requestId: id,
    sessionId: id,
    answer: workSaveAnswerSchema
});

export const runnerComputerAnswerSchema = frame("computer.answer", {
    requestId: id,
    answer: computerAnswerSchema
});

export const runnerErrorSchema = frame("error", {
    code: shortText(60),
    message: shortText(500),
    sessionId: id.optional()
});

export const runnerMessageSchema = z.discriminatedUnion("type", [
    runnerHelloSchema,
    runnerCapabilitiesSchema,
    runnerHeartbeatSchema,
    runnerSessionStartedSchema,
    runnerSessionEndedSchema,
    runnerHookSchema,
    runnerEventSchema,
    runnerPermissionRequestSchema,
    runnerTerminalOutputSchema,
    runnerToolchainProgressSchema,
    runnerChatFrameSchema,
    runnerWorkspaceAnswerSchema,
    runnerTranscriptAnswerSchema,
    runnerSnapshotAnswerSchema,
    runnerComputerAnswerSchema,
    runnerWorkAnswerSchema,
    runnerErrorSchema
]);
export type RunnerMessage = z.infer<typeof runnerMessageSchema>;
export type RunnerCapabilities = z.infer<typeof runnerCapabilitiesSchema>;

// ---------------------------------------------------------------------------
// Server -> runner
// ---------------------------------------------------------------------------

export const serverWelcomeSchema = frame("welcome", {
    runnerId: id,
    protocol: z.number().int().min(1),
    /** The local model server kinds this server reads in `capabilities.localModels`.
     *  Absent from a server that predates it: `LOCAL_MODEL_SERVERS_BASE` then. */
    localServers: z.array(shortText(40)).max(64).optional(),
    limits: z.object({
        frameBytes: z.number().int(),
        promptChars: z.number().int(),
        heartbeatMs: z.number().int(),
        heartbeatTimeoutMs: z.number().int()
    })
});

export const serverHeartbeatAckSchema = frame("heartbeat.ack", {});

/** Where the session's work comes from. */
export const runnerRepositorySchema = z.discriminatedUnion("kind", [
    /** Clone (or reuse a checkout of) this repository. The runner uses the
     *  machine's own git credentials; none are sent. */
    z.object({
        kind: z.literal("clone"),
        url: z
            .string()
            .url()
            .max(500)
            .refine((url) => url.startsWith("https://"), {
                message: "Only https clone URLs"
            }),
        /** `owner/name`, for finding an existing checkout. */
        fullName: shortText(200)
    }),
    /** An existing directory on the runner's machine. */
    z.object({ kind: z.literal("path"), path: shortText(1000) }),
    /** A workspace with nothing checked out. */
    z.object({ kind: z.literal("none") })
]);

/** The largest `polaris-agent` bundle a runner downloads. */
export const NATIVE_BUNDLE_MAX_BYTES = 64 * 1024 * 1024;

/** A launch value: one line, as a process environment can hold it. */
const envValue = (max: number) =>
    z
        .string()
        .max(max)
        .regex(/^[^\u0000-\u001f\u007f]*$/, "control character");

/**
 * What a runner needs to start Polaris's own agent (`native-agent`): where on
 * this Polaris its bundle is and the digest it must have, and the launch
 * variables `polaris-agent` reads (`lib/agents/native-launch.ts`), exactly
 * these names. The runner adds the ones that are its own (`POLARIS_WORKDIR`,
 * `POLARIS_STATE_DIR`, `POLARIS_PLACE`).
 */
export const runnerNativeLaunchSchema = z.object({
    bundle: z.object({
        /** A path on this Polaris, fetched from the address the runner already
         *  dials, never an address the frame names. */
        path: shortText(200)
            .regex(/^\/api\/[A-Za-z0-9/_.-]+$/)
            .refine((path) => !path.includes(".."), { message: "no parent segments" }),
        /** The bundle's SHA-256, hex. Sent over the authenticated socket, so a
         *  copy that arrives altered is refused whatever the download said. */
        sha256: z.string().regex(/^[0-9a-f]{64}$/),
        bytes: z.number().int().min(1).max(NATIVE_BUNDLE_MAX_BYTES)
    }),
    env: z.object({
        POLARIS_URL: z
            .string()
            .url()
            .max(500)
            .refine((url) => /^https?:\/\//.test(url), { message: "http(s) only" }),
        POLARIS_SESSION_ID: envValue(100).regex(/^[A-Za-z0-9_-]{1,100}$/),
        /** The session's reporting token, which is also its model token. */
        POLARIS_SESSION_TOKEN: envValue(512).min(16),
        POLARIS_MODEL: envValue(200).min(1),
        POLARIS_REPOSITORY: envValue(255),
        POLARIS_EFFORT: envValue(10)
    })
});
export type RunnerNativeLaunch = z.infer<typeof runnerNativeLaunchSchema>;

export const serverSessionStartSchema = frame("session.start", {
    sessionId: id,
    cli: cliId,
    /** The custom command, for the custom CLI only. */
    command: shortText(500).nullable(),
    model: shortText(200).nullable(),
    effort: z.enum(AGENT_EFFORT_LEVELS).nullable(),
    permissionMode: z.enum(SESSION_PERMISSION_MODES).nullable(),
    repository: runnerRepositorySchema,
    /** The branch the session works on, and what it starts from. */
    branch: shortText(250),
    baseRef: shortText(250),
    /** Whether to work in a git worktree of its own (always for a clone). */
    worktree: z.boolean(),
    /** The first prompt, when the session was started with one. */
    prompt: shortText(RUNNER_LIMITS.promptChars).nullable(),
    /** Where the CLI's hooks report and with what. The same reporting token a
     *  container session's hook script uses; it authenticates this one session
     *  and dies with it. The runner may post hooks here over HTTPS or relay them
     *  as `hook` frames. */
    report: z.object({
        url: z.string().url().max(500),
        token: shortText(200)
    }),
    cols: dimension,
    rows: dimension,
    /** The person's subagent size guideline and how many run at once; null
     *  (or absent, from a server before them) leaves the tool's own default. */
    workflowSize: z.enum(WORKFLOW_SIZE_GUIDELINES).nullable().optional(),
    maxAgents: z.number().int().min(1).max(AGENT_CONCURRENCY_MAX).nullable().optional(),
    /** For `cli: "polaris-native"` only, and only to a runner that announced
     *  `native-agent`. An older runner never reads it. */
    native: runnerNativeLaunchSchema.optional(),
    /** The conversation a session started again reopens, as the agent reported
     *  it. An older runner never reads it. */
    resume: z
        .string()
        .regex(/^[A-Za-z0-9_-]{1,128}$/)
        .optional()
});

export const serverPromptSchema = frame("prompt", {
    sessionId: id,
    text: shortText(RUNNER_LIMITS.promptChars).min(1)
});

export const serverInterruptSchema = frame("interrupt", { sessionId: id });

export const serverSessionStopSchema = frame("session.stop", { sessionId: id });

export const serverSessionSettingsSchema = frame("session.settings", {
    sessionId: id,
    permissionMode: z.enum(SESSION_PERMISSION_MODES).optional(),
    model: shortText(200).optional(),
    effort: z.enum(AGENT_EFFORT_LEVELS).optional()
});

/** The answer to a `permission.request`: the JSON the CLI's hook prints, built
 *  by the server from what the person chose (allow, deny, always, or the
 *  answers to a question). */
export const serverPermissionDecisionSchema = frame("permission.decision", {
    requestId: id,
    sessionId: id,
    decision: z.record(z.string(), z.unknown())
});

export const serverTerminalAttachSchema = frame("terminal.attach", {
    sessionId: id,
    cols: dimension,
    rows: dimension
});

export const serverTerminalDetachSchema = frame("terminal.detach", { sessionId: id });

export const serverTerminalInputSchema = frame("terminal.input", {
    sessionId: id,
    data: base64Chunk
});

export const serverTerminalResizeSchema = frame("terminal.resize", {
    sessionId: id,
    cols: dimension,
    rows: dimension
});

/** Install (or check) the toolchain for these agents now, before a session
 *  asks for it. Only sent to a runner announcing `toolchain`. */
export const serverToolchainPrepareSchema = frame("toolchain.prepare", {
    requestId: id,
    agents: z.array(cliId).max(10)
});

/** One Polar Chat turn on the person's Claude subscription. Only sent to a
 *  runner announcing `claude-chat`. Polaris's tools reach the agent as the
 *  MCP server at `mcp.url`, authenticated with a token that lives as long as
 *  the turn; nothing else of the account is handed over. */
export const serverChatTurnSchema = frame("chat.turn", {
    turnId: id,
    model: shortText(200).nullable(),
    system: z.string().max(RUNNER_LIMITS.promptChars),
    /** The conversation so far, oldest first, as plain text turns. */
    messages: z
        .array(
            z.object({
                role: z.enum(["user", "assistant"]),
                text: z.string().max(RUNNER_LIMITS.promptChars)
            })
        )
        .min(1)
        .max(200),
    effort: z.enum(AGENT_EFFORT_LEVELS).nullable(),
    mcp: z.object({ url: z.string().url().max(500), token: shortText(400) }).nullable(),
    /** Run the turn on one of this computer's model servers instead of
     *  Claude. Only sent to a runner announcing `local-models`; an older
     *  runner never sees it. */
    local: z
        .object({
            server: z.enum(LOCAL_MODEL_SERVERS),
            host: shortText(80),
            model: shortText(200),
            /** Polaris's tools offered to the model as OpenAI-compatible
             *  `tools`. The model only asks for a call (`tool-call`, then
             *  `finish` with `tool-calls`); Polaris runs it and sends the next
             *  turn with the result in `conversation`. A server or model that
             *  refuses tools is offered them in the prompt instead
             *  (`<tool_call>` blocks the runner reads back). */
            tools: z
                .array(
                    z.object({
                        name: shortText(200),
                        description: z.string().max(4000).optional(),
                        parameters: z.record(z.string(), z.unknown())
                    })
                )
                .max(LOCAL_MODEL_LIMITS.tools)
                .optional(),
            /** The conversation with its tool calls and results, used instead
             *  of `messages` when present. */
            conversation: z
                .array(
                    z.discriminatedUnion("role", [
                        z.object({
                            role: z.literal("user"),
                            text: z.string().max(RUNNER_LIMITS.promptChars)
                        }),
                        z.object({
                            role: z.literal("assistant"),
                            text: z.string().max(RUNNER_LIMITS.promptChars),
                            calls: z
                                .array(
                                    z.object({
                                        callId: shortText(200),
                                        name: shortText(200),
                                        input: z.string().max(RUNNER_LIMITS.promptChars)
                                    })
                                )
                                .max(LOCAL_MODEL_LIMITS.tools)
                                .optional()
                        }),
                        z.object({
                            role: z.literal("tool"),
                            callId: shortText(200),
                            text: z.string().max(RUNNER_LIMITS.promptChars)
                        })
                    ])
                )
                .min(1)
                .max(400)
                .optional(),
            /** How the model answers: the samplers, and for Ollama the context
             *  it is loaded with (`local-models/params.ts`). Absent from an
             *  older server, and dropped unread by an older runner. */
            options: localTurnOptionsSchema.optional()
        })
        .optional()
});
export type ServerChatTurn = z.infer<typeof serverChatTurnSchema>;

/** The private addresses the person allows this runner to look for model
 *  servers on (`local-models`). The runner keeps them and checks each is a
 *  private address itself; it answers with a fresh `capabilities`. */
export const serverLocalConfigSchema = frame("local.config", {
    lanHosts: z.array(shortText(80)).max(LOCAL_MODEL_LIMITS.lanHosts)
});

/** One step on this computer's own models (`local-install`): install and
 *  start the runtime, remove it, pull a model (`sizeBytes` from the catalog,
 *  for the disk check), stop a pull (`keep` leaves what arrived, so pulling
 *  again resumes: a pause), or delete a model. The runner answers through
 *  `capabilities.localJobs`. */
export const localInstallActionSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("runtime") }),
    z.object({ kind: z.literal("uninstall"), models: z.boolean() }),
    z.object({
        kind: z.literal("pull"),
        tag: ollamaTagSchema,
        sizeBytes: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER)
    }),
    /**
     * One quantization of a Hub GGUF repository (`hf-pull`): `sizeBytes` is
     * everything the pull writes (with a vision projector), `fileBytes` and
     * `sha256` the GGUF file the Hub publishes.
     */
    z.object({
        kind: z.literal("pull-hf"),
        ref: hfRefSchema,
        sizeBytes: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
        fileBytes: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
        sha256: z
            .string()
            .regex(/^[0-9a-f]{64}$/)
            .nullable()
    }),
    z.object({ kind: z.literal("stop"), tag: pullableRefSchema, keep: z.boolean() }),
    z.object({ kind: z.literal("remove"), tag: pullableRefSchema }),
    /** The three `local-engine` steps; never sent to a runner without it. */
    z.object({
        kind: z.literal("load"),
        tag: pullableRefSchema,
        settings: computerLoadSettingsSchema,
        llama: llamaOfferSchema.optional()
    }),
    z.object({ kind: z.literal("unload"), tag: pullableRefSchema }),
    z.object({ kind: z.literal("stop-engine") })
]);
export type LocalInstallAction = z.infer<typeof localInstallActionSchema>;

export const serverLocalInstallSchema = frame("local.install", {
    requestId: id,
    action: localInstallActionSchema
});

export const serverChatCancelSchema = frame("chat.cancel", { turnId: id });

export const serverChatApprovalSchema = frame("chat.approval", {
    turnId: id,
    approvalId: id,
    allow: z.boolean()
});

/** One read of a session's checkout on the computer (`workspace-read`).
 *  Paths are relative to the checkout; the runner refuses any other. */
export const workspaceQuerySchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("files") }),
    z.object({ kind: z.literal("file"), path: workspacePath }),
    z.object({
        kind: z.literal("changes"),
        baseRef: z.string().max(200),
        offset: z.number().int().min(0).max(1_000_000)
    }),
    z.object({ kind: z.literal("diff"), baseRef: z.string().max(200), path: workspacePath })
]);
export type WorkspaceQuery = z.infer<typeof workspaceQuerySchema>;

export const serverWorkspaceReadSchema = frame("workspace.read", {
    requestId: id,
    sessionId: id,
    query: workspaceQuerySchema
});

/** One read of a session's transcript on the computer (`transcript-read`):
 *  a chunk from `offset`, or the length of the line starting there. */
export const transcriptQuerySchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("chunk"), offset: byteCount }),
    z.object({ kind: z.literal("line"), offset: byteCount })
]);
export type TranscriptQuery = z.infer<typeof transcriptQuerySchema>;

export const serverTranscriptReadSchema = frame("transcript.read", {
    requestId: id,
    sessionId: id,
    /** As the agent's hook reported it; the runner opens it only under the
     *  agent's own transcript folder. */
    path: z.string().min(1).max(TRANSCRIPT_LIMITS.pathLength),
    query: transcriptQuerySchema
});

/** One step on a session's snapshots (`workspace-snapshot`): take one before
 *  a turn, list them, put the files back to before the newest turn (or before
 *  `to`), or forward again. */
export const snapshotActionSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("capture"), label: snapshotLabel }),
    z.object({ kind: z.literal("list") }),
    z.object({ kind: z.literal("undo"), to: snapshotCommit.optional() }),
    z.object({ kind: z.literal("redo") })
]);
export type SnapshotAction = z.infer<typeof snapshotActionSchema>;

export const serverSnapshotRunSchema = frame("snapshot.run", {
    requestId: id,
    sessionId: id,
    action: snapshotActionSchema
});

/** Commit and push what a session left in its worktree (`save-work`). */
export const workSaveRequestSchema = z.object({
    /** The session's own branch, the only one it is pushed to. */
    branch: z
        .string()
        .min(1)
        .max(250)
        .regex(/^[^-][^\s~^:?*[\\\x00-\x1f\x7f]*$/),
    /** Never pushed to. Empty when GitHub could not be asked. */
    defaultBranch: z.string().max(250),
    message: z.string().min(1).max(500)
});
export type WorkSaveRequest = z.infer<typeof workSaveRequestSchema>;

export const serverWorkSaveSchema = frame("work.save", {
    requestId: id,
    sessionId: id,
    request: workSaveRequestSchema
});

/** One step on the computer's screen (`computer-control`). Steps with the same
 *  `taskId` are one task: a computer serves one task at a time. */
export const serverComputerRunSchema = frame("computer.run", {
    requestId: id,
    taskId: z.string().min(1).max(64),
    op: computerOpSchema
});

export const serverErrorSchema = frame("error", {
    code: shortText(60),
    message: shortText(500)
});

export const serverMessageSchema = z.discriminatedUnion("type", [
    serverWelcomeSchema,
    serverHeartbeatAckSchema,
    serverSessionStartSchema,
    serverPromptSchema,
    serverInterruptSchema,
    serverSessionStopSchema,
    serverSessionSettingsSchema,
    serverPermissionDecisionSchema,
    serverTerminalAttachSchema,
    serverTerminalDetachSchema,
    serverTerminalInputSchema,
    serverTerminalResizeSchema,
    serverToolchainPrepareSchema,
    serverChatTurnSchema,
    serverChatCancelSchema,
    serverChatApprovalSchema,
    serverWorkspaceReadSchema,
    serverTranscriptReadSchema,
    serverLocalConfigSchema,
    serverLocalInstallSchema,
    serverSnapshotRunSchema,
    serverComputerRunSchema,
    serverWorkSaveSchema,
    serverErrorSchema
]);
export type ServerMessage = z.infer<typeof serverMessageSchema>;

/** A server frame minus the envelope, for building one. */
export type ServerCommand = ServerMessage extends infer M
    ? M extends { v: number }
        ? Omit<M, "v">
        : never
    : never;

/** The frames a dashboard sends a runner through the relay (the rest are the
 *  relay's own). */
export const RELAYED_SERVER_TYPES = [
    "session.start",
    "prompt",
    "interrupt",
    "session.stop",
    "session.settings",
    "permission.decision",
    "terminal.attach",
    "terminal.detach",
    "terminal.input",
    "terminal.resize",
    "toolchain.prepare",
    "chat.turn",
    "chat.cancel",
    "chat.approval",
    "workspace.read",
    "transcript.read",
    "snapshot.run",
    "local.config",
    "local.install",
    "computer.run",
    "work.save"
] as const;

/** The frames a runner must have announced a feature for before it is sent
 *  one. Everything else is protocol 1 and goes to every runner. */
export const SERVER_FRAME_FEATURE: Partial<Record<ServerMessage["type"], RunnerFeature>> = {
    "toolchain.prepare": "toolchain",
    "chat.turn": "claude-chat",
    "chat.cancel": "claude-chat",
    "chat.approval": "claude-chat",
    "workspace.read": "workspace-read",
    "transcript.read": "transcript-read",
    "snapshot.run": "workspace-snapshot",
    "local.install": "local-install",
    "computer.run": "computer-control",
    "work.save": "save-work"
};

/** Whether a runner speaking `range` can talk to this server. */
export function protocolCompatible(range: { min: number; max: number }): boolean {
    return range.min <= RUNNER_PROTOCOL_VERSION && RUNNER_PROTOCOL_VERSION <= range.max;
}

export type ParsedFrame<T> =
    | { ok: true; message: T }
    | { ok: false; code: "too_large" | "not_json" | "invalid"; detail: string };

function parseWith<T>(schema: z.ZodType<T>, raw: string): ParsedFrame<T> {
    if (
        raw.length > RUNNER_LIMITS.frameBytes ||
        new TextEncoder().encode(raw).length > RUNNER_LIMITS.frameBytes
    )
        return { ok: false, code: "too_large", detail: "frame larger than the limit" };
    let json: unknown;
    try {
        json = JSON.parse(raw);
    } catch {
        return { ok: false, code: "not_json", detail: "frame is not JSON" };
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) {
        const issue = parsed.error.issues[0];
        return {
            ok: false,
            code: "invalid",
            detail: `${issue?.path.join(".") || "frame"}: ${issue?.message ?? "invalid"}`.slice(
                0,
                300
            )
        };
    }
    return { ok: true, message: parsed.data };
}

/** Read one frame a runner sent. */
export function parseRunnerFrame(raw: string): ParsedFrame<RunnerMessage> {
    return parseWith(runnerMessageSchema, raw);
}

/** Read one frame the server sent (the runner's side). */
export function parseServerFrame(raw: string): ParsedFrame<ServerMessage> {
    return parseWith(serverMessageSchema, raw);
}

/** Serialize a server frame, validated, with the envelope filled in. Throws on
 *  a frame this build would itself refuse, so a bug never reaches a runner. */
export function encodeServerFrame(command: ServerCommand): string {
    return JSON.stringify(serverMessageSchema.parse({ v: RUNNER_PROTOCOL_VERSION, ...command }));
}
