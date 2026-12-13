/**
 * The Polaris extension asking for a statement that it runs in this browser
 * (lib/session-risk/extension). Proves itself with its connection token like
 * every other extension call; the statement lives five minutes and only counts
 * for the same account.
 */

import { bearerToken, readExtensionToken } from "@/lib/extension/sessions";
import { issueAttestation } from "@/lib/session-risk/extension";

// enigma:allow-unlimited-auth - the bearer token is a 256-bit connection secret,
// not something a person types; nothing here can be guessed a request at a time.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
    const principal = await readExtensionToken(bearerToken(request));
    if (!principal) return Response.json({ error: "connection-ended" }, { status: 401 });
    return Response.json(
        { attestation: issueAttestation(principal.userId, principal.id) },
        { headers: { "cache-control": "no-store" } }
    );
}
