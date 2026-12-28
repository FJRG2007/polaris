"use client";

/**
 * The roles editor. One card per role, each holding the whole answer to "what can
 * this role do" as a grid of permissions grouped the way the dashboard is.
 *
 * Two behaviors are worth naming. Permissions that imply one another are kept
 * honest as you click - taking "delete files" brings "see files" with it, and
 * dropping "see files" drops everything that cannot stand without it - so a role
 * can never be saved in a shape the evaluator would have to guess about. And Save
 * only lights up when the grid actually differs from what was loaded, so a role
 * you opened, poked at and put back is not a write.
 *
 * "View as" is here rather than on its own screen because this is where the
 * question comes up: you have just decided what a role may do, and the next thing
 * you want is to see it.
 */

import { createContext, useContext, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Eye, Plus, Trash2 } from "lucide-react";
import type { RoleView } from "@/lib/role-service";
import { useConfirm } from "@/components/confirm-dialog";
import { viewAsRoleAction } from "@/app/(app)/view-as-actions";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { HeldPermissionSections } from "@/components/permission-sections";
import { groupByArea } from "@/lib/permission-sections";
import { areaLabel, permissionLabel } from "@/lib/permission-labels";
import { createRoleAction, deleteRoleAction, setRolePermissionsAction } from "./actions";
import {
    impliedBy,
    knownPermissions,
    permissionMeta,
    UNEDITABLE_ROLE,
    type Permission
} from "@polaris/core";
import {
    Badge,
    Button,
    Card,
    CardBody,
    CardHeader,
    CardTitle,
    cn,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    Input,
    settingType,
    useOptimisticRemove,
    removingRow
} from "@polaris/ui";

/** The permissions of each area, in the order the areas were declared, an
 *  installed app's own permissions included (registered from its manifest). */
function areas(): { area: string; permissions: Permission[] }[] {
    return groupByArea(knownPermissions(), (permission) => permissionMeta(permission).area).map(
        ([area, permissions]) => ({ area, permissions })
    );
}

/** The permissions this Polaris lists: those of installed apps and of every
 *  Polaris. Resolved on the server; a grant outside it is kept, only not drawn. */
const Listed = createContext<ReadonlySet<Permission>>(new Set(knownPermissions()));

/** Everything that cannot be held without `permission`. */
function dependents(permission: Permission): Permission[] {
    return knownPermissions().filter((candidate) => impliedBy(candidate).includes(permission));
}

/** Apply one click, carrying implied grants in and dependent grants out. */
function toggle(held: Set<Permission>, permission: Permission, on: boolean): Set<Permission> {
    const next = new Set(held);
    if (on) {
        next.add(permission);
        for (const implied of impliedBy(permission)) next.add(implied);
    } else {
        next.delete(permission);
        for (const dependent of dependents(permission)) next.delete(dependent);
    }
    return next;
}

function sameSet(a: Set<Permission>, b: readonly Permission[]): boolean {
    return a.size === b.length && b.every((permission) => a.has(permission));
}

export function RolesAdmin({
    roles,
    listed
}: {
    roles: RoleView[];
    listed: readonly Permission[];
}) {
    const t = useTranslations("admin");
    const [creating, setCreating] = useState(false);
    const router = useRouter();
    const removal = useOptimisticRemove(roles, (role) => role.id);

    const shown = useMemo(() => new Set(listed), [listed]);

    return (
        <Listed.Provider value={shown}>
            <div className="flex flex-col gap-4">
                <div className="flex justify-end">
                    <Button size="sm" onClick={() => setCreating(true)}>
                        <Plus className="size-4" />
                        {t("roles.newRole")}
                    </Button>
                </div>
                {roles.map((role) => (
                    <RoleCard
                        key={role.id}
                        role={role}
                        deleting={removal.isRemoving(role.id)}
                        onDelete={(onRefused) =>
                            void removal.remove(role.id, () => deleteRoleAction(role.id), {
                                keep: true,
                                onRefused,
                                onRemoved: () => router.refresh()
                            })
                        }
                    />
                ))}
                {creating ? <NewRoleDialog onOpenChange={setCreating} /> : null}
            </div>
        </Listed.Provider>
    );
}

function RoleCard({
    role,
    deleting,
    onDelete: deleteRole
}: {
    role: RoleView;
    deleting: boolean;
    onDelete: (onRefused: (message: string) => void) => void;
}) {
    const t = useTranslations("admin");
    const tc = useTranslations("common");
    const router = useRouter();
    const [confirm, confirmElement] = useConfirm();
    const [held, setHeld] = useState<Set<Permission>>(() => new Set(role.permissions));
    // Counted over what this instance lists, so an app that is not installed does
    // not add permissions nobody can see to either number.
    const listed = useContext(Listed);
    const shownHeld = [...held].filter((permission) => listed.has(permission)).length;
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const locked = role.wildcard || role.name === UNEDITABLE_ROLE;
    const dirty = useMemo(() => !sameSet(held, role.permissions), [held, role.permissions]);

    async function run(action: () => Promise<{ error?: string }>) {
        setBusy(true);
        setError(null);
        const result = await action();
        setBusy(false);
        if (result.error) {
            setError(result.error);
            return false;
        }
        router.refresh();
        return true;
    }

    async function onDelete() {
        const ok = await confirm({
            title: t("roles.delete.title", { name: role.name }),
            description: t("roles.delete.description"),
            confirmLabel: t("roles.delete.confirm"),
            cancelLabel: tc("actions.cancel"),
            danger: true
        });
        if (ok) deleteRole(setError);
    }

    async function onViewAs() {
        if (await run(() => viewAsRoleAction(role.id))) router.push("/");
    }

    return (
        <Card inert={deleting} className={cn(deleting && removingRow)}>
            <CardHeader className="flex-row flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <CardTitle>{role.name}</CardTitle>
                    {role.isSystem ? <Badge>{t("roles.builtIn")}</Badge> : null}
                    <span className={settingType.hint}>
                        {t("roles.peopleCount", { count: role.memberCount })}
                    </span>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                    <Button
                        size="sm"
                        variant="ghost"
                        aria-label={t("roles.viewAs.label", { name: role.name })}
                        title={t("roles.viewAs.label", { name: role.name })}
                        disabled={busy}
                        onClick={() => void onViewAs()}
                    >
                        <Eye className="size-4" />
                        {t("roles.viewAs.button")}
                    </Button>
                    {role.isSystem ? null : (
                        <Button
                            size="sm"
                            variant="ghost"
                            aria-label={t("roles.delete.label", { name: role.name })}
                            title={t("roles.delete.label", { name: role.name })}
                            disabled={busy}
                            onClick={() => void onDelete()}
                        >
                            <Trash2 className="size-4" />
                        </Button>
                    )}
                </div>
            </CardHeader>
            <CardBody className="flex flex-col gap-4">
                {locked ? (
                    <p className={cn(settingType.body, "text-muted-foreground")}>
                        {t("roles.locked")}
                    </p>
                ) : (
                    <>
                        <PermissionGrid
                            held={held}
                            disabled={busy}
                            storageKey={`admin.roles.${role.id}`}
                            onChange={setHeld}
                        />
                        <div className="flex items-center justify-between gap-2">
                            <p className={settingType.hint}>
                                {shownHeld === 0
                                    ? t("roles.held.none")
                                    : t("roles.held.count", {
                                          held: shownHeld,
                                          total: listed.size
                                      })}
                            </p>
                            <Button
                                size="sm"
                                disabled={busy || !dirty}
                                onClick={() =>
                                    void run(() =>
                                        setRolePermissionsAction(role.id, {
                                            permissions: [...held]
                                        })
                                    )
                                }
                            >
                                {tc("actions.save")}
                            </Button>
                        </div>
                    </>
                )}
                {error ? <p className={settingType.error}>{error}</p> : null}
            </CardBody>
            {confirmElement}
        </Card>
    );
}

function PermissionGrid({
    held,
    disabled,
    storageKey,
    onChange
}: {
    held: Set<Permission>;
    disabled: boolean;
    storageKey?: string;
    onChange: (next: Set<Permission>) => void;
}) {
    const t = useTranslations("admin");
    const listed = useContext(Listed);
    const sections = useMemo(
        () =>
            areas()
                .map(({ area, permissions }) => ({
                    id: area,
                    label: areaLabel(t, area),
                    items: permissions
                        .filter((permission) => listed.has(permission))
                        .map((permission) => ({
                            id: permission,
                            label: permissionLabel(t, permission)
                        }))
                }))
                .filter((section) => section.items.length > 0),
        [t, listed]
    );

    return (
        <HeldPermissionSections
            sections={sections}
            held={held}
            disabled={disabled}
            storageKey={storageKey}
            onToggle={(ids, on) => onChange(ids.reduce((next, id) => toggle(next, id, on), held))}
        />
    );
}

function NewRoleDialog({ onOpenChange }: { onOpenChange: (open: boolean) => void }) {
    const t = useTranslations("admin");
    const tc = useTranslations("common");
    const router = useRouter();
    const [name, setName] = useState("");
    const [held, setHeld] = useState<Set<Permission>>(new Set());
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    async function create() {
        setBusy(true);
        setError(null);
        const result = await createRoleAction({ name, permissions: [...held] });
        setBusy(false);
        if (result.error) {
            setError(result.error);
            return;
        }
        onOpenChange(false);
        router.refresh();
    }

    return (
        <Dialog open onOpenChange={onOpenChange}>
            <DialogContent className="max-h-[85vh] max-w-2xl overflow-y-auto overscroll-contain">
                <DialogHeader>
                    <DialogTitle>{t("roles.create.title")}</DialogTitle>
                    <DialogDescription>{t("roles.create.description")}</DialogDescription>
                </DialogHeader>
                <div className="flex flex-col gap-4">
                    <div className="flex flex-col gap-1">
                        <label className={settingType.body} htmlFor="role-name">
                            {t("roles.create.name")}
                        </label>
                        <Input
                            id="role-name"
                            placeholder={t("roles.create.namePlaceholder")}
                            value={name}
                            onChange={(event) => setName(event.target.value)}
                        />
                    </div>
                    <PermissionGrid held={held} disabled={busy} onChange={setHeld} />
                    {error ? <p className={settingType.error}>{error}</p> : null}
                    <div className="flex flex-wrap justify-end gap-2">
                        <Button variant="ghost" onClick={() => onOpenChange(false)}>
                            {tc("actions.cancel")}
                        </Button>
                        <Button
                            disabled={busy || name.trim().length === 0}
                            onClick={() => void create()}
                        >
                            {busy ? t("roles.create.creating") : t("roles.create.submit")}
                        </Button>
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
}
