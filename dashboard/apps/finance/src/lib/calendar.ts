/**
 * The shelf's calendar feed: a secret address any calendar (Polaris Calendar,
 * Google, Apple, Outlook) subscribes to, with one event for every charge,
 * payment and expected income of the next 180 days. Only a SHA-256 of the
 * address's token is stored, so it is shown once, when it is made; making a
 * new one retires the old. The feed reads as whoever made it, so it stops
 * the moment their access to the books does.
 *
 * Server-only.
 */

import { financeTFor } from "./i18n";
import { readSchedule } from "./plan";
import { logChange } from "./history";
import { cents, financeDb } from "./db";
import { buildIcs } from "../model/ics";
import { createHash, randomBytes } from "node:crypto";
import type { CalendarFeedView } from "../model/views";
import { actorOnShelf, type FinanceActor } from "./access";

const FEED_DAYS = 180;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

const hash = (token: string) => createHash("sha256").update(token).digest("hex");

/** The feed's path under the dashboard; the screen puts the origin in front. */
export function feedPath(token: string): string {
    return `/api/finance/calendar/${token}`;
}

export async function readCalendarFeed(actor: FinanceActor): Promise<CalendarFeedView> {
    const db = await financeDb();
    const [row] = await db.query<{ created_at: Date | string }>("SELECT created_at FROM calendar_feed WHERE shelf_key = $1", actor.shelf.key);
    return { active: Boolean(row), createdAt: row ? new Date(row.created_at).toISOString() : null };
}

/** Makes (or replaces) the feed's address and answers its path, the only time it can be read. */
export async function makeCalendarFeed(actor: FinanceActor): Promise<string> {
    const token = randomBytes(32).toString("base64url");
    const db = await financeDb();
    await db.execute(
        `INSERT INTO calendar_feed (shelf_key, token_hash, created_by) VALUES ($1, $2, $3::uuid)
         ON CONFLICT (shelf_key) DO UPDATE SET token_hash = EXCLUDED.token_hash, created_by = EXCLUDED.created_by, created_at = now()`,
        actor.shelf.key,
        hash(token),
        actor.user.id
    );
    await logChange(actor, "calendar", null, "update", "");
    return feedPath(token);
}

export async function removeCalendarFeed(actor: FinanceActor): Promise<void> {
    const db = await financeDb();
    if (cents(await db.execute("DELETE FROM calendar_feed WHERE shelf_key = $1", actor.shelf.key)) > 0) await logChange(actor, "calendar", null, "delete", "");
}

/** The feed for `token`, or null when no shelf has it (or its maker lost access). */
export async function calendarFeed(token: string, now = new Date()): Promise<string | null> {
    if (!TOKEN.test(token)) return null;
    const db = await financeDb();
    const [row] = await db.query<{ shelf_key: string; created_by: string }>("SELECT shelf_key, created_by::text AS created_by FROM calendar_feed WHERE token_hash = $1", hash(token));
    if (!row) return null;
    const actor = await actorOnShelf(row.created_by, row.shelf_key);
    if (!actor?.can.view) return null;
    const [{ t, locale }, schedule] = await Promise.all([financeTFor(row.created_by), readSchedule(actor, FEED_DAYS, now.toISOString().slice(0, 10))]);
    const money = (value: number) => new Intl.NumberFormat(locale, { style: "currency", currency: schedule.currency }).format(value / 100);
    const events = schedule.flows.map((flow) => ({
        uid: `${flow.sourceId ?? "flow"}-${flow.scheduled ?? flow.date}@finance.polaris`,
        date: flow.date,
        summary: `${flow.label}: ${money(flow.cents)}`,
        description: t(flow.cents < 0 ? "calendar.eventOut" : "calendar.eventIn")
    }));
    return buildIcs(t("calendar.name"), events, now);
}
