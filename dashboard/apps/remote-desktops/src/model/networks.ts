/**
 * Network paths: how this Polaris reaches a computer it cannot dial directly.
 * A computer connects Direct or through one path; a path belongs to one person
 * (personal), to an organization (its members use it) or to the whole instance.
 *
 * Who may do what with a path is decided by `canManagePath` / `canUsePath`, one
 * pair of pure functions the server enforces and the screens draw from, so a
 * button is never offered that the server would refuse.
 *
 * Client-safe: no import beyond zod and the computer model.
 */

import { z } from "zod";
import { hostProblem } from "./computers";

export const PATH_SCOPES = ["personal", "organization", "instance"] as const;
export type PathScope = (typeof PATH_SCOPES)[number];

/**
 * Every kind of path the screen names. `ssh` works everywhere; `tailscale`
 * (Tailscale or Headscale) runs a connector through the host daemon, so only
 * the full edition beside a recent enough daemon has it - the server says
 * which (`TailnetSupport`). The others need a connector this Polaris does not
 * run yet (`PATH_KIND_AVAILABLE`), and are listed switched off with the
 * sentence that says so.
 */
export const PATH_KINDS = ["ssh", "tailscale", "wireguard", "polaris-vpn"] as const;
export type PathKind = (typeof PATH_KINDS)[number];

export const PATH_KIND_AVAILABLE: Readonly<Record<PathKind, boolean>> = {
    ssh: true,
    tailscale: true,
    wireguard: false,
    "polaris-vpn": false
};

/** Whether this Polaris can run a tailnet path's connector, or why not (the server decides). */
export type TailnetSupport = "ready" | "limited" | "update";

export const SSH_AUTH_METHODS = ["password", "key"] as const;
export type SshAuthMethod = (typeof SSH_AUTH_METHODS)[number];

/** The most paths one list holds, per scope a reader sees. */
export const MAX_PATHS = 200;

export interface PathDraft {
    id?: string | null;
    name: string;
    scope: PathScope;
    orgId: string | null;
    kind: PathKind;
    host: string;
    port: number | string;
    username: string;
    authMethod: SshAuthMethod;
    /** Empty keeps the saved one when editing. */
    password: string;
    /** Empty keeps the saved one when editing. */
    privateKey: string;
    passphrase: string;
    /** A tailnet path's control server (Headscale); empty is Tailscale's own. */
    loginServer: string;
    /** A tailnet path's auth key. Empty signs in with a link, or keeps the saved one. */
    authKey: string;
}

/** A control server address as stored: https assumed, no trailing slash. Pure. */
export function normalizeLoginServer(raw: string): string {
    const value = String(raw ?? "")
        .trim()
        .replace(/\/+$/, "");
    if (!value) return "";
    const full = /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `https://${value}`;
    // Scheme and host are case-insensitive; one stored form.
    return full.replace(/^([a-z][a-z0-9+.-]*:\/\/[^/]*)/i, (head) => head.toLowerCase());
}

/** The one normalizer, before every check on both sides. Secrets are never trimmed inside. */
export function normalizePath(raw: PathDraft): PathDraft {
    const scope = (PATH_SCOPES as readonly string[]).includes(raw.scope) ? raw.scope : "personal";
    const kind = (PATH_KINDS as readonly string[]).includes(raw.kind) ? raw.kind : "ssh";
    const authMethod = (SSH_AUTH_METHODS as readonly string[]).includes(raw.authMethod)
        ? raw.authMethod
        : "password";
    if (kind === "tailscale") {
        return {
            id: raw.id ?? null,
            name: String(raw.name ?? "")
                .trim()
                .replace(/\s+/g, " "),
            scope,
            orgId: scope === "organization" ? (raw.orgId ?? null) : null,
            kind,
            host: "",
            port: 0,
            username: "",
            authMethod: "password",
            password: "",
            privateKey: "",
            passphrase: "",
            loginServer: normalizeLoginServer(raw.loginServer),
            authKey: String(raw.authKey ?? "").trim()
        };
    }
    const portText = String(raw.port ?? "").trim();
    const key = String(raw.privateKey ?? "").trim();
    return {
        id: raw.id ?? null,
        name: String(raw.name ?? "")
            .trim()
            .replace(/\s+/g, " "),
        scope,
        orgId: scope === "organization" ? (raw.orgId ?? null) : null,
        kind,
        host: String(raw.host ?? "")
            .trim()
            .toLowerCase()
            .replace(/^[a-z]+:\/\//, "")
            .replace(/\/+$/, ""),
        port: portText === "" ? 22 : Number(portText),
        username: String(raw.username ?? "").trim(),
        authMethod,
        password: authMethod === "password" ? String(raw.password ?? "") : "",
        // A pasted key keeps its line breaks; ssh2 wants the closing one.
        privateKey: authMethod === "key" && key ? `${key}\n` : "",
        passphrase: authMethod === "key" ? String(raw.passphrase ?? "") : "",
        loginServer: "",
        authKey: ""
    };
}

/** Tailscale's `tskey-auth-...` and Headscale's hex keys alike: no spaces, nothing to escape. */
const AUTH_KEY = /^[A-Za-z0-9_:-]{16,256}$/;

/**
 * A control server address a connector can sign in at: https, a host, an
 * optional port and plain path. Nothing that could split into a second
 * argument when it is handed to `tailscale up` - no space, no quote, no query.
 */
export const LOGIN_SERVER =
    /^https:\/\/[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?(?::\d{1,5})?(?:\/[A-Za-z0-9._~\/-]*)?$/;

function loginServerOk(value: string): boolean {
    return LOGIN_SERVER.test(value);
}

const USERNAME = /^[^\s:@/\\]{1,64}$/;
const PRIVATE_KEY =
    /^-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----\n[\s\S]+\n-----END [A-Z0-9 ]*PRIVATE KEY-----\n$/;

/** The schema both sides check a normalized draft against. */
export const pathSchema = z
    .object({
        id: z.string().uuid().nullable().optional(),
        name: z.string().min(1, "nameRequired").max(80),
        scope: z.enum(PATH_SCOPES),
        orgId: z.string().uuid().nullable(),
        kind: z.enum(PATH_KINDS),
        host: z.string().max(253),
        port: z.number().int(),
        username: z.string().max(64),
        authMethod: z.enum(SSH_AUTH_METHODS),
        password: z.string().max(256),
        privateKey: z.string().max(16_384),
        passphrase: z.string().max(256),
        loginServer: z.string().max(253),
        authKey: z.string().max(256)
    })
    .superRefine((value, ctx) => {
        const issue = (path: string, message: string) =>
            ctx.addIssue({ code: z.ZodIssueCode.custom, path: [path], message });
        if (value.scope === "organization" && !value.orgId) issue("orgId", "orgRequired");
        if (!PATH_KIND_AVAILABLE[value.kind]) issue("kind", "kindUnavailable");
        if (value.kind === "tailscale") {
            if (value.loginServer && !loginServerOk(value.loginServer))
                issue("loginServer", "loginServerInvalid");
            if (value.authKey && !AUTH_KEY.test(value.authKey)) issue("authKey", "authKeyInvalid");
            return;
        }
        const problem = hostProblem(value.host);
        if (problem) issue("host", problem);
        if (value.port < 1 || value.port > 65535) issue("port", "portInvalid");
        if (value.username.length === 0) issue("username", "usernameRequired");
        else if (!USERNAME.test(value.username)) issue("username", "usernameInvalid");
        if (value.authMethod === "key" && value.privateKey && !PRIVATE_KEY.test(value.privateKey))
            issue("privateKey", "keyInvalid");
        // A new path needs its secret; an edit may keep the saved one (the server checks it has one).
        if (!value.id && value.authMethod === "password" && value.password.length === 0)
            issue("password", "passwordRequired");
        if (!value.id && value.authMethod === "key" && value.privateKey.length === 0)
            issue("privateKey", "keyRequired");
    });

export type PathInput = z.infer<typeof pathSchema>;

/** The message key of each field's first problem, for the form. */
export function pathProblems(draft: PathDraft): Partial<Record<keyof PathDraft, string>> {
    const parsed = pathSchema.safeParse(normalizePath(draft));
    if (parsed.success) return {};
    const problems: Partial<Record<keyof PathDraft, string>> = {};
    for (const issue of parsed.error.issues) {
        const field = issue.path[0] as keyof PathDraft;
        if (!problems[field])
            problems[field] = issue.message === "Required" ? "checkInput" : issue.message;
    }
    return problems;
}

/** Who is asking, as the path rules read them. */
export interface PathActor {
    readonly userId: string;
    readonly isAdmin: boolean;
    /** Organizations they are on the roster of. */
    readonly memberOrgs: ReadonlySet<string>;
    /** Organizations whose settings they manage. */
    readonly managedOrgs: ReadonlySet<string>;
}

export interface PathOwnership {
    readonly scope: string;
    readonly ownerId: string | null;
    readonly orgId: string | null;
}

/** Whether this person may add, change or remove a path of this ownership. Pure. */
export function canManagePath(actor: PathActor, path: PathOwnership): boolean {
    if (path.scope === "personal") return path.ownerId === actor.userId;
    if (path.scope === "organization")
        return path.orgId !== null && actor.managedOrgs.has(path.orgId);
    if (path.scope === "instance") return actor.isAdmin;
    return false;
}

/** Whether a session of this person may travel through this path. Pure. */
export function canUsePath(actor: PathActor, path: PathOwnership): boolean {
    if (path.scope === "personal") return path.ownerId === actor.userId;
    if (path.scope === "organization")
        return path.orgId !== null && actor.memberOrgs.has(path.orgId);
    return path.scope === "instance";
}

/**
 * Whether a path may be a computer's own way in, which everybody it is shared
 * with travels: an organization's or the instance's, never one person's (their
 * sign-in would carry other people's sessions). Pure.
 */
export function sharedPath(path: Pick<PathOwnership, "scope">): boolean {
    return path.scope === "organization" || path.scope === "instance";
}

/** The scopes this person may create a path in, for the form's choice. Pure. */
export function creatableScopes(actor: PathActor): PathScope[] {
    const scopes: PathScope[] = ["personal"];
    if (actor.managedOrgs.size > 0) scopes.push("organization");
    if (actor.isAdmin) scopes.push("instance");
    return scopes;
}

/** A path as the screens show it. Never a secret. */
export interface PathView {
    readonly id: string;
    readonly name: string;
    readonly scope: PathScope;
    readonly orgId: string | null;
    readonly orgName: string | null;
    readonly kind: PathKind;
    readonly host: string;
    readonly port: number;
    readonly username: string;
    readonly authMethod: SshAuthMethod;
    readonly hasSecret: boolean;
    readonly manageable: boolean;
    /** A tailnet path's control server; null is Tailscale's own. */
    readonly loginServer: string | null;
}

/** Where a tailnet path's connector stands, as the Networks screen says it. */
export type ConnectorState =
    | "off"
    | "starting"
    | "needs-login"
    | "needs-approval"
    | "connected"
    | "stopped"
    | "limited"
    | "update";

export interface ConnectorView {
    readonly state: ConnectorState;
    /** Only while it waits for a sign-in, and only for whoever manages the path. */
    readonly loginUrl: string | null;
    readonly host: string | null;
    readonly tailnet: string | null;
}

/** States a connector passes through on its way to Connected, read again quickly. */
const SETTLING: ReadonlySet<ConnectorState> = new Set([
    "starting",
    "needs-login",
    "needs-approval"
]);

/**
 * How long until a connector's row reads its status again, or null for never:
 * every 2 s for the first two minutes it is on its way (a sign-in is done in
 * that window, and the row should turn Connected within seconds of it), every
 * 5 s after; once connected, every minute, to notice it dropping. A failed
 * read never ends the loop - it backs off 2, 4, 8... up to 30 s, because a
 * single blip (a restart, an update) used to freeze the row on its last word
 * until the page was reloaded. Off, stopped and the edition states wait for
 * the reader. Pure.
 */
export function connectorPollDelay(
    state: ConnectorState | null,
    settlingForMs: number,
    failures: number
): number | null {
    if (failures > 0) return Math.min(30_000, 2_000 * 2 ** (failures - 1));
    if (state === null || SETTLING.has(state)) return settlingForMs < 120_000 ? 2_000 : 5_000;
    return state === "connected" ? 60_000 : null;
}

/** An organization the reader belongs to, for the scope choice. */
export interface PathOrg {
    readonly id: string;
    readonly name: string;
    readonly manages: boolean;
}
