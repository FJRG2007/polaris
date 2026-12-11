/**
 * What exists here and is not being backed up yet.
 *
 * Loaded when somebody opens "Add resource" rather than with the console:
 * it asks every source to enumerate, which for game servers and deploy databases
 * is several queries, and nobody waiting for the table wants to pay for it.
 *
 * Admin-only. Node runtime for Prisma.
 */

import { apiAdmin } from "@/lib/api-session";
import { getLocale } from "@/lib/i18n/request";
import { appResourceKindWords, resourceKindInfo } from "@/lib/backups/sources/registry";
import { discoverUnprotected } from "@/lib/backups/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
    const user = await apiAdmin();
    if (user instanceof Response) return user;
    const [candidates, locale] = await Promise.all([discoverUnprotected(user.id), getLocale()]);
    // Polaris's own kinds go out in English and the dialog words them from the
    // catalog; a kind an app brings is worded here, from the app's catalogs.
    return Response.json({
        candidates: candidates.map((candidate) => {
            const words = appResourceKindWords(candidate.kind, locale) ?? resourceKindInfo(candidate.kind);
            return { ...candidate, kindLabel: words?.label ?? candidate.kind, summary: words?.summary ?? "" };
        })
    });
}
