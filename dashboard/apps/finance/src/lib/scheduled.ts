/**
 * What Finance does on its own, as one scheduled job (`financeExtension.jobs`,
 * run only while the app is installed): it syncs bank connections not synced
 * in six hours and linked venues not read in an hour, each as the person who
 * set it up, on the shelf it belongs to. Somebody who has since lost access
 * is skipped - the screen still syncs it for whoever opens it. A batch is
 * bounded, so a large instance catches up over several passes.
 *
 * Server-only.
 */

import { financeDb } from "./db";
import { financeTFor } from "./i18n";
import { syncVenue } from "./venues";
import { actorOnShelf } from "./access";
import { syncConnection } from "./banking";

const BATCH = 25;

export async function syncDueBanks(): Promise<{ synced: number; skipped: number }> {
    const db = await financeDb();
    const due = await db.query<{ id: string; shelf_key: string; created_by: string | null }>(
        `SELECT id::text AS id, shelf_key, created_by::text AS created_by FROM bank_connection
          WHERE status = 'active' AND (last_sync_at IS NULL OR last_sync_at < now() - interval '6 hours')
          ORDER BY last_sync_at NULLS FIRST LIMIT ${BATCH}`
    );
    let synced = 0;
    let skipped = 0;
    for (const row of due) {
        const actor = row.created_by ? await actorOnShelf(row.created_by, row.shelf_key).catch(() => null) : null;
        if (!actor?.can.manage) {
            skipped += 1;
            continue;
        }
        // A failure is recorded on the connection itself (status and reason); one never stops the rest.
        await syncConnection(actor, row.id).then(
            () => (synced += 1),
            (caught: unknown) => console.error("finance: a scheduled bank sync failed:", caught)
        );
    }
    return { synced, skipped };
}

export async function syncDueVenues(): Promise<{ synced: number; skipped: number }> {
    const db = await financeDb();
    const due = await db.query<{ id: string; shelf_key: string; linked_by: string | null }>(
        `SELECT id::text AS id, shelf_key, linked_by::text AS linked_by FROM venue_link
          WHERE last_sync_at IS NULL OR last_sync_at < now() - interval '1 hour'
          ORDER BY last_sync_at NULLS FIRST LIMIT ${BATCH}`
    );
    let synced = 0;
    let skipped = 0;
    for (const row of due) {
        const actor = row.linked_by ? await actorOnShelf(row.linked_by, row.shelf_key).catch(() => null) : null;
        if (!actor?.can.manage) {
            skipped += 1;
            continue;
        }
        const { t } = await financeTFor(actor.user.id);
        const words = {
            sales: (day: string) => t("venues.salesConcept", { day }),
            refunds: (month: string) => t("venues.refundsConcept", { month }),
            purchase: (number: number) => t("venues.purchaseConcept", { number })
        };
        await syncVenue(actor, row.id, words).then(
            () => (synced += 1),
            (caught: unknown) => console.error("finance: a scheduled venue sync failed:", caught)
        );
    }
    return { synced, skipped };
}

export async function runScheduledSync(): Promise<{ banks: { synced: number; skipped: number }; venues: { synced: number; skipped: number } }> {
    return { banks: await syncDueBanks(), venues: await syncDueVenues() };
}
