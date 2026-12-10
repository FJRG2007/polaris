"use client";

/**
 * Who a model is added for. "Just me" is always there; the organizations a
 * person may offer models to are read from the server as the menu opens,
 * searched by name and paged as it is scrolled, since a deployment can have
 * thousands of them.
 */

import { useCallback } from "react";
import type { PickScope } from "@/lib/marketplace/pick-scope";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { AsyncSelect, cn, settingType, type AsyncLoad } from "@polaris/ui";
import { searchScopesAction } from "@/app/(app)/polar/settings/marketplace/actions";

interface OrgOption {
    id: string;
    name: string;
}

const ACCOUNT = "account";

/** The scope being added for, with its name for the trigger. */
export interface ScopeChoice {
    scope: PickScope;
    label: string;
}

export function ScopePicker({ choice, onChoose }: { choice: ScopeChoice; onChoose: (next: ScopeChoice) => void }) {
    const t = useTranslations("modelMarket");
    const load = useCallback<AsyncLoad<OrgOption>>(async ({ query, cursor }) => searchScopesAction({ query, cursor }), []);
    const value = choice.scope.kind === "org" ? choice.scope.orgId : ACCOUNT;
    return (
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
            <span className={cn(settingType.hint, "shrink-0")}>{t("scope.title")}</span>
            <div className="w-64 max-w-full">
                <AsyncSelect<OrgOption>
                    aria-label={t("scope.title")}
                    value={value}
                    selectedLabel={choice.label}
                    load={load}
                    cacheKey="market-scopes"
                    itemValue={org => org.id}
                    itemLabel={org => org.name}
                    fixed={[{ value: ACCOUNT, label: t("scope.account") }]}
                    searchPlaceholder={t("scope.search")}
                    emptyText={t("scope.empty")}
                    onValueChange={(next, org) =>
                        onChoose(
                            next === ACCOUNT || !org
                                ? { scope: { kind: "account" }, label: t("scope.account") }
                                : { scope: { kind: "org", orgId: org.id }, label: org.name }
                        )
                    }
                />
            </div>
        </div>
    );
}
