"use client";

import * as ui from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { ApGroup } from "@/lib/router/equipment/network-service";

/**
 * Where a Wi-Fi network is broadcast: every access point, or the controller's groups
 * of them. Nothing is shown while the controller has no groups, so a site without
 * them sees what it always did.
 */
export function ApGroupPicker({
    groups,
    selected,
    onChange
}: {
    groups: readonly ApGroup[] | null;
    selected: readonly string[];
    onChange: (next: string[]) => void;
}) {
    const t = useTranslations("router");
    if (!groups || groups.length === 0) return null;
    const grouped = selected.length > 0;
    return (
        <fieldset className="flex min-w-0 flex-col gap-1 sm:col-span-2">
            <legend className="text-sm font-medium">{t("equipment.broadcastOn")}</legend>
            <label className="flex items-center gap-1.5 text-sm">
                <input
                    type="radio"
                    name="broadcast"
                    checked={!grouped}
                    onChange={() => onChange([])}
                />
                {t("equipment.broadcastAll")}
            </label>
            <label className="flex items-center gap-1.5 text-sm">
                <input
                    type="radio"
                    name="broadcast"
                    checked={grouped}
                    onChange={() => onChange(grouped ? [...selected] : [groups[0]!.id])}
                />
                {t("equipment.broadcastGroups")}
            </label>
            {grouped ? (
                <div className="flex min-w-0 flex-wrap gap-x-4 gap-y-1 pl-6">
                    {groups.map((group) => (
                        <label key={group.id} className="flex min-w-0 items-center gap-1.5 text-sm">
                            <ui.Checkbox
                                checked={selected.includes(group.id)}
                                onChange={(event) =>
                                    onChange(
                                        event.target.checked
                                            ? [...selected, group.id]
                                            : selected.filter((one) => one !== group.id)
                                    )
                                }
                            />
                            <span className="min-w-0 truncate" title={group.name}>
                                {t("equipment.groupName", {
                                    name: group.name,
                                    count: group.devices
                                })}
                            </span>
                        </label>
                    ))}
                </div>
            ) : null}
            <p className="text-xs text-muted-foreground">{t("equipment.broadcastHint")}</p>
        </fieldset>
    );
}
