/** One action of a player or the host: POST, with the seat's token. */

import { z } from "zod";
import * as http from "../../../../../../lib/party/http";
import { actInMatch } from "../../../../../../lib/party/match-store";
import { actionSchema, codeSchema } from "../../../../../../lib/party/schema";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const bodySchema = z.object({ token: http.tokenSchema, action: actionSchema }).strict();

export async function POST(
    request: Request,
    { params }: { params: Promise<{ code: string }> }
): Promise<Response> {
    const code = codeSchema.safeParse((await params).code);
    // A finished drawing is the largest thing a player sends
    const body = await http.readBody(request, bodySchema, 150_000);
    if (!code.success || !body) return http.refuse("invalid");
    const done = actInMatch(code.data, body.token, body.action);
    return done === "ok" ? http.answer({ ok: true }) : http.refuse(done);
}
