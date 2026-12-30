"use client";

/**
 * One router's pages, listed in Router's sidebar: the router in the address, or
 * the only one there is, so its settings are one press from anywhere in Router.
 */

import * as reads from "./reads";
import { usePathname } from "next/navigation";
import { useVpnRead } from "@/app/(app)/vpn/use-vpn-read";
import { usePageSections } from "@/components/page-sections";
import { providerOf } from "@/lib/router/equipment/providers";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { ROUTER_SECTIONS, routerPath, type RouterSectionId } from "./equipment/sections";
import { Cable, Globe, LayoutDashboard, Network, Server, Settings2, type LucideIcon } from "lucide-react";

const ICONS: Record<RouterSectionId, LucideIcon> = {
    overview: LayoutDashboard,
    internet: Globe,
    networks: Network,
    dns: Server,
    system: Settings2,
    connections: Cable
};

export function RouterRail() {
    const t = useTranslations("router");
    const pathname = usePathname();
    // The same cached read the router pages paint from.
    const list = useVpnRead("router:equipment", reads.listEquipmentAction, t("errors.generic"));
    const items = list.data?.items ?? [];
    const asked = /^\/router\/equipment\/([\w-]+)/.exec(pathname)?.[1];
    const routers = items.filter((one) => providerOf(one.kind).role === "router");
    const id = asked ?? (routers.length === 1 ? routers[0]!.id : null);
    const item = items.find((one) => one.id === id);
    // Only a router has these pages; a controller lives on the list.
    const shown = id && (!item || providerOf(item.kind).role === "router") ? id : null;
    usePageSections(
        "router",
        shown
            ? {
                  heading: item?.name ?? t("equipment.sections.label"),
                  sections: ROUTER_SECTIONS.map((section) => ({
                      id: section.id,
                      icon: ICONS[section.id],
                      label: t(`equipment.sections.${section.id}`),
                      href: routerPath(shown, section.id)
                  }))
              }
            : null
    );
    return null;
}
