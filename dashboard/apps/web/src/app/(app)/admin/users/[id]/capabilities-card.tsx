"use client";

/**
 * Switching one capability on or off for one person.
 *
 * Roles answer "what does somebody like this do", and that is the right question
 * almost always. This is for the exception: one person who needs the chat and
 * whose role does not carry it, one person who must not have it and whose role
 * does. Without it the only way to say that is a new role, which is how an
 * instance ends up with nine of them and nobody able to say what any means.
 *
 * Three states, not a switch. "Follow their role" is a real answer and is not
 * the same as off - an account with no override moves when the role moves, which
 * is the whole point of having roles - so a two-state control would quietly turn
 * every capability into a decision somebody never made the moment they touched
 * one.
 *
 * Grouped by area and starting collapsed on everything except what is already
 * overridden: fifty capabilities is a wall, and the ones that have been changed
 * are the ones somebody came here to see. An area with overrides can hand them
 * all back to the role at once, one existing write per override.
 */

import type { CapabilityState } from "./actions";
import { useCallback, useEffect, useMemo, useState } from "react";
import { setUserPermissionAction, userCapabilitiesAction } from "./actions";
import { Card, CardBody, Skeleton, cn, settingType } from "@polaris/ui";
import { useConfirm } from "@/components/confirm-dialog";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { OverridePermissionSections, type OverrideItem } from "@/components/permission-sections";
import { areaLabel, permissionLabel } from "@/lib/permission-labels";
import { groupByArea, type Section } from "@/lib/permission-sections";

type State = "inherit" | "allow" | "deny";

type Entry = CapabilityState & OverrideItem;

export function CapabilitiesCard({ userId, onSaved }: { userId: string; onSaved: () => void }) {
    const t = useTranslations("admin");
    const tc = useTranslations("common");
    const [confirm, confirmElement] = useConfirm();
    const [capabilities, setCapabilities] = useState<readonly CapabilityState[] | null>(null);
    const [isAdmin, setIsAdmin] = useState(false);
    const [error, setError] = useState("");
    const [busy, setBusy] = useState<string | null>(null);

    const load = useCallback(() => {
        void userCapabilitiesAction(userId).then((result) => {
            if (result.error) {
                setError(result.error);
                return;
            }
            setError("");
            setIsAdmin(result.isAdmin ?? false);
            setCapabilities(result.capabilities ?? []);
        });
    }, [userId]);

    useEffect(load, [load]);

    const sections = useMemo(
        () =>
            groupByArea(capabilities ?? [], (capability) => capability.area).map(
                ([area, entries]): Section<Entry> => ({
                    id: area,
                    label: areaLabel(t, area),
                    items: entries.map((capability) => ({
                        ...capability,
                        id: capability.permission,
                        label: permissionLabel(t, capability.permission)
                    }))
                })
            ),
        [capabilities, t]
    );

    const set = async (permission: string, state: State) => {
        setBusy(permission);
        const result = await setUserPermissionAction(userId, permission, state);
        setBusy(null);
        if (result.error) {
            setError(result.error);
            return;
        }
        load();
        onSaved();
    };

    /** Every override in an area handed back to the role, one write each. */
    const resetArea = async (section: Section<OverrideItem>) => {
        const overridden = section.items.filter((entry) => entry.override !== null);
        const ok = await confirm({
            title: t("usersDetail.capabilities.reset.title", { area: section.label }),
            description: t("usersDetail.capabilities.reset.description", {
                count: overridden.length
            }),
            confirmLabel: t("usersDetail.capabilities.reset.confirm"),
            cancelLabel: tc("actions.cancel")
        });
        if (!ok) return;
        setBusy(section.id);
        let failure = "";
        for (const entry of overridden) {
            const result = await setUserPermissionAction(userId, entry.id, "inherit");
            if (result.error) {
                failure = result.error;
                break;
            }
        }
        setBusy(null);
        setError(failure);
        load();
        onSaved();
    };

    return (
        <Card>
            <CardBody className="flex flex-col gap-3">
                <div>
                    <h2 className="text-sm font-medium">{t("usersDetail.capabilities.title")}</h2>
                    <p className={cn(settingType.body, "mt-1 text-muted-foreground")}>
                        {t("usersDetail.capabilities.hint")}
                    </p>
                </div>

                {isAdmin && (
                    <p
                        className={cn(
                            settingType.small,
                            "rounded-md bg-muted px-3 py-2 text-muted-foreground"
                        )}
                    >
                        {t("usersDetail.capabilities.admin")}
                    </p>
                )}

                {error && (
                    <p role="alert" className={settingType.error}>
                        {error}
                    </p>
                )}

                {capabilities === null ? (
                    <div className="flex flex-col gap-2" aria-hidden="true">
                        {[0, 1, 2].map((row) => (
                            <Skeleton key={row} className="h-8 w-full" />
                        ))}
                    </div>
                ) : (
                    <OverridePermissionSections
                        sections={sections}
                        storageKey="admin.capabilities"
                        busy={busy}
                        onSet={(permission, state) => void set(permission, state)}
                        onReset={(section) => void resetArea(section)}
                        words={{
                            onlyOverridden: t("usersDetail.capabilities.onlyOverridden"),
                            overriddenCount: (count) =>
                                t("usersDetail.capabilities.overriddenCount", { count }),
                            reset: t("usersDetail.capabilities.reset.button"),
                            roleAllows: t("usersDetail.capabilities.roleAllows"),
                            roleDoesNot: t("usersDetail.capabilities.roleDoesNot"),
                            inherit: t("usersDetail.capabilities.inherit"),
                            inheritTitle: t("usersDetail.capabilities.inheritTitle"),
                            allow: t("usersDetail.capabilities.allow"),
                            allowTitle: t("usersDetail.capabilities.allowTitle"),
                            deny: t("usersDetail.capabilities.deny"),
                            denyTitle: t("usersDetail.capabilities.denyTitle"),
                            label: (label) => t("usersDetail.capabilities.label", { label })
                        }}
                    />
                )}
            </CardBody>
            {confirmElement}
        </Card>
    );
}
