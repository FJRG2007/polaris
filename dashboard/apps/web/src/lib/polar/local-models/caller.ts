/**
 * Who may reach Polar's local models screen, and as what.
 *
 * - Anybody `polar.servers` lets in sees the models on the deployment's model
 *   servers that an administrator offers, what is loaded and how fast it
 *   answers, and keeps their own presets.
 * - An administrator (`system.manage`, as every other step on a server's
 *   models) also browses Hugging Face, downloads, loads, unloads, removes,
 *   and sets each model's and each server's settings.
 *
 * - Somebody who may pair computers (`agents.manage`) also picks their own
 *   paired computers and installs, runs and removes models there.
 *
 * Somebody viewing as another person reads and never writes, and does not see
 * that person's computers.
 *
 * Server-only.
 */

import { NextResponse } from "next/server";
import { polarAccessFor } from "@/lib/polar/access";
import { sessionCan, type SessionUser } from "@/lib/session";
import { rateLimit } from "@/lib/rate-limit-service";
import { readCappedBody } from "@/lib/request-body";

export interface LocalModelsCaller {
    readonly user: SessionUser;
    /** May run the servers' models, not only use them. */
    readonly admin: boolean;
    /** May change anything at all: not viewing as somebody else. */
    readonly writes: boolean;
    /** May pick their own paired computers (`agents.manage`). */
    readonly computers: boolean;
}

export function refuse(code: string, status: number): NextResponse {
    return NextResponse.json({ error: code }, { status });
}

/**
 * The caller, or the response that turns them away. `user` is what the route
 * itself read with `polarCaller()`, as every Polar route does; this adds the
 * servers permission and, for `admin`, `system.manage`; for `computer`,
 * `agents.manage`.
 */
export async function localModelsCaller(user: SessionUser, need: "use" | "admin" | "computer"): Promise<LocalModelsCaller | NextResponse> {
    const [access, manages, pairs] = await Promise.all([polarAccessFor(user.id), sessionCan(user, "system.manage"), sessionCan(user, "agents.manage")]);
    const admin = manages && !user.viewingAs;
    const computers = pairs && !user.viewingAs;
    if (need === "admin" && !admin) return refuse("forbidden", 403);
    if (need === "computer" && !computers) return refuse("forbidden", 403);
    if (!admin && !access.servers && !computers) return refuse("forbidden", 403);
    return { user, admin, writes: !user.viewingAs, computers };
}

/** A JSON body of at most `most` bytes, or the response refusing it; counted against `bucket`. */
export async function readJsonBody(request: Request, userId: string, bucket: string, most = 64 * 1024): Promise<unknown | NextResponse> {
    const limited = await rateLimit(`polar-local-models:${bucket}:${userId}`, 120, 60_000);
    if (!limited.ok) return refuse("rate-limited", 429);
    const bytes = await readCappedBody(request, most);
    if (!bytes) return refuse("too-large-body", 413);
    try {
        return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    } catch {
        return refuse("invalid", 400);
    }
}
