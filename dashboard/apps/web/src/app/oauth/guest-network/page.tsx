/**
 * The password screen of the guest portal. Identification only: nothing here
 * signs the browser in.
 */

import type { Metadata } from "next";
import { GuestNetworkForm } from "./guest-network-form";
import { portalView, readTicket } from "@/lib/router/portal/service";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { robots: { index: false }, referrer: "same-origin" };

export default async function GuestNetworkPage({
    searchParams
}: {
    searchParams: Promise<{ t?: string; p?: string }>;
}) {
    const query = await searchParams;
    const token = (query.t ?? "").slice(0, 3000);
    const ticket = await readTicket(token);
    const view = ticket ? await portalView(ticket.r, ticket.n) : null;
    return (
        <GuestNetworkForm
            ticket={token}
            network={view?.name ?? null}
            terms={view?.config.terms ?? ""}
            problem={view ? (query.p ?? null) : "expired"}
        />
    );
}
