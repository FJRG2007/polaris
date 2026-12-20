/**
 * Router > a network (/router/networks/[id]?router=...): one network of a router's
 * plan added or edited on a page of its own. `new` is a network not made yet.
 */

import { z } from "zod";
import { redirect } from "next/navigation";
import { requireAdmin } from "@/lib/session";
import { NetworkPage } from "../network-page";
import { safeReturn } from "../network-links";

export const dynamic = "force-dynamic";

const EQUIPMENT = "/router/equipment";
const query = z.object({
    router: z.string().trim().min(1).max(200),
    kind: z.string().optional(),
    view: z.string().optional(),
    return: z.string().max(300).optional()
});

export default async function NetworkRoutePage({
    params,
    searchParams
}: {
    params: Promise<{ id: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    await requireAdmin();
    const { id } = await params;
    const raw = await searchParams;
    const first = (key: string) => (Array.isArray(raw[key]) ? raw[key]?.[0] : raw[key]);
    const parsed = query.safeParse({
        router: first("router"),
        kind: first("kind"),
        view: first("view"),
        return: first("return")
    });
    const backTo = safeReturn(parsed.success ? parsed.data.return : null, EQUIPMENT);
    // A network is only ever opened from a router's own list, which names the router.
    if (!parsed.success) redirect(backTo);
    return (
        <NetworkPage
            routerId={parsed.data.router}
            networkId={id}
            kindHome={parsed.data.kind === "iot"}
            homeView={parsed.data.view === "scoped"}
            backTo={backTo}
        />
    );
}
