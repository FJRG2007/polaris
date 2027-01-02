/** Whether a seat is still held, and its screen still there: GET, with its token. The host ends the match:
 *  DELETE, with the host's token. */

import { z } from "zod";
import * as http from "../../../../../lib/party/http";
import { codeSchema } from "../../../../../lib/party/schema";
import { closeMatch, touchSeat } from "../../../../../lib/party/match-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const bodySchema = z.object({ token: http.tokenSchema }).strict();

export async function GET(
    request: Request,
    { params }: { params: Promise<{ code: string }> }
): Promise<Response> {
    const code = codeSchema.safeParse((await params).code);
    const token = http.tokenSchema.safeParse(new URL(request.url).searchParams.get("token"));
    if (!code.success || !token.success) return http.refuse("invalid");
    return touchSeat(code.data, token.data) ? http.answer({ ok: true }) : http.refuse("missing");
}

export async function DELETE(
    request: Request,
    { params }: { params: Promise<{ code: string }> }
): Promise<Response> {
    const code = codeSchema.safeParse((await params).code);
    const body = await http.readBody(request, bodySchema);
    if (!code.success || !body) return http.refuse("invalid");
    return closeMatch(code.data, body.token) ? http.answer({ ok: true }) : http.refuse("missing");
}
