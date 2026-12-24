/**
 * Automation packages: an integration (GitHub, Slack, Polaris's own apps) as
 * one versioned manifest of actions and triggers, so the catalog grows by
 * adding a manifest, never by adding a node type.
 *
 * A workflow step names `package`, `action` and the action's `version`
 * (`core.package`). Every version of an action a package ever shipped stays in
 * the manifest, so publishing a new one never changes what a saved workflow
 * does: it keeps running the version it was built with until somebody picks
 * the new one.
 *
 * An action is one of three kinds:
 * - `request`: a declarative HTTP request template (method, url, headers,
 *   query, body, what to read back, how to page), rendered here by a pure
 *   function and sent by the server through its guarded fetch.
 * - `code`: JavaScript run in the Code step's sandbox, whose only way out is
 *   an `http` helper the server scopes to the package's declared hosts.
 * - `builtin`: a handler the server ships, for Polaris's own apps, which calls
 *   their services in-process.
 *
 * Inputs are the same declared fields app steps use (`AppStepField`), so the
 * editor draws an action's form from its manifest and the engine checks it with
 * the same schema.
 */

import { z } from "zod";
import { HTTP_METHODS, interpolate, resolvePath } from "./automation-graph.js";
import {
    APP_STEP_FIELD_KINDS,
    appFieldSchema,
    appFieldsReadable,
    type AppStepField
} from "./automation-app-steps.js";

export const PACKAGE_ID = /^[a-z][a-z0-9-]{1,47}$/;
export const PACKAGE_ACTION_ID = /^[a-z][a-zA-Z0-9]{0,47}$/;
const HOSTNAME = /^(\*\.)?([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const TEMPLATE_TEXT = z.string().max(4_000);
const MAX_FIELDS = 16;
const MAX_ACTIONS = 200;

export const PACKAGE_LIMITS = {
    pages: 10,
    codeRequests: 20,
    codeTimeMs: 30_000
} as const;

/** How a value typed into a text field is sent: as text, a list of lines, a JSON value or a path. */
export const PACKAGE_FIELD_FORMATS = ["list", "json", "path"] as const;
export type PackageFieldFormat = (typeof PACKAGE_FIELD_FORMATS)[number];

export interface PackageField extends AppStepField {
    readonly format?: PackageFieldFormat;
}

const fieldSchema = z.object({
    key: z.string(),
    kind: z.enum(APP_STEP_FIELD_KINDS),
    label: z.string().min(1).max(80),
    hint: z.string().max(300).optional(),
    required: z.boolean().optional(),
    max: z.number().finite().optional(),
    min: z.number().finite().optional(),
    options: z
        .array(z.object({ value: z.string().min(1).max(100), label: z.string().min(1).max(80) }))
        .max(50)
        .optional(),
    format: z.enum(PACKAGE_FIELD_FORMATS).optional()
});

/**
 * How a connection's credential reaches the service. `token` and `basic` read
 * an automation secret of that kind; `oauth2` reads the access token a connect
 * flow stored, sent as a bearer token.
 */
export const packageAuthSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("none") }),
    z.object({
        kind: z.literal("token"),
        /** `path`: the URL template places it with `{{credential}}`. */
        in: z.enum(["header", "query", "path"]),
        name: z.string().max(100).default(""),
        prefix: z.string().max(40).default("")
    }),
    z.object({ kind: z.literal("basic") }),
    z.object({
        kind: z.literal("oauth2"),
        authorizeUrl: z.string().url().startsWith("https://"),
        tokenUrl: z.string().url().startsWith("https://"),
        scopes: z.array(z.string().min(1).max(200)).max(50).default([]),
        pkce: z.boolean().default(true)
    })
]);
export type PackageAuth = z.infer<typeof packageAuthSchema>;

/** Which automation secret kinds a package's connection may be. */
export function connectionKinds(auth: PackageAuth): readonly ("token" | "basic")[] {
    if (auth.kind === "basic") return ["basic"];
    if (auth.kind === "none") return [];
    return ["token"];
}

const templateMap = z.record(z.string().min(1).max(100), TEMPLATE_TEXT).default({});

export const packageRequestSchema = z.object({
    method: z.enum(HTTP_METHODS),
    url: TEMPLATE_TEXT.min(1),
    query: templateMap,
    headers: templateMap,
    /** A JSON value; a string that is one whole reference keeps the value's type, an empty one drops its key. */
    body: z.unknown().optional(),
    /** Send `body` (an object of templates) as a form instead of JSON. */
    form: z.boolean().default(false)
});
export type PackageRequest = z.infer<typeof packageRequestSchema>;

const primitive = z.union([z.string(), z.number(), z.boolean(), z.null()]);

export const packageResponseSchema = z.object({
    /** A dotted path into the body: what the step answers. Empty answers the whole body. */
    pick: z.string().max(200).default(""),
    /** A service that answers 200 with a failure inside (Slack's `ok: false`, Telegram's). */
    errorWhen: z
        .object({ path: z.string().min(1).max(200), equals: primitive, messagePath: z.string().max(200).default("") })
        .optional()
});

export const packagePaginationSchema = z.discriminatedUnion("kind", [
    /** RFC 8288 `Link: <...>; rel="next"`, as GitHub pages. */
    z.object({ kind: z.literal("linkHeader"), maxPages: z.number().int().min(1).max(PACKAGE_LIMITS.pages).default(5) }),
    /** A cursor the answer carries and the next request sends back, as Slack pages. */
    z.object({
        kind: z.literal("cursor"),
        cursorPath: z.string().min(1).max(200),
        param: z.string().min(1).max(100),
        maxPages: z.number().int().min(1).max(PACKAGE_LIMITS.pages).default(5)
    })
]);

export const packageRunSchema = z.discriminatedUnion("kind", [
    z.object({
        kind: z.literal("request"),
        request: packageRequestSchema,
        response: packageResponseSchema.default({}),
        pagination: packagePaginationSchema.optional()
    }),
    z.object({ kind: z.literal("code"), source: z.string().min(1).max(20_000) }),
    z.object({ kind: z.literal("builtin"), handler: z.string().regex(/^[a-z][a-zA-Z0-9.:_-]{0,99}$/) })
]);
export type PackageRun = z.infer<typeof packageRunSchema>;

export const packageActionSchema = z
    .object({
        id: z.string().regex(PACKAGE_ACTION_ID),
        version: z.number().int().min(1).max(1000),
        label: z.string().min(1).max(80),
        description: z.string().max(300).default(""),
        fields: z.array(fieldSchema).max(MAX_FIELDS).default([]),
        /** What a later step can read, for the editor's references. */
        output: z.array(z.string().min(1).max(100)).max(40).default([]),
        /** Safe to run again after a crash part-way through it (a read). */
        idempotent: z.boolean().default(false),
        /** A newer version replaces this one in the picker; saved steps keep it. */
        deprecated: z.boolean().default(false),
        run: packageRunSchema
    })
    .refine((action) => appFieldsReadable(action.fields as PackageField[], MAX_FIELDS), {
        message: "fieldsUnreadable",
        path: ["fields"]
    })
    .refine(
        (action) =>
            action.fields.every((field) => field.format === undefined || field.kind === "string" || field.kind === "text"),
        { message: "formatOnText", path: ["fields"] }
    );
export type PackageAction = z.infer<typeof packageActionSchema>;

/** A trigger a package offers: one of the engine's own triggers, set up for the service. */
export const packageTriggerSchema = z.object({
    id: z.string().regex(PACKAGE_ACTION_ID),
    version: z.number().int().min(1).max(1000),
    label: z.string().min(1).max(80),
    description: z.string().max(300).default(""),
    /** The core trigger node it starts as (`core.webhook`, `core.onEvent`, ...). */
    node: z.string().regex(/^core\.[a-zA-Z]+$/),
    /** The node's preset in the picker, e.g. an event name. */
    preset: z.string().max(100).default("")
});
export type PackageTrigger = z.infer<typeof packageTriggerSchema>;

export const PACKAGE_CATEGORIES = ["polaris", "developer", "messaging", "productivity", "http"] as const;

export const packageManifestSchema = z
    .object({
        id: z.string().regex(PACKAGE_ID),
        /** Semantic version of the package as a whole. */
        version: z.string().regex(/^\d+\.\d+\.\d+$/),
        name: z.string().min(1).max(60),
        description: z.string().max(300).default(""),
        /** An app logo id or one of the editor's own icon names. */
        icon: z.string().min(1).max(60),
        category: z.enum(PACKAGE_CATEGORIES),
        /** The hosts its requests may reach; `*.example.com` covers subdomains only. */
        hosts: z.array(z.string().regex(HOSTNAME)).max(20).default([]),
        auth: packageAuthSchema,
        /** Requests per connection in `perSeconds`; past it a step fails as rate limited and may retry. */
        rateLimit: z
            .object({ requests: z.number().int().min(1).max(10_000), perSeconds: z.number().int().min(1).max(86_400) })
            .optional(),
        /** Where to get the credential, shown beside the connection picker. */
        credentialHelp: z.string().url().startsWith("https://").optional(),
        actions: z.array(packageActionSchema).max(MAX_ACTIONS),
        triggers: z.array(packageTriggerSchema).max(50).default([])
    })
    .superRefine((manifest, issues) => {
        const seen = new Set<string>();
        for (const action of manifest.actions) {
            const key = `${action.id}@${action.version}`;
            if (seen.has(key)) issues.addIssue({ code: "custom", message: "actionVersionTwice", path: ["actions"] });
            seen.add(key);
            const run = action.run;
            if (run.kind === "request" && !templateHostAllowed(run.request.url, manifest.hosts))
                issues.addIssue({ code: "custom", message: "hostUndeclared", path: ["actions"] });
            if (run.kind !== "builtin" && manifest.hosts.length === 0)
                issues.addIssue({ code: "custom", message: "hostsRequired", path: ["hosts"] });
        }
    });
export type PackageManifest = z.infer<typeof packageManifestSchema>;

/** Whether `hostname` is one of the declared hosts (exactly, or under a `*.` wildcard). */
export function hostAllowed(hostname: string, hosts: readonly string[]): boolean {
    const name = hostname.toLowerCase();
    return hosts.some((host) =>
        host.startsWith("*.") ? name.endsWith(host.slice(1)) && name.length > host.length - 1 : name === host
    );
}

/** The template's host, read from its fixed prefix: a URL whose host is a reference is refused. */
function templateHostAllowed(template: string, hosts: readonly string[]): boolean {
    const match = /^https:\/\/([^/{}?#]+)\//.exec(template);
    return match ? hostAllowed(match[1]!, hosts) : false;
}

/** The newest version of every action, not deprecated: what the picker offers. */
export function latestActions(manifest: PackageManifest): PackageAction[] {
    const newest = new Map<string, PackageAction>();
    for (const action of manifest.actions) {
        const held = newest.get(action.id);
        if (!held || action.version > held.version) newest.set(action.id, action);
    }
    return [...newest.values()].filter((action) => !action.deprecated);
}

/** The exact version a saved step was built with, or null when the package no longer has it. */
export function pinnedAction(manifest: PackageManifest, id: string, version: number): PackageAction | null {
    return manifest.actions.find((action) => action.id === id && action.version === version) ?? null;
}

/** An action's settings as its fields declare them; text fields may hold references. */
export function packageInputSchema(action: Pick<PackageAction, "fields">): z.ZodType<Record<string, unknown>> {
    return z
        .object(Object.fromEntries(action.fields.map((field) => [field.key, appFieldSchema(field as AppStepField)])))
        .strict();
}

export class PackageInputError extends Error {
    constructor(readonly field: string) {
        super(`inputInvalid:${field}`);
        this.name = "PackageInputError";
    }
}

/**
 * The settings with references filled from the run, checked again, and each
 * formatted field turned into what the service takes: a list of lines, a JSON
 * value, or a path kept apart from the rest of the URL.
 */
export function resolvePackageInput(
    action: Pick<PackageAction, "fields">,
    saved: Record<string, unknown>,
    context: unknown
): Record<string, unknown> {
    const filled: Record<string, unknown> = {};
    for (const field of action.fields) {
        const value = saved[field.key];
        filled[field.key] = typeof value === "string" ? interpolate(value, context).trim() : value;
        if (filled[field.key] === "" && !field.required) delete filled[field.key];
    }
    const parsed = packageInputSchema(action).safeParse(filled);
    if (!parsed.success) throw new PackageInputError(String(parsed.error.issues[0]?.path[0] ?? ""));
    const out: Record<string, unknown> = { ...parsed.data };
    for (const field of action.fields as readonly PackageField[]) {
        const value = out[field.key];
        if (typeof value !== "string" || !field.format) continue;
        if (field.format === "list")
            out[field.key] = value
                .split(/[\n,]/)
                .map((entry) => entry.trim())
                .filter(Boolean);
        else if (field.format === "json") {
            try {
                out[field.key] = JSON.parse(value);
            } catch {
                throw new PackageInputError(field.key);
            }
        } else if (value.split("/").some((segment) => segment === ".." || segment === "."))
            throw new PackageInputError(field.key);
    }
    return out;
}

/** A path value keeps its slashes; every other value is one encoded URL segment. */
function urlSafe(action: Pick<PackageAction, "fields">, input: Record<string, unknown>): Record<string, string> {
    const out: Record<string, string> = {};
    for (const field of action.fields as readonly PackageField[]) {
        const value = input[field.key];
        if (value === undefined || value === null) continue;
        const text = Array.isArray(value) ? value.join(",") : typeof value === "object" ? JSON.stringify(value) : String(value);
        out[field.key] =
            field.format === "path"
                ? text
                      .split("/")
                      .filter(Boolean)
                      .map(encodeURIComponent)
                      .join("/")
                : encodeURIComponent(text);
    }
    return out;
}

const WHOLE = /^\{\{\s*([A-Za-z_][\w-]*(?:\.[\w-]+)*)\s*\}\}$/;
const ABSENT = Symbol("absent");

/** A body template filled: a whole reference keeps its type, an absent or empty one drops its key. */
function fillBody(template: unknown, context: unknown): unknown {
    if (typeof template === "string") {
        const whole = WHOLE.exec(template.trim());
        if (whole) {
            const value = resolvePath(context, whole[1]!);
            return value === undefined || value === "" ? ABSENT : value;
        }
        return interpolate(template, context);
    }
    if (Array.isArray(template))
        return template.map((item) => fillBody(item, context)).filter((item) => item !== ABSENT);
    if (template && typeof template === "object") {
        const out: Record<string, unknown> = {};
        for (const [key, item] of Object.entries(template)) {
            if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
            const value = fillBody(item, context);
            if (value !== ABSENT) out[key] = value;
        }
        // A nested object left with nothing in it (a reply-to with no message) is dropped whole.
        return Object.keys(out).length === 0 && Object.keys(template).length > 0 ? ABSENT : out;
    }
    return template;
}

export interface RenderedRequest {
    readonly method: (typeof HTTP_METHODS)[number];
    readonly url: string;
    readonly headers: Readonly<Record<string, string>>;
    readonly body: string | null;
    readonly contentType: string | null;
}

export class PackageRequestError extends Error {
    constructor(readonly code: "badUrl" | "hostUndeclared") {
        super(code);
        this.name = "PackageRequestError";
    }
}

/**
 * The request a `request` action describes, for `input`. Pure: no credential
 * besides the one handed in, no network. URL references are encoded as one
 * segment each (a path field keeps its slashes); the result must be https to a
 * declared host. `credential` is offered to templates as `{{credential}}` only
 * when the package places it in the path.
 */
export function renderPackageRequest(
    manifest: Pick<PackageManifest, "hosts" | "auth">,
    action: Pick<PackageAction, "fields">,
    request: PackageRequest,
    input: Record<string, unknown>,
    credential: string | null = null
): RenderedRequest {
    const pathCredential = manifest.auth.kind === "token" && manifest.auth.in === "path" && credential !== null;
    const urlContext = {
        input: urlSafe(action, input),
        // A token in a path (Telegram's `bot<token>`) is kept as typed when it is URL-safe.
        ...(pathCredential ? { credential: /^[A-Za-z0-9:_-]+$/.test(credential) ? credential : encodeURIComponent(credential) } : {})
    };
    let url: URL;
    try {
        url = new URL(interpolate(request.url, urlContext));
    } catch {
        throw new PackageRequestError("badUrl");
    }
    assertPackageUrl(url, manifest.hosts);
    const context = { input };
    for (const [name, template] of Object.entries(request.query)) {
        const value = interpolate(template, context).trim();
        if (value !== "") url.searchParams.set(name, value);
    }
    const headers: Record<string, string> = {};
    for (const [name, template] of Object.entries(request.headers)) {
        const value = interpolate(template, context).trim();
        if (value !== "") headers[name.toLowerCase()] = value;
    }
    applyPackageCredential(manifest.auth, url, headers, credential);
    let body: string | null = null;
    let contentType: string | null = null;
    if (request.body !== undefined && request.method !== "GET" && request.method !== "HEAD") {
        const filled = fillBody(request.body, context);
        if (request.form && filled && typeof filled === "object" && !Array.isArray(filled)) {
            const form = new URLSearchParams();
            for (const [key, value] of Object.entries(filled))
                form.set(key, typeof value === "string" ? value : JSON.stringify(value));
            body = form.toString();
            contentType = "application/x-www-form-urlencoded";
        } else {
            body = JSON.stringify(filled === ABSENT ? {} : filled);
            contentType = "application/json";
        }
    }
    return { method: request.method, url: url.href, headers, body, contentType };
}

/** An address a package may send to: https, no credentials in it, a declared host. */
export function assertPackageUrl(url: URL, hosts: readonly string[]): void {
    if (url.protocol !== "https:" || url.username || url.password) throw new PackageRequestError("badUrl");
    if (!hostAllowed(url.hostname, hosts)) throw new PackageRequestError("hostUndeclared");
}

/** The credential where the package says it goes; a path credential is placed by the URL template instead. */
export function applyPackageCredential(
    auth: PackageAuth,
    url: URL,
    headers: Record<string, string>,
    credential: string | null
): void {
    if (credential === null) return;
    if (auth.kind === "token" && auth.in === "header")
        headers[(auth.name || "authorization").toLowerCase()] = `${auth.prefix}${credential}`;
    if (auth.kind === "token" && auth.in === "query") url.searchParams.set(auth.name || "token", credential);
    if (auth.kind === "oauth2") headers.authorization = `Bearer ${credential}`;
    if (auth.kind === "basic") headers.authorization = `Basic ${base64(credential)}`;
}

function base64(text: string): string {
    const bytes = new TextEncoder().encode(text);
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
}

/** The next page's address from a `Link` header, or null. */
export function nextLink(header: string | null): string | null {
    if (!header) return null;
    for (const part of header.split(",")) {
        const match = /<([^>]+)>\s*;\s*rel="?next"?/.exec(part.trim());
        if (match) return match[1]!;
    }
    return null;
}

/** What a step answers, from the service's body: the picked part, or the service's own failure. */
export function readPackageResponse(
    response: z.infer<typeof packageResponseSchema>,
    body: unknown
): { ok: true; value: unknown } | { ok: false; message: string } {
    if (response.errorWhen) {
        const seen = resolvePath(body, response.errorWhen.path);
        if (seen === response.errorWhen.equals) {
            const said = response.errorWhen.messagePath ? resolvePath(body, response.errorWhen.messagePath) : null;
            return { ok: false, message: typeof said === "string" ? said.slice(0, 300) : "" };
        }
    }
    return { ok: true, value: response.pick ? resolvePath(body, response.pick) : body };
}

/** One entry of the catalog the editor searches: an action, as the picker lists it. */
export interface PackageActionView {
    /** `<package>/<action>@<version>`. */
    readonly id: string;
    readonly name: string;
    readonly package: string;
    readonly packageName: string;
    readonly icon: string;
    readonly category: (typeof PACKAGE_CATEGORIES)[number];
    readonly action: string;
    readonly version: number;
    readonly description: string;
    readonly fields: readonly PackageField[];
    readonly output: readonly string[];
    readonly auth: PackageAuth["kind"];
    readonly connectionKinds: readonly ("token" | "basic")[];
    readonly credentialHelp: string | null;
    readonly deprecated: boolean;
}

export function packageActionRef(pkg: string, action: string, version: number): string {
    return `${pkg}/${action}@${version}`;
}

export function parsePackageActionRef(ref: string): { package: string; action: string; version: number } | null {
    const match = /^([a-z][a-z0-9-]{1,47})\/([a-z][a-zA-Z0-9]{0,47})@(\d{1,4})$/.exec(ref);
    return match ? { package: match[1]!, action: match[2]!, version: Number(match[3]) } : null;
}

export function packageActionView(manifest: PackageManifest, action: PackageAction): PackageActionView {
    return {
        id: packageActionRef(manifest.id, action.id, action.version),
        name: `${manifest.name}: ${action.label}`,
        package: manifest.id,
        packageName: manifest.name,
        icon: manifest.icon,
        category: manifest.category,
        action: action.id,
        version: action.version,
        description: action.description,
        fields: action.fields as PackageField[],
        output: action.output,
        auth: manifest.auth.kind,
        connectionKinds: connectionKinds(manifest.auth),
        credentialHelp: manifest.credentialHelp ?? null,
        deprecated: action.deprecated
    };
}
