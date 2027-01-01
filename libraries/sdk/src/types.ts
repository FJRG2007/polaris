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
