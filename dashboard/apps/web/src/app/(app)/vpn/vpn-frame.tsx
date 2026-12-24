"use client";

/**
 * How a VPN screen sits in the page. The main screen is the map, edge to edge,
 * with its heading inside its own panel; every other section is a page under
 * the VPN's heading.
 */

import type { ReactNode } from "react";
import { usePathname } from "next/navigation";
import { PageHeader, PAGE_BLEED } from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";

export function VpnFrame({ children }: { children: ReactNode }) {
    const t = useTranslations("vpn");
    const pathname = usePathname();
    if (pathname === "/vpn") return <div className={PAGE_BLEED}>{children}</div>;
    return (
        <div className="mx-auto flex w-full max-w-5xl flex-col">
            <PageHeader title={t("page.title")} description={t("page.description")} />
            {children}
        </div>
    );
}
