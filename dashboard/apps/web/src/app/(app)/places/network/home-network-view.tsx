"use client";

/** Each MikroTik router's home automation network, or the step that comes first. */

import Link from "next/link";
import * as ui from "@polaris/ui";
import { useVpnRead } from "@/app/(app)/vpn/use-vpn-read";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { NetworksPanel } from "@/app/(app)/router/equipment/networks-panel";
import { listEquipmentAction } from "@/app/(app)/router/equipment/actions";

export function HomeNetworkView() {
    const t = useTranslations("router");
    const list = useVpnRead("router:equipment", listEquipmentAction, t("errors.generic"));
    const routers = list.data?.items.filter((one) => one.kind === "routeros") ?? null;
    const hasUnifi = list.data?.items.some((one) => one.kind === "unifi") ?? true;

    if (list.error) return <p className="text-sm text-danger">{list.error}</p>;
    if (routers === null) return <ui.Skeleton className="h-32 w-full" />;
    if (routers.length === 0)
        return (
            <ui.EmptyState
                title={t("equipment.homeNoRouter")}
                description={t("equipment.homeNoRouterBody")}
                action={
                    <ui.Button asChild size="sm">
                        <Link href="/router/equipment">{t("equipment.addRouter")}</Link>
                    </ui.Button>
                }
            />
        );
    return (
        <div className="flex flex-col gap-4">
            {!hasUnifi ? (
                <p className="text-sm text-muted-foreground">
                    {t("equipment.homeNoUnifi")}{" "}
                    <Link className="underline" href="/router/equipment">
                        {t("equipment.addUnifi")}
                    </Link>
                </p>
            ) : null}
            {routers.map((router) => (
                <ui.Card key={router.id}>
                    <ui.CardHeader>
                        <ui.CardTitle className="min-w-0 truncate" title={router.name}>
                            {router.name}
                        </ui.CardTitle>
                    </ui.CardHeader>
                    <ui.CardBody>
                        <NetworksPanel routerId={router.id} ports={[]} homeAutomationOnly />
                    </ui.CardBody>
                </ui.Card>
            ))}
        </div>
    );
}
