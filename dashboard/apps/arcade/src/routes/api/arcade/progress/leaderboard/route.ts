/** A game's leaderboard among the people the reader can see: GET, by cursor. */

import { z } from "zod";
import { player } from "../../../../../lib/party/player";
import { PARTY_KINDS } from "../../../../../lib/party/schema";
import { answer, refuse } from "../../../../../lib/party/http";
import { leaderboard } from "../../../../../lib/progress/leaderboard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const querySchema = z
    .object({
        game: z.enum(PARTY_KINDS),
        cursor: z
            .string()
            .regex(/^\d{1,9}:[0-9a-f-]{36}$/)
            .optional()
    })
    .strict();

export async function GET(request: Request): Promise<Response> {
    const user = await player(false);
    if (user instanceof Response) return user;
    const query = querySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
    if (!query.success) return refuse("invalid");
    const [xp, userId] = query.data.cursor?.split(":") ?? [];
    const cursor = userId ? { xp: Number(xp), userId } : null;
    return answer(await leaderboard(user.id, query.data.game, cursor));
}
