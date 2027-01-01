/** Opens a match to be played across devices: POST. Only somebody signed in who
 *  may play with others. */

import { z } from "zod";
import { host } from "@polaris/app-host";
import * as http from "../../../../lib/party/http";
import { player } from "../../../../lib/party/player";
import { ownedQuiz } from "../../../../lib/party/quiz-store";
import { readyQuiz } from "../../../../lib/party/trivia/bank/ready-made";
import { readySchema } from "../../../../lib/party/trivia/ready-options";
import { isAsking } from "../../../../lib/party/engine";
import { openMatch } from "../../../../lib/party/match-store";
import { parseRules } from "../../../../lib/party/house-rules";
import { guestsAllowed, readGuestPolicy } from "../../../../lib/guest-policy";
import { matchRooms } from "../../../../lib/party/rooms";
import { levelStarsOf } from "../../../../lib/progress/level-stars";
import { LEVEL_COUNT, levelOpen } from "../../../../lib/party/memory/levels";
import { playersNeeded } from "../../../../lib/party/trivia/options";
import {
    colorWishSchema,
    MAX_LOCAL_PLAYERS,
    nicknameSchema,
    PARTY_KINDS,
    type Quiz
} from "../../../../lib/party/schema";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const bodySchema = z
    .object({
        kind: z.enum(PARTY_KINDS),
        quizId: z.string().uuid().optional(),
        /** A quiz made from the built-in questions, in place of one's own. */
        ready: readySchema.optional(),
        /** The opener plays on this device too, rather than only showing the game. */
        play: z.boolean(),
        guests: z.boolean(),
        /** One person against the computer, which holds every other seat. */
        computer: z
            .object({ level: z.enum(["easy", "hard"]), name: z.string().trim().min(1).max(30) })
            .strict()
            .optional(),
        /** A level of the Twin cards path, played alone under its own rules. */
        level: z.number().int().min(1).max(LEVEL_COUNT).optional(),
        /** A sudoku played alone, held here so it counts towards progress. */
        solo: z.literal(true).optional(),
        /** The color the opener plays; checked against the game's own at the seat. */
        color: colorWishSchema.optional(),
        /** The house rules, checked against the game's own below. */
        rules: z.record(z.string(), z.unknown()).optional(),
        /** The language of the trivia wheel's built-in questions. */
        locale: z.string().max(16).optional(),
        /** The trivia wheel passed around one device. */
        names: z
            .array(nicknameSchema)
            .min(1)
            .max(MAX_LOCAL_PLAYERS)
            .refine((all) => new Set(all.map((n) => n.toLocaleLowerCase())).size === all.length)
            .optional()
    })
    .strict();

export async function POST(request: Request): Promise<Response> {
    const user = await player(false);
    if (user instanceof Response) return user;
    const body = await http.readBody(request, bodySchema);
    if (!body || (body.names && body.kind !== "trivia")) return http.refuse("invalid");
    if (body.ready && (body.kind !== "quiz" || body.quizId)) return http.refuse("invalid");
    // Playing with others needs its own permission; one device and the computer
    // are nobody else
    const { level } = body;
    if (
        level !== undefined &&
        (body.kind !== "memory" || !body.play || body.computer || body.names || body.quizId)
    )
        return http.refuse("invalid");
    if (
        body.solo &&
        (body.kind !== "sudoku" || !body.play || body.computer || body.names || body.quizId)
    )
        return http.refuse("invalid");
    const alone =
        level !== undefined ||
        body.solo === true ||
        (body.computer !== undefined && !isAsking(body.kind));
    if (!body.names && !alone && !(await host.session.sessionCan(user, "arcade.calls")))
        return http.refuse("denied");
    // A level sets its own rules, whatever was sent
    const sent =
        level !== undefined
            ? { players: 1 }
            : { ...body.rules, ...(body.solo ? { players: 1 } : {}) };
    const rules = parseRules(body.kind, sent);
    if (!rules) return http.refuse("invalid");
    // Levels are short and opened one after another, so they count apart
    const key = `arcade-party:${level === undefined ? "open" : "level"}:${user.id}`;
    const limit = level === undefined ? 20 : 90;
    if (!(await host.rateLimitService.rateLimit(key, limit, 10 * 60_000)).ok)
        return http.refuse("limited");
    if (level !== undefined && !levelOpen(await levelStarsOf(user.id), level))
        return http.refuse("locked");
    let quiz: Quiz | null = null;
    // The wheel has its own questions; a quiz of the host's adds a slice to it
    if (body.kind === "quiz" || (body.kind === "trivia" && body.quizId)) {
        quiz = body.ready
            ? readyQuiz(body.locale, body.ready)
            : body.quizId
              ? await ownedQuiz(user.id, body.quizId)
              : null;
        if (quiz && quiz.questions.length === 0) quiz = null;
        if (!quiz) return http.refuse("missing");
    }
    if (body.names && body.names.length < playersNeeded(rules)) return http.refuse("invalid");
    const name = nicknameSchema.safeParse(user.name.slice(0, 20));
    const opened = openMatch({
        kind: body.kind,
        ownerId: user.id,
        quiz,
        guests: !body.names && !alone && guestsAllowed(await readGuestPolicy(), body.guests),
        locale: body.locale,
        names: body.names,
        color: body.color,
        playAs: body.play || alone ? (name.success ? name.data : "1") : null,
        rooms: alone ? undefined : matchRooms,
        computer: alone ? body.computer : undefined,
        level,
        rules
    });
    return opened ? http.answer(opened) : http.refuse("full");
}
