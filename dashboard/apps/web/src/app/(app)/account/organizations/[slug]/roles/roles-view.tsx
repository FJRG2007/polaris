"use client";

/**
 * The role editor. One card per role, each holding the whole answer to "what can
 * somebody with this role do here" as a grid grouped by the app each permission
 * acts in.
 *
 * Save only lights up when the grid differs from what was loaded, so a role you
 * opened, poked at and put back is not a write. Admin is shown but not editable:
 * it holds everything, including permissions a later version of Polaris adds, and
 * narrowing the one role that exists to be unrestricted is how an organization
 * locks itself out of its own settings.
 *
 * Seeing the organization is not in the grid. Everybody on a roster can, by
 * definition - a role that could not would be somebody who belongs here and gets
 * turned away at every door.
 */

import * as core from "@polaris/core";
import { createContext, useContext, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { runAction } from "@/lib/run-action";
import { IdCard, Plus, Trash2 } from "lucide-react";
import { useConfirm } from "@/components/confirm-dialog";
import type { OrgRoleView } from "@/lib/orgs/role-service";
import {
    GRANTABLE,
    useOrgPermissionSections,
    type AppOrgPermissionView
} from "../org-permission-catalog";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { HeldPermissionSections } from "@/components/permission-sections";
import {
    createOrgRoleAction,
    deleteOrgRoleAction,
    updateOrgRoleAction
} from "@/app/(app)/account/organizations/actions";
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
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Input,
    settingType,
    Textarea,
    useResetOnOpen
} from "@polaris/ui";

/** The installed apps' own permissions, drawn after Polaris's, one group per app. */
const AppPermissions = createContext<readonly AppOrgPermissionView[]>([]);

/** The organization permissions this Polaris lists: those of installed apps and of every
 *  Polaris. Resolved on the server; a grant outside it is kept, only not drawn. */
const Listed = createContext<ReadonlySet<string>>(new Set(GRANTABLE));

function sameSet(held: Set<string>, saved: readonly string[]): boolean {
    const relevant = saved.filter((permission) => permission !== "org.read");
    return held.size === relevant.length && relevant.every((permission) => held.has(permission));
}

export function RolesView({
    orgId,
    orgSlug,
    roles,
    listed,
    appPermissions = []
}: {
    orgId: string;
    orgSlug: string;
    roles: OrgRoleView[];
    listed: readonly string[];
    /** What the installed apps let a role do, worded for the reader. */
    appPermissions?: readonly AppOrgPermissionView[];
}) {
    const t = useTranslations("accountOrgs");
    const [creating, setCreating] = useState(false);
    const shown = useMemo(
        () => new Set(listed.filter((permission) => permission !== "org.read")),
        [listed]
    );

    return (
        <Listed.Provider value={shown}>
            <AppPermissions.Provider value={appPermissions}>
                <div className="flex flex-col gap-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className={cn(settingType.body, "text-muted-foreground")}>
                            {t.rich("roles.intro", {
                                people: (chunks) => (
                                    <a
                                        key="people"
                                        href={`/account/organizations/${orgSlug}/people`}
                                        className="hover:text-foreground underline"
                                    >
                                        {chunks}
                                    </a>
                                )
                            })}
                        </p>
                        <Button size="sm" onClick={() => setCreating(true)}>
                            <Plus className="size-4 shrink-0" /> {t("roles.new")}
                        </Button>
                    </div>

                    {roles.map((role) => (
                        <RoleCard key={role.id} orgId={orgId} role={role} />
                    ))}

                    <NewRoleDialog orgId={orgId} open={creating} onOpenChange={setCreating} />
                </div>
            </AppPermissions.Provider>
        </Listed.Provider>
    );
}

function RoleCard({ orgId, role }: { orgId: string; role: OrgRoleView }) {
    const t = useTranslations("accountOrgs");
    const router = useRouter();
    const [confirm, confirmElement] = useConfirm();
    const [held, setHeld] = useState<Set<string>>(
        () => new Set(role.permissions.filter((permission) => permission !== "org.read"))
    );
    // Counted over what this instance lists, so an app that is not installed does
    // not add permissions nobody can see to either number.
    const listed = useContext(Listed);
    const shownHeld = [...held].filter((permission) => listed.has(permission)).length;
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");

    const locked =
        role.slug === core.UNEDITABLE_ORG_ROLE ||
        role.permissions.includes(core.ALL_ORG_PERMISSIONS);
    const dirty = useMemo(() => !sameSet(held, role.permissions), [held, role.permissions]);

    const run = async (work: () => Promise<{ error?: string }>) => {
        setBusy(true);
        const result = await runAction(work, setError);
        setBusy(false);
        if (!result || result.error) {
            if (result?.error) setError(result.error);
            return;
        }
        setError("");
        router.refresh();
    };

    return (
        <Card>
            <CardHeader className="flex-row flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <CardTitle className="flex items-center gap-2">
                        <IdCard className="size-4 shrink-0" />
                        {role.name}
                    </CardTitle>
                    <span className={settingType.hint}>@{role.slug}</span>
                    {role.system ? <Badge>{t("roles.builtIn")}</Badge> : null}
                    {role.restricted ? (
                        <Badge variant="neutral">{t("roles.noImplicitAccess")}</Badge>
                    ) : null}
                    <span className={settingType.hint}>
                        {t("roles.people", { count: role.memberCount })}
                    </span>
                </div>
                {!role.system && (
                    <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        aria-label={t("roles.deleteLabel", { name: role.name })}
                        title={t("roles.deleteLabel", { name: role.name })}
                        onClick={async () => {
                            const ok = await confirm({
                                title: t("roles.deleteTitle", { name: role.name }),
                                description:
                                    role.memberCount === 0
                                        ? t("roles.deleteNobody")
                                        : t("roles.deleteSome", { count: role.memberCount }),
                                confirmLabel: t("roles.deleteConfirm"),
                                danger: true
                            });
                            if (ok) await run(() => deleteOrgRoleAction(orgId, role.slug));
                        }}
                    >
                        <Trash2 className="size-4 shrink-0" />
                    </Button>
                )}
            </CardHeader>
            <CardBody className="flex flex-col gap-4">
                {role.description && (
                    <p className={cn(settingType.body, "text-muted-foreground")}>
                        {role.description}
                    </p>
                )}
                {locked ? (
                    <p className={cn(settingType.body, "text-muted-foreground")}>
                        {t("roles.locked")}
                    </p>
                ) : (
                    <>
                        <PermissionGrid
                            held={held}
                            disabled={busy}
                            storageKey={`org.roles.${role.id}`}
                            onChange={setHeld}
                        />
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <p className={settingType.hint}>
                                {role.restricted
                                    ? shownHeld === 0
                                        ? t("roles.restrictedNone")
                                        : t("roles.restrictedSome", {
                                              held: shownHeld,
                                              total: listed.size
                                          })
                                    : shownHeld === 0
                                      ? t("roles.plainNone")
                                      : t("roles.plainSome", {
                                            held: shownHeld,
                                            total: listed.size
                                        })}
                            </p>
                            <Button
                                size="sm"
                                disabled={busy || !dirty}
                                onClick={() =>
                                    void run(() =>
                                        updateOrgRoleAction(orgId, role.slug, {
                                            name: role.name,
                                            description: role.description,
                                            permissions: [...held]
                                        })
                                    )
                                }
                            >
                                {t("form.save")}
                            </Button>
                        </div>
                    </>
                )}
                {error && (
                    <p role="alert" className={settingType.error}>
                        {error}
                    </p>
                )}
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
    held: Set<string>;
    disabled: boolean;
    storageKey?: string;
    onChange: (next: Set<string>) => void;
}) {
    const listed = useContext(Listed);
    const fromApps = useContext(AppPermissions);
    const sections = useOrgPermissionSections(listed, fromApps);

    return (
        <HeldPermissionSections
            sections={sections}
            held={held}
            disabled={disabled}
            storageKey={storageKey}
            onToggle={(ids, on) => {
                const next = new Set(held);
                for (const id of ids) {
                    if (on) next.add(id);
                    else next.delete(id);
                }
                onChange(next);
            }}
        />
    );
}

function NewRoleDialog({
    orgId,
    open,
    onOpenChange
}: {
    orgId: string;
    open: boolean;
    onOpenChange: (open: boolean) => void;
}) {
    const t = useTranslations("accountOrgs");
    const router = useRouter();
    const [name, setName] = useState("");
    const [slug, setSlug] = useState("");
    const [slugTouched, setSlugTouched] = useState(false);
    const [description, setDescription] = useState("");
    const [held, setHeld] = useState<Set<string>>(new Set());
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    useResetOnOpen(open, () => {
        setName("");
        setSlug("");
        setSlugTouched(false);
        setDescription("");
        setHeld(new Set());
        setError("");
    });

    const parsed = core.orgRoleSchema.safeParse({
        name,
        slug,
        description,
        permissions: [...held]
    });

    const reset = () => {
        setName("");
        setSlug("");
        setSlugTouched(false);
        setDescription("");
        setHeld(new Set());
        setError("");
    };

    return (
        <Dialog
            open={open}
            onOpenChange={(next) => {
                onOpenChange(next);
                if (!next) reset();
            }}
        >
            <DialogContent className="max-w-2xl">
                <DialogHeader>
                    <DialogTitle>{t("roles.create.title")}</DialogTitle>
                    <DialogDescription>{t("roles.create.body")}</DialogDescription>
                </DialogHeader>
                <form
                    className="flex flex-col gap-3"
                    onSubmit={async (event) => {
                        event.preventDefault();
                        if (!parsed.success) return;
                        setBusy(true);
                        const result = await runAction(
                            () => createOrgRoleAction(orgId, parsed.data),
                            setError
                        );
                        setBusy(false);
                        if (!result || result.error) {
                            if (result?.error) setError(result.error);
                            return;
                        }
                        onOpenChange(false);
                        reset();
                        router.refresh();
                    }}
                >
                    <div className="flex flex-wrap gap-3">
                        <label
                            className={cn(settingType.hint, "flex min-w-40 flex-1 flex-col gap-1")}
                        >
                            {t("form.name")}
                            <Input
                                value={name}
                                autoFocus
                                placeholder={t("roles.create.namePlaceholder")}
                                onChange={(event) => {
                                    setName(event.target.value);
                                    if (!slugTouched) setSlug(core.suggestSlug(event.target.value));
                                }}
                            />
                        </label>
                        <label
                            className={cn(settingType.hint, "flex min-w-40 flex-1 flex-col gap-1")}
                        >
                            {t("form.handle")}
                            <Input
                                value={slug}
                                placeholder={t("roles.create.handlePlaceholder")}
                                onChange={(event) => {
                                    setSlugTouched(true);
                                    setSlug(event.target.value);
                                }}
                            />
                        </label>
                    </div>
                    <label className={cn(settingType.hint, "flex flex-col gap-1")}>
                        {t("form.description")}
                        <Textarea
                            value={description}
                            rows={2}
                            placeholder={t("roles.create.descriptionPlaceholder")}
                            onChange={(event) => setDescription(event.target.value)}
                        />
                    </label>
                    <PermissionGrid held={held} disabled={busy} onChange={setHeld} />
                    {error && (
                        <p
                            role="alert"
                            className={cn(
                                settingType.body,
                                "bg-danger-soft text-danger-ink rounded-md px-3 py-2"
                            )}
                        >
                            {error}
                        </p>
                    )}
                    <DialogFooter>
                        <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
                            {t("form.cancel")}
                        </Button>
                        <Button type="submit" disabled={busy || !parsed.success}>
                            {t("form.create")}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}
