/**
 * What the scope in a firewall page's address resolves to (`?scope=project&id=...`),
 * shared by every page that is about one scope: its rules and its protections.
 */

import { notFound } from "next/navigation";
import { getTranslations } from "@/lib/i18n/request";
import type { NamespaceTranslator } from "@/lib/i18n/types";
import { WAF_SCOPE_TYPES, type WafScopeType } from "@polaris/core";
import * as scopeOptions from "@/lib/firewall-scope-options";
import { ruleScopeFor, type ScopeKind } from "./scope-kinds";

/** What each scope covers, said once here rather than repeated in the editor. */
function describe(kind: ScopeKind, label: string, t: NamespaceTranslator<"firewall">): string {
    switch (kind) {
        case "marketplace":
            return t("describe.marketplace", { label });
        case "polaris":
            return t("describe.polaris");
        case "global":
            return t("describe.global");
        case "server-group":
            return t("describe.serverGroup", { label });
        case "server":
            return t("describe.server", { label });
        case "project":
            return t("describe.project", { label });
        case "environment":
            return t("describe.environment", { label });
        case "application":
            return t("describe.application", { label });
    }
}

export async function loadScope(
    userId: string,
    canOperate: boolean,
    scope: string | undefined,
    id: string | undefined
) {
    const t = await getTranslations("firewall");
    // An unknown scope in the URL is a typo or a stale link, not a 404: fall back to
    // the widest thing this caller is allowed to see.
    //
    // "All services" rather than "Polaris itself", even though the dashboard's own
    // scope is the broader-sounding of the two. Someone opening the firewall came to
    // protect what they deployed; the dashboard is one application among those, and its
    // own scope is a special case they can pick when they want it.
    const known = (value: string | undefined): value is ScopeKind =>
        value === "marketplace" ||
        (value !== "site" && WAF_SCOPE_TYPES.includes(value as WafScopeType));
    const fallback: ScopeKind = canOperate ? "global" : "project";
    let kind: ScopeKind = known(scope) ? scope : fallback;
    if (!canOperate && (kind === "polaris" || kind === "global")) kind = "project";
    // The marketplace shortcut is a way of naming a service, so it resolves to one:
    // rules written here are the same rows the Service scope would show.
    const ruleScope = ruleScopeFor(kind);

    // Only the one target in the URL - or the first one, when it names none - is read
    // here; the picker pages the rest from the server as somebody scrolls.
    const [resolved, marketplace] = await Promise.all([
        kind === "polaris" || kind === "global"
            ? null
            : scopeOptions.resolveFirewallScope(userId, kind, id),
        // Nothing installed from the marketplace means no shortcut to offer.
        kind === "marketplace"
            ? null
            : scopeOptions.resolveFirewallScope(userId, "marketplace", undefined)
    ]);
    // An id that is not the caller's must not silently resolve to their first
    // project - that would be a link to someone else's rules quietly rewritten
    // into a link to their own.
    if (resolved?.refused) notFound();
    const chosen = resolved?.option ?? null;
    const scopeId = chosen?.id ?? "";
    const label = chosen ? scopeOptions.firewallScopeLabel(chosen) : "";
    const offerMarketplace = kind === "marketplace" || Boolean(marketplace?.option);
    return {
        kind,
        ruleScope,
        scopeId,
        label,
        offerMarketplace,
        description: describe(kind, label, t)
    };
}
