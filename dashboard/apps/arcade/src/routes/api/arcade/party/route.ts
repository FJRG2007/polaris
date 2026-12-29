/** Opens a match to be played across devices: POST. Only somebody signed in who
 *  may play with others. */

import { z } from "zod";
import { host } from "@polaris/app-host";
import * as http from "../../../../lib/party/http";
import { isRaceKind, parseRaceRules } from "../../../../lib/party/race/rules";
import { player } from "../../../../lib/party/player";
import { ownedQuiz } from "../../../../lib/party/quiz-store";
import { openMatch } from "../../../../lib/party/match-store";
import { guestsAllowed, readGuestPolicy } from "../../../../lib/guest-policy";
import { nicknameSchema, PARTY_KINDS, type Quiz } from "../../../../lib/party/schema";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const bodySchema = z
    .object({
        kind: z.enum(PARTY_KINDS),
        quizId: z.string().uuid().optional(),
        /** The opener plays on this device too, rather than only showing the game. */
        play: z.boolean(),
        guests: z.boolean(),
        /** A race game's house rules, checked against its own below. */
        rules: z.record(z.string(), z.unknown()).optional()
    })
    .strict();

export async function POST(request: Request): Promise<Response> {
    const user = await player(true);
    if (user instanceof Response) return user;
    const body = await http.readBody(request, bodySchema);
    if (!body) return http.refuse("invalid");
    const rules = isRaceKind(body.kind)
        ? parseRaceRules(body.kind, body.rules ?? {})
        : undefined;
    if (rules === null || (body.rules && !rules)) return http.refuse("invalid");
    const key = `arcade-party:open:${user.id}`;
    if (!(await host.rateLimitService.rateLimit(key, 20, 10 * 60_000)).ok)
        return http.refuse("limited");
    let quiz: Quiz | null = null;
    if (body.kind === "quiz") {
        quiz = body.quizId ? await ownedQuiz(user.id, body.quizId) : null;
        if (!quiz) return http.refuse("missing");
    }
    const name = nicknameSchema.safeParse(user.name.slice(0, 20));
    const opened = openMatch({
        kind: body.kind,
        ownerId: user.id,
        quiz,
        guests: guestsAllowed(await readGuestPolicy(), body.guests),
        playAs: body.play ? (name.success ? name.data : "1") : null,
        rules
    });
    return opened ? http.answer(opened) : http.refuse("full");
}
