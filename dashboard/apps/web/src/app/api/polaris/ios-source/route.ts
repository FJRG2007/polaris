/**
 * The newest iPhone app source, for SideStore and AltStore (`lib/ios-source.ts`).
 *
 * Unauthenticated: the phone app that reads it has no session, and it is a
 * public release of a public repository. 404 until a release carries one.
 */

import { loadEnv } from "@polaris/config";
import { iosSource } from "@/lib/ios-source";
import { publicLimit } from "@/lib/public-limit";
import { iosDownload } from "@/lib/app-releases";
import { isReleaseAsset } from "@/lib/extension-package";
import { IOS_SOURCE_ASSET, pickFile } from "@polaris/ui/account-downloads/app-releases";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
    const limited = await publicLimit("ios-source", 30);
    if (limited) return limited;
    const repo = loadEnv().POLARIS_REPO;
    const found = await iosDownload(repo);
    const file = found ? pickFile(found.files, [IOS_SOURCE_ASSET]) : null;
    if (!file || !isReleaseAsset(file.url, repo)) return new Response(null, { status: 404 });

    const body = await iosSource(file.url);
    if (!body) return new Response(null, { status: 502 });
    return new Response(body, {
        headers: {
            "content-type": "application/json; charset=utf-8",
            "cache-control": "public, max-age=300"
        }
    });
}
