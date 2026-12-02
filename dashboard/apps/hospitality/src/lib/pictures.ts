/**
 * Reading a menu picture back from where the image route stored it. The key
 * is `<storage target>:<uuid>`, never a path, so nothing can be pointed at any
 * other file. Shared by the signed-in image route and the guest menu's.
 *
 * Server-only.
 */

import { host } from "@polaris/app-host";
import { sniffImage } from "../model/image";

export const PICTURE_ROOT = "polaris/hospitality/images";
export const PICTURE_LOCAL_FOLDER = "hospitality";
const KEY = /^([a-z0-9-]{1,64}):([0-9a-f-]{36})$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function picturePath(id: string): string {
    return `${PICTURE_ROOT}/${id}.img`;
}

/** The picture behind a key with its type, or null when the key is malformed or names nothing. */
export async function readPicture(key: string): Promise<{ bytes: Buffer; type: string } | null> {
    const match = KEY.exec(key);
    const targetId = match?.[1];
    const id = match?.[2];
    if (!targetId || !id || !UUID.test(id)) return null;
    let driver: Awaited<ReturnType<typeof host.storageTarget.driverForTarget>> | null = null;
    try {
        driver = await host.storageTarget.driverForTarget(targetId, PICTURE_LOCAL_FOLDER);
        const stream = await driver.readStream(picturePath(id));
        const chunks: Uint8Array[] = [];
        for await (const chunk of stream as unknown as AsyncIterable<Uint8Array>) chunks.push(chunk);
        const bytes = Buffer.concat(chunks);
        return { bytes, type: sniffImage(bytes) ?? "application/octet-stream" };
    } catch (error) {
        console.error(`hospitality: could not read menu picture ${id} from ${targetId}:`, error);
        return null;
    } finally {
        await driver?.dispose?.().catch(() => undefined);
    }
}
