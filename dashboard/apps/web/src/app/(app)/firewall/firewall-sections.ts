/**
 * The pages of Firewall. Each is its own route, so a section reads only what it shows,
 * can be linked to, and a new one is one more line here instead of a longer page.
 *
 * `rules` is the page the firewall always opened on (`/firewall`), so every saved
 * link to it, with or without a scope, still lands where it did. The others are the
 * instance-wide half that used to sit under the rules: they belong to whoever runs the
 * instance, not to a project's members, which is what `operator` records for the nav.
 */

import type { WafOverviewPart } from "./actions";

export const FIREWALL_SECTIONS = [
    { id: "rules", path: "/firewall", operator: false },
    { id: "protections", path: "/firewall/protections", operator: false },
    { id: "traffic", path: "/firewall/traffic", operator: true },
    { id: "trusted", path: "/firewall/trusted", operator: true },
    { id: "bans", path: "/firewall/bans", operator: true },
    { id: "jails", path: "/firewall/jails", operator: true }
] as const;

export type FirewallSectionId = (typeof FIREWALL_SECTIONS)[number]["id"];

/** The sections that are instance panels, as `FirewallInstancePanels` takes them. */
export type InstanceSection = Exclude<FirewallSectionId, "rules" | "protections">;

/**
 * What the overview has to read for a section. The anomalies panel offers "trust this
 * address", which edits the trusted list, so the traffic page reads it too.
 */
export function overviewParts(section: InstanceSection): WafOverviewPart[] {
    switch (section) {
        case "traffic":
            return ["traffic", "anomalies", "trusted"];
        case "trusted":
            return ["trusted"];
        case "bans":
            return ["bans"];
        case "jails":
            return ["jails"];
    }
}
