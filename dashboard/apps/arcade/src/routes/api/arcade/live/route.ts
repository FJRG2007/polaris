/** Opens a room of a real-time game. Accounts that may play with others only. */

import * as http from "../../../../lib/party/http";
import { createRoom } from "../../../../lib/live/rooms";
import { player } from "../../../../lib/party/player";
import { createSchema } from "../../../../lib/live/schema";
import { parseLiveOptions } from "../../../../lib/live/options";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const OPENS_PER_MINUTE = 10;

export async function POST(request: Request): Promise<Response> {
    const user = await player(true);
    if (user instanceof Response) return user;
    if (!(await http.addressAllows("live-open", OPENS_PER_MINUTE))) return http.refuse("limited");
    const body = await http.readBody(request, createSchema);
    const rules = body && parseLiveOptions(body.kind, body.rules);
    if (!body || !rules) return http.refuse("invalid");
    const made = createRoom({ kind: body.kind, ownerId: user.id, rules });
    return typeof made === "string" ? http.refuse(made) : http.answer(made);
}
