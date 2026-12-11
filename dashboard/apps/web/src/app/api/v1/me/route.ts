/**
 * GET /api/v1/me - who an API key acts as, and what it may do.
 *
 * The smallest useful endpoint a key can call, and the one that answers "is my
 * key set up correctly" without the caller having to attempt a real operation
 * and guess at the failure. It requires no scope: holding a valid key is already
 * proof of the identity it reports.
 *
 * `instance.version` is the short commit the running build was made from (null
 * on a build with no stamp), so a client signed in to several instances can say
 * which one runs what. Only to a key holder: a build number handed to anyone is
 * a list of the fixes a deployment has not been updated past yet.
 */

import { prisma } from "@polaris/db";
import { requireApiKey } from "@/lib/api-key-auth";
import { withKeyUsage } from "@/lib/api-usage/recorder";
import { readerWords } from "@/lib/i18n/reader-words";

/** The short commit of the running build, or null when it carries none. */
function runningVersion(): string | null {
    const sha = (process.env.POLARIS_BUILD_SHA ?? "").trim();
    return sha ? sha.slice(0, 7) : null;
}

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withKeyUsage(async (request: Request): Promise<Response> => {
    const principal = await requireApiKey(request);
    if (principal instanceof Response) return principal;

    const user = await prisma.user.findUnique({
        where: { id: principal.userId },
        select: {
            id: true,
            name: true,
            firstName: true,
            lastName: true,
            secondLastName: true,
            email: true,
            username: true
        }
    });
    if (!user)
        return Response.json(
            { error: (await readerWords("api"))("errors.unauthorized") },
            { status: 401 }
        );

    return Response.json({
        user,
        key: { id: principal.keyId, scopes: principal.scopes },
        instance: { version: runningVersion() }
    });
});
