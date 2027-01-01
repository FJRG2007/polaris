/**
 * Polar's settings, one page per section under /polar/settings/<section>.
 *
 * The sidebar beside them lists those pages instead of the chats, as every
 * Polaris app's settings do: being in the settings is a place of its own, and
 * Back to chat leaves it. The layout stays put while a page changes, so only
 * the page waits on its own loading shape.
 *
 * Pages are a reading column wide, except a page built around a wide table
 * (the Model marketplace, Installed models, AI providers): it marks its root
 * `data-wide` and takes the whole width, so its columns are not squeezed into
 * a sideways scroll.
 */

import type { ReactNode } from "react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { PAGE_BLEED, cn } from "@polaris/ui";
import { SectionFromHash } from "./section-from-hash";
import { SettingsWithSidebar } from "./settings-sidebar";
import { getTranslations } from "@/lib/i18n/request";
import { polarAccessFor } from "@/lib/polar/access";
import { scopeChoices } from "@/lib/polar/rules/access";
import { homePathForUser, requireUser, sessionCan } from "@/lib/session";
import { POLAR_SETTINGS_SECTIONS } from "@/lib/polar/settings-path";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
    const t = await getTranslations("polar");
    return { title: t("settings.title") };
}

export default async function PolarSettingsLayout({ children }: { children: ReactNode }) {
    const user = await requireUser();
    const [access, computers] = await Promise.all([
        polarAccessFor(user.id),
        sessionCan(user, "agents.manage")
    ]);
    if (!access.use) redirect(await homePathForUser(user));
    const connectorsListed = access.connectors && !user.viewingAs;
    const managesAccess = (await scopeChoices(user)).some((choice) => choice.level !== "user");
    const sections = POLAR_SETTINGS_SECTIONS.filter(
        (id) =>
            (connectorsListed || id !== "connectors") &&
            (access.servers || computers || id !== "local-models") &&
            (managesAccess || id !== "access")
    );
    return (
        <div className={cn(PAGE_BLEED, "flex")}>
            <SettingsWithSidebar sections={sections}>
                <SectionFromHash ids={sections} />
                {/* A page holding a wide table (`data-wide`) takes the whole width. */}
                <div className="mx-auto flex w-full min-w-0 max-w-3xl flex-col gap-6 has-[[data-wide]]:max-w-none">
                    {children}
                </div>
            </SettingsWithSidebar>
        </div>
    );
}
