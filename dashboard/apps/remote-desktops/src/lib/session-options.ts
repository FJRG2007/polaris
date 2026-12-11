/**
 * Where a person's connect-time options are kept: one row for a computer, one
 * (computerId null) as their default for every computer. Reading falls back
 * computer -> default -> the code's defaults, each through
 * `normalizeSessionOptions`, so a stale row never blocks a session.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { host } from "@polaris/app-host";
import { RemoteRefusal } from "./outcome";
import { mayConnect } from "./computers";
import { DEFAULT_SESSION_OPTIONS, normalizeSessionOptions, type SessionOptions } from "../model/session-options";

type SessionUser = Awaited<ReturnType<typeof host.session.requireUser>>;

export interface StoredSessionOptions {
    readonly options: SessionOptions;
    /** Where the options came from: this computer, the person's default, or nothing stored. */
    readonly source: "computer" | "default" | "none";
}

export interface SaveSessionOptions {
    readonly computerId: string;
    readonly options: SessionOptions;
    /** "computer": only this one; "default": every computer without its own. */
    readonly scope: "computer" | "default";
}

/**
 * Postgres keeps NULLs distinct in a unique index, so the default row is found
 * by its newest copy instead of an upsert on the unique key.
 */
async function rowFor(userId: string, computerId: string | null) {
    return prisma.remoteSessionPreference.findFirst({
        where: { userId, computerId },
        orderBy: { updatedAt: "desc" },
        select: { id: true, options: true }
    });
}

export async function loadSessionOptions(user: SessionUser, computerId: string): Promise<StoredSessionOptions> {
    if (!(await mayConnect(user, computerId))) throw new RemoteRefusal("errors.notFound");
    const own = await rowFor(user.id, computerId);
    if (own) return { options: normalizeSessionOptions(own.options), source: "computer" };
    const fallback = await rowFor(user.id, null);
    if (fallback) return { options: normalizeSessionOptions(fallback.options), source: "default" };
    return { options: DEFAULT_SESSION_OPTIONS, source: "none" };
}

export async function saveSessionOptions(user: SessionUser, input: SaveSessionOptions): Promise<StoredSessionOptions> {
    if (!(await mayConnect(user, input.computerId))) throw new RemoteRefusal("errors.notFound");
    const computerId = input.scope === "computer" ? input.computerId : null;
    const options = normalizeSessionOptions(input.options);
    const existing = await rowFor(user.id, computerId);
    if (existing) await prisma.remoteSessionPreference.update({ where: { id: existing.id }, data: { options } });
    else await prisma.remoteSessionPreference.create({ data: { userId: user.id, computerId, options } });
    // A new default replaces this computer's own choice, so it takes effect here too.
    if (input.scope === "default") await prisma.remoteSessionPreference.deleteMany({ where: { userId: user.id, computerId: input.computerId } });
    return { options, source: input.scope };
}
