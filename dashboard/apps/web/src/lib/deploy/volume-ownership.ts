/**
 * Whose a volume on this machine is.
 *
 * The same kind of thing used to be labelled two ways: a volume created for
 * Polaris's stack carries the project label `polaris` and read "Created by
 * polaris", while one an older install or the installer made without labels read
 * "Polaris has no record of this one" - for the database's own data. Ownership
 * is decided here, once, from every signal there is, and the screen only
 * translates the answer.
 *
 * Order matters: Polaris's own footprint first (exact project, a known volume
 * key, or - last - being held by one of its containers), then an application's
 * or a managed database's, then a leftover of a removed app, then unknown.
 * Pure.
 */

import { isOwnProject } from "@/lib/polaris-parts";

/** What a part of Polaris's own storage is for. The screen has a sentence for
 *  each; anything this file has not been told about falls under `other`. */
export type OwnPart =
    | "database"
    | "files"
    | "edge"
    | "edgeGuard"
    | "hostd"
    | "calls"
    | "minecraft"
    | "gateway"
    | "other";

/**
 * The named volumes of the stack's service file, by the key it declares them
 * under. A test reads that file and fails when one is missing here.
 */
export const OWN_VOLUME_PARTS: Readonly<Record<string, OwnPart>> = {
    "polaris-postgres": "database",
    "polaris-run": "hostd",
    "polaris-hostd-cache": "hostd",
    "polaris-hostip": "hostd",
    "polaris-data": "files",
    "polaris-caddy-data": "edge",
    "polaris-caddy-config": "edge",
    "polaris-traefik": "edge",
    "polaris-traefik-dynamic": "edge",
    "polaris-traefik-log": "edge",
    "polaris-edge-intel": "edgeGuard",
    "polaris-mc-routes": "minecraft",
    "polaris-call-keys": "calls",
    "polaris-desktop-gateway": "gateway"
};

/** The volume key behind a name: the project prefixes it (`polaris_polaris-data`),
 *  the installer and older installs did not. */
export function ownVolumeKey(name: string, declaredKey: string | null): string | null {
    for (const candidate of [declaredKey, name, name.replace(/^polaris_/, "")]) {
        if (candidate && Object.hasOwn(OWN_VOLUME_PARTS, candidate)) return candidate;
    }
    return null;
}

export type VolumeKind = "polaris" | "app" | "database" | "removedApp" | "unknown";

export interface VolumeOwnershipInput {
    readonly name: string;
    /** The volume's project label. */
    readonly project: string | null;
    /** The volume's declared-key label. */
    readonly declaredKey: string | null;
    /** The projects of the containers that hold it. */
    readonly holderProjects: readonly (string | null)[];
    /** Polaris holds a record, or a known application's project, owns it. */
    readonly appKnown: boolean;
    readonly databaseKnown: boolean;
    /** Its project is an application's and that application is gone. */
    readonly leftByRemovedApp: boolean;
}

export interface VolumeOwnership {
    readonly kind: VolumeKind;
    /** Set for `polaris`: which part of Polaris it serves. */
    readonly part: OwnPart | null;
}

export function classifyVolume(input: VolumeOwnershipInput): VolumeOwnership {
    const key = ownVolumeKey(input.name, input.declaredKey);
    if (isOwnProject(input.project) || key !== null) {
        return { kind: "polaris", part: key ? (OWN_VOLUME_PARTS[key] ?? "other") : "other" };
    }
    if (input.appKnown) return { kind: "app", part: null };
    if (input.databaseKnown) return { kind: "database", part: null };
    if (input.holderProjects.some((project) => isOwnProject(project))) {
        return { kind: "polaris", part: "other" };
    }
    if (input.leftByRemovedApp) return { kind: "removedApp", part: null };
    return { kind: "unknown", part: null };
}
