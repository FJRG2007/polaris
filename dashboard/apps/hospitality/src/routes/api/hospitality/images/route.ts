/**
 * Pictures of products and categories. POST takes one picture the crop dialog
 * already cut square and re-encoded (WebP), and answers with the address the
 * product keeps; GET serves it back.
 *
 * Written through the placement every upload in Polaris uses, so a venue with
 * a NAS puts its pictures there with nothing to wire. The address carries the
 * storage it landed on and a random id, never a path, so a GET cannot be
 * pointed at any other file. A picture never changes once written (a new one
 * gets a new id), so it is cached for a year.
 */

import { randomUUID } from "node:crypto";
import { host } from "@polaris/app-host";
import { sniffImage } from "../../../../model/image";
import { PICTURE_LOCAL_FOLDER, PICTURE_ROOT, picturePath, readPicture } from "../../../../lib/pictures";
import { own } from "../../../../lib/own-permission";

const { placeFile, resolveTargetChoice } = host.storageTarget;

/** A 512 px WebP is well under this; anything larger did not come from the cropper. */
const MAX_BYTES = 2 * 1024 * 1024;

export async function POST(request: Request): Promise<Response> {
    try {
        await host.session.requirePermission(own("hospitality.menu.write"));
    } catch {
        return Response.json({ error: "forbidden" }, { status: 403 });
    }
    const declared = Number(request.headers.get("content-length") ?? 0);
    if (declared > MAX_BYTES) return Response.json({ error: "tooLarge" }, { status: 413 });
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (bytes.length === 0 || bytes.length > MAX_BYTES) return Response.json({ error: "tooLarge" }, { status: 413 });
    const mime = sniffImage(bytes);
    if (!mime) return Response.json({ error: "notImage" }, { status: 415 });
    const id = randomUUID();
    try {
        const placed = await placeFile({
            target: await resolveTargetChoice(null),
            localFolder: PICTURE_LOCAL_FOLDER,
            folder: PICTURE_ROOT,
            path: picturePath(id),
            bytes,
            mime,
            what: "menu picture"
        });
        return Response.json({ url: `/api/hospitality/images?i=${encodeURIComponent(`${placed.targetId}:${id}`)}` });
    } catch (error) {
        console.error("hospitality: a menu picture could not be stored:", error);
        return Response.json({ error: "storage" }, { status: 503 });
    }
}

export async function GET(request: Request): Promise<Response> {
    try {
        await host.session.requirePermission(own("hospitality.menu.read"));
    } catch {
        return new Response(null, { status: 401 });
    }
    const picture = await readPicture(new URL(request.url).searchParams.get("i") ?? "");
    if (!picture) return new Response(null, { status: 404 });
    return new Response(new Uint8Array(picture.bytes), {
        headers: {
            "content-type": picture.type,
            "cache-control": "private, max-age=31536000, immutable",
            "x-content-type-options": "nosniff"
        }
    });
}
