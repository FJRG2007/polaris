"use client";

/** The Router app's two halves: a Linux machine as the router, and network equipment. */

import Link from "next/link";
import * as ui from "@polaris/ui";
import { usePathname } from "next/navigation";
import { useTranslations } from "@/components/i18n/i18n-provider";

const TABS = [
    { href: "/router", key: "tabMachine" },
    { href: "/router/equipment", key: "tabEquipment" }
] as const;

export function RouterTabs() {
    const t = useTranslations("router");
    const path = usePathname();
    return (
        <nav
            aria-label={t("title")}
            className="mb-4 flex min-w-0 gap-1 overflow-x-auto border-b border-border"
        >
            {TABS.map((tab) => {
                const current =
                    tab.href === "/router" ? path === "/router" : path.startsWith(tab.href);
                return (
                    <Link
                        key={tab.href}
                        href={tab.href}
                        aria-current={current ? "page" : undefined}
                        className={ui.cn(
                            "-mb-px shrink-0 border-b-2 px-3 py-2 text-sm",
                            current
                                ? "border-primary font-medium text-foreground"
                                : "border-transparent text-muted-foreground hover:text-foreground"
                        )}
                    >
                        {t(tab.key)}
                    </Link>
                );
            })}
        </nav>
    );
}
