/**
 * The settings sections, as data.
 *
 * Deliberately not inside the client component that renders them: the server
 * route reads this list to decide whether a slug is real, and a value exported
 * from a "use client" module arrives there as a client reference rather than the
 * array itself - which fails at request time, not at build time.
 */

import {
    Archive,
    Blocks,
    Boxes,
    Flag,
    Gauge,
    ScrollText,
    KeyRound,
    SlidersHorizontal,
    ToggleRight,
    TriangleAlert,
    Users,
    Variable,
    Webhook,
    Workflow,
    type LucideIcon
} from "lucide-react";
import type { NamespaceKey } from "@/lib/i18n/types";

export interface SettingsSection {
    slug: string;
    /** Catalog key of the section's name, in the deploySettings namespace. */
    label: NamespaceKey<"deploySettings">;
    icon: LucideIcon;
    /** One line under the page title, saying what this section decides - a
     *  catalog key in the deploySettings namespace. */
    hint: NamespaceKey<"deploySettings">;
}

export const SETTINGS_SECTIONS: SettingsSection[] = [
    {
        slug: "general",
        label: "sections.general.label",
        icon: SlidersHorizontal,
        hint: "sections.general.hint"
    },
    { slug: "usage", label: "sections.usage.label", icon: Gauge, hint: "sections.usage.hint" },
    {
        slug: "environments",
        label: "sections.environments.label",
        icon: Boxes,
        hint: "sections.environments.hint"
    },
    {
        slug: "variables",
        label: "sections.variables.label",
        icon: Variable,
        hint: "sections.variables.hint"
    },
    {
        slug: "webhooks",
        label: "sections.webhooks.label",
        icon: Webhook,
        hint: "sections.webhooks.hint"
    },
    {
        slug: "automations",
        label: "sections.automations.label",
        icon: Workflow,
        hint: "sections.automations.hint"
    },
    {
        slug: "logs",
        label: "sections.logs.label",
        icon: ScrollText,
        hint: "sections.logs.hint"
    },
    {
        slug: "app-flags",
        label: "sections.appFlags.label",
        icon: Flag,
        hint: "sections.appFlags.hint"
    },
    {
        slug: "app-store",
        label: "sections.appStore.label",
        icon: Archive,
        hint: "sections.appStore.hint"
    },
    { slug: "flags", label: "sections.flags.label", icon: ToggleRight, hint: "sections.flags.hint" },
    {
        slug: "members",
        label: "sections.members.label",
        icon: Users,
        hint: "sections.members.hint"
    },
    {
        slug: "tokens",
        label: "sections.tokens.label",
        icon: KeyRound,
        hint: "sections.tokens.hint"
    },
    {
        slug: "integrations",
        label: "sections.integrations.label",
        icon: Blocks,
        hint: "sections.integrations.hint"
    },
    {
        slug: "danger",
        label: "sections.danger.label",
        icon: TriangleAlert,
        hint: "sections.danger.hint"
    }
];
