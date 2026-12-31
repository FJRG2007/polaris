/**
 * `/.well-known/apple-app-site-association`: lets the iPhone app signed with
 * this Polaris's Apple Developer account use this host's passkeys
 * (lib/ios-install/domains). Public by design - it names a team and an app
 * identifier, both readable from the signed app. Answered without a redirect.
 */

import { readAccount } from "@/lib/ios-install/account";
import { associationFile } from "@/lib/ios-install/domains";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
    const account = await readAccount();
    if (!account?.teamId || !account.bundleIdentifier) return new Response(null, { status: 404 });
    return Response.json(associationFile(account.teamId, account.bundleIdentifier), {
        headers: { "Cache-Control": "public, max-age=3600" }
    });
}
