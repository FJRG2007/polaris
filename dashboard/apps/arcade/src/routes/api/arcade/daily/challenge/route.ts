/** Sets a new word to dare others with: POST, answering its code. */

import { z } from "zod";
import { host } from "@polaris/app-host";
import * as http from "../../../../../lib/party/http";
import { player } from "../../../../../lib/party/player";
import { createChallenge } from "../../../../../lib/daily/word";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bodySchema = z.object({ lang: z.enum(["en", "es"]) }).strict();

export async function POST(request: Request): Promise<Response> {
    const user = await player(false);
    if (user instanceof Response) return user;
    if (!(await host.session.sessionCan(user, "chat.use"))) return http.refuse("denied");
    const body = await http.readBody(request, bodySchema);
    if (!body) return http.refuse("invalid");
    const limit = await host.rateLimitService.rateLimit(
        `arcade-daily:challenge:${user.id}`,
        20,
        10 * 60_000
    );
    if (!limit.ok) return http.refuse("limited");
    return http.answer({ code: await createChallenge(user.id, body.lang) });
}
