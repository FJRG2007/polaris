/**
 * DELETE /api/vscode/session - Polaris for VS Code signing itself out. The key
 * it presents revokes itself; only a key its own sign-in was handed can.
 */

import { endCliSignIn } from "@/lib/cli/sign-in";
import { recordAudit } from "@/lib/audit-service";
import { readerWords } from "@/lib/i18n/reader-words";
import { authenticateApiKey } from "@/lib/api-key-auth";
import { withKeyUsage } from "@/lib/api-usage/recorder";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const DELETE = withKeyUsage(async (request: Request): Promise<Response> => {
    const principal = await authenticateApiKey(request);
    // Already revoked, expired or never valid: there is nothing left to end, which
    // is what the editor wanted.
    if (!principal)
        return Response.json(
            { error: (await readerWords("api"))("errors.cliSignInInvalid") },
            { status: 401 }
        );

    const ended = await endCliSignIn(principal, "vscode");
    if (!ended) {
        return Response.json(
            { error: (await readerWords("api"))("errors.vscodeNotASignIn") },
            { status: 409 }
        );
    }
    await recordAudit({
        actorId: principal.userId,
        action: "account.vscode.signedOut",
        targetType: "apiKey",
        targetId: principal.keyId
    });
    return new Response(null, { status: 204 });
});
