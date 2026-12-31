/**
 * How the guard answers for a service taken off the air on purpose: the page from
 * `@polaris/core` to a browser, one line to anything else, and 503 with a time to come
 * back to both.
 */

import { randomUUID } from "node:crypto";
import type { ServerResponse } from "node:http";
import { GUARD_ANSWER_HEADER } from "@polaris/core/instance-fallback";
import {
    MAINTENANCE_ANSWER,
    MAINTENANCE_REFRESH_SECONDS,
    maintenancePage,
    type GuardMaintenance
} from "@polaris/core";

export interface MaintenanceContext {
    readonly maintenance: GuardMaintenance;
    readonly host?: string;
    readonly accept?: string;
    readonly acceptLanguage?: string;
    /** Unix seconds. */
    readonly now: number;
}

/** The longest a crawler or a client is told to wait before asking again. */
const RETRY_MAX_SECONDS = 3600;

export function sendMaintenance(res: ServerResponse, ctx: MaintenanceContext): void {
    const document = (ctx.accept ?? "").toLowerCase().includes("text/html");
    const left = (ctx.maintenance.until ?? ctx.now + RETRY_MAX_SECONDS) - ctx.now;
    const reference = randomUUID();
    res.writeHead(503, {
        "content-type": `${document ? "text/html" : "text/plain"}; charset=utf-8`,
        "cache-control": "no-store",
        "retry-after": String(
            Math.min(RETRY_MAX_SECONDS, Math.max(MAINTENANCE_REFRESH_SECONDS, left))
        ),
        [GUARD_ANSWER_HEADER]: MAINTENANCE_ANSWER,
        "x-content-type-options": "nosniff"
    });
    res.end(
        document
            ? maintenancePage({ ...ctx, reference })
            : `${ctx.maintenance.message || "This service is down for maintenance."}\n`
    );
}
