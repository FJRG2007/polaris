import { notFound, redirect } from "next/navigation";
import { homePathForUser, requireUser } from "@/lib/session";
import * as upsService from "@/lib/ups/ups-service";
import { placeChoices } from "@/lib/places/place-filing";
import { upsStanding, visitorView } from "@/lib/ups/ups-access";
import { UpsDetailView } from "./ups-detail-view";

export const dynamic = "force-dynamic";

/** One UPS. Its stored settings come from the database, which is quick; what
 *  it says now and its history are read by the screen after it paints. An
 *  administrator runs it; somebody it was lent to sees what they were lent. */
export default async function UpsDetailPage({ params }: { params: Promise<{ upsId: string }> }) {
    const user = await requireUser();
    const { upsId } = await params;
    if (!/^[0-9a-f-]{36}$/i.test(upsId)) notFound();
    const standing = await upsStanding(user, upsId);
    if (!standing) redirect(`${await homePathForUser(user)}?denied=1`);
    // The place list is only offered to somebody who manages it, so it is asked
    // alongside the record instead of after it.
    const [row, places] = await Promise.all([
        upsService.getUps(upsId),
        standing.manage ? placeChoices(user) : []
    ]);
    if (!row) notFound();
    if (!standing.manage) {
        return (
            <UpsDetailView
                initial={visitorView(upsService.toView(row))}
                canOfferNetwork={false}
                places={[]}
                standing={{ manage: false, control: standing.control }}
            />
        );
    }
    return (
        <UpsDetailView
            initial={upsService.toView(row)}
            canOfferNetwork={upsService.canOfferNetwork(row)}
            places={places}
        />
    );
}
