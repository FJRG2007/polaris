/**
 * The firewall's rules (/firewall). The instance-wide sections - traffic, trusted
 * addresses, bans, jails - are the pages beside it (`firewall-sections.ts`).
 *
 * Structured the way a firewall is actually used, which is the way Cloudflare
 * structures one: pick what the rules apply to at the top, then work down through the
 * rules themselves. The scope lives in the URL (`?scope=project&id=...`), so a
 * service's own page can link straight at its rules and a reload lands back where it
 * was.
 *
 * A scope is anything a rule can sensibly be attached to: Polaris's own ingress, every
 * deployed service at once, a group of servers, one server, a project, an environment,
 * or a single service. They merge broadest-first, so a narrower scope can restrict
 * further and never loosen.
 */

import { WafEditor } from "./waf-editor";
import { loadScope } from "./load-scope";
import { ScopePicker } from "./scope-picker";
import { clientIp } from "@/lib/request-context";
import { requirePermission, userHasManage } from "@/lib/session";
import { firewallSlot } from "@/lib/app-extensions/registry";
import { AppSlotView } from "@/components/app-extensions/installed-client";
import { getTranslations } from "@/lib/i18n/request";
import { scopeNeedsTarget } from "./scope-kinds";

export const dynamic = "force-dynamic";

export default async function FirewallPage({
    searchParams
}: {
    searchParams: Promise<{ scope?: string; id?: string; rule?: string }>;
}) {
    const { scope, id, rule } = await searchParams;
    const user = await requirePermission("deploy.manage");
    const canOperate = await userHasManage(user, "system.manage");
    const t = await getTranslations("firewall");

    const { kind, ruleScope, scopeId, label, offerMarketplace, description } = await loadScope(
        user.id,
        canOperate,
        scope,
        id
    );
    // A service an installed app runs may be guarded by something else entirely -
    // a game server by its player list, not the HTTP rules below. Asked only when
    // one service is in scope, which is the only case where it can be one.
    const appSection =
        ruleScope === "application" && scopeId
            ? await firewallSlot(user.id, scopeId).catch(() => null)
            : null;
    // Read once: the editor offers it for the allowlist, and the anomaly panel marks
    // the reader's own address so a finding about themselves reads as one.
    const callerIp = (await clientIp()) ?? null;

    return (
        <div className="flex w-full flex-col gap-5">
            <div className="flex flex-col gap-3">
                <div className="flex min-w-0 items-baseline gap-2">
                    <h1 className="text-[1.0625rem] font-semibold tracking-tight">
                        {t("page.title")}
                    </h1>
                    {/* The selects live in the app bar on a wide screen, where the
                        chosen scope is no longer next to the title - so the title
                        carries it. */}
                    {label ? (
                        <span
                            className="hidden min-w-0 truncate text-sm text-muted-foreground md:inline"
                            title={label}
                        >
                            {label}
                        </span>
                    ) : null}
                </div>
                <ScopePicker
                    kind={kind}
                    id={scopeId}
                    label={label}
                    offerMarketplace={offerMarketplace}
                    canOperate={canOperate}
                />
            </div>

            {scopeNeedsTarget(kind) && !scopeId ? (
                <p className="rounded-md border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground">
                    {t("page.nothing")}
                </p>
            ) : (
                <>
                    {appSection && <AppSlotView slot={appSection} />}
                    <WafEditor
                        key={`${ruleScope}:${scopeId}`}
                        scopeType={ruleScope}
                        scopeId={scopeId}
                        description={description}
                        // Polaris has a login of its own; sending its visitors round the
                        // guard's cross-domain handoff to reach it would be a loop.
                        offerLogin={kind !== "polaris"}
                        // A link from a service's settings opens straight on the rule it
                        // came from (`&rule=login`), not on the list it sits in.
                        initialRule={rule}
                        callerIp={callerIp}
                        canOperate={canOperate}
                    />
                </>
            )}
        </div>
    );
}
