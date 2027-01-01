/**
 * The manifest an `itms-services` link points at. The installer has no session,
 * so the link carries a short-lived token made for the member who asked.
 */

import { publicLimit } from "@/lib/public-limit";
import { readLink } from "@/lib/ios-install/tokens";
import { iosRelease } from "@/lib/ios-install/signer";
import { readAccount } from "@/lib/ios-install/account";
import { installOrigin } from "@/lib/ios-install/origin";
import { installManifest } from "@/lib/ios-install/apple-files";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
    const limited = await publicLimit("ios-manifest", 30);
    if (limited) return limited;
    const token = new URL(request.url).searchParams.get("t");
    if (!token || !readLink(token, "install")) return new Response(null, { status: 403 });
    const [account, release, origin] = await Promise.all([readAccount(), iosRelease(), installOrigin(request)]);
    if (!account?.bundleIdentifier || !release || !origin) return new Response(null, { status: 404 });
    const manifest = installManifest({
        ipaUrl: `${origin}/api/mobile/ios/ipa?t=${encodeURIComponent(token)}`,
        bundleIdentifier: account.bundleIdentifier,
        version: release.version,
        // i18n-ignore the app's name
        title: "Polaris"
    });
    return new Response(manifest, {
        headers: { "content-type": "application/xml; charset=utf-8", "cache-control": "no-store" }
    });
}
