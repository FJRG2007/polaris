"use client";

/**
 * The sections of one person's record, listed in the app's sidebar.
 *
 * Each is its own route so a section reads only what it shows, can be linked to,
 * and a new one slots in here instead of growing a single page.
 */

import { usePageSections } from "@/components/page-sections";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { KeyRound, LayoutDashboard, MonitorSmartphone, ShieldCheck, TriangleAlert } from "lucide-react";

/** Each section's name is `usersDetail.nav.<id>`; `overview` is the bare record. */
const SECTIONS = [
    { id: "overview", icon: LayoutDashboard },
    { id: "security", icon: ShieldCheck },
    { id: "sessions", icon: MonitorSmartphone },
    { id: "access", icon: KeyRound },
    { id: "danger", icon: TriangleAlert }
] as const;

export function UserSectionNav({ userId }: { userId: string }) {
    const t = useTranslations("admin");
    usePageSections("admin-user", {
        heading: t("usersDetail.nav.label"),
        sections: SECTIONS.map(({ id, icon }) => ({
            id,
            icon,
            label: t(`usersDetail.nav.${id}`),
            href: id === "overview" ? `/admin/users/${userId}` : `/admin/users/${userId}/${id}`
        }))
    });
    return null;
}
