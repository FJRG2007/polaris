/**
 * What Polaris can protect, and what each kind can be asked to do.
 *
 * One list rather than a check scattered across the screens: whether a kind can
 * be restored in place, whether its copies can live somewhere other than beside
 * it, and what to call it are all questions the console asks per row, and an
 * answer that lives in three places is one that will disagree with itself.
 *
 * Pure data and pure functions - no database, no drivers - so the client can
 * import it for labels without pulling the engine in behind it.
 *
 * Only Polaris's own kinds are listed here. An installable app brings its own
 * (a game world) with its backup source, described there (`BackupSource.info`)
 * and found through `sources/registry.ts`, so core never names one.
 */

/** Every kind of thing Polaris itself can back up. */
export const RESOURCE_KINDS = [
    "polaris-database",
    "managed-database",
    "external-database",
    "deploy-volume",
    "mail-server",
    "nas-path"
] as const;

export type CoreResourceKind = (typeof RESOURCE_KINDS)[number];

/** One of Polaris's own kinds, or one an installed app's backup source names. */
export type ResourceKind = CoreResourceKind | (string & {});

export interface ResourceKindInfo {
    readonly kind: ResourceKind;
    /** What it is called in a table cell. */
    readonly label: string;
    /** One line for the "protect something" list, in the second person. */
    readonly summary: string;
    /**
     * Whether a copy can be put back where it came from.
     *
     * False for a NAS path today: putting one back means writing over whatever
     * is there now, and a folder somebody has since reorganized is not a thing
     * to overwrite because a schedule said so. Download and restore by hand.
     */
    readonly canRestore: boolean;
    /**
     * Whether the source can hold a copy beside itself.
     *
     * False for every kind of Polaris's own: each has to be read out before it
     * is anywhere. An app's kind may say otherwise (a game world, whose
     * container can archive its own disk in seconds).
     */
    readonly supportsSourceLocal: boolean;
    /** Whether Polaris can find these on its own, or somebody has to describe one. */
    readonly discoverable: boolean;
}

export const RESOURCE_KINDS_INFO: Readonly<Record<CoreResourceKind, ResourceKindInfo>> = {
    "polaris-database": {
        kind: "polaris-database",
        label: "Polaris database", // i18n-ignore said in the reader's words by lib/backups/words
        summary: "Everything Polaris itself knows: accounts, apps, settings, history.",
        // Deliberately not restorable from here. Polaris is running on this
        // database: rewriting it underneath the request doing the rewriting
        // invalidates the session that asked, the rows being read to authorize
        // it, and anything else mid-write. Restoring it is an operator putting
        // the download back with Polaris stopped, and pretending otherwise with
        // a button would be the most dangerous thing on the screen.
        canRestore: false,
        supportsSourceLocal: false,
        discoverable: true
    },
    "managed-database": {
        kind: "managed-database",
        label: "Database", // i18n-ignore said in the reader's words by lib/backups/words
        summary: "A database Polaris runs for one of your services.",
        canRestore: true,
        supportsSourceLocal: false,
        discoverable: true
    },
    "external-database": {
        kind: "external-database",
        label: "External database", // i18n-ignore said in the reader's words by lib/backups/words
        summary: "A database on another server, saved in Databases.",
        canRestore: true,
        supportsSourceLocal: false,
        discoverable: true
    },
    "deploy-volume": {
        kind: "deploy-volume",
        label: "Service data", // i18n-ignore said in the reader's words by lib/backups/words
        summary: "A volume one of your services keeps its data in.",
        canRestore: true,
        supportsSourceLocal: false,
        discoverable: true
    },
    "mail-server": {
        kind: "mail-server",
        label: "Mail server", // i18n-ignore said in the reader's words by lib/backups/words
        summary: "A mail server's mailboxes, queue and keys, exported with the engine stopped so the copy is whole.",
        canRestore: true,
        supportsSourceLocal: false,
        discoverable: true
    },
    "nas-path": {
        kind: "nas-path",
        label: "Files", // i18n-ignore said in the reader's words by lib/backups/words
        summary: "A folder on a storage connection.",
        canRestore: false,
        supportsSourceLocal: false,
        discoverable: false
    }
};

/** Whether this is one of Polaris's own kinds. An app's kind is not: ask
 *  `sources/registry.ts` whether one is provided. */
export function isCoreResourceKind(value: unknown): value is CoreResourceKind {
    return typeof value === "string" && (RESOURCE_KINDS as readonly string[]).includes(value);
}

/** What a kind may be called - Polaris's own and an app's alike: lowercase
 *  words joined by hyphens, as stored. */
export const APP_RESOURCE_KIND = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

/** Where copies can be written. */
export const DESTINATION_KINDS = ["local", "source-local", "connection", "host"] as const;

export type DestinationKind = (typeof DESTINATION_KINDS)[number];

export function isDestinationKind(value: unknown): value is DestinationKind {
    return typeof value === "string" && (DESTINATION_KINDS as readonly string[]).includes(value);
}

/** The name the seeded local destination is created under. */
export const DEFAULT_LOCAL_DESTINATION = "Polaris data dir";

/** The name the seeded beside-the-source destination is created under. */
export const DEFAULT_SOURCE_LOCAL_DESTINATION = "Beside the source";
