/**
 * The word of the day and challenge boards: GET the board (or none yet) with the
 * streak, POST to open one's board, PUT a guess. The server holds the word and
 * allows one board per account per day.
 */

import { z } from "zod";
import { host } from "@polaris/app-host";
import { dayOf } from "../../../../lib/daily/day";
import * as http from "../../../../lib/party/http";
import * as daily from "../../../../lib/daily/word";
import { player } from "../../../../lib/party/player";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const challengeSchema = z.string().regex(/^[0-9A-Z]{10}$/);

const startSchema = z
    .object({ lang: z.enum(["en", "es"]), challenge: challengeSchema.optional() })
    .strict();

const guessSchema = z
    .object({
        challenge: challengeSchema.optional(),
        guess: z
            .string()
            .max(16)
            .transform((word) => word.trim().toLowerCase())
    })
    .strict();

type User = Exclude<Awaited<ReturnType<typeof player>>, Response>;

async function state(user: User, key: string) {
    const [attempt, streak, challenge, canSend] = await Promise.all([
        daily.attemptOf(user.id, key),
        daily.streakOf(user.id),
        daily.challengeOf(key),
        host.session.sessionCan(user, "chat.use")
    ]);
    const results = challenge && attempt?.over ? await daily.compare(user.id, key) : null;
    return { day: dayOf(Date.now()), attempt, streak, challenge, results, canSend };
}

export async function GET(request: Request): Promise<Response> {
    const user = await player(false);
    if (user instanceof Response) return user;
    const code = new URL(request.url).searchParams.get("challenge");
    if (code !== null && !challengeSchema.safeParse(code).success) return http.refuse("invalid");
    const found = await state(user, code ?? dayOf(Date.now()));
    return code && !found.challenge ? http.refuse("missing") : http.answer(found);
}

export async function POST(request: Request): Promise<Response> {
    const user = await player(false);
    if (user instanceof Response) return user;
    const body = await http.readBody(request, startSchema);
    if (!body) return http.refuse("invalid");
    if (!(await host.rateLimitService.rateLimit(`arcade-daily:start:${user.id}`, 30, 60_000)).ok)
        return http.refuse("limited");
    let lang = body.lang;
    if (body.challenge) {
        const challenge = await daily.challengeOf(body.challenge);
        if (!challenge) return http.refuse("missing");
        // A challenge is in the language it was set in
        lang = challenge.lang;
    }
    const key = body.challenge ?? dayOf(Date.now());
    await daily.startAttempt(user.id, key, lang);
    return http.answer(await state(user, key));
}

export async function PUT(request: Request): Promise<Response> {
    const user = await player(false);
    if (user instanceof Response) return user;
    const body = await http.readBody(request, guessSchema);
    if (!body) return http.refuse("invalid");
    if (!(await host.rateLimitService.rateLimit(`arcade-daily:guess:${user.id}`, 60, 60_000)).ok)
        return http.refuse("limited");
    const key = body.challenge ?? dayOf(Date.now());
    if ((await daily.guessAttempt(user.id, key, body.guess)) === "missing")
        return http.refuse("missing");
    // Anything else refused is answered with the board as it stands
    return http.answer(await state(user, key));
}
