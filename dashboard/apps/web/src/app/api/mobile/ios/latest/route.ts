/**
 * The iPhone version this Polaris installs, for the app's own update check
 * (`mobile/ios/Polaris/UpdateCheck.swift`). No session: the answer is a public
 * release's number, and only once an Apple account is entered.
 */

import { publicLimit } from "@/lib/public-limit";
import { iosRelease } from "@/lib/ios-install/signer";
import { readAccount } from "@/lib/ios-install/account";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
    const limited = await publicLimit("ios-latest", 30);
    if (limited) return limited;
    if (!(await readAccount())) return new Response(null, { status: 404 });
    const release = await iosRelease();
    if (!release) return new Response(null, { status: 404 });
    return Response.json({ version: release.version }, { headers: { "cache-control": "public, max-age=300" } });
}
