/**
 * Which module handles which kind.
 *
 * One map, so the engine never branches on a kind: it looks the source up and
 * calls the same four methods whatever it found. Adding a kind is a line here
 * plus a module, and nothing in the orchestration changes.
 */

import type { Locale } from "@polaris/core";
import type { BackupSource, ResourceKindWords } from "./types";
import { isCoreResourceKind, RESOURCE_KINDS_INFO, type CoreResourceKind, type ResourceKind, type ResourceKindInfo } from "../kinds";
import { mailServerSource } from "./mail-server";
import { appBackupSource, appBackupSources } from "@/lib/app-extensions/registry";
import { externalDatabaseSource } from "./external-database";
import { deployVolumeSource, nasPathSource } from "./files";
import { managedDatabaseSource, polarisDatabaseSource } from "./databases";

const SOURCES: Readonly<Record<CoreResourceKind, BackupSource>> = {
    "polaris-database": polarisDatabaseSource,
    "managed-database": managedDatabaseSource,
    "external-database": externalDatabaseSource,
    "deploy-volume": deployVolumeSource,
    "mail-server": mailServerSource,
    "nas-path": nasPathSource
};

/**
 * What a kind reads as while the app that provides it is not installed.
 *
 * The protected resource and its copies stay, so reinstalling picks them up
 * again; until then nothing is discovered and a copy fails saying why.
 */
function unavailableSource(kind: ResourceKind): BackupSource {
    const reason = "The app this belongs to is not installed, so it cannot be copied until it is.";
    return {
        kind,
        discover: async () => [],
        resolveName: async () => null,
        produce: async () => {
            throw new Error(reason);
        }
    };
}

/** The source for a kind: core's own, or the one an installed app provides. */
export function sourceFor(kind: ResourceKind): BackupSource {
    return (isCoreResourceKind(kind) ? SOURCES[kind] : appSource(kind)) ?? unavailableSource(kind);
}

/** Every source, for the discovery pass that offers what could be protected. */
export function allSources(): readonly BackupSource[] {
    return [...Object.values(SOURCES), ...appSources()];
}

/** An app's source for a kind core does not own, when it describes the kind. */
function appSource(kind: string): BackupSource | null {
    const source = appBackupSource(kind);
    return source?.info && !isCoreResourceKind(kind) ? source : null;
}

/** The sources apps provide for kinds of their own, each describing its kind. */
function appSources(): BackupSource[] {
    return appBackupSources().filter((source) => source.info && !isCoreResourceKind(source.kind));
}

/** Whether a stored or asked-for kind is one this server can back up: Polaris's
 *  own, or one an app it carries provides. */
export function isKnownResourceKind(kind: string): boolean {
    return isCoreResourceKind(kind) || appSource(kind) !== null;
}

/** What a kind is and may do, in English for server-side sentences; null for
 *  one nothing here provides. */
export function resourceKindInfo(kind: string): ResourceKindInfo | null {
    if (isCoreResourceKind(kind)) return RESOURCE_KINDS_INFO[kind];
    const info = appSource(kind)?.info;
    if (!info) return null;
    const words = info.words("en-US");
    return {
        kind,
        label: words.label,
        summary: words.summary,
        canRestore: info.canRestore,
        supportsSourceLocal: info.supportsSourceLocal,
        discoverable: info.discoverable
    };
}

/**
 * An app's kind in the reader's language. Null for Polaris's own kinds, which
 * the screens word from core's catalog (`lib/backups/words`), and for a kind
 * nothing here provides.
 */
export function appResourceKindWords(kind: string, locale: Locale): ResourceKindWords | null {
    return appSource(kind)?.info?.words(locale) ?? null;
}

/** The kinds the apps provide, worded for the reader, for the console's type filter. */
export function appResourceKinds(locale: Locale): { value: string; label: string }[] {
    return appSources().map((source) => ({ value: source.kind, label: source.info!.words(locale).label }));
}
