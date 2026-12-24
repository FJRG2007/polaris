"use client";

/** Each MikroTik router's home automation network, or the step that comes first. */

import Link from "next/link";
import * as ui from "@polaris/ui";
import { useVpnRead } from "@/app/(app)/vpn/use-vpn-read";
import { providerOf } from "@/lib/router/equipment/providers";
import { ReadFailure } from "@/app/(app)/router/read-failure";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { NetworksPanel } from "@/app/(app)/router/equipment/networks-panel";
import { listEquipmentAction } from "@/app/(app)/router/equipment/actions";

export function HomeNetworkView() {
    const t = useTranslations("router");
    const list = useVpnRead("router:equipment", listEquipmentAction, t("errors.generic"));
    const routers =
        list.data?.items.filter((one) => providerOf(one.kind).role === "router") ?? null;
    const hasController =
        list.data?.items.some((one) => providerOf(one.kind).role === "controller") ?? true;

    if (routers === null)
        return list.error ? (
            <ReadFailure error={list.error} onRetry={list.reload} />
        ) : (
            <ui.Skeleton className="h-32 w-full" />
        );
    if (routers.length === 0)
        return (
            <ui.EmptyState
                title={t("equipment.homeNoRouter")}
                description={t("equipment.homeNoRouterBody")}
                action={
                    <ui.Button asChild size="sm">
                        <Link href="/router/equipment">{t("equipment.addEquipment")}</Link>
                    </ui.Button>
                }
            />
        );
    return (
        <div className="flex flex-col gap-4">
            {!hasController ? (
                <p className="text-sm text-muted-foreground">
                    {t("equipment.homeNoUnifi")}{" "}
                    <Link className="underline" href="/router/equipment">
                        {t("equipment.addEquipment")}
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
