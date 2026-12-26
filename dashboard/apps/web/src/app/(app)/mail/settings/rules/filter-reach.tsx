"use client";

/**
 * Where a filter runs: this mailbox, all of them, only some, or all but some.
 * Drawn only when there is another mailbox on the shelf to choose.
 */

import * as core from "@polaris/core";
import * as flow from "@polaris/ui/automation";
import { Checkbox, SegmentedControl, cn, settingType } from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";

export function FilterReach({
    reach,
    portable,
    others,
    onChange
}: {
    reach: core.MailFilterReach;
    /** False when a step ties the filter to this mailbox (a folder, a label, a forward). */
    portable: boolean;
    /** The owner's other mailboxes on the same shelf. */
    others: readonly { readonly id: string; readonly address: string }[];
    onChange: (reach: core.MailFilterReach) => void;
}) {
    const t = useTranslations("mailSettings");
    if (others.length === 0) return null;
    const picking = reach.scope === "only" || reach.scope === "except";
    const pick = (scope: core.MailFilterScope) =>
        onChange({ scope, accounts: scope === "only" || scope === "except" ? reach.accounts : [] });
    const toggle = (id: string, on: boolean) =>
        onChange({
            scope: reach.scope,
            accounts: on ? [...reach.accounts, id] : reach.accounts.filter((one) => one !== id)
        });
    return (
        <flow.Field label={t("rules.reach.label")} path={["reach"]} className="min-w-0">
            {() => (
                <div className="flex min-w-0 flex-col gap-2">
                    <SegmentedControl
                        size="sm"
                        value={reach.scope}
                        onValueChange={pick}
                        aria-label={t("rules.reach.label")}
                        options={core.MAIL_FILTER_SCOPES.map((scope) => ({
                            value: scope,
                            label: t(`rules.reach.scopes.${scope}`),
                            disabled: scope !== "this" && !portable,
                            title: scope !== "this" && !portable ? t("rules.reach.homeOnly") : undefined
                        }))}
                    />
                    {!portable ? <p className={settingType.hint}>{t("rules.reach.homeOnly")}</p> : null}
                    {picking ? (
                        <ul className="flex min-w-0 flex-col gap-1">
                            {others.map((one) => (
                                <li key={one.id} className="min-w-0">
                                    <label className={cn(settingType.body, "flex min-w-0 items-center gap-2")}>
                                        <Checkbox
                                            checked={reach.accounts.includes(one.id)}
                                            onChange={(event) => toggle(one.id, event.target.checked)}
                                        />
                                        <span className="min-w-0 truncate" title={one.address}>
                                            {one.address}
                                        </span>
                                    </label>
                                </li>
                            ))}
                        </ul>
                    ) : null}
                </div>
            )}
        </flow.Field>
    );
}
