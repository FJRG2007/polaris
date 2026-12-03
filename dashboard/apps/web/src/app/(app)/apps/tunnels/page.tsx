import { Suspense } from "react";
import { TunnelsView } from "./tunnels-view";
import { requirePermission } from "@/lib/session";
import { PageHeader, Skeleton } from "@polaris/ui";
import { getTranslations } from "@/lib/i18n/request";
import { listTunnels } from "@/lib/deploy/wireguard/tunnel-service";
import { listShares } from "@/lib/deploy/wireguard/share-service";
import { SharesView } from "./shares-view";
import { prisma } from "@polaris/db";

export const dynamic = "force-dynamic";

/**
 * The header is on screen at once; the list waits on the database and, for a
 * tunnel through this machine, on its public address - so only the list region
 * is held behind a skeleton. Each card then reads its live state on its own.
 */
export default async function TunnelsPage() {
    await requirePermission("deploy.manage");
    const t = await getTranslations("tunnels");
    return (
        <>
            <PageHeader title={t("page.title")} description={t("page.description")} />
            <div className="flex min-w-0 flex-col gap-8">
                <Suspense fallback={<ListSkeleton />}>
                    <TunnelList />
                </Suspense>
                <Suspense fallback={<ListSkeleton />}>
                    <ShareList />
                </Suspense>
            </div>
        </>
    );
}

async function TunnelList() {
    const user = await requirePermission("deploy.manage");
    const tunnels = await listTunnels(user.id);
    return <TunnelsView tunnels={tunnels} />;
}

async function ShareList() {
    const user = await requirePermission("deploy.manage");
    const [shares, memberships] = await Promise.all([
        listShares(user.id),
        prisma.organizationMember.findMany({
            where: { userId: user.id },
            select: { org: { select: { id: true, name: true } } },
            orderBy: { createdAt: "asc" },
            take: 100
        })
    ]);
    return <SharesView shares={shares} orgs={memberships.map((row) => row.org)} />;
}

function ListSkeleton() {
    return (
        <div className="flex flex-col gap-3" aria-hidden>
            <Skeleton className="ms-auto h-7 w-28" />
            <Skeleton className="h-32" />
            <Skeleton className="h-32" />
        </div>
    );
}
