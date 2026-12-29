/**
 * What an app can be restricted by: how many of its things an account may hold,
 * and whether an account can be suspended from it.
 *
 * Core's own apps declare theirs here. An installable app declares the same two
 * things in its manifest (`limitDefs`, `suspendable`) and they are registered
 * with it, so the screens and the checks never name an app of their own.
 */

/** `count` is everything of a kind an account holds, `activeCount` the part of it
 *  that is switched on. */
export const LIMIT_KINDS = ["count", "activeCount"] as const;

export type LimitKind = (typeof LIMIT_KINDS)[number];

/** The highest amount a quota can be set to. */
export const MAX_QUOTA = 1_000_000;

export interface LimitDefinition {
    /** `<app>.<name>`, stored with every value set for it. */
    readonly id: string;
    readonly kind: LimitKind;
    /** The app's own words; absent for core's, which the dashboard words. */
    readonly label?: string;
    readonly hint?: string;
}

export interface SuspensionScope {
    readonly id: string;
    /** The permissions this scope takes away, `*` allowed. */
    readonly permissions: readonly string[];
    readonly label?: string;
}

export interface SuspendableDefinition {
    /** What suspending the whole app takes away. */
    readonly permissions: readonly string[];
    readonly scopes: readonly SuspensionScope[];
}

export interface AppRestrictionDefinition {
    readonly app: string;
    readonly limits: readonly LimitDefinition[];
    readonly suspendable: SuspendableDefinition | null;
}

/** What an app's manifest says about suspending it. */
export interface SuspendableManifest {
    /** Permission areas besides the app's own id that are the app's. */
    readonly areas?: readonly string[];
    readonly scopes?: readonly {
        readonly id: string;
        readonly permissions: readonly string[];
        readonly label?: string;
    }[];
}

function builtIn(
    app: string,
    options: {
        limits?: readonly LimitDefinition[];
        areas?: readonly string[];
        scopes?: readonly SuspensionScope[];
    } = {}
): AppRestrictionDefinition {
    return {
        app,
        limits: options.limits ?? [],
        suspendable: {
            permissions: (options.areas ?? [app]).map((area) => `${area}.*`),
            scopes: options.scopes ?? []
        }
    };
}

export const CORE_APP_RESTRICTIONS: readonly AppRestrictionDefinition[] = [
    builtIn("analytics", {
        limits: [
            { id: "analytics.sites", kind: "count" },
            { id: "analytics.activeSites", kind: "activeCount" }
        ]
    }),
    builtIn("automations", {
        limits: [
            { id: "automations.automations", kind: "count" },
            { id: "automations.activeAutomations", kind: "activeCount" }
        ]
    }),
    builtIn("chat", {
        scopes: [
            { id: "calls", permissions: ["chat.call", "chat.meetings"] },
            { id: "uploads", permissions: ["chat.attach"] },
            { id: "creating", permissions: ["chat.spaces", "chat.groups"] }
        ]
    }),
    builtIn("deploy", { limits: [{ id: "deploy.projects", kind: "count" }] }),
    builtIn("drive", {
        areas: ["drive", "shares", "snippets", "requests"],
        scopes: [
            { id: "sharing", permissions: ["shares.*"] },
            { id: "writing", permissions: ["drive.write", "drive.delete"] }
        ]
    }),
    builtIn("mail"),
    builtIn("notes"),
    builtIn("office"),
    builtIn("polar"),
    builtIn("tasks", { scopes: [{ id: "managing", permissions: ["tasks.manage"] }] }),
    builtIn("vault"),
    builtIn("vpn")
];

const builtInApps = new Set(CORE_APP_RESTRICTIONS.map((entry) => entry.app));

/** Areas an installable app can never claim as its own: core apps' and the
 *  instance's. */
const RESERVED_AREAS = new Set([
    ...CORE_APP_RESTRICTIONS.flatMap(
        (entry) => entry.suspendable?.permissions.map((one) => one.split(".")[0]!) ?? []
    ),
    "users",
    "settings",
    "family",
    "connections"
]);

const AREA = /^[a-z][a-z0-9-]{0,47}$/;

const registered = new Map<string, AppRestrictionDefinition>();

/**
 * Register (or replace) what an installable app declares. A limit outside the
 * app's own id, and an area that is core's, are ignored.
 */
export function registerAppRestrictions(
    app: string,
    declared: {
        limitDefs?: readonly LimitDefinition[];
        suspendable?: SuspendableManifest | null;
    }
): void {
    if (builtInApps.has(app)) return;
    const limits = (declared.limitDefs ?? []).filter((limit) => limit.id.startsWith(`${app}.`));
    let suspendable: SuspendableDefinition | null = null;
    if (declared.suspendable) {
        const areas = [...new Set([app, ...(declared.suspendable.areas ?? [])])].filter(
            (area) => AREA.test(area) && !RESERVED_AREAS.has(area)
        );
        const own = (permission: string) => areas.some((area) => permission.startsWith(`${area}.`));
        if (areas.length > 0)
            suspendable = {
                permissions: areas.map((area) => `${area}.*`),
                scopes: (declared.suspendable.scopes ?? [])
                    .map((scope) => ({ ...scope, permissions: scope.permissions.filter(own) }))
                    .filter((scope) => scope.permissions.length > 0)
            };
    }
    if (limits.length === 0 && !suspendable) registered.delete(app);
    else registered.set(app, { app, limits, suspendable });
}

/** Forget every installable app's declarations except those of `keep`. */
export function retainAppRestrictions(keep: Iterable<string>): void {
    const kept = new Set(keep);
    for (const app of [...registered.keys()]) if (!kept.has(app)) registered.delete(app);
}

/** Every app that declares a limit or can be suspended. */
export function appRestrictions(): readonly AppRestrictionDefinition[] {
    return [...CORE_APP_RESTRICTIONS, ...registered.values()];
}

export function limitDefinition(id: string): LimitDefinition | null {
    for (const entry of appRestrictions()) {
        const found = entry.limits.find((limit) => limit.id === id);
        if (found) return found;
    }
    return null;
}

/** What a suspension of `app` (the whole of it when `scope` is "") takes away,
 *  or null when the app cannot be suspended that way. */
export function suspensionPermissions(app: string, scope: string): readonly string[] | null {
    const suspendable = appRestrictions().find((entry) => entry.app === app)?.suspendable;
    if (!suspendable) return null;
    if (scope === "") return suspendable.permissions;
    return suspendable.scopes.find((one) => one.id === scope)?.permissions ?? null;
}

/**
 * The quota that applies, from every value set for the account: the one set on
 * the account itself decides, otherwise the most generous of those its groups
 * and policies carry. Null when none is set.
 */
export function effectiveQuota(
    rows: readonly { principalType: string; amount: number }[]
): number | null {
    if (rows.length === 0) return null;
    const own = rows.find((row) => row.principalType === "user");
    return own ? own.amount : Math.max(...rows.map((row) => row.amount));
}
