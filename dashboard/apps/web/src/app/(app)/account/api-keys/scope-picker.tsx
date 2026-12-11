"use client";

/**
 * Choosing what a key may do: the shared permission list
 * (`components/permission-picker.tsx`) in a key's vocabulary - its permissions,
 * filed under the areas of `SCOPE_GROUPS`, an installed app's own permissions
 * under that app's name, and anything else under "Other".
 *
 * Only scopes the owner holds are offered; the server re-checks that anyway. A
 * coarse app permission an app has since split into finer ones is offered only
 * to a key that already carries it, so it can still be taken away.
 */

import { useMemo } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { readsByName } from "@/lib/permission-groups";
import { PermissionPicker, areaTitle, type PermissionArea } from "@/components/permission-picker";
import {
    expandPermissions,
    impliedBy,
    isAppWritePermission,
    isDangerousPermission,
    isLegacyPermission,
    type Permission
} from "@polaris/core";
import { SCOPE_GROUPS, scopeAppArea, scopeHint, scopeLabel } from "@/lib/api-key-scopes";

const expand = (scopes: readonly Permission[]) => expandPermissions(scopes);
const isWrite = (scope: Permission) => isAppWritePermission(scope) || !readsByName(scope);

export function ScopePicker({
    available,
    selected,
    onChange
}: {
    available: readonly Permission[];
    /** Scopes ticked by hand. What the key carries is this, expanded. */
    selected: readonly Permission[];
    onChange: (scopes: Permission[]) => void;
}) {
    const t = useTranslations("account");

    const areas = useMemo(() => {
        const current = new Set(selected);
        const shown = available.filter((scope) => !isLegacyPermission(scope) || current.has(scope));
        const offered = new Set(shown);
        const named: PermissionArea<Permission>[] = SCOPE_GROUPS.map((group) => ({
            title: areaTitle(t, group.title),
            scopes: group.scopes.filter((scope) => offered.has(scope)),
            app: group.app,
            levels: group.levels
        })).filter((group) => group.scopes.length > 0);
        const listed = new Set(named.flatMap((group) => group.scopes));
        // An installed app's own permissions, one area per app under its name.
        const apps = new Map<string, { title: string; scopes: Permission[]; app: string }>();
        for (const scope of shown) {
            const area = listed.has(scope) ? null : scopeAppArea(scope);
            if (!area) continue;
            const group = apps.get(area.app) ?? { title: area.title, scopes: [], app: area.app };
            group.scopes.push(scope);
            apps.set(area.app, group);
            listed.add(scope);
        }
        named.push(...apps.values());
        const rest = shown.filter((scope) => !listed.has(scope));
        return rest.length > 0 ? [...named, { title: t("apiKeys.scopes.other"), scopes: rest }] : named;
    }, [available, selected, t]);

    return (
        <PermissionPicker<Permission>
            areas={areas}
            selected={selected}
            onChange={onChange}
            expand={expand}
            implies={impliedBy}
            label={scopeLabel}
            hint={scopeHint}
            isWrite={isWrite}
            dangerous={isDangerousPermission}
            emptyText={t("apiKeys.scopes.noneHeld")}
        />
    );
}
