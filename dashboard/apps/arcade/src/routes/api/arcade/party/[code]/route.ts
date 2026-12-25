/** The host ends a match: DELETE, with the host's token. */

import { z } from "zod";
import * as http from "../../../../../lib/party/http";
import { codeSchema } from "../../../../../lib/party/schema";
import { closeMatch } from "../../../../../lib/party/match-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const bodySchema = z.object({ token: http.tokenSchema }).strict();

export async function DELETE(
    request: Request,
    { params }: { params: Promise<{ code: string }> }
): Promise<Response> {
    const code = codeSchema.safeParse((await params).code);
    const body = await http.readBody(request, bodySchema);
    if (!code.success || !body) return http.refuse("invalid");
    return closeMatch(code.data, body.token) ? http.answer({ ok: true }) : http.refuse("missing");
}
