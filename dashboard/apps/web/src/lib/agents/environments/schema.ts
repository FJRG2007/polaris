/**
 * What a Code environment may hold, and the one reader every door uses: the
 * settings screen checks a draft with it as it is typed, and the store, the
 * REST API and the MCP tools refuse with it before anything is written. Pure
 * and client-safe, so the screen and the server can never disagree on what is
 * valid.
 *
 * The shape follows Claude Code on the web's cloud environments
 * (https://code.claude.com/docs/en/cloud-environments): a network access level
 * of None, Limited or Full (here `unrestricted`), a list of exact allowed
 * hosts, "allow package managers", plain variables in `.env` form, secrets the
 * screen never shows again, and a setup script that runs before the agent.
 */

import { z } from "zod";

export const NETWORK_ACCESS = ["none", "limited", "unrestricted"] as const;
export type NetworkAccess = (typeof NETWORK_ACCESS)[number];

export const ENVIRONMENT_SCOPES = ["personal", "organization"] as const;
export type EnvironmentScope = (typeof ENVIRONMENT_SCOPES)[number];

export const NAME_MAX = 60;
export const DESCRIPTION_MAX = 500;
export const HOSTS_MOST = 200;
export const HOST_MAX = 253;
export const VARIABLES_MOST = 100;
export const VARIABLE_NAME_MAX = 128;
export const VARIABLE_VALUE_MAX = 8 * 1024;
/** The whole of the variables, as `.env` text. */
export const VARIABLES_BYTES_MOST = 64 * 1024;
export const SECRETS_MOST = 50;
export const SECRET_VALUE_MAX = 16 * 1024;
export const SECRETS_BYTES_MOST = 64 * 1024;
/** The same ceiling Claude Code on the web puts on a loaded setup script. */
export const SETUP_SCRIPT_BYTES = 64 * 1024;
export const SETUP_SCRIPT_LINES = 2000;
export const REPOSITORIES_MOST = 50;
/** How many environments one person keeps, and the organization. */
export const PERSONAL_MOST = 50;
export const ORGANIZATION_MOST = 200;

/** A problem with one part of an environment, keyed for the screen's words. */
export interface EnvironmentIssue {
    readonly field:
        | "name"
        | "description"
        | "networkAccess"
        | "allowedHosts"
        | "variables"
        | "secrets"
        | "setupScript"
        | "repositories";
    /** Which line, host, variable or repository, when it is one of several. */
    readonly at?: string;
    readonly problem: IssueProblem;
}

export type IssueProblem =
    | "required"
    | "tooLong"
    | "tooMany"
    | "control"
    | "hostShape"
    | "hostWildcard"
    | "hostAddress"
    | "hostInternal"
    | "duplicate"
    | "nameShape"
    | "reserved"
    | "line"
    | "unclosed"
    | "repoShape";

// ---------------------------------------------------------------------------
// Hosts
// ---------------------------------------------------------------------------

const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** Suffixes that only ever name something on a private network. A session's
 *  proxy never connects to a private address for a listed host anyway (see
 *  `egress-proxy.ts`); refusing the names here says so before it is saved. */
const INTERNAL_SUFFIXES = [".local", ".localhost", ".internal", ".lan", ".home.arpa", ".intranet", ".corp"];

/** A typed host made comparable: trimmed, lowercase, without a trailing dot. */
export function normalizeHost(raw: string): string {
    return raw.trim().toLowerCase().replace(/\.$/, "");
}

/**
 * Why a host cannot be allowed, or null when it can. Only an exact public DNS
 * name: no scheme, port, path, wildcard or address, and at least two labels
 * with a top-level label that is not a number (which is what an IPv4 address
 * written as a name would be).
 */
export function hostProblem(raw: string): IssueProblem | null {
    const host = normalizeHost(raw);
    if (!host) return "required";
    if (host.length > HOST_MAX) return "tooLong";
    if (host.includes("*")) return "hostWildcard";
    if (host.includes(":") || /^\[/.test(host)) return host.split(":").length > 2 ? "hostAddress" : "hostShape";
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return "hostAddress";
    if (host === "localhost") return "hostInternal";
    const labels = host.split(".");
    if (labels.length < 2 || !labels.every((label) => LABEL.test(label))) return "hostShape";
    if (/^\d+$/.test(labels[labels.length - 1]!)) return "hostAddress";
    if (INTERNAL_SUFFIXES.some((suffix) => host.endsWith(suffix))) return "hostInternal";
    return null;
}

// ---------------------------------------------------------------------------
// Variables
// ---------------------------------------------------------------------------

const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Names Polaris sets itself, which a variable may not replace: the boot reads
 * them, and the network policy is carried by the proxy variables.
 */
const RESERVED_EXACT = new Set([
    "HOME",
    "USER",
    "PATH",
    "SHELL",
    "TERM",
    "PWD",
    "HOSTNAME",
    "GIT_AUTH_HEADER",
    "GITHUB_REPOSITORY",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
    "NO_PROXY",
    "NODE_USE_ENV_PROXY",
    "NODE_EXTRA_CA_CERTS"
]);

/** Why a variable or secret name cannot be used, or null. */
export function variableNameProblem(name: string): IssueProblem | null {
    if (!name) return "required";
    if (name.length > VARIABLE_NAME_MAX) return "tooLong";
    if (!VARIABLE_NAME.test(name)) return "nameShape";
    const upper = name.toUpperCase();
    if (RESERVED_EXACT.has(upper) || upper.startsWith("POLARIS_")) return "reserved";
    return null;
}

/** A control character other than a line break or a tab. Carriage returns are
 *  read away before this is asked (`parseEnvText`). */
// eslint-disable-next-line no-control-regex
const BAD_CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/;

export function hasBadControl(value: string): boolean {
    return BAD_CONTROL.test(value);
}

/**
 * `.env` text read into variables, the way Claude Code on the web reads its
 * environment variables: one `KEY=value` per line, `#` comments, `export `
 * allowed in front, an unquoted value ending at a ` #` comment, and a value in
 * matching double or single quotes that may span lines (double quotes read
 * `\n`, `\t`, `\"` and `\\`; single quotes take everything as it is).
 */
export function parseEnvText(text: string): { variables: Record<string, string>; issues: EnvironmentIssue[] } {
    const variables: Record<string, string> = {};
    const issues: EnvironmentIssue[] = [];
    const lines = text.replace(/\r\n?/g, "\n").split("\n");
    for (let index = 0; index < lines.length; index += 1) {
        const lineNo = String(index + 1);
        const line = lines[index]!.trim();
        if (!line || line.startsWith("#")) continue;
        const body = line.startsWith("export ") ? line.slice(7).trimStart() : line;
        const eq = body.indexOf("=");
        if (eq <= 0) {
            issues.push({ field: "variables", at: lineNo, problem: "line" });
            continue;
        }
        const name = body.slice(0, eq).trim();
        let rest = body.slice(eq + 1).trimStart();
        let value: string;
        const quote = rest[0];
        if (quote === '"' || quote === "'") {
            // The value runs to the matching quote, across lines if it has to.
            let collected = rest.slice(1);
            let end = findClose(collected, quote);
            while (end < 0 && index + 1 < lines.length) {
                index += 1;
                collected += `\n${lines[index]!}`;
                end = findClose(collected, quote);
            }
            if (end < 0) {
                issues.push({ field: "variables", at: lineNo, problem: "unclosed" });
                continue;
            }
            const raw = collected.slice(0, end);
            value = quote === '"' ? unescapeDouble(raw) : raw;
            const after = collected.slice(end + 1).trim();
            if (after && !after.startsWith("#")) {
                issues.push({ field: "variables", at: lineNo, problem: "line" });
                continue;
            }
        } else {
            const comment = rest.search(/\s#/);
            if (comment >= 0) rest = rest.slice(0, comment);
            value = rest.startsWith("#") ? "" : rest.trim();
        }
        const problem = variableNameProblem(name);
        if (problem) {
            issues.push({ field: "variables", at: name || lineNo, problem });
            continue;
        }
        if (Object.prototype.hasOwnProperty.call(variables, name)) {
            issues.push({ field: "variables", at: name, problem: "duplicate" });
            continue;
        }
        if (value.length > VARIABLE_VALUE_MAX) {
            issues.push({ field: "variables", at: name, problem: "tooLong" });
            continue;
        }
        if (hasBadControl(value)) {
            issues.push({ field: "variables", at: name, problem: "control" });
            continue;
        }
        variables[name] = value;
    }
    if (Object.keys(variables).length > VARIABLES_MOST) issues.push({ field: "variables", problem: "tooMany" });
    return { variables, issues };
}

function findClose(text: string, quote: string): number {
    for (let i = 0; i < text.length; i += 1) {
        if (quote === '"' && text[i] === "\\") {
            i += 1;
            continue;
        }
        if (text[i] === quote) return i;
    }
    return -1;
}

function unescapeDouble(raw: string): string {
    return raw.replace(/\\(.)/gs, (_, next: string) =>
        next === "n" ? "\n" : next === "t" ? "\t" : next === "r" ? "" : next
    );
}

/** Variables written back as `.env` text that `parseEnvText` reads to the same values. */
export function formatEnvText(variables: Readonly<Record<string, string>>): string {
    return Object.entries(variables)
        .map(([name, value]) => `${name}=${needsQuotes(value) ? quoteDouble(value) : value}`)
        .join("\n");
}

function needsQuotes(value: string): boolean {
    return value === "" ? false : /[\s#"'\\]/.test(value) || value !== value.trim();
}

function quoteDouble(value: string): string {
    return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\t/g, "\\t")}"`;
}

// ---------------------------------------------------------------------------
// Setup script
// ---------------------------------------------------------------------------

/** Why a setup script cannot be saved, or null. A script is text: line breaks
 *  and tabs, nothing else below a space. */
export function setupScriptProblem(script: string): IssueProblem | null {
    if (new TextEncoder().encode(script).length > SETUP_SCRIPT_BYTES) return "tooLong";
    if (script.split("\n").length > SETUP_SCRIPT_LINES) return "tooMany";
    if (hasBadControl(script.replace(/\r\n/g, "\n"))) return "control";
    return null;
}

// ---------------------------------------------------------------------------
// The whole of one environment
// ---------------------------------------------------------------------------

const REPOSITORY = /^[a-z0-9_.-]{1,100}\/[a-z0-9_.-]{1,100}$/;

/** What a form or a call sends. Secrets are changes, never the whole set:
 *  their values are never read back, so a form cannot send what it has not got. */
export const environmentInputSchema = z
    .object({
        name: z.string().max(NAME_MAX * 4),
        description: z.string().max(DESCRIPTION_MAX * 4).default(""),
        scope: z.enum(ENVIRONMENT_SCOPES).default("personal"),
        networkAccess: z.enum(NETWORK_ACCESS).default("limited"),
        allowedHosts: z.array(z.string().max(HOST_MAX * 2)).max(HOSTS_MOST * 2).default([]),
        allowPackageManagers: z.boolean().default(true),
        allowMcpServers: z.boolean().default(true),
        /** The variables as `.env` text. */
        variables: z.string().max(VARIABLES_BYTES_MOST * 2).default(""),
        secrets: z
            .object({
                set: z.record(z.string().max(VARIABLE_NAME_MAX * 2), z.string().max(SECRET_VALUE_MAX * 2)).default({}),
                remove: z.array(z.string().max(VARIABLE_NAME_MAX * 2)).max(SECRETS_MOST * 2).default([])
            })
            .default({ set: {}, remove: [] }),
        setupScript: z.string().max(SETUP_SCRIPT_BYTES * 2).default(""),
        repositories: z.array(z.string().max(210)).max(REPOSITORIES_MOST * 2).default([])
    })
    .strict();

export type EnvironmentInput = z.input<typeof environmentInputSchema>;

/** An environment as it is stored, every part checked. */
export interface ValidEnvironment {
    readonly name: string;
    readonly description: string;
    readonly scope: EnvironmentScope;
    readonly networkAccess: NetworkAccess;
    readonly allowedHosts: string[];
    readonly allowPackageManagers: boolean;
    readonly allowMcpServers: boolean;
    readonly variables: Record<string, string>;
    readonly secretChanges: { readonly set: Record<string, string>; readonly remove: string[] };
    readonly setupScript: string;
    readonly repositories: string[];
}

/**
 * Every problem with an environment, or the environment ready to store.
 * Never stops at the first: the screen lists them all beside their fields.
 */
export function validateEnvironment(
    raw: unknown
): { ok: true; value: ValidEnvironment } | { ok: false; issues: EnvironmentIssue[] } {
    const parsed = environmentInputSchema.safeParse(raw);
    if (!parsed.success) {
        const field = String(parsed.error.issues[0]?.path[0] ?? "name") as EnvironmentIssue["field"];
        return { ok: false, issues: [{ field, problem: "tooLong" }] };
    }
    const input = parsed.data;
    const issues: EnvironmentIssue[] = [];

    const name = input.name.trim();
    if (!name) issues.push({ field: "name", problem: "required" });
    else if (name.length > NAME_MAX) issues.push({ field: "name", problem: "tooLong" });
    else if (hasBadControl(name) || /[\n\t]/.test(name)) issues.push({ field: "name", problem: "control" });

    const description = input.description.trim();
    if (description.length > DESCRIPTION_MAX) issues.push({ field: "description", problem: "tooLong" });
    else if (hasBadControl(description)) issues.push({ field: "description", problem: "control" });

    const hosts: string[] = [];
    for (const raw of input.allowedHosts) {
        if (!raw.trim()) continue;
        const host = normalizeHost(raw);
        const problem = hostProblem(host);
        if (problem) issues.push({ field: "allowedHosts", at: raw.trim().slice(0, 80), problem });
        else if (hosts.includes(host)) issues.push({ field: "allowedHosts", at: host, problem: "duplicate" });
        else hosts.push(host);
    }
    if (hosts.length > HOSTS_MOST) issues.push({ field: "allowedHosts", problem: "tooMany" });

    if (new TextEncoder().encode(input.variables).length > VARIABLES_BYTES_MOST)
        issues.push({ field: "variables", problem: "tooLong" });
    const env = parseEnvText(input.variables);
    issues.push(...env.issues);

    const set: Record<string, string> = {};
    for (const [secretName, value] of Object.entries(input.secrets.set)) {
        const problem = variableNameProblem(secretName);
        if (problem) issues.push({ field: "secrets", at: secretName.slice(0, 80), problem });
        else if (value.length === 0) issues.push({ field: "secrets", at: secretName, problem: "required" });
        else if (value.length > SECRET_VALUE_MAX) issues.push({ field: "secrets", at: secretName, problem: "tooLong" });
        else if (hasBadControl(value.replace(/\r\n/g, "\n")))
            issues.push({ field: "secrets", at: secretName, problem: "control" });
        else if (Object.prototype.hasOwnProperty.call(env.variables, secretName))
            issues.push({ field: "secrets", at: secretName, problem: "duplicate" });
        else set[secretName] = value.replace(/\r\n/g, "\n");
    }
    const remove = [...new Set(input.secrets.remove.filter((entry) => !variableNameProblem(entry)))];

    const scriptText = input.setupScript.replace(/\r\n/g, "\n");
    const scriptProblem = setupScriptProblem(scriptText);
    if (scriptProblem) issues.push({ field: "setupScript", problem: scriptProblem });

    const repositories: string[] = [];
    for (const raw of input.repositories) {
        const repo = raw.trim().toLowerCase();
        if (!repo) continue;
        if (!REPOSITORY.test(repo) || repo.split("/").some((part) => part === "." || part === ".."))
            issues.push({ field: "repositories", at: repo.slice(0, 80), problem: "repoShape" });
        else if (!repositories.includes(repo)) repositories.push(repo);
    }
    if (repositories.length > REPOSITORIES_MOST) issues.push({ field: "repositories", problem: "tooMany" });

    if (issues.length > 0) return { ok: false, issues };
    return {
        ok: true,
        value: {
            name,
            description,
            scope: input.scope,
            networkAccess: input.networkAccess,
            allowedHosts: hosts,
            allowPackageManagers: input.allowPackageManagers,
            allowMcpServers: input.allowMcpServers,
            variables: env.variables,
            secretChanges: { set, remove },
            setupScript: scriptText,
            repositories
        }
    };
}

/**
 * The secrets an environment holds after a change: the stored ones, those
 * removed taken out, those set put in (a name set again is a new value). Null
 * when that is more than one environment may hold.
 */
export function mergeSecrets(
    stored: Readonly<Record<string, string>>,
    change: { readonly set: Readonly<Record<string, string>>; readonly remove: readonly string[] }
): Record<string, string> | null {
    const next: Record<string, string> = { ...stored };
    for (const name of change.remove) delete next[name];
    Object.assign(next, change.set);
    if (Object.keys(next).length > SECRETS_MOST) return null;
    const bytes = Object.entries(next).reduce((sum, [name, value]) => sum + name.length + value.length, 0);
    if (bytes > SECRETS_BYTES_MOST) return null;
    return next;
}
