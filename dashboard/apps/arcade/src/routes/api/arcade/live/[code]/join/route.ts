/** A seat in a real-time room, for an account that may play with others. */

import * as http from "../../../../../../lib/party/http";
import { joinRoom } from "../../../../../../lib/live/rooms";
import { player } from "../../../../../../lib/party/player";
import { joinSchema, roomCodeSchema } from "../../../../../../lib/live/schema";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** Tries a minute from one address, which keeps codes from being guessed. */
const JOINS_PER_MINUTE = 30;

export async function POST(
    request: Request,
    { params }: { params: Promise<{ code: string }> }
): Promise<Response> {
    const user = await player(true);
    if (user instanceof Response) return user;
    if (!(await http.addressAllows("live-join", JOINS_PER_MINUTE))) return http.refuse("limited");
    const code = roomCodeSchema.safeParse((await params).code);
    const body = await http.readBody(request, joinSchema);
    if (!code.success || !body) return http.refuse("invalid");
    const seat = joinRoom(code.data, user.id, user.name.slice(0, 24), body.hunter);
    return typeof seat === "string" ? http.refuse(seat) : http.answer(seat);
}
