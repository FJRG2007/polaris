"use client";

/** The header button that opens the per-app rail on narrow viewports. An app
 *  with no sections (Watch) has no rail to open, so it renders no button. On a
 *  phone the rail opens as a whole screen of grouped rows, like the account
 *  screen; between a phone and the width the rail fits beside the page, it
 *  stays a drawer. */

import { usePageSectionEntries } from "@/components/page-sections";
import { Menu } from "lucide-react";
import { MobileNav, useUiStrings } from "@polaris/ui";
import { usePageNavOpener } from "@/components/page-nav-drawer";
import { usePathname } from "next/navigation";
import { usePhone } from "@/components/use-phone";
import { AppSidebar } from "@/components/app-sidebar";
import { useNavLabel } from "@/components/i18n/use-nav-label";
import {
    APP_SECTIONS,
    APP_SUBAPPS,
    OVERVIEW_APP_ID,
    pluginIdForPath,
    pluginSubapp,
    resolveActiveApp,
    resolveSubapp,
    sectionOffered
} from "@/lib/apps";
import { useDesktopAppSettings, usePhoneAppSettings } from "@/components/desktop-app";
import { usePluginNav } from "@/components/rail-nav-seed";

export function AppNavDrawer({
    appIds = [],
    held = [],
    installed = [],
    limited,
    isAdmin = false
}: {
    appIds?: string[];
    /** See `AppSidebar`: the same narrowing, so the drawer and the rail beside
     *  it never offer different things. */
    held?: string[];
    installed?: string[];
    limited?: string[];
    isAdmin?: boolean;
}) {
    const pathname = usePathname();
    const pageSections = usePageSectionEntries();
    const pageOpener = usePageNavOpener();
    const words = useUiStrings();
    const phone = usePhone();
    const desktop = useDesktopAppSettings();
    const phoneApp = usePhoneAppSettings();
    const label = useNavLabel();
    // The rail beside it reads a device plugin's screens the same way.
    const pluginId = pluginIdForPath(pathname);
    const plugin = usePluginNav(pluginId);
    const subapp = pluginId ? pluginSubapp(pluginId, plugin) : resolveSubapp(pathname);
    const app = resolveActiveApp(pathname);
    const sections = subapp ? subapp.sections : (APP_SECTIONS[app.id] ?? []);
    // The Overview's rail is the apps rather than a section list (see AppSidebar),
    // so it has one to open whenever this account can open anything else.
    const hasRail =
        pageSections.length > 0 ||
        (!subapp && app.id === OVERVIEW_APP_ID
            ? appIds.some((id) => id !== OVERVIEW_APP_ID)
            : sections.some(
                  (section) => !section.hidden && sectionOffered(section, { isAdmin, held, installed, limited, desktop, phone: phoneApp })
              ));
    // A page with a sidebar of its own (Polar's chats) opens that from here.
    if (pageOpener)
        return (
            <button
                type="button"
                data-page-nav=""
                onClick={pageOpener}
                aria-label={words.openNavigation}
                className="-ms-1 grid size-9 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
                <Menu className="size-5" aria-hidden />
            </button>
        );
    if (!hasRail) return null;
    // The screen's title is the app it lists; the Overview lists the apps.
    const title = subapp
        ? APP_SUBAPPS.includes(subapp)
            ? label(subapp.label)
            : subapp.label
        : label(app.id === OVERVIEW_APP_ID ? "Apps" : app.label);
    return (
        <MobileNav phoneTitle={phone ? title : undefined}>
            <AppSidebar
                appIds={appIds}
                held={held}
                installed={installed}
                limited={limited}
                isAdmin={isAdmin}
                sheet={phone}
                sheetTitle={title}
            />
        </MobileNav>
    );
}
