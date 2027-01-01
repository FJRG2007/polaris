/** Request and answer shapes, written from the API reference's schemas. */

/** Fields the reference does not pin down. */
export type Entity = Record<string, unknown>;

export interface Me {
    user: {
        id: string;
        name: string | null;
        firstName: string | null;
        lastName: string | null;
        secondLastName: string | null;
        email: string;
        username: string | null;
    };
    key: { id: string; scopes: string[]; };
    instance: { version: string | null; };
}

export interface VpnNode {
    id: string;
    name: string;
    exit: string;
    country: string | null;
    city: string | null;
    browser: boolean;
}

export interface VpnDevice {
    deviceId: string;
    address: string;
    dns: string[];
    nodePublicKey: string;
    endpoint: string;
    port: number;
}

export interface Variable {
    id: string;
    key: string;
    isSecret: boolean;
    value: string | null;
    [field: string]: unknown;
}

export interface VariableWrite {
    secret?: boolean;
    redeploy?: boolean;
}

export interface NewDomain {
    hostname?: string;
    targetPort?: number;
    certificate?: "le" | "internal" | "none";
}

export type SessionState = "queued" | "starting" | "working" | "waiting" | "idle" | "stopped" | "failed";

export interface Session {
    id: string;
    title: string;
    state: SessionState;
    repo: string;
    branch: string;
    agent: string;
    detail: string;
    error: string | null;
    pullRequest: { number: number; url: string; } | null;
    createdAt: string;
    finishedAt: string | null;
}

export interface NewSession {
    prompt: string;
    repo?: string;
    title?: string;
    agent?: string;
    baseRef?: string;
    model?: string;
    environment?: string;
    /** Work until it is done and leave a pushed branch, a pull request, or the change merged. */
    finish?: "branch" | "pull" | "merge";
}

export interface PermissionRequest {
    id: string;
    kind: "permission" | "plan" | "question";
    tool: string;
    /** The tool call in a line, or the plan. */
    detail: string;
    questions: { question: string; multiSelect: boolean; options: string[]; }[];
}

export interface PermissionAnswer {
    requestId: string;
    choice: "allow" | "deny" | "always";
    /** For questions: each question's text to the chosen labels, joined with ", ". */
    answers?: Record<string, string>;
    /** For a refusal: what to do instead. */
    feedback?: string;
}

/** An app of the AI gateway. A field left out of a change keeps what is stored; `rules` is replaced whole. */
export interface AppChange {
    name?: string;
    systemPrompt?: string;
    model?: string | null;
    monthlyTokens?: number | null;
    monthlyRequests?: number | null;
    monthlyUsd?: number | null;
    /**
     * Its connections and models, their order, its model names and limits.
     * Replaces the stored rules whole: a rule left out returns to its default
     * (`access` to `all`). Send the current rules with the change applied.
     */
    rules?: AppRules | null;
}

export interface App {
    id: string;
    name: string;
    systemPrompt: string;
    model: string | null;
    monthlyTokens: number | null;
    monthlyRequests: number | null;
    monthlyUsd: number | null;
    rules: AppRules | null;
    organizationId: string | null;
}

/** An account or provider an app may be given. */
export interface AppConnection {
    provider: string;
    /** Null when the provider has no stored key or signed-in account. */
    keyId: string | null;
    label: string;
    models: string[];
}

export interface AppRules {
    purpose?: string;
    /** `chosen` holds the app to `connections`. */
    access?: "all" | "chosen";
    /** In the order they are tried. */
    connections?: {
        provider: string;
        /** As `apps.connections()` lists it; required when the connection has one. */
        keyId?: string | null;
        models?: string[] | null;
        share?: number | null;
        dayRequests?: number | null;
        maxPercent?: number | null;
    }[];
    strategy?: "order" | "cheap" | "fast" | "balanced" | "share";
    aliases?: { name: string; targets: { provider: string; keyId?: string | null; model: string; }[]; }[];
    /** Off: the app's own choice runs, whatever model the code names. */
    codeChooses?: boolean;
    dayTokens?: number | null;
    dayRequests?: number | null;
    dayUsd?: number | null;
    minuteRequests?: number | null;
    minuteTokens?: number | null;
    maxOutputTokens?: number | null;
    atLimit?: "next" | "stop";
}

export interface ExecRequest {
    command: string;
    cwd?: string;
    env?: Record<string, string>;
    timeoutSeconds?: number;
    waitSeconds?: number;
}

export interface ExecResult {
    id: string;
    running: boolean;
    exitCode: number | null;
    stdout: string;
    stderr: string;
    stdoutOffset: number;
    stderrOffset: number;
    more: boolean;
}

export interface FileEntry {
    name: string;
    type: "file" | "directory" | "link" | "other";
    size: number;
    modifiedAt: string;
}

export interface SessionEvent {
    id: string;
    kind: string;
    detail: string;
    subject: string;
    at: string;
}

export interface SessionMessage {
    id: string;
    role: "user" | "agent" | "system";
    kind: string;
    subject: string;
    ref?: string;
    body: string;
    at: string;
}

export type SessionFrame =
    | { type: "session"; cursor: string; data: Session; }
    | { type: "event"; cursor: string; data: SessionEvent; }
    | { type: "message"; cursor: string; data: SessionMessage; }
    | { type: "end"; cursor: string; data: { state: SessionState; }; };

export interface EnvironmentInput {
    name: string;
    description?: string;
    scope?: string;
    networkAccess?: string;
    allowedHosts?: string[];
    allowPackageManagers?: boolean;
    allowMcpServers?: boolean;
    /** The variables as `.env` text. */
    variables?: string;
    secrets?: { set?: Record<string, string>; remove?: string[]; };
    networkSecrets?: unknown;
}

export type StoreOperation =
    | { op: "get"; key: string; }
    | { op: "set"; key: string; value: unknown; ttlSeconds?: number; onlyIf?: "absent" | "present"; }
    | { op: "delete"; keys: string[]; }
    | { op: "increment"; key: string; by?: number; ttlSeconds?: number; }
    | { op: "expire"; key: string; ttlSeconds: number | null; }
    | { op: "list"; prefix?: string; after?: string; limit?: number; };

export type StoreFileAction =
    | { action: "copy"; path: string; to: string; }
    | { action: "visibility"; path: string; public: boolean; }
    | { action: "link"; path: string; expiresInSeconds?: number; };

export interface Email {
    from?: string;
    to: string | string[];
    cc?: string | string[];
    bcc?: string | string[];
    replyTo?: string;
    subject: string;
    html?: string;
    text?: string;
    headers?: Record<string, string>;
    /** `content` is base64. */
    attachments?: { filename: string; content: string; contentType?: string; }[];
}

export interface EmailPerson {
    address: string;
    name: string;
}

export interface ReceivedEmail {
    id: string;
    address: string;
    from: EmailPerson;
    subject: string;
    size: number;
    spam: boolean;
    receivedAt: string;
    [field: string]: unknown;
}
