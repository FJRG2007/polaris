/**
 * A booking page opened from its address or framed on another site: the page,
 * what its link fills in (`?name=&email=&a1=`), a single-use link's token
 * (`?once=`), and the first month's times started on the server.
 */

import { notFound } from "next/navigation";
import { prefillOf } from "../../lib/booking-links";
import { BookingFlow } from "./booking-flow";
import { MAX_SLOT_WINDOW_DAYS, publicBookingPage, publicSlots } from "../../lib/booking";

type Query = Record<string, string | string[] | undefined>;

export async function BookingEntry({
    slug,
    query,
    embedded = false
}: {
    slug: string;
    query: Query;
    embedded?: boolean;
}) {
    const raw = query.once;
    const once = typeof raw === "string" && /^[A-Za-z0-9_-]{20,64}$/.test(raw) ? raw : undefined;
    const page = await publicBookingPage(slug, once);
    if (!page) notFound();
    // The first month's times start on the server at once and stream in: the
    // page draws now, and only the times wait - no round trip after the
    // scripts load. Wide enough to cover the month in any visitor's zone; the
    // picker keeps what falls inside its own. A single-use link reads them
    // through the address, which carries its token.
    const now = new Date();
    const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1) - 2 * 86_400_000);
    const to = new Date(
        Math.min(
            Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1) + 2 * 86_400_000,
            from.getTime() + MAX_SLOT_WINDOW_DAYS * 86_400_000
        )
    );
    const initial =
        page.locked || page.once
            ? null
            : {
                  from: from.toISOString(),
                  to: to.toISOString(),
                  slots: publicSlots(slug, { from, to }, now).catch(() => null)
              };
    return (
        <BookingFlow
            page={page}
            initial={initial}
            prefill={prefillOf(query, page.questions)}
            once={page.once === "open" ? (once ?? "") : ""}
            embedded={embedded}
        />
    );
}
