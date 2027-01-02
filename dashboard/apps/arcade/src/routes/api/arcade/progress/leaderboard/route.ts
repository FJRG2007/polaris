/** A game's rankings among the people the reader can see: GET, by cursor, with
 *  whether the reader is listed and may challenge somebody. */

import { z } from "zod";
import { host } from "@polaris/app-host";
import { player } from "../../../../../lib/party/player";
import { isShared } from "../../../../../lib/progress/read";
import { PARTY_KINDS } from "../../../../../lib/party/schema";
import { answer, refuse } from "../../../../../lib/party/http";
import { CURSOR, leaderboard } from "../../../../../lib/progress/leaderboard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const querySchema = z
    .object({
        game: z.enum(PARTY_KINDS),
        span: z.enum(["today", "all"]).default("all"),
        cursor: z.string().regex(CURSOR).optional()
    })
    .strict();

export async function GET(request: Request): Promise<Response> {
    const user = await player(false);
    if (user instanceof Response) return user;
    const query = querySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
    if (!query.success) return refuse("invalid");
    const { game, span, cursor } = query.data;
    const [board, shared, chat, calls] = await Promise.all([
        leaderboard(user.id, game, cursor ?? null, span),
        isShared(user.id),
        host.session.sessionCan(user, "chat.use"),
        host.session.sessionCan(user, "arcade.calls")
    ]);
    // The word is played apart; any other challenge is a match played together,
    // and a quiz needs its questions chosen first
    const canChallenge = chat && (game === "word" || (calls && game !== "quiz"));
    return answer({ ...board, shared, canChallenge });
}
