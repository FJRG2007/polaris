/**
 * A booking page, as anybody with its address sees it. No session: the page
 * shows only what its owner chose to publish and the times on offer.
 */

import { notFound } from "next/navigation";
import { BookingEntry } from "../../../../screens/public/booking-entry";

export const dynamic = "force-dynamic";

export default async function PublicBookingPagePage({
    params,
    searchParams
}: {
    params: Promise<Record<string, string | string[]>>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const { slug } = await params;
    if (typeof slug !== "string") notFound();
    return <BookingEntry slug={slug} query={await searchParams} />;
}
