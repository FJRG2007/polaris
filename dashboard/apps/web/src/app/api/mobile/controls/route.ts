/**
 * GET /api/mobile/controls - what this person's phone widgets, shortcuts and
 * tiles can show and work.
 *
 * Read as a background request: a widget refreshes on its own, and that must
 * not count as activity against the account's idle lock.
 */

import { readerWords } from "@/lib/i18n/reader-words";
import { backgroundUser } from "@/lib/session";
import { controlCaller, controlsFor, mayRead } from "@/lib/mobile/phone-controls";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" } as const;

async function refuse(key: "errors.signIn" | "refusals.session.noAccess", status: number): Promise<Response> {
    return Response.json({ error: (await readerWords("api"))(key) }, { status, headers: NO_STORE });
}

export async function GET(): Promise<Response> {
    const user = await backgroundUser();
    if (!user) return refuse("errors.signIn", 401);
    const caller = await controlCaller(user);
    if (!mayRead(caller)) return refuse("refusals.session.noAccess", 403);
    const controls = await controlsFor(caller);
    return Response.json({ places: controls !== null, controls: controls ?? [] }, { headers: NO_STORE });
}
