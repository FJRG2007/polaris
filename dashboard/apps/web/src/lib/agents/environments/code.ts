/**
 * What Polar Code asks about environments: the short list its start picker
 * shows, and the environment of a running session, read and changed from its
 * details. A change reaches the session the next time its machine starts.
 *
 * Server-only.
 */

import { z } from "zod";
import { userHasManage, type SessionUser } from "@/lib/session";
import * as store from "./store";
import { mayWrite } from "./service";
import { actorForUser } from "./actor";
import type { NetworkAccess, EnvironmentScope } from "./schema";

/** One row of the start picker: enough to choose by, nothing it carries. */
export interface EnvironmentChoice {
    readonly id: string;
    readonly name: string;
    readonly scope: EnvironmentScope;
    readonly networkAccess: NetworkAccess;
    readonly repositories: readonly string[];
    readonly isDefault: boolean;
}

export async function polarCodeEnvironments(user: SessionUser): Promise<EnvironmentChoice[]> {
    const actor = await actorForUser(user);
    if (!actor) return [];
    const views = await store.listEnvironments(actor);
    return views.map(({ id, name, scope, networkAccess, repositories, isDefault }) => ({
        id,
        name,
        scope,
        networkAccess,
        repositories,
        isDefault
    }));
}

const sessionId = z.string().uuid();

/** A session's environment, for its details; null when it is not the caller's. */
export async function polarCodeSessionEnvironment(
    user: SessionUser,
    raw: unknown
): Promise<{ environmentId: string | null; container: boolean; live: boolean } | null> {
    const id = sessionId.safeParse(raw);
    if (!id.success) return null;
    const row = await store.sessionEnvironment(user.id, id.data);
    if (!row) return null;
    return {
        environmentId: row.environmentId,
        container: row.place === "local",
        live: row.state !== "stopped" && row.state !== "failed"
    };
}

const changeSchema = z.object({ sessionId: z.string().uuid(), environmentId: z.string().uuid().nullable() }).strict();

/** Move a session to another environment (or none), from its details. */
export async function polarCodeSetSessionEnvironment(
    user: SessionUser,
    raw: unknown
): Promise<{ ok: true } | { error: "invalid" | "forbidden" | "rateLimited" | "notFound" | "notContainer" }> {
    const parsed = changeSchema.safeParse(raw);
    if (!parsed.success) return { error: "invalid" };
    if (user.viewingAs || !(await userHasManage(user, "agents.manage"))) return { error: "forbidden" };
    // i18n-ignore: an error code, worded by the screen
    if (!(await mayWrite(user.id))) return { error: "rateLimited" };
    const done = await store.setSessionEnvironment(user.id, parsed.data.sessionId, parsed.data.environmentId);
    // i18n-ignore: error codes, worded by the screen
    if ("problem" in done) return { error: done.problem === "notContainer" ? "notContainer" : "notFound" };
    return { ok: true };
}
