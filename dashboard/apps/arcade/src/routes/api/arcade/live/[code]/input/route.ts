/** What one player wants to do: POST with the seat's token. DELETE leaves. */

import { z } from "zod";
import * as http from "../../../../../../lib/party/http";
import { inputRoom, leaveRoom } from "../../../../../../lib/live/rooms";
import { inputSchema, roomCodeSchema } from "../../../../../../lib/live/schema";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const MAX_BYTES = 256;

export async function POST(
    request: Request,
    { params }: { params: Promise<{ code: string }> }
): Promise<Response> {
    const code = roomCodeSchema.safeParse((await params).code);
    const body = await http.readBody(request, inputSchema, MAX_BYTES);
    if (!code.success || !body) return http.refuse("invalid");
    const { token, seq, ...input } = body;
    const done = inputRoom(code.data, token, seq, input);
    return done === "ok" ? http.answer({ ok: true }) : http.refuse(done);
}

export async function DELETE(
    request: Request,
    { params }: { params: Promise<{ code: string }> }
): Promise<Response> {
    const code = roomCodeSchema.safeParse((await params).code);
    const body = await http.readBody(request, z.object({ token: http.tokenSchema }).strict());
    if (!code.success || !body) return http.refuse("invalid");
    return leaveRoom(code.data, body.token) ? http.answer({ ok: true }) : http.refuse("missing");
}
