"use client";

/** Mail's settings screens, listed in the app's sidebar. */

import * as icons from "lucide-react";
import { usePageSections } from "@/components/page-sections";
import { useTranslations } from "@/components/i18n/i18n-provider";

/** Each screen's name is `mailSettings.nav.<id>`, the last part of its path.
 *  General is first: the only one about the person rather than a mailbox. */
const SCREENS = [
    { id: "general", icon: icons.Settings },
    { id: "shortcuts", icon: icons.Keyboard },
    { id: "accounts", icon: icons.Mail },
    { id: "identities", icon: icons.AtSign },
    { id: "labels", icon: icons.Tag },
    { id: "rules", icon: icons.Filter },
    { id: "signature", icon: icons.PenLine },
    { id: "templates", icon: icons.FileText },
    { id: "privacy", icon: icons.ShieldCheck },
    { id: "junk", icon: icons.ShieldAlert },
    { id: "blocked", icon: icons.Ban },
    { id: "away", icon: icons.Plane },
    { id: "archive", icon: icons.Archive }
] as const;

export function SettingsNav() {
    const t = useTranslations("mailSettings");
    usePageSections("mail-settings", {
        heading: t("layout.title"),
        sections: SCREENS.map(({ id, icon }) => ({
            id,
            icon,
            label: t(`nav.${id}`),
            href: `/mail/settings/${id}`
        }))
    });
    return null;
}
