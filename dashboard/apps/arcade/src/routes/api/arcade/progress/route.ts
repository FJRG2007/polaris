/**
 * The reader's own progress (`?game=`, `?levels=memory` for the stars of each level, or
 * `?recent=` seconds for what was just unlocked),
 * and whether the leaderboards show them (PUT). No route takes a result: only
 * the server's own matches write progress.
 */

import { z } from "zod";
import { host } from "@polaris/app-host";
import { player } from "../../../../lib/party/player";
import { PARTY_KINDS } from "../../../../lib/party/schema";
import { answer, readBody, refuse } from "../../../../lib/party/http";
import { levelStarsOf } from "../../../../lib/progress/level-stars";
import { progressOf, setShared, unlockedSince } from "../../../../lib/progress/read";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const querySchema = z
    .object({
        game: z.enum(PARTY_KINDS).optional(),
        recent: z.coerce.number().int().min(1).max(3600).optional(),
        levels: z.literal("memory").optional()
    })
    .strict();
const bodySchema = z.object({ shared: z.boolean() }).strict();

export async function GET(request: Request): Promise<Response> {
    const user = await player(false);
    if (user instanceof Response) return user;
    const query = querySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
    if (!query.success) return refuse("invalid");
    const { game, recent, levels } = query.data;
    if (levels) return answer({ stars: await levelStarsOf(user.id) });
    const locale = await host.i18nLocaleService.getUserLocale(user.id);
    if (recent) {
        const since = new Date(Date.now() - recent * 1000);
        return answer({ unlocked: await unlockedSince(user.id, since, locale) });
    }
    return answer(await progressOf(user.id, game ?? null, locale));
}

export async function PUT(request: Request): Promise<Response> {
    const user = await player(false);
    if (user instanceof Response) return user;
    if (!(await host.rateLimitService.rateLimit(`arcade-progress:${user.id}`, 30, 60_000)).ok)
        return refuse("limited");
    const body = await readBody(request, bodySchema);
    if (!body) return refuse("invalid");
    await setShared(user.id, body.shared);
    return answer({ shared: body.shared });
}
