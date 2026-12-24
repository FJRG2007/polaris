/**
 * A routing form, as anybody with its address sees it: `/cal/route/<slug>`. No
 * session; the answers send the visitor to one of the owner's booking pages.
 * `?name=&email=&a1=` fill it in, as on a booking page.
 */

import { notFound } from "next/navigation";
import { prefillOf } from "../../../../lib/booking-links";
import { publicRoutingForm } from "../../../../lib/routing-forms";
import { RoutingFlow } from "../../../../screens/public/routing-flow";

export const dynamic = "force-dynamic";

export default async function PublicRoutingFormPage({
    params,
    searchParams
}: {
    params: Promise<Record<string, string | string[]>>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const { slug } = await params;
    if (typeof slug !== "string") notFound();
    const form = await publicRoutingForm(slug);
    if (!form) notFound();
    return <RoutingFlow form={form} prefill={prefillOf(await searchParams, form.questions)} />;
}
