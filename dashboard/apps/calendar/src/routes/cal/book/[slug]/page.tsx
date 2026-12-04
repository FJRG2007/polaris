/**
 * A booking page, as anybody with its address sees it. No session: the page
 * shows only what its owner chose to publish and the times on offer.
 */

import { notFound } from "next/navigation";
import { MAX_SLOT_WINDOW_DAYS, publicBookingPage, publicSlots } from "../../../../lib/booking";
import { BookingFlow } from "../../../../screens/public/booking-flow";

export const dynamic = "force-dynamic";

export default async function PublicBookingPagePage({
    params
}: {
    params: Promise<Record<string, string | string[]>>;
}) {
    const { slug } = await params;
    if (typeof slug !== "string") notFound();
    const page = await publicBookingPage(slug);
    if (!page) notFound();
    // The first month's times start on the server at once and stream in: the
    // page draws now, and only the times wait - no round trip after the
    // scripts load. Wide enough to cover the month in any visitor's zone; the
    // picker keeps what falls inside its own.
    const now = new Date();
    const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1) - 2 * 86_400_000);
    const to = new Date(
        Math.min(
            Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1) + 2 * 86_400_000,
            from.getTime() + MAX_SLOT_WINDOW_DAYS * 86_400_000
        )
    );
    const initial = page.locked
        ? null
        : {
              from: from.toISOString(),
              to: to.toISOString(),
              slots: publicSlots(slug, { from, to }, now).catch(() => null)
          };
    return <BookingFlow page={page} initial={initial} />;
}
