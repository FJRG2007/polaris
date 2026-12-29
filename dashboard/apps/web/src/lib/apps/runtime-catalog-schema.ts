/**
 * The published app catalog: apps an existing install can discover, install
 * and update without a new dashboard image, the way a phone's store lists an
 * app published after the phone was bought.
 *
 * Each entry carries everything the host needs to show the app with no code of
 * its own for it: its names and descriptions in every locale, its logo, its nav
 * entry, the permissions it uses, the host API it needs, and the digest of its
 * bundle. The catalog is signed (see `runtime-catalog.ts`); this module only
 * reads it, so it is pure and client-safe.
 *
 * An entry this dashboard cannot read - a field from a newer catalog, a
 * permission it does not know - is dropped on its own or offered as "needs a
 * newer Polaris"; it never takes the rest of the catalog down with it.
 */

import { MESSAGE_ROWS } from "@/lib/chat/in-game-choice";
import { LIMIT_KINDS, type LimitDefinition, type SuspendableManifest } from "@polaris/core";
import type {
    AppChatCommandDefinition,
    AppMcpPromptDefinition,
    AppMcpResourceDefinition,
    AppMcpSearchDefinition,
    AppMcpToolDefinition,
    AppProvides,
    AppStepDefinition,
    AppStepField,
    AppFeeds
} from "@polaris/core";
import { z } from "zod";
import { APP_MCP_RESOURCE_TYPES } from "@polaris/core";
import { appIcon } from "./bundled-apps";
import type { AppCategory, AppManifest } from "./catalog";
import type { AppNodeWords, AppTemplateDefinition, AppTemplateLinkDefinition } from "@polaris/core";
import { HOST_API, hostApiVerdict } from "@polaris/app-host/version";

/** Where the signed catalog is published: the same repository releases the device plugin catalog lives on. */
export const APP_CATALOG_URL =
    "https://github.com/FJRG2007/polaris/releases/download/app-catalog/catalog.json";

/** The largest catalog read. */
export const APP_CATALOG_MAX_BYTES = 1024 * 1024;

/** Where a runtime app's screens are served: one route in every image, so no new route is needed per app. */
export const RUNTIME_APP_BASE = "/x";

/** Logos and screenshots come from the catalog's own release, never from an arbitrary host. */
const ASSET_PREFIX = "https://github.com/FJRG2007/polaris/releases/download/app-catalog/";

const APP_ID = /^[a-z][a-z0-9-]{1,47}$/;
const PERMISSION = /^[a-z][a-z0-9-]*\.[a-z][a-z0-9.-]{0,47}$/;

const CATEGORIES: readonly AppCategory[] = [
    "Messaging",
    "Productivity",
    "AI",
    "Games",
    "Game servers",
    "Home",
    "Tools"
];

/** A page of the dashboard, with at most one query value (`/crm/companies?new=1`). */
const SHELL_PATH = z
    .string()
    .regex(
        /^\/[a-z][a-z0-9-]{0,47}(\/[a-z0-9-]{1,48}){0,4}(\?[a-z][a-zA-Z0-9]{0,31}=[a-z0-9-]{1,32})?$/
    );
/** A lucide icon's name. */
const SHELL_ICON = z.string().regex(/^[A-Z][A-Za-z0-9]{1,47}$/);

const localized = (max: number) =>
    z
        .object({ "en-US": z.string().trim().min(1).max(max) })
        .catchall(z.string().trim().min(1).max(max));

/** Typed settings or input an app declares: drawn and checked by the host, never by its bundle. */
const declaredFields = z
    .array(
        z.object({
            key: z.string().regex(/^[a-z][a-zA-Z0-9]{0,39}$/),
            kind: z.enum(["string", "text", "number", "boolean", "id", "choice"]),
            label: localized(60),
            hint: localized(160).optional(),
            required: z.boolean().default(false),
            min: z.number().finite().optional(),
            max: z.number().finite().optional(),
            options: z
                .array(z.object({ value: z.string().min(1).max(64), label: localized(60) }))
                .max(50)
                .optional()
        })
    )
    .max(16)
    .default([]);
/** A typed answer an app declares: plain fields, checked before anybody reads it. */
const declaredOutput = z.record(z.enum(["string", "number", "boolean", "id"])).default({});

/** Ids a manifest names a bundle surface by. */
const KEYS = z
    .array(z.string().regex(/^[a-z][a-zA-Z0-9._:-]{0,95}$/))
    .max(32)
    .default([]);

/** One way of delivery an app adds to Account > Notifications. */
const notificationChannelSchema = z.object({
    id: z.string().regex(/^[a-z][a-zA-Z0-9]{1,39}$/),
    label: localized(80),
    description: localized(300),
    rows: z.array(z.enum(MESSAGE_ROWS)).min(1),
    /** The rows it is on for until the account says otherwise. */
    default: z.array(z.enum(MESSAGE_ROWS)).default([]),
    /** Said instead of the toggle while its bundle answers that it cannot be switched yet. */
    unavailable: z
        .object({
            message: localized(300),
            action: z
                .object({
                    label: localized(40),
                    path: z.string().regex(/^\/[a-z0-9][a-z0-9/_-]{0,100}$/)
                })
                .optional()
        })
        .optional(),
    /** Where the host keeps it when the account already held the choice (`NOTIFICATION_CHANNEL_BINDINGS`); unknown, it keeps it in its own table. */
    binding: z.string().max(40).optional()
});

/** The choice an entry published before channels declared for Chat in a game: the
 *  one setting that could exist, read as the channel it became. */
const legacyInGameSchema = notificationChannelSchema
    .omit({ rows: true, default: true })
    .extend({ binding: z.literal("inGameMessages") });

/** An entry's channels, its own or read from what it declared before them. */
function channelsOf(entry: {
    notificationChannels: z.infer<typeof notificationChannelSchema>[];
    notificationSettings: unknown[];
}): z.infer<typeof notificationChannelSchema>[] {
    if (entry.notificationChannels.length > 0) return entry.notificationChannels;
    return entry.notificationSettings.flatMap((setting) => {
        const parsed = legacyInGameSchema.safeParse(setting);
        return parsed.success
            ? [{ ...parsed.data, rows: [...MESSAGE_ROWS], default: [...MESSAGE_ROWS] }]
            : [];
    });
}

export const runtimeAppEntrySchema = z.object({
    id: z.string().regex(APP_ID),
    version: z.string().regex(/^\d{1,4}\.\d{1,4}\.\d{1,6}$/),
    /** The host API the bundle needs (`@polaris/app-host/version`): the real gate. */
    hostApi: z.string().regex(/^\d{1,4}\.\d{1,4}$/),
    /** The first Polaris release that provides it, for the "needs Polaris X" sentence. */
    /**
     * Shown only: "Needs Polaris X". What decides is `hostApi`, the host contract
     * version that moves whenever the contract does; the dashboard's package
     * version does not move with releases, so it never gates anything.
     */
    minPolaris: z
        .string()
        .regex(/^\d{1,4}\.\d{1,4}\.\d{1,6}$/)
        .optional(),
    name: localized(60),
    summary: localized(140),
    description: localized(1_000),
    category: z.string().max(40),
    keywords: z.array(z.string().trim().min(1).max(40)).max(12).default([]),
    logo: z.string().url().startsWith(ASSET_PREFIX).max(300).optional(),
    nav: z
        .object({
            /** The rail group it sits in (`AppEntry.category`). */
            category: z.string().regex(/^[a-z][a-z-]{0,31}$/),
            /** What a person needs to see it: one of the permissions the app declares. */
            permission: z.string().regex(PERMISSION)
        })
        .optional(),
    permissions: z.array(z.string().regex(PERMISSION)).max(64).default([]),
    /**
     * The permissions the app brings, under its own id (`<id>.<action>`). They
     * join the roles editor and the server's checks when the app is registered
     * (`registerAppPermissions` in `@polaris/core`): an app never edits core.
     */
    permissionDefs: z
        .array(
            z.object({
                key: z.string().regex(PERMISSION),
                label: localized(80),
                /** What it lets the holder do, in a sentence, under its box in the permission pickers. */
                hint: localized(200).optional(),
                implies: z.array(z.string().regex(PERMISSION)).max(32).default([]),
                /** The broader keys of the same app that already reached it: a grant
                 *  stored before the app split them keeps exactly its reach. */
                grantedBy: z.array(z.string().regex(PERMISSION)).max(8).default([]),
                /** Kept only for grants stored before the split: never offered anew. */
                legacy: z.boolean().default(false),
                /** Moves money, removes records or changes how the app runs: pickers flag it. */
                dangerous: z.boolean().default(false),
                /** It changes something: the read-only policy template denies it. */
                writes: z.boolean().default(false),
                // --- What a minor may hold of it (BUG-0230) ---
                /** A shape Polaris's own permissions use (`everyday`,
                 *  `publicAddress`, `builder`) or a level per stage; absent or
                 *  `floor` keeps it off every minor's account, as before. */
                minor: z
                    .union([
                        z.enum(["everyday", "publicAddress", "builder", "floor"]),
                        z.array(z.enum(["off", "guardian", "contacts", "on"])).length(5)
                    ])
                    .optional()
            })
        )
        .max(64)
        .default([]),
    /**
     * What an administrator can cap for an account, each `<id>.<name>`; the app
     * counts it before creating or switching on (docs/building-apps.md).
     */
    limitDefs: z
        .array(
            z.object({
                id: z.string().regex(PERMISSION),
                kind: z.enum(LIMIT_KINDS),
                label: localized(80),
                hint: localized(200).optional()
            })
        )
        .max(32)
        .default([]),
    /** Whether an account can be suspended from it, and from which parts. */
    suspendable: z
        .object({
            /** Permission areas besides its own id that are its own. */
            areas: z.array(z.string().regex(/^[a-z][a-z0-9-]{0,47}$/)).max(8).default([]),
            scopes: z
                .array(
                    z.object({
                        id: z.string().regex(/^[a-z][a-zA-Z0-9-]{0,31}$/),
                        label: localized(80),
                        permissions: z.array(z.string().max(96)).min(1).max(16)
                    })
                )
                .max(8)
                .default([])
        })
        .optional(),
    /** The automation trigger events it emits, each `<id>.<event>` with typed payload fields. */
    events: z
        .array(
            z.object({
                name: z.string().regex(/^[a-z][a-z0-9-]{1,47}\.[a-z][a-z0-9.-]{0,63}$/),
                label: localized(80),
                fields: z.record(z.enum(["string", "number", "boolean", "id"])).default({}),
                /** Fields that may also be null; apart from `fields`, so an older host still reads the entry. */
                nullable: z
                    .array(z.string().regex(/^[a-z][a-zA-Z0-9]{0,39}$/))
                    .max(32)
                    .default([]),
                /** Fields read more strictly than their kind (`datetime`: an ISO-8601 string). */
                formats: z.record(z.enum(["datetime"])).default({}),
                /** What a person needs to pick it as a trigger: one of the app's own permissions. */
                permission: z.string().regex(PERMISSION).optional()
            })
        )
        .max(32)
        .default([]),
    /**
     * The data feeds it provides to other apps, each a versioned contract behind
     * one of its own permissions, and the ones it consumes. Core names neither
     * side; the bundle's `AppExtension.feedHandlers` answers what it provides.
     */
    feeds: z
        .object({
            provides: z
                .array(
                    z.object({
                        contract: z.string().regex(/^[a-z][a-z0-9-]{1,47}\/[1-9][0-9]{0,3}$/),
                        permission: z
                            .string()
                            .regex(/^[a-z][a-z0-9-]{1,47}\.[a-z][a-z0-9.-]{0,63}$/)
                    })
                )
                .max(8)
                .default([]),
            consumes: z
                .array(z.string().regex(/^[a-z][a-z0-9-]{1,47}\/[1-9][0-9]{0,3}$/))
                .max(8)
                .default([])
        })
        .default({}),
    /**
     * Prefixes besides its id its events are named under: the names automations
     * stored before the app moved out of core (`game-server.started`), kept so
     * nothing stored has to change. Never one Polaris itself or another app uses.
     */
    eventNamespaces: z
        .array(z.string().regex(/^[a-z][a-z0-9-]{1,47}$/))
        .max(4)
        .default([]),
    /** Ready-made automations on its own events, offered in the gallery while it is installed. */
    automationTemplates: z
        .array(
            z.object({
                key: z.string().regex(/^[a-zA-Z][a-zA-Z0-9-]{0,47}$/),
                event: z.string().regex(/^[a-z][a-z0-9-]{1,47}\.[a-z][a-z0-9.-]{0,63}$/),
                step: z.enum(["notify", "message"]),
                needs: z
                    .array(z.enum(["chat"]))
                    .max(4)
                    .default([]),
                params: z.record(z.string().regex(/^[a-z][a-zA-Z0-9]{0,39}$/)).default({}),
                name: localized(80),
                description: localized(200),
                noticeTitle: localized(120),
                noticeBody: localized(300)
            })
        )
        .max(8)
        .default([]),
    /** Templates it builds in its own screens: in the gallery, and picking one opens its path. */
    automationTemplateLinks: z
        .array(
            z.object({
                key: z.string().regex(/^[a-zA-Z][a-zA-Z0-9-]{0,47}$/),
                href: z.string().regex(/^\/[a-zA-Z0-9][a-zA-Z0-9/_-]*(\?[a-zA-Z0-9=&_-]*)?$/),
                permission: z.string().regex(/^[a-z][a-z0-9-]{1,47}\.[a-z][a-z0-9.-]{0,63}$/),
                name: localized(80),
                description: localized(200)
            })
        )
        .max(8)
        .default([]),
    /** The automation steps it does, each `<id>.action.<name>`, with typed settings and answer. */
    automationSteps: z
        .array(
            z.object({
                type: z.string().regex(/^[a-z][a-z0-9-]{1,47}\.action\.[a-z][a-zA-Z0-9-]{0,47}$/),
                label: localized(80),
                description: localized(200),
                permission: z.string().regex(/^[a-z][a-z0-9-]{1,47}\.[a-z][a-z0-9.-]{0,63}$/),
                fields: declaredFields,
                output: declaredOutput
            })
        )
        .max(32)
        .default([]),
    /**
     * How the screens word and draw the nodes its extension runs
     * (`AppExtension.automationNodes`), each `<id>.<kind>.<name>`: listed in the
     * editor's picker under the app while it is installed, and named on every
     * screen while its manifest is listed. Apart from `automationSteps`, which
     * the host itself runs from declared fields.
     */
    automationNodes: z
        .array(
            z.object({
                type: z
                    .string()
                    .regex(
                        /^[a-z][a-z0-9-]{1,47}\.(trigger|condition|action)\.[a-z][a-zA-Z0-9-]{0,47}$/
                    ),
                kind: z.enum(["trigger", "condition", "action"]),
                icon: SHELL_ICON.optional(),
                label: localized(80),
                hint: localized(200).optional(),
                /** Its output is an automation notice's report. */
                notice: z.boolean().default(false)
            })
        )
        .max(32)
        .default([]),
    /** The run error codes its nodes store, in words. */
    automationRunErrors: z
        .record(z.string().regex(/^[a-z][a-zA-Z0-9]{0,47}$/), localized(160))
        .refine((errors) => Object.keys(errors).length <= 32)
        .default({}),
    /** What an automation it made acts on (its `originRef`), in words. */
    automationOriginRefs: z
        .record(z.string().regex(/^[a-z][a-zA-Z0-9-]{0,47}$/), localized(60))
        .refine((refs) => Object.keys(refs).length <= 32)
        .default({}),
    /**
     * The MCP tools it offers assistants, each `<id, "-" as "_">_<name>`, behind
     * one of its own permissions (the scope a key needs), with typed input and
     * answer; the bundle's `AppExtension.mcpToolHandlers` only does the work.
     */
    mcpTools: z
        .array(
            z.object({
                name: z.string().regex(/^[a-z][a-z0-9_]{1,63}$/),
                title: localized(80),
                description: localized(500),
                permission: z.string().regex(PERMISSION),
                readOnly: z.boolean(),
                destructive: z.boolean().optional(),
                fields: declaredFields,
                output: declaredOutput,
                items: declaredOutput.optional()
            })
        )
        .max(32)
        .default([]),
    /**
     * What `polaris_search` finds in it: each provider `<id>.<what>`, the word
     * for its hits and one of its own permissions (the scope a key needs); the
     * bundle's `AppExtension.mcpSearchHandlers` answers, every hit checked.
     */
    mcpSearch: z
        .array(
            z.object({
                id: z.string().regex(/^[a-z][a-z0-9-]{1,47}\.[a-z][a-z0-9-]{0,47}$/),
                kind: localized(40),
                permission: z.string().regex(PERMISSION)
            })
        )
        .max(8)
        .default([]),
    /**
     * The MCP resources it offers assistants: `<id, "-" as "_">_<name>`, an address
     * of its own (`polaris-app://<id>/...`, `{part}`s for a template), a type and one
     * of its own permissions; the bundle's `AppExtension.mcpResourceHandlers` reads it.
     */
    mcpResources: z
        .array(
            z.object({
                name: z.string().regex(/^[a-z][a-z0-9_]{1,63}$/),
                uri: z.string().min(16).max(300),
                title: localized(80),
                description: localized(500),
                mimeType: z.enum(APP_MCP_RESOURCE_TYPES),
                permission: z.string().regex(PERMISSION)
            })
        )
        .max(32)
        .default([]),
    /** The MCP prompts it offers: words with `{{argument}}` holes, behind one of its own permissions. */
    mcpPrompts: z
        .array(
            z.object({
                name: z.string().regex(/^[a-z][a-z0-9_]{1,63}$/),
                title: localized(80),
                description: localized(500),
                permission: z.string().regex(PERMISSION),
                arguments: z
                    .array(
                        z.object({
                            name: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,31}$/),
                            description: localized(200),
                            required: z.boolean().default(false)
                        })
                    )
                    .max(8)
                    .default([]),
                text: localized(8000)
            })
        )
        .max(32)
        .default([]),
    /**
     * Its screens, for its rail and for search and the launcher: each one of its
     * own pages (`/x/<id>/...`), behind one of its own permissions when it needs
     * more than the app does. A page outside its own is left out.
     */
    sections: z
        .array(
            z.object({
                label: localized(40),
                // Any page, so an entry for an app an image also carries (its own route root) still reads; only `/x/<id>/...` is filed for an app the image does not carry.
                path: SHELL_PATH,
                permission: z.string().regex(PERMISSION).optional(),
                /** What an access limit on the app must leave a person to see it (`AppSection.limitFeature`). */
                limitFeature: z.string().regex(PERMISSION).optional(),
                keywords: z.array(localized(40)).max(16).default([]),
                hidden: z.boolean().default(false),
                icon: SHELL_ICON.optional(),
                group: z.string().trim().min(1).max(40).optional(),
                requiresApp: z.string().regex(APP_ID).optional()
            })
        )
        .max(24)
        .default([]),
    /**
     * What its bundle adds to the surfaces that are still code: each Overview
     * card kind, Stream Deck action id, automation node type and backed-up
     * resource kind, and whether it has favorites and record search. Whatever
     * its bundle adds without being named here is dropped.
     */
    provides: z
        .object({
            overviewCards: KEYS,
            deckActions: KEYS,
            automationNodes: KEYS,
            backupSources: KEYS,
            favorites: z.boolean().default(false),
            searchRecords: z.boolean().default(false)
        })
        .default({}),
    /**
     * Its launcher commands that take a value ("table 4"): the words that start
     * one, the row with `{value}`, and one of its own pages with `{value}` once.
     * Offered only where that page is.
     */
    launcherCommands: z
        .array(
            z.object({
                words: z
                    .array(
                        localized(24).refine((all) =>
                            Object.values(all).every((one) => /^\S+$/.test(one))
                        )
                    )
                    .min(1)
                    .max(4),
                label: localized(60).refine((all) =>
                    Object.values(all).every((one) => one.includes("{value}"))
                ),
                path: z
                    .string()
                    .max(200)
                    .regex(
                        /^\/x\/[a-z][a-z0-9-]{1,47}(\/[a-z0-9-]{1,48}|\/\{value\})*(\?[a-z][a-zA-Z0-9]{0,31}=\{value\})?$/
                    )
                    .refine((path) => path.split("{value}").length === 2)
            })
        )
        .max(8)
        .default([]),
    /** Its Chat slash commands (`/<name>`), behind one of its own permissions; its bundle answers them. */
    chatCommands: z
        .array(
            z.object({
                name: z.string().regex(/^[a-z][a-z0-9-]{1,31}$/),
                description: localized(200),
                hint: localized(40).optional(),
                permission: z.string().regex(PERMISSION)
            })
        )
        .max(16)
        .default([]),
    /** The kinds of alert it raises, each `<id>.<kind>`, opening one of its own pages. */
    notificationKinds: z
        .array(
            z.object({
                id: z.string().regex(/^[a-z][a-z0-9-]{1,47}\.[a-z][a-z0-9.-]{0,63}$/),
                label: localized(80),
                description: localized(200),
                level: z.enum(["info", "success", "warning", "danger"]).default("info"),
                target: z.string().regex(/^\/[a-z0-9/[\]_-]{1,200}$/),
                defaults: z.object({ inapp: z.boolean(), email: z.boolean() }).optional()
            })
        )
        .max(32)
        .default([]),
    /**
     * The ways of delivery it adds beside in-app and email, each a toggle on the Chat
     * message rows it names (`MESSAGE_ROWS`). Drawn and saved by the host from this
     * declaration; its bundle only says whether it can be switched yet. Ignored by a host
     * that predates them.
     */
    notificationChannels: z.array(notificationChannelSchema).max(8).default([]),
    /** What an entry published before channels declared instead (`channelsOf`). */
    notificationSettings: z.array(z.unknown()).max(8).default([]),
    /** Its settings page among its own screens (`/x/<id>/...`), drawn at Admin > Apps > <app> > Settings. */
    settingsAt: SHELL_PATH.optional(),
    // --- Shell metadata (BUG-0228) ---------------------------------------------
    // How the dashboard draws the app, from its own manifest rather than from a
    // list in the dashboard. An image draws the apps it carries from its own copy
    // (`bundled-apps.ts`); these are what it reads for an app it does not.
    /** A name from the dashboard's icon vocabulary (`APP_ICONS`); any other draws a package. */
    icon: SHELL_ICON.optional(),
    /** The day it entered the catalog, which "Recently added" sorts by. */
    store: z
        .object({
            released: z
                .string()
                .regex(/^\d{4}-\d{2}-\d{2}$/)
                .optional()
        })
        .optional(),
    // --- end shell metadata ------------------------------------------------------
    /** The bundle, pinned by digest: fetched from the dashboard's own registry and refused unless it hashes to this. */
    bundle: z.object({
        file: z.string().regex(/^[a-z0-9][a-z0-9.-]{0,95}\.zip$/),
        digest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
        size: z
            .number()
            .int()
            .positive()
            .max(200 * 1024 * 1024)
    }),
    /**
     * Tables the app keeps in the core schema. An app with core tables needs the
     * dashboard release that carries their migration, so a host without it is
     * told to update (phase 2 moves app tables to an app-owned schema).
     */
    coreTables: z.boolean().default(false),
    published: z.string().datetime()
});

export type RuntimeAppEntry = z.infer<typeof runtimeAppEntrySchema>;

/** `needsPolaris` for an entry that names no release: the card says "a newer Polaris". */
export const NEWER_POLARIS = "newer";

const envelopeSchema = z.object({
    schema: z.literal(1),
    kind: z.literal("apps"),
    /** When it was signed: a held catalog is never traded for an older one. */
    issued: z.string().datetime(),
    apps: z.array(z.unknown()).max(500)
});

export interface RuntimeAppCatalog {
    readonly issued: string;
    readonly apps: readonly RuntimeAppEntry[];
}

/** The catalog in `value`, keeping every entry that reads and the first of any repeated id; null when the envelope does not read. */
export function readAppCatalog(value: unknown): RuntimeAppCatalog | null {
    const envelope = envelopeSchema.safeParse(value);
    if (!envelope.success) return null;
    const seen = new Set<string>();
    const apps: RuntimeAppEntry[] = [];
    for (const raw of envelope.data.apps) {
        const entry = runtimeAppEntrySchema.safeParse(raw);
        if (!entry.success || seen.has(entry.data.id)) continue;
        seen.add(entry.data.id);
        apps.push(entry.data);
    }
    return { issued: envelope.data.issued, apps };
}

export type RuntimeAppFit =
    | { readonly ok: true }
    /** This dashboard is older than the app needs: offered with "needs Polaris X - Update". */
    | { readonly ok: false; readonly needs: "polaris"; readonly version: string }
    /** Written for a host API this dashboard has moved past: not offered at all. */
    | { readonly ok: false; readonly needs: "app" };

/**
 * Whether this dashboard can run an entry: its host API, the permissions it uses, and where its tables live.
 * `carried` names the apps this image was built with: their core tables' migrations ship in it, so an entry
 * with core tables runs here when its app is one of them, and needs a newer Polaris otherwise.
 */
export function appEntryFit(
    entry: RuntimeAppEntry,
    known: ReadonlySet<string>,
    hostApi: string = HOST_API,
    carried: ReadonlySet<string> = new Set()
): RuntimeAppFit {
    const verdict = hostApiVerdict(entry.hostApi, hostApi);
    if (!verdict.ok && verdict.update === "app") return { ok: false, needs: "app" };
    const newer = {
        ok: false,
        needs: "polaris",
        version: entry.minPolaris ?? NEWER_POLARIS
    } as const;
    if (!verdict.ok || (entry.coreTables && !carried.has(entry.id))) return newer;
    const uses = entry.nav ? [...entry.permissions, entry.nav.permission] : entry.permissions;
    // Its own permissions it brings with it; any other must be one this dashboard has.
    const own = new Set(
        entry.permissionDefs
            .map((definition) => definition.key)
            .filter((key) => key.startsWith(`${entry.id}.`) && !known.has(key))
    );
    if (uses.some((permission) => !known.has(permission) && !own.has(permission))) return newer;
    if (entry.nav && !entry.permissions.includes(entry.nav.permission)) return newer;
    return { ok: true };
}

/** The text of `words` for `locale`, its language's, or the English every entry has. */
export function entryText(words: Readonly<Record<string, string>>, locale: string): string {
    const language = locale.split("-")[0];
    const near = Object.keys(words).find((key) => key.split("-")[0] === language);
    return words[locale] ?? (near ? words[near] : undefined) ?? (words["en-US"] as string);
}

/** A runtime entry as the screens read a manifest, in one locale. Serializable apart from the icon. */
export function runtimeManifest(
    entry: RuntimeAppEntry,
    fit: RuntimeAppFit,
    locale: string
): AppManifest {
    return {
        id: entry.id,
        name: entryText(entry.name, locale),
        summary: entryText(entry.summary, locale),
        description: entryText(entry.description, locale),
        category: (CATEGORIES as readonly string[]).includes(entry.category)
            ? (entry.category as AppCategory)
            : "Tools",
        icon: appIcon(entry.icon),
        keywords: entry.keywords,
        installMethod: "builtin",
        capabilities: ["tool"],
        dashboard: "builtin",
        singleton: true,
        instanceWide: true,
        opensAt: `${RUNTIME_APP_BASE}/${entry.id}`,
        ...(entry.logo ? { logo: entry.logo } : {}),
        // Only a page among its own screens: an entry cannot point Settings at another app's.
        ...(entry.settingsAt?.startsWith(`${RUNTIME_APP_BASE}/${entry.id}/`)
            ? { settingsAt: entry.settingsAt }
            : {}),
        ...(entry.store ? { store: entry.store } : {}),
        ...(fit.ok ? {} : { needsPolaris: entry.minPolaris ?? NEWER_POLARIS }),
        runtime: { version: entry.version }
    };
}

/** What the browser is handed to register: plain data, the icon added back on its side. */
export type RuntimeAppView = Omit<AppManifest, "icon"> & {
    /** Its icon's name (`APP_ICONS`), turned back into the icon on the browser's side. */
    readonly iconName?: string;
    readonly nav?: RuntimeAppEntry["nav"];
    /** What it caps and how it can be suspended, labeled in the reader's language. */
    readonly limitDefs?: readonly LimitDefinition[];
    readonly suspendable?: SuspendableManifest;
    /** Its own permissions, labeled in the reader's language, for a runnable entry. */
    readonly permissionDefs?: readonly {
        key: string;
        label: string;
        hint?: string;
        implies: readonly string[];
        /** Broader keys of the same app that already reached it (`AppPermissionDefinition.grantedBy`). */
        grantedBy?: readonly string[];
        /** Kept only for grants stored before a split: never offered anew. */
        legacy?: boolean;
        /** Flagged in the pickers (`AppPermissionDefinition.dangerous`). */
        dangerous?: boolean;
        writes: boolean;
        /** What a minor may hold of it (BUG-0230); see `registerAppPermissionMinors`. */
        minor?: string | readonly string[];
    }[];
    /** Its automation trigger events, labeled in the reader's language. */
    readonly events?: readonly {
        name: string;
        label: string;
        fields: Readonly<Record<string, "string" | "number" | "boolean" | "id">>;
        nullable?: readonly string[];
        formats?: Readonly<Record<string, "datetime">>;
        permission?: string;
    }[];
    /** The data feeds it provides and consumes, as its manifest declares them. */
    readonly feeds?: AppFeeds;
    /** The prefixes besides its id its events are named under. */
    readonly eventNamespaces?: readonly string[];
    /** Its ready-made automations, with their words in every language it has. */
    readonly automationTemplates?: readonly AppTemplateDefinition[];
    /** Its templates built in its own screens, with their words in every language it has. */
    readonly automationTemplateLinks?: readonly AppTemplateLinkDefinition[];
    /** The permissions it asks for: an event may be gated by one of them. */
    readonly eventPermissions?: readonly string[];
    /** Its automation steps, labeled in the reader's language. */
    readonly automationSteps?: readonly AppStepDefinition[];
    /** How its extension's automation nodes, their run errors and its origins read, in the reader's language. */
    readonly automationNodes?: AppNodeWords;
    /** Its screens, worded in the reader's language; only its own pages. */
    readonly sections?: readonly {
        label: string;
        href: string;
        permission?: string;
        limitFeature?: string;
        keywords: readonly string[];
        hidden: boolean;
        icon?: string;
        group?: string;
    }[];
    /** What its bundle may add to the surfaces that are still code; set on every runnable entry. */
    readonly provides?: AppProvides;
    /** Its launcher commands that take a value, worded in the reader's language (and English). */
    readonly launcherCommands?: readonly {
        words: readonly string[];
        label: string;
        path: string;
    }[];
    /** Its Chat slash commands, worded in the reader's language. */
    readonly chatCommands?: readonly AppChatCommandDefinition[];
    /** Its MCP tools, worded in the reader's language. */
    readonly mcpTools?: readonly AppMcpToolDefinition[];
    /** Its `polaris_search` providers, worded in the reader's language. */
    readonly mcpSearch?: readonly AppMcpSearchDefinition[];
    /** Its MCP resources, worded in the reader's language. */
    readonly mcpResources?: readonly AppMcpResourceDefinition[];
    /** Its MCP prompts, worded in the reader's language. */
    readonly mcpPrompts?: readonly AppMcpPromptDefinition[];
    /** The ways of delivery it adds to Account > Notifications, in every language so a reader gets theirs. */
    readonly notificationChannels?: RuntimeAppEntry["notificationChannels"];
    /** Its kinds of alert, labeled in the reader's language. */
    readonly notificationKinds?: readonly {
        id: string;
        label: string;
        description: string;
        level: "info" | "success" | "warning" | "danger";
        target: string;
        defaults?: { inapp: boolean; email: boolean };
    }[];
};

/** A template the manifest declares, its words kept in every language so a reader gets theirs. */
function templateOf(
    template: z.infer<typeof runtimeAppEntrySchema>["automationTemplates"][number]
): AppTemplateDefinition {
    const locales = Object.keys(template.name);
    const pick = (text: Record<string, string>, locale: string) =>
        text[locale] ?? text["en-US"] ?? "";
    return {
        key: template.key,
        event: template.event,
        step: template.step,
        needs: template.needs,
        params: template.params,
        words: Object.fromEntries(
            locales.map((locale) => [
                locale,
                {
                    name: pick(template.name, locale),
                    description: pick(template.description, locale),
                    noticeTitle: pick(template.noticeTitle, locale),
                    noticeBody: pick(template.noticeBody, locale)
                }
            ])
        )
    };
}

/** A template the app builds itself, its words kept in every language. */
function templateLinkOf(
    link: z.infer<typeof runtimeAppEntrySchema>["automationTemplateLinks"][number]
): AppTemplateLinkDefinition {
    const pick = (text: Record<string, string>, locale: string) =>
        text[locale] ?? text["en-US"] ?? "";
    return {
        key: link.key,
        href: link.href,
        permission: link.permission,
        words: Object.fromEntries(
            Object.keys(link.name).map((locale) => [
                locale,
                { name: pick(link.name, locale), description: pick(link.description, locale) }
            ])
        )
    };
}

/** Declared fields worded in the reader's language. */
function fieldsIn(fields: z.infer<typeof declaredFields>, locale: string): AppStepField[] {
    return fields.map((field) => ({
        key: field.key,
        kind: field.kind,
        label: entryText(field.label, locale),
        ...(field.hint ? { hint: entryText(field.hint, locale) } : {}),
        required: field.required,
        ...(field.min !== undefined ? { min: field.min } : {}),
        ...(field.max !== undefined ? { max: field.max } : {}),
        ...(field.options
            ? {
                  options: field.options.map((option) => ({
                      value: option.value,
                      label: entryText(option.label, locale)
                  }))
              }
            : {})
    }));
}

/** The entries a dashboard lists, with the ones written for a host API it has moved past left out. */
export function runtimeViews(
    catalog: RuntimeAppCatalog | null,
    known: ReadonlySet<string>,
    locale: string,
    carried: ReadonlySet<string> = new Set()
): RuntimeAppView[] {
    const views: RuntimeAppView[] = [];
    for (const entry of catalog?.apps ?? []) {
        const fit = appEntryFit(entry, known, HOST_API, carried);
        if (!fit.ok && fit.needs === "app") continue;
        const { icon: _icon, ...manifest } = runtimeManifest(entry, fit, locale);
        const view = entry.icon ? { ...manifest, iconName: entry.icon } : manifest;
        if (!fit.ok) {
            views.push(view);
            continue;
        }
        const permissionDefs = entry.permissionDefs.map((definition) => ({
            key: definition.key,
            label: entryText(definition.label, locale),
            ...(definition.hint ? { hint: entryText(definition.hint, locale) } : {}),
            implies: definition.implies,
            ...(definition.grantedBy.length ? { grantedBy: definition.grantedBy } : {}),
            ...(definition.legacy ? { legacy: true } : {}),
            ...(definition.dangerous ? { dangerous: true } : {}),
            writes: definition.writes,
            ...(definition.minor ? { minor: definition.minor } : {})
        }));
        const limitDefs = entry.limitDefs.map((limit) => ({
            id: limit.id,
            kind: limit.kind,
            label: entryText(limit.label, locale),
            ...(limit.hint ? { hint: entryText(limit.hint, locale) } : {})
        }));
        const suspendable = entry.suspendable && {
            areas: entry.suspendable.areas,
            scopes: entry.suspendable.scopes.map((scope) => ({
                id: scope.id,
                label: entryText(scope.label, locale),
                permissions: scope.permissions
            }))
        };
        // An event without a permission of its own is gated like the app's place on the rail.
        const events = entry.events.map((event) => {
            const permission = event.permission ?? entry.nav?.permission;
            return {
                name: event.name,
                label: entryText(event.label, locale),
                fields: event.fields,
                ...(event.nullable.length ? { nullable: event.nullable } : {}),
                ...(Object.keys(event.formats).length ? { formats: event.formats } : {}),
                ...(permission ? { permission } : {})
            };
        });
        const channels = channelsOf(entry);
        const notificationKinds = entry.notificationKinds.map((kind) => ({
            ...kind,
            label: entryText(kind.label, locale),
            description: entryText(kind.description, locale)
        }));
        const automationSteps: AppStepDefinition[] = entry.automationSteps.map((step) => ({
            type: step.type,
            label: entryText(step.label, locale),
            description: entryText(step.description, locale),
            permission: step.permission,
            output: step.output,
            fields: fieldsIn(step.fields, locale)
        }));
        const localizedWords = (words: Record<string, Record<string, string>>) =>
            Object.fromEntries(
                Object.entries(words).map(([key, text]) => [key, entryText(text, locale)])
            );
        const automationNodes: AppNodeWords = {
            nodes: entry.automationNodes.map((node) => ({
                type: node.type,
                kind: node.kind,
                ...(node.icon ? { icon: node.icon } : {}),
                label: entryText(node.label, locale),
                ...(node.hint ? { hint: entryText(node.hint, locale) } : {}),
                ...(node.notice ? { notice: true } : {})
            })),
            runErrors: localizedWords(entry.automationRunErrors),
            originRefs: localizedWords(entry.automationOriginRefs)
        };
        const hasNodeWords =
            automationNodes.nodes.length > 0 ||
            Object.keys(automationNodes.runErrors).length > 0 ||
            Object.keys(automationNodes.originRefs).length > 0;
        // Only its own pages, and only behind its own permissions and limit.
        const own = `${RUNTIME_APP_BASE}/${entry.id}`;
        const sections = entry.sections
            .filter((section) => section.path === own || section.path.startsWith(`${own}/`))
            .filter(
                (section) => !section.permission || section.permission.startsWith(`${entry.id}.`)
            )
            .filter(
                (section) =>
                    !section.limitFeature || section.limitFeature.startsWith(`${entry.id}.`)
            )
            .map((section) => ({
                label: entryText(section.label, locale),
                href: section.path,
                ...(section.permission ? { permission: section.permission } : {}),
                ...(section.limitFeature ? { limitFeature: section.limitFeature } : {}),
                keywords: section.keywords.map((keyword) => entryText(keyword, locale)),
                hidden: section.hidden,
                ...(section.icon ? { icon: section.icon } : {}),
                ...(section.group ? { group: section.group } : {})
            }));
        const chatCommands: AppChatCommandDefinition[] = entry.chatCommands.map((command) => ({
            name: command.name,
            description: entryText(command.description, locale),
            ...(command.hint ? { hint: entryText(command.hint, locale) } : {}),
            permission: command.permission
        }));
        const mcpTools: AppMcpToolDefinition[] = entry.mcpTools.map((tool) => ({
            name: tool.name,
            title: entryText(tool.title, locale),
            description: entryText(tool.description, locale),
            permission: tool.permission,
            readOnly: tool.readOnly,
            ...(tool.destructive !== undefined ? { destructive: tool.destructive } : {}),
            fields: fieldsIn(tool.fields, locale),
            output: tool.output,
            ...(tool.items ? { items: tool.items } : {})
        }));
        const mcpSearch: AppMcpSearchDefinition[] = entry.mcpSearch.map((provider) => ({
            id: provider.id,
            kind: entryText(provider.kind, locale),
            permission: provider.permission
        }));
        const mcpResources: AppMcpResourceDefinition[] = entry.mcpResources.map((resource) => ({
            ...resource,
            title: entryText(resource.title, locale),
            description: entryText(resource.description, locale)
        }));
        const mcpPrompts: AppMcpPromptDefinition[] = entry.mcpPrompts.map((prompt) => ({
            name: prompt.name,
            title: entryText(prompt.title, locale),
            description: entryText(prompt.description, locale),
            permission: prompt.permission,
            arguments: prompt.arguments.map((argument) => ({
                ...argument,
                description: entryText(argument.description, locale)
            })),
            text: entryText(prompt.text, locale)
        }));
        // Only its own pages; a command starts with its words in the reader's language or in English.
        const launcherCommands = entry.launcherCommands
            .filter(
                (command) =>
                    command.path.startsWith(`${own}/`) || command.path.startsWith(`${own}?`)
            )
            .map((command) => ({
                words: [
                    ...new Set(
                        command.words.flatMap((word) => [entryText(word, locale), word["en-US"]])
                    )
                ],
                label: entryText(command.label, locale),
                path: command.path
            }));
        views.push({
            ...view,
            ...(launcherCommands.length ? { launcherCommands } : {}),
            provides: entry.provides,
            ...(mcpSearch.length ? { mcpSearch } : {}),
            ...(mcpResources.length ? { mcpResources } : {}),
            ...(mcpPrompts.length ? { mcpPrompts } : {}),
            ...(notificationKinds.length ? { notificationKinds } : {}),
            ...(channels.length ? { notificationChannels: channels } : {}),
            ...(automationSteps.length ? { automationSteps } : {}),
            ...(entry.feeds.provides.length || entry.feeds.consumes.length
                ? { feeds: entry.feeds }
                : {}),
            ...(hasNodeWords ? { automationNodes } : {}),
            ...(mcpTools.length ? { mcpTools } : {}),
            ...(sections.length ? { sections } : {}),
            ...(chatCommands.length ? { chatCommands } : {}),
            ...(entry.nav ? { nav: entry.nav } : {}),
            ...(permissionDefs.length ? { permissionDefs } : {}),
            ...(limitDefs.length ? { limitDefs } : {}),
            ...(suspendable ? { suspendable } : {}),
            ...(events.length ? { events, eventPermissions: entry.permissions } : {}),
            ...(events.length && entry.eventNamespaces.length
                ? { eventNamespaces: entry.eventNamespaces }
                : {}),
            ...(entry.automationTemplates.length
                ? { automationTemplates: entry.automationTemplates.map(templateOf) }
                : {}),
            ...(entry.automationTemplateLinks.length
                ? { automationTemplateLinks: entry.automationTemplateLinks.map(templateLinkOf) }
                : {})
        });
    }
    return views;
}
