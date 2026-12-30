/** The signed app itself, for the installer the manifest sent here. */

import { Readable } from "node:stream";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { publicLimit } from "@/lib/public-limit";
import { downloadTicketHeaders } from "@/lib/download-ticket";
import { readLink } from "@/lib/ios-install/tokens";
import { readAccount } from "@/lib/ios-install/account";
import { associatedHosts } from "@/lib/ios-install/domains";
import { iosRelease, signedPath } from "@/lib/ios-install/signer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
    const limited = await publicLimit("ios-ipa", 30);
    if (limited) return limited;
    if (!readLink(new URL(request.url).searchParams.get("t"), "install")) return new Response(null, { status: 403 });
    const [account, release] = await Promise.all([readAccount(), iosRelease()]);
    if (!account || !release) return new Response(null, { status: 404 });
    const path = signedPath(account, release, await associatedHosts());
    const file = await stat(path).catch(() => null);
    if (!file) return new Response(null, { status: 404 });
    return new Response(Readable.toWeb(createReadStream(path)) as ReadableStream, {
        headers: {
            ...downloadTicketHeaders(request),
            "content-type": "application/octet-stream",
            "content-length": String(file.size),
            "content-disposition": 'attachment; filename="polaris.ipa"',
            "cache-control": "no-store"
        }
    });
}
