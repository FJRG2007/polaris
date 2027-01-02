/**
 * Takes a seat by the code a screen shows: POST. Open to somebody without an
 * account where the host allowed it; the code and the seat's token are then the
 * whole of what they can reach. Limited per address, wrong codes harder.
 */

import { isAsking } from "../../../../../../lib/party/engine";
import { z } from "zod";
import { host } from "@polaris/app-host";
import * as http from "../../../../../../lib/party/http";
import { player } from "../../../../../../lib/party/player";
import { codeSchema, nicknameSchema } from "../../../../../../lib/party/schema";
import { joinByCode, matchInfo, seatOf } from "../../../../../../lib/party/match-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const bodySchema = z.object({ name: nicknameSchema }).strict();

/** Joins a minute from one address: a classroom shares one. */
const JOINS = 120;
const MISSES = 20;

async function signedIn(): Promise<string | undefined> {
    const user = await player(false).catch(() => null);
    return !user || user instanceof Response ? undefined : user.id;
}

/** Whether joining this match needs an account the reader is not signed in
 *  with: GET, so the join screen sends them to sign in before they type. */
export async function GET(
    _request: Request,
    { params }: { params: Promise<{ code: string }> }
): Promise<Response> {
    const code = codeSchema.safeParse((await params).code);
    const info = code.success ? matchInfo(code.data) : null;
    const user = await host.session.requireUser().catch(() => null);
    // A signed-in reader plays under their own name: nothing to type
    const own = user ? nicknameSchema.safeParse(user.name.slice(0, 20)) : null;
    const name = own?.success ? own.data : null;
    // The seat this account already holds, so it comes back from any device
    const userId = user && code.success ? await signedIn() : undefined;
    const token = userId && code.success ? seatOf(code.data, userId) : null;
    const held = token ? { token } : {};
    if (!info || info.guests) return http.answer({ signIn: false, name, ...held });
    return http.answer({ signIn: !user, name, ...held });
}

export async function POST(
    request: Request,
    { params }: { params: Promise<{ code: string }> }
): Promise<Response> {
    if (!(await http.addressAllows("join", JOINS))) return http.refuse("limited");
    const code = codeSchema.safeParse((await params).code);
    const body = await http.readBody(request, bodySchema);
    if (!code.success || !body) return http.refuse("invalid");
    const info = matchInfo(code.data);
    if (!info) {
        const allowed = await http.addressAllows("miss", MISSES);
        return http.refuse(allowed ? "missing" : "limited");
    }
    let userId: string | undefined;
    if (!info.guests) {
        const user = await player(true);
        if (user instanceof Response) return user;
        userId = user.id;
    }
    // A match open to guests still counts for whoever takes a seat signed in
    const known = userId ?? (await signedIn());
    const joined = joinByCode(code.data, body.name, userId, known);
    if (typeof joined === "string") return http.refuse(joined);
    // `account`: the seat talks in the chat, which only the dashboard's shell draws
    return http.answer({ ...joined, account: userId !== undefined && !isAsking(info.kind) });
}
