"use client";

/**
 * The settings pages beside the page that is open, as Polaris' own settings
 * (Polar, Mail) list theirs: one link per page, the open one marked. A column
 * on a wide screen; on a phone a row that scrolls sideways above the page, so
 * the page keeps the whole width.
 */

import Link from "next/link";
import type { ReactNode } from "react";
import { TOUCH_ROW } from "./touch";
import { useHospitalityT } from "./i18n";
import { cn, settingType } from "@polaris/ui";
import { useSearchParams } from "next/navigation";
import { settingsHref, type SettingsPage } from "../model/settings-sections";
import {
    ChefHat,
    ConciergeBell,
    Layers,
    CreditCard,
    FileText,
    Gift,
    LayoutGrid,
    MonitorSmartphone,
    Percent,
    Printer,
    QrCode,
    Store,
    Users,
    type LucideIcon
} from "lucide-react";

const ICONS: Record<SettingsPage, LucideIcon> = {
    venue: Store,
    device: MonitorSmartphone,
    taxes: Percent,
    service: ConciergeBell,
    rooms: LayoutGrid,
    stations: ChefHat,
    extras: Layers,
    payments: CreditCard,
    invoicing: FileText,
    staff: Users,
    printers: Printer,
    guests: QrCode,
    gifts: Gift
};

export function SettingsLayout(props: {
    pages: readonly SettingsPage[];
    current: SettingsPage;
    children: ReactNode;
}) {
    const t = useHospitalityT();
    // The venue picked in the rail rides along, as it does between the rail's screens.
    const query = useSearchParams()?.toString() ?? "";
    return (
        <div className="mx-auto flex w-full min-w-0 max-w-5xl flex-col md:flex-row md:items-start md:gap-6 md:px-6">
            <nav
                aria-label={t("tabs.settings")}
                className="flex min-w-0 shrink-0 gap-1 overflow-x-auto overscroll-x-contain border-b px-4 py-2 md:sticky md:top-0 md:w-56 md:flex-col md:overflow-visible md:border-b-0 md:px-0 md:pt-6"
            >
                {props.pages.map((page) => {
                    const Icon = ICONS[page];
                    const label = t(`settingsPages.${page}`);
                    const current = page === props.current;
                    return (
                        <Link
                            key={page}
                            href={query ? `${settingsHref(page)}?${query}` : settingsHref(page)}
                            aria-current={current ? "page" : undefined}
                            className={cn(
                                settingType.body,
                                TOUCH_ROW,
                                "flex min-h-8 min-w-0 shrink-0 items-center gap-2 whitespace-nowrap rounded-md px-2.5 py-1.5 hover:bg-card hover:text-foreground md:shrink",
                                current
                                    ? "bg-card font-medium text-foreground"
                                    : "text-muted-foreground"
                            )}
                        >
                            <Icon className="size-4 shrink-0" aria-hidden />
                            <span className="min-w-0 truncate" title={label}>
                                {label}
                            </span>
                        </Link>
                    );
                })}
            </nav>
            <div className="min-w-0 flex-1">{props.children}</div>
        </div>
    );
}
