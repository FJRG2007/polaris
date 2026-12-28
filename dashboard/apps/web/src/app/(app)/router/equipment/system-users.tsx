"use client";

/** The accounts that can sign in to a router: added, moved between groups, given a new password, removed. */

import { removingRow, cn } from "@polaris/ui";
import * as reads from "../reads";
import { useState } from "react";
import * as ui from "@polaris/ui";
import type { UsersView } from "@/lib/router/equipment/system-service";
import { Field } from "../router-field";
import * as actions from "./system-actions";
import { ReadFailure } from "../read-failure";
import { KeyRound, Plus, Trash2 } from "lucide-react";
import { useConfirm } from "@/components/confirm-dialog";
import { useVpnRead } from "@/app/(app)/vpn/use-vpn-read";
import { NoticeLine, type Notice } from "./system-notice";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { usePasswordBreached } from "@/lib/use-password-safety";
import {
    MIN_PASSWORD,
    addUserSchema,
    passwordEchoesName,
    type SystemUser
} from "@/lib/router/equipment/system";

/** The router's own groups, said plainly: `full`, `write` and `read` ship with every router. */
const KNOWN_GROUPS = ["full", "write", "read"] as const;

const isKnownGroup = (group: string): group is (typeof KNOWN_GROUPS)[number] =>
    (KNOWN_GROUPS as readonly string[]).includes(group);

export function SystemUsers({ routerId }: { routerId: string }) {
    const t = useTranslations("router");
    const [confirm, confirmElement] = useConfirm();
    const read = useVpnRead(
        `router:system:users:${routerId}`,
        () => reads.readUsersAction({ routerId }),
        t("errors.generic")
    );
    const [adding, setAdding] = useState(false);
    const [password, setPassword] = useState<SystemUser | null>(null);
    const [notice, setNotice] = useState<Notice>(null);
    const view = read.data?.view ?? null;
    const groups = view?.groups.map((one) => one.name) ?? [];

    const [removingId, setRemovingId] = useState<string | null>(null);
    async function run(call: Promise<{ error: string } | { error?: undefined; view: UsersView }>) {
        const answer = await call.catch(() => ({ error: t("errors.generic") }));
        if (answer.error !== undefined) return setNotice({ tone: "danger", text: answer.error });
        read.set({ view: answer.view });
        setNotice({ tone: "success", text: t("equipment.system.saved") });
    }

    async function remove(user: SystemUser) {
        await confirm({
            title: t("equipment.system.removeUserTitle", { name: user.name }),
            description: t("equipment.system.removeUserBody"),
            confirmLabel: t("remove"),
            danger: true,
            run: async () => {
                setRemovingId(user.id);
                await run(actions.removeUserAction({ routerId, id: user.id }));
                setRemovingId(null);
            }
        });
    }

    return (
        <div className="flex min-w-0 flex-col gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
                <p className="min-w-0 flex-1 text-xs text-muted-foreground">
                    {t("equipment.system.usersHint")}
                </p>
                <ui.Button size="sm" variant="outline" onClick={() => setAdding(true)}>
                    <Plus className="size-4" aria-hidden />
                    {t("equipment.system.addUser")}
                </ui.Button>
            </div>
            <ReadFailure error={read.error} onRetry={read.reload} />
            <NoticeLine notice={notice} />
            {view === null ? (
                read.error ? null : (
                    <ui.Skeleton className="h-20 w-full" />
                )
            ) : (
                <ul className="flex min-w-0 flex-col gap-1">
                    {view.users.map((user) => (
                        <li
                            key={user.id}
                            inert={removingId === user.id || undefined}
                            className={cn(
                                "flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-border p-2",
                                removingId === user.id && removingRow
                            )}
                        >
                            <span className="min-w-0 truncate font-mono text-sm" title={user.name}>
                                {user.name}
                            </span>
                            {user.self ? (
                                <ui.Badge>{t("equipment.system.polarisAccount")}</ui.Badge>
                            ) : null}
                            {user.disabled ? (
                                <ui.Badge>{t("equipment.system.disabled")}</ui.Badge>
                            ) : null}
                            <div className="ms-auto flex min-w-0 items-center gap-1">
                                <span
                                    className="w-36"
                                    title={
                                        user.self ? t("equipment.system.errors.self") : undefined
                                    }
                                >
                                    <ui.Select
                                        aria-label={t("equipment.system.group")}
                                        value={user.group}
                                        disabled={user.self}
                                        onValueChange={(group) =>
                                            void run(
                                                actions.setUserGroupAction({
                                                    routerId,
                                                    id: user.id,
                                                    group
                                                })
                                            )
                                        }
                                        options={[...new Set([user.group, ...groups])].map(
                                            (name) => ({
                                                value: name,
                                                label: isKnownGroup(name)
                                                    ? t(`equipment.system.groups.${name}`)
                                                    : name
                                            })
                                        )}
                                    />
                                </span>
                                <ui.Button
                                    variant="ghost"
                                    size="icon"
                                    aria-label={t("equipment.system.changePassword")}
                                    title={
                                        user.self
                                            ? t("equipment.system.errors.self")
                                            : t("equipment.system.changePassword")
                                    }
                                    aria-disabled={user.self}
                                    onClick={() => !user.self && setPassword(user)}
                                >
                                    <KeyRound className="size-4" aria-hidden />
                                </ui.Button>
                                <ui.Button
                                    variant="ghost"
                                    size="icon"
                                    aria-label={t("remove")}
                                    title={
                                        user.self ? t("equipment.system.errors.self") : t("remove")
                                    }
                                    aria-disabled={user.self}
                                    onClick={() => !user.self && void remove(user)}
                                >
                                    <Trash2 className="size-4" aria-hidden />
                                </ui.Button>
                            </div>
                        </li>
                    ))}
                </ul>
            )}
            {adding ? (
                <AddUserDialog
                    routerId={routerId}
                    groups={groups}
                    onClose={() => setAdding(false)}
                    onAdded={(next) => {
                        read.set({ view: next });
                        setAdding(false);
                        setNotice({ tone: "success", text: t("equipment.system.saved") });
                    }}
                />
            ) : null}
            {password ? (
                <PasswordDialog
                    routerId={routerId}
                    user={password}
                    onClose={() => setPassword(null)}
                    onDone={() => {
                        setPassword(null);
                        setNotice({ tone: "success", text: t("equipment.system.saved") });
                    }}
                />
            ) : null}
            {confirmElement}
        </div>
    );
}

function AddUserDialog({
    routerId,
    groups,
    onClose,
    onAdded
}: {
    routerId: string;
    groups: readonly string[];
    onClose: () => void;
    onAdded: (view: UsersView) => void;
}) {
    const t = useTranslations("router");
    const [name, setName] = useState("");
    const [password, setPassword] = useState("");
    const [group, setGroup] = useState(groups.includes("read") ? "read" : (groups[0] ?? ""));
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const parsed = addUserSchema.safeParse({ routerId, name, password, group });
    const leaked = usePasswordBreached(password, MIN_PASSWORD);
    const echoes = passwordEchoesName(password, name);
    async function save() {
        if (!parsed.success || leaked || busy) return;
        setBusy(true);
        const answer = await actions
            .addUserAction(parsed.data)
            .catch(() => ({ error: t("errors.generic") }));
        setBusy(false);
        if (answer.error !== undefined) return setError(answer.error);
        onAdded(answer.view);
    }
    return (
        <ui.Dialog open onOpenChange={(open) => !open && onClose()}>
            <ui.DialogContent>
                <ui.DialogHeader>
                    <ui.DialogTitle>{t("equipment.system.addUser")}</ui.DialogTitle>
                    <ui.DialogDescription>{t("equipment.system.addUserBody")}</ui.DialogDescription>
                </ui.DialogHeader>
                <div className="flex min-w-0 flex-col gap-3">
                    <Field id="user-name" label={`${t("name")} *`}>
                        <ui.Input
                            id="user-name"
                            className="font-mono"
                            autoComplete="off"
                            maxLength={32}
                            value={name}
                            onChange={(event) => setName(event.target.value)}
                        />
                    </Field>
                    <Field
                        id="user-password"
                        label={`${t("equipment.password")} *`}
                        hint={t("equipment.system.passwordHint", { min: MIN_PASSWORD })}
                    >
                        <ui.Input
                            id="user-password"
                            type="password"
                            generate="account"
                            onGenerate={setPassword}
                            autoComplete="new-password"
                            value={password}
                            onChange={(event) => setPassword(event.target.value)}
                        />
                    </Field>
                    <Field id="user-group" label={t("equipment.system.group")}>
                        <ui.Select
                            id="user-group"
                            aria-label={t("equipment.system.group")}
                            value={group}
                            onValueChange={setGroup}
                            options={groups.map((one) => ({
                                value: one,
                                label: isKnownGroup(one) ? t(`equipment.system.groups.${one}`) : one
                            }))}
                        />
                    </Field>
                </div>
                {echoes || leaked ? (
                    <p role="alert" className="text-xs text-danger">
                        {echoes
                            ? t("equipment.system.problems.passwordIsName")
                            : t("equipment.system.errors.breached")}
                    </p>
                ) : null}
                {error ? (
                    <p role="alert" className="text-xs text-danger">
                        {error}
                    </p>
                ) : null}
                <ui.DialogFooter>
                    <ui.Button variant="ghost" size="sm" onClick={onClose}>
                        {t("cancel")}
                    </ui.Button>
                    <ui.Button
                        size="sm"
                        aria-disabled={!parsed.success || leaked || busy}
                        onClick={() => void save()}
                    >
                        {t("equipment.system.addUser")}
                    </ui.Button>
                </ui.DialogFooter>
            </ui.DialogContent>
        </ui.Dialog>
    );
}

function PasswordDialog({
    routerId,
    user,
    onClose,
    onDone
}: {
    routerId: string;
    user: SystemUser;
    onClose: () => void;
    onDone: () => void;
}) {
    const t = useTranslations("router");
    const [password, setPassword] = useState("");
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const leaked = usePasswordBreached(password, MIN_PASSWORD);
    const echoes = passwordEchoesName(password, user.name);
    const valid = password.length >= MIN_PASSWORD && !echoes;
    async function save() {
        if (!valid || leaked || busy) return;
        setBusy(true);
        const answer = await actions
            .setUserPasswordAction({ routerId, id: user.id, password })
            .catch(() => ({ error: t("errors.generic") }));
        setBusy(false);
        if (answer.error !== undefined) return setError(answer.error);
        onDone();
    }
    return (
        <ui.Dialog open onOpenChange={(open) => !open && onClose()}>
            <ui.DialogContent>
                <ui.DialogHeader>
                    <ui.DialogTitle>
                        {t("equipment.system.changePasswordTitle", { name: user.name })}
                    </ui.DialogTitle>
                </ui.DialogHeader>
                <Field
                    id="user-new-password"
                    label={`${t("equipment.password")} *`}
                    hint={t("equipment.system.passwordHint", { min: MIN_PASSWORD })}
                >
                    <ui.Input
                        id="user-new-password"
                        type="password"
                        generate="account"
                        onGenerate={setPassword}
                        autoComplete="new-password"
                        value={password}
                        onChange={(event) => setPassword(event.target.value)}
                    />
                </Field>
                {echoes || leaked ? (
                    <p role="alert" className="text-xs text-danger">
                        {echoes
                            ? t("equipment.system.problems.passwordIsName")
                            : t("equipment.system.errors.breached")}
                    </p>
                ) : null}
                {error ? (
                    <p role="alert" className="text-xs text-danger">
                        {error}
                    </p>
                ) : null}
                <ui.DialogFooter>
                    <ui.Button variant="ghost" size="sm" onClick={onClose}>
                        {t("cancel")}
                    </ui.Button>
                    <ui.Button
                        size="sm"
                        aria-disabled={!valid || leaked || busy}
                        onClick={() => void save()}
                    >
                        {t("save")}
                    </ui.Button>
                </ui.DialogFooter>
            </ui.DialogContent>
        </ui.Dialog>
    );
}
