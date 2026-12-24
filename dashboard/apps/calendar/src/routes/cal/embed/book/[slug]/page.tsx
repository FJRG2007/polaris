/**
 * A booking page for another web page to frame: `/cal/embed/book/<slug>`. The
 * same page as `/cal/book/<slug>` with less space around it; frameable by any
 * site because it sits under `/cal/embed/`, which the dashboard's framing
 * headers leave open, while the page's own address stays unframeable.
 */

import { notFound } from "next/navigation";
import { BookingEntry } from "../../../../../screens/public/booking-entry";

export const dynamic = "force-dynamic";

export default async function EmbeddedBookingPage({
    params,
    searchParams
}: {
    params: Promise<Record<string, string | string[]>>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const { slug } = await params;
    if (typeof slug !== "string") notFound();
    return <BookingEntry slug={slug} query={await searchParams} embedded />;
}
