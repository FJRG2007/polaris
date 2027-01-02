/**
 * The events Polaris's own apps send to automations, by name: which app sends
 * each one and the exact shape of what it carries.
 *
 * An "On event" trigger listening to one of these names is fed by the app's
 * service code at the moment the thing happens (lib/automations/app-events.ts
 * in the web app). The schema is the contract both ends hold: the emitter parses
 * its payload with it before sending, and the editor offers its fields as
 * `{{trigger.payload.<field>}}` before any sample exists.
 */

import { z } from "zod";

const id = z.string().min(1).max(64);
const label = z.string().max(200);

/**
 * The parts of Polaris itself that send events. An installable app is never
 * here: it declares its events in its manifest (`registerAppEvents`).
 */
export const APP_EVENT_APPS = ["deploy", "chat", "tasks", "mail", "drive", "code"] as const;
export type AppEventApp = (typeof APP_EVENT_APPS)[number];

const deploy = z
    .object({
        deploymentId: id,
        deployableType: z.string().max(32),
        deployableId: id,
        name: label,
        commitSha: z.string().max(64).nullable(),
        trigger: z.string().max(32).nullable(),
        error: z.string().max(300).nullable()
    })
    .strict();
const task = z
    .object({
        taskId: id,
        name: label,
        spaceId: id,
        listId: id,
        actorId: id.nullable()
    })
    .strict();
const chatMessage = z
    .object({
        messageId: id,
        channelId: id,
        authorId: id,
        body: z.string().max(4000),
        threadId: id.nullable()
    })
    .strict();

const mailReceived = z
    .object({
        messageId: id,
        accountId: id,
        mailbox: z.string().max(320),
        from: z.string().max(320),
        fromName: label,
        subject: z.string().max(500),
        snippet: z.string().max(500)
    })
    .strict();
const driveUpload = z
    .object({
        connectionId: id,
        path: z.string().min(1).max(1024),
        name: z.string().min(1).max(255),
        size: z.number().int().min(0),
        uploaderId: id
    })
    .strict();
/** Something on a connected GitHub repository: a pull request, an issue, a
 *  mention of the app, a failed check. `body` is what somebody wrote there -
 *  untrusted text, for a step to quote, never to obey. */
const repoEvent = z
    .object({
        repoId: id,
        repo: z.string().min(3).max(200),
        number: z.number().int().positive().nullable(),
        pullRequest: z.boolean(),
        title: z.string().max(500),
        actor: z.string().max(100),
        labels: z.array(z.string().max(100)).max(50),
        branch: z.string().max(255).nullable(),
        body: z.string().max(4000)
    })
    .strict();

export const APP_EVENTS = {
    "deploy.succeeded": { app: "deploy", payload: deploy },
    "deploy.failed": { app: "deploy", payload: deploy },
    "task.created": { app: "tasks", payload: task },
    "task.completed": { app: "tasks", payload: task },
    "chat.message": { app: "chat", payload: chatMessage },
    "mail.received": { app: "mail", payload: mailReceived },
    "drive.file-uploaded": { app: "drive", payload: driveUpload },
    "code.mentioned": { app: "code", payload: repoEvent },
    "code.issue-opened": { app: "code", payload: repoEvent },
    "code.issue-labeled": { app: "code", payload: repoEvent },
    "code.pull-request-opened": { app: "code", payload: repoEvent },
    "code.pull-request-updated": { app: "code", payload: repoEvent },
    "code.pull-request-merged": { app: "code", payload: repoEvent },
    "code.review-requested": { app: "code", payload: repoEvent },
    "code.review-submitted": { app: "code", payload: repoEvent },
    "code.checks-failed": { app: "code", payload: repoEvent },
    "code.pull-request-conflicts": { app: "code", payload: repoEvent },
    "code.pushed": { app: "code", payload: repoEvent },
    "code.workflow-failed": { app: "code", payload: repoEvent }
} as const satisfies Record<string, { app: AppEventApp; payload: z.ZodTypeAny }>;

export type AppEventName = keyof typeof APP_EVENTS;

/** The repository trigger each `code.*` event is (AGENT_TRIGGERS), both ways. */
export const CODE_EVENT_TRIGGERS = {
    "code.mentioned": "mention",
    "code.issue-opened": "issue.opened",
    "code.issue-labeled": "issue.labeled",
    "code.pull-request-opened": "pr.opened",
    "code.pull-request-updated": "pr.updated",
    "code.pull-request-merged": "pr.merged",
    "code.review-requested": "pr.review_requested",
    "code.review-submitted": "pr.review_submitted",
    "code.checks-failed": "ci.failed"
} as const satisfies Partial<Record<AppEventName, string>>;
export type CodeEventName = keyof typeof CODE_EVENT_TRIGGERS;

export function isCodeEventName(name: string): name is CodeEventName {
    return Object.hasOwn(CODE_EVENT_TRIGGERS, name);
}
export type AppEventPayload<Name extends AppEventName> = z.infer<
    (typeof APP_EVENTS)[Name]["payload"]
>;

export const APP_EVENT_NAMES = Object.keys(APP_EVENTS) as AppEventName[];

/**
 * Events an app declares in its own manifest, registered when the manifest is
 * read (docs/addons-delivery.md): an app never edits this file. `APP_EVENTS`
 * above is what Polaris itself sends; an app's events join it here at runtime,
 * each named under the app's id (or a namespace its manifest claims), with a
 * payload of plain typed fields.
 */
export const APP_EVENT_FIELD_KINDS = ["string", "number", "boolean", "id"] as const;
export type AppEventFieldKind = (typeof APP_EVENT_FIELD_KINDS)[number];
/** A stricter reading of a field, kept apart from its kind so an older host still reads the kind. */
export const APP_EVENT_FIELD_FORMATS = ["datetime"] as const;
export type AppEventFieldFormat = (typeof APP_EVENT_FIELD_FORMATS)[number];

/** What else an app's manifest says about which names and permissions are its own. */
export interface AppEventOwnership {
    /**
     * Prefixes besides its id its events may be named under, so an app that
     * moved out of core keeps the names automations already store. Never one
     * Polaris itself uses, nor one another app holds.
     */
    readonly namespaces?: readonly string[];
    /** The permissions its manifest asks for: an event may be gated by one of them, besides its own `<id>.` ones. */
    readonly permissions?: readonly string[];
}

export interface AppEventDefinition {
    /** `<app id>.<event>`, or `<namespace>.<event>` for a namespace the manifest claims. */
    readonly name: string;
    readonly label: string;
    readonly fields: Readonly<Record<string, AppEventFieldKind>>;
    /** Fields that may also be null. */
    readonly nullable?: readonly string[];
    /** Fields read more strictly than their kind: a `datetime` is an ISO-8601 string. */
    readonly formats?: Readonly<Record<string, AppEventFieldFormat>>;
    /**
     * What a person needs to build an automation on it: one of the app's own
     * permissions, the one its emitter asks of the runner. Without one the
     * event still fires, but the editor offers it to nobody.
     */
    readonly permission?: string;
}

type RegisteredEvent = {
    app: string;
    appName: string;
    label: string;
    permission: string | null;
    payload: z.ZodObject<z.ZodRawShape>;
};

/** One event an app registered, as the trigger menu lists it. */
export interface RegisteredAppEvent {
    readonly name: string;
    readonly app: string;
    readonly appName: string;
    readonly label: string;
    /** Null when the manifest named none of the app's own permissions. */
    readonly permission: string | null;
    readonly fields: readonly string[];
}

const eventRegistry = ((globalThis as Record<symbol, unknown>)[Symbol.for("polaris.automation.app-events")] ??=
    new Map()) as Map<string, RegisteredEvent>;
/**
 * Every prefix an app's events were named under in this process, kept after the
 * app goes: an Announce step must not pass for an app that was here a moment
 * ago, and its stored automations are not woken by somebody else's event.
 */
const claimedPrefixes = ((globalThis as Record<symbol, unknown>)[Symbol.for("polaris.automation.app-event-prefixes")] ??=
    new Map()) as Map<string, string>;

const EVENT_NAME = /^[a-z][a-z0-9-]{1,47}\.[a-z][a-z0-9.-]{0,63}$/;
/**
 * How a signed webhook's list of events names an app's own event, apart from the
 * alerts beside it: both may be called `deploy.failed`, and they carry different
 * things. The prefix never leaves Polaris; the endpoint is sent the plain name.
 */
const HOOK_EVENT_PREFIX = "app:";

export function hookEventId(name: string): string {
    return `${HOOK_EVENT_PREFIX}${name}`;
}

/** The app event an id of that list names, or null when it is an alert's. */
export function hookAppEvent(id: string): string | null {
    const name = id.startsWith(HOOK_EVENT_PREFIX) ? id.slice(HOOK_EVENT_PREFIX.length) : null;
    return name !== null && EVENT_NAME.test(name) ? name : null;
}

const NAMESPACE = /^[a-z][a-z0-9-]{1,47}$/;
const FIELD_NAME = /^[a-z][a-zA-Z0-9]{0,39}$/;
const PERMISSION_NAME = /^[a-z][a-z0-9-]{1,47}\.[a-z][a-z0-9.-]{0,63}$/;
/** The prefixes Polaris's own events use: no app may claim one. */
const BUILT_IN_PREFIXES: ReadonlySet<string> = new Set(APP_EVENT_NAMES.map((name) => name.split(".")[0] ?? ""));

function fieldSchema(kind: AppEventFieldKind, format: AppEventFieldFormat | undefined, nullable: boolean): z.ZodTypeAny {
    let schema: z.ZodTypeAny;
    if (kind === "number") schema = z.number().finite();
    else if (kind === "boolean") schema = z.boolean();
    else if (kind === "id") schema = id;
    else if (format === "datetime") schema = z.string().datetime();
    else schema = z.string().max(2_000);
    return nullable ? schema.nullable() : schema;
}

/** Whether `app` may name events under `prefix`: its id, or a namespace it claims that nobody else holds. */
function ownsPrefix(app: string, prefix: string, namespaces: readonly string[]): boolean {
    if (BUILT_IN_PREFIXES.has(prefix)) return false;
    if (prefix !== app && (!namespaces.includes(prefix) || !NAMESPACE.test(prefix))) return false;
    const holder = claimedPrefixes.get(prefix);
    return holder === undefined || holder === app;
}

/**
 * Register (or replace) the events an app declares. An event outside the
 * prefixes the app owns, one a built-in event already has, or one with an
 * unreadable field is left out: an app adds events, it never redefines one it
 * does not own.
 */
export function registerAppEvents(
    app: string,
    definitions: readonly AppEventDefinition[],
    appName: string = app,
    ownership: AppEventOwnership = {}
): void {
    for (const [name, event] of eventRegistry) if (event.app === app) eventRegistry.delete(name);
    const namespaces = ownership.namespaces ?? [];
    const asked = new Set(ownership.permissions ?? []);
    for (const definition of definitions) {
        if (!EVENT_NAME.test(definition.name) || Object.hasOwn(APP_EVENTS, definition.name)) continue;
        const prefix = definition.name.split(".")[0] ?? "";
        if (!ownsPrefix(app, prefix, namespaces)) continue;
        const entries = Object.entries(definition.fields);
        if (entries.length > 32 || entries.some(([field, kind]) => !FIELD_NAME.test(field) || !APP_EVENT_FIELD_KINDS.includes(kind))) continue;
        const nullable = new Set(definition.nullable ?? []);
        const formats: Readonly<Record<string, string>> = definition.formats ?? {};
        const shape = Object.fromEntries(
            entries.map(([field, kind]) => {
                const format = formats[field];
                const known = APP_EVENT_FIELD_FORMATS.find((entry) => entry === format);
                return [field, fieldSchema(kind, known, nullable.has(field))];
            })
        );
        // One of the app's own permissions, or one its manifest asks for, gates it; anything else leaves it offered to nobody.
        const permission =
            definition.permission &&
            PERMISSION_NAME.test(definition.permission) &&
            (definition.permission.startsWith(`${app}.`) || asked.has(definition.permission))
                ? definition.permission
                : null;
        claimedPrefixes.set(prefix, app);
        eventRegistry.set(definition.name, { app, appName, label: definition.label, permission, payload: z.object(shape).strict() });
    }
}

/** Forget every app's registered events except those of `keep`. */
export function retainAppEvents(keep: Iterable<string>): void {
    const kept = new Set(keep);
    for (const [name, event] of eventRegistry) if (!kept.has(event.app)) eventRegistry.delete(name);
}

/** Every event a trigger can listen to now: the built-in ones, then those apps registered. */
export function appEventNames(): string[] {
    return [...APP_EVENT_NAMES, ...eventRegistry.keys()];
}

/** Every event apps registered, in the order they were declared. */
export function registeredAppEvents(): RegisteredAppEvent[] {
    return [...eventRegistry].map(([name, event]) => ({
        name,
        app: event.app,
        appName: event.appName,
        label: event.label,
        permission: event.permission,
        fields: Object.keys(event.payload.shape)
    }));
}

/** The app an event belongs to, built in or registered, or null for a name nobody knows. */
export function appEventOwner(name: string): string | null {
    if (Object.hasOwn(APP_EVENTS, name)) return APP_EVENTS[name as AppEventName].app;
    return eventRegistry.get(name)?.app ?? null;
}

/** What an app's own event is called, for the trigger menu; null for a built-in or unknown one. */
export function registeredAppEventLabel(name: string): string | null {
    return eventRegistry.get(name)?.label ?? null;
}

export function isAppEventName(name: string): name is AppEventName {
    return Object.hasOwn(APP_EVENTS, name) || eventRegistry.has(name);
}

/** The payload fields an app event carries, for the reference menu; empty for any other name. */
export function appEventFields(name: string): string[] {
    if (Object.hasOwn(APP_EVENTS, name)) return Object.keys(APP_EVENTS[name as AppEventName].payload.shape);
    return Object.keys(eventRegistry.get(name)?.payload.shape ?? {});
}

/** An app event's payload checked against its shape: the data, or null when it does not match. */
export function parseAppEventPayload(
    name: AppEventName,
    payload: unknown
): Record<string, unknown> | null {
    const schema = Object.hasOwn(APP_EVENTS, name) ? APP_EVENTS[name].payload : eventRegistry.get(name)?.payload;
    if (!schema) return null;
    const parsed = schema.safeParse(payload);
    return parsed.success ? (parsed.data as Record<string, unknown>) : null;
}

/**
 * Whether only an app may send an event of this name: one it registers now, or
 * one under a prefix an app's events used in this process, so an Announce step
 * cannot pass for an app that is away for a moment.
 */
export function isAppOwnedEventName(name: string): boolean {
    return isAppEventName(name) || claimedPrefixes.has(name.split(".")[0] ?? "");
}
