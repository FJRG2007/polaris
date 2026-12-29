/**
 * A kept release image on its way from one server to another, staged here in between:
 * the same bytes, with nothing built and nothing pulled.
 *
 * Server-only.
 */

import { rm, stat } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { stagedPath } from "@/lib/deploy/staging";
import { createReadStream, createWriteStream } from "node:fs";
import { getPorts, type TargetRow } from "@/lib/deploy/runtime";

export interface StagedImage {
    readonly image: string;
    readonly archive: string;
    readonly bytes: number;
}

/** Take the image off a server into a staged archive, which the caller removes. Null
 *  when the server does not have it, or cannot hand it over. */
export async function stageImage(
    target: TargetRow,
    ownerId: string,
    image: string
): Promise<StagedImage | null> {
    const from = await getPorts(target, ownerId);
    const archive = await stagedPath(".tar.gz");
    try {
        if (!from.exportImage) return null;
        if (from.hasImage && !(await from.hasImage(image))) return null;
        await pipeline(await from.exportImage(image), createWriteStream(archive));
        return { image, archive, bytes: (await stat(archive)).size };
    } catch (error) {
        await rm(archive, { force: true }).catch(() => undefined);
        throw error;
    } finally {
        await from.dispose().catch(() => undefined);
    }
}

/** Whether a server has the image right now. */
export async function holdsImage(
    target: TargetRow,
    ownerId: string,
    image: string
): Promise<boolean> {
    const ports = await getPorts(target, ownerId);
    try {
        return (await ports.hasImage?.(image)) === true;
    } finally {
        await ports.dispose().catch(() => undefined);
    }
}

/** Have the image on both servers. False when the first one cannot give it. */
export async function copyImage(
    from: TargetRow,
    to: TargetRow,
    ownerId: string,
    image: string
): Promise<boolean> {
    if (await holdsImage(to, ownerId, image)) return true;
    const staged = await stageImage(from, ownerId, image);
    if (!staged) return false;
    try {
        const ports = await getPorts(to, ownerId);
        try {
            if (!ports.importImage) throw new Error("the server cannot load an image");
            await ports.importImage(createReadStream(staged.archive), staged.bytes);
            return true;
        } finally {
            await ports.dispose().catch(() => undefined);
        }
    } finally {
        await rm(staged.archive, { force: true }).catch(() => undefined);
    }
}
