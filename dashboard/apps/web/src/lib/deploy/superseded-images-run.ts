/**
 * Reading and removing the superseded Polaris releases on this machine - the
 * side of `superseded-images` that talks to the daemon.
 *
 * Nothing here runs by itself. `supersededImagesPlan` is what the screen shows
 * before anything happens, and `removeSupersededImages` is behind a button: it
 * reads the machine again and removes only what the rule still selects, so a
 * stale list on a screen can never widen what is removed. Images go one named
 * reference at a time through the daemon's allowlist, never forced.
 *
 * Server-only.
 */

import { HostdClient } from "@polaris/hostd-client";
import { LOCAL_MACHINE, withImagePrune } from "@/lib/deploy/image-store-lock";
import {
    selectSupersededImages,
    supersededBytes,
    type DfImageRecord,
    type SupersededImage
} from "@/lib/deploy/superseded-images";

export interface SupersededPlan {
    readonly images: readonly SupersededImage[];
    readonly bytes: number;
}

async function read(daemon: HostdClient, path: string): Promise<unknown | null> {
    const reply = await daemon.dockerRequest("GET", path).catch(() => null);
    if (!reply || reply.status !== 200) return null;
    try {
        return JSON.parse(reply.body) as unknown;
    } catch {
        return null;
    }
}

/** Null - never an empty plan - when the machine would not say, so "nothing to
 *  remove" is never claimed about a machine that did not answer. */
export async function supersededImagesPlan(): Promise<SupersededPlan | null> {
    const daemon = new HostdClient();
    const [df, containers] = await Promise.all([
        read(daemon, "/system/df"),
        read(daemon, "/containers/json?all=1")
    ]);
    const listed = (df as { Images?: unknown } | null)?.Images;
    if (!Array.isArray(listed) || !Array.isArray(containers)) return null;

    const images: DfImageRecord[] = [];
    for (const row of listed as Record<string, unknown>[]) {
        if (typeof row?.Id !== "string") continue;
        images.push({
            id: row.Id,
            tags: Array.isArray(row.RepoTags)
                ? row.RepoTags.filter((tag): tag is string => typeof tag === "string")
                : [],
            created: typeof row.Created === "number" ? row.Created : 0,
            size: typeof row.Size === "number" ? row.Size : 0
        });
    }
    const inUse = new Set<string>();
    for (const row of containers as Record<string, unknown>[]) {
        if (typeof row?.ImageID === "string") inUse.add(row.ImageID);
    }
    const chosen = selectSupersededImages(images, inUse, Date.now());
    return { images: chosen, bytes: supersededBytes(chosen) };
}

/** What a removal did: how many images went, how many stayed because the daemon
 *  refused, and the bytes of the ones that went. */
export interface SupersededRemoval {
    readonly removed: number;
    readonly refused: number;
    readonly bytes: number;
}

/**
 * Remove what the rule selects now. Never while something is being pulled or
 * built here (`ImageStoreBusy` is thrown to the caller). A 409 - a container
 * attached since the read - is a refusal, not an error: the image stays.
 */
export async function removeSupersededImages(): Promise<SupersededRemoval | null> {
    return withImagePrune(
        LOCAL_MACHINE,
        async () => {
            const plan = await supersededImagesPlan();
            if (!plan) return null;
            const daemon = new HostdClient();
            let removed = 0;
            let refused = 0;
            let bytes = 0;
            for (const image of plan.images) {
                let gone = true;
                for (const tag of image.tags) {
                    const reply = await daemon
                        .dockerRequest("DELETE", `/images/${tag}`)
                        .catch(() => null);
                    if (!reply || reply.status < 200 || reply.status >= 300) gone = false;
                }
                if (gone) {
                    removed += 1;
                    bytes += image.size;
                } else refused += 1;
            }
            return { removed, refused, bytes };
        },
        { whenIdle: true }
    );
}
