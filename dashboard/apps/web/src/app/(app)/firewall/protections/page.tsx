/**
 * Every protection of one scope on one page (/firewall/protections), grouped by what it
 * is against, with the scope in the address like the rules page beside it.
 */

import { loadScope } from "../load-scope";
import { ScopePicker } from "../scope-picker";
import { scopeNeedsTarget } from "../scope-kinds";
import { getTranslations } from "@/lib/i18n/request";
import { ProtectionsEditor } from "./protections-editor";
import { requirePermission, userHasManage } from "@/lib/session";

export const dynamic = "force-dynamic";

export default async function ProtectionsPage({
    searchParams
}: {
    searchParams: Promise<{ scope?: string; id?: string }>;
}) {
    const { scope, id } = await searchParams;
    const user = await requirePermission("deploy.manage");
    const canOperate = await userHasManage(user, "system.manage");
    const t = await getTranslations("firewall");
    const loaded = await loadScope(user.id, canOperate, scope, id);
    const { kind, ruleScope, scopeId, label } = loaded;
    const rules = new URLSearchParams({ scope: kind, ...(scopeId ? { id: scopeId } : {}) });
    return (
        <div className="flex w-full flex-col gap-5">
            <div className="flex flex-col gap-3">
                <div className="flex min-w-0 flex-col gap-1">
                    <h1 className="text-[1.0625rem] font-semibold tracking-tight">
                        {t("protections.title")}
                    </h1>
                    <p className="text-sm text-muted-foreground">{loaded.description}</p>
                </div>
                <ScopePicker
                    kind={kind}
                    id={scopeId}
                    label={label}
                    offerMarketplace={loaded.offerMarketplace}
                    canOperate={canOperate}
                />
            </div>
            {scopeNeedsTarget(kind) && !scopeId ? (
                <p className="rounded-md border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground">
                    {t("page.nothing")}
                </p>
            ) : (
                <ProtectionsEditor
                    key={`${ruleScope}:${scopeId}`}
                    scopeType={ruleScope}
                    scopeId={scopeId}
                    rulesHref={`/firewall?${rules.toString()}`}
                />
            )}
        </div>
    );
}
