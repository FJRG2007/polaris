/**
 * Who may see and change which monitors.
 *
 * Whoever manages deploys or status pages runs every monitor. Somebody who may
 * read deploys sees them all. Somebody a status page was shared with to edit
 * sees the monitors on that page, and changes one only when every page showing
 * it is theirs to edit - so a change never reaches a page that is not.
 *
 * Server-only.
 */

import "server-only";
import * as core from "@polaris/core";
import type { Prisma } from "@polaris/db";
import { grantedSubjects } from "@/lib/access/grants";
import { requirePermission, requireUser, sessionCan } from "@/lib/session";

export interface MonitorAccess {
    readonly userId: string;
    readonly manager: boolean;
    readonly viewer: boolean;
    /** The status pages shared with them to edit, for somebody not a manager. */
    readonly pages: readonly string[];
}

/** Said to the reader: `key` is a `watch.monitors.errors.*` message. */
export class MonitorRefusal extends Error {
    constructor(
        readonly key: "gone" | "notAllowed" | "advanced" | "tooMany" | "invalid" | "serverGone"
    ) {
        super(key);
    }
}

export async function monitorAccess(): Promise<MonitorAccess> {
    const user = await requireUser();
    const manager =
        (await sessionCan(user, "deploy.manage")) || (await sessionCan(user, "status.manage"));
    const viewer = manager || (await sessionCan(user, "deploy.read"));
    const pages = manager
        ? []
        : [...(await grantedSubjects(user.id, "status.page"))]
              .filter(([, capability]) => core.atLeast("status.page", capability, "edit"))
              .map(([id]) => id);
    return { userId: user.id, manager, viewer, pages };
}

/** A screen's guard: somebody with no monitor to see is refused the way the
 *  rest of Watch refuses. */
export async function requireMonitorPage(): Promise<void> {
    const access = await monitorAccess();
    if (!access.viewer && access.pages.length === 0) await requirePermission("deploy.read");
}

const onPages = (pages: readonly string[]) => ({ component: { pageId: { in: [...pages] } } });

export function readableWhere(access: MonitorAccess): Prisma.StatusCheckWhereInput {
    return access.viewer ? {} : { links: { some: onPages(access.pages) } };
}

export function writableWhere(access: MonitorAccess): Prisma.StatusCheckWhereInput {
    return access.manager ? {} : { links: { some: {}, every: onPages(access.pages) } };
}
