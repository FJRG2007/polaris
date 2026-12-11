"use client";

/**
 * Add or edit a computer. Checked as it is typed against the same schema the
 * server checks (`model/computers.ts`); a field not filled in yet is marked
 * required, not wrong. The saved password is never sent back: editing shows an
 * empty field that keeps it unless something is typed or it is forgotten.
 *
 * The network a computer is reached through is chosen here from the paths
 * everybody it is shared with may travel (an organization's or everyone's,
 * never one person's), and an edited computer can be checked on the spot.
 *
 * Editing also offers this editor's own way in - a personal path only they
 * travel, saved through the same action as `RouteDialog` (route-dialog.tsx).
 * It is tracked apart from the rest of the draft, so either half can be dirty
 * without the other and each is only sent when it changed.
 */

import { ReachNote } from "./reach-note";
import { ownPathOptions } from "./route-dialog";
import { unwrap, useRemoteT } from "./i18n";
import type { ReachState } from "../model/reach";
import { sharedPath, type PathView } from "../model/networks";
import * as actions from "../actions/computers";
import { hostUi } from "@polaris/app-host/client";
import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import {
    DEFAULT_PORTS,
    PROTOCOLS,
    computerProblems,
    type ComputerCard,
    type ComputerDraft,
    type Protocol
} from "../model/computers";
import {
    Button,
    Checkbox,
    Dialog,
    DialogContent,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Input,
    Select,
    Skeleton,
    Textarea
} from "@polaris/ui";

const EMPTY: ComputerDraft = {
    id: null,
    name: "",
    protocol: "rdp",
    host: "",
    port: "",
    domain: "",
    username: "",
    password: "",
    forgetPassword: false,
    serverId: null,
    description: "",
    pathId: null
};

export function ComputerDialog({
    computerId,
    onOpenChange,
    onSaved
}: {
    computerId: string | null;
    onOpenChange: (open: boolean) => void;
    onSaved: (computer: ComputerCard) => void;
}) {
    const t = useRemoteT();
    const [draft, setDraft] = useState<ComputerDraft | null>(computerId ? null : EMPTY);
    const [snapshot, setSnapshot] = useState<string>(JSON.stringify(EMPTY));
    const [hasPassword, setHasPassword] = useState(false);
    const [touched, setTouched] = useState<Partial<Record<keyof ComputerDraft, boolean>>>({});
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [paths, setPaths] = useState<PathView[]>([]);
    // This editor's own way in, which only they travel; null is the computer's own.
    const [own, setOwn] = useState<string | null>(null);
    const [ownSnapshot, setOwnSnapshot] = useState<string | null>(null);
    // What already reached the server when a later step of the same save failed.
    const [landed, setLanded] = useState<ComputerCard | null>(null);
    const [check, setCheck] = useState<{ reach: ReachState | null; failed: boolean } | null>(null);
    const [checking, setChecking] = useState(false);

    useEffect(() => {
        let live = true;
        // The choice of network fills in when it arrives; Direct is there from the start.
        unwrap(() => actions.listPathsAction(), t("errors.generic")).then(
            (answer) => live && setPaths(answer.paths),
            () => undefined
        );
        return () => {
            live = false;
        };
    }, [t]);

    const runCheck = async () => {
        if (!computerId || checking) return;
        setChecking(true);
        try {
            const answer = await unwrap(
                () => actions.checkReachAction({ id: computerId }),
                t("reach.checkFailed")
            );
            setCheck({ reach: answer.reach, failed: answer.reach === null });
        } catch {
            setCheck({ reach: null, failed: true });
        } finally {
            setChecking(false);
        }
    };

    useEffect(() => {
        if (!computerId) return;
        let live = true;
        unwrap(() => actions.computerSettingsAction({ id: computerId }), t("errors.generic")).then(
            ({ computer }) => {
                if (!live) return;
                const loaded: ComputerDraft = {
                    id: computer.id,
                    name: computer.name,
                    protocol: computer.protocol,
                    host: computer.host,
                    port: computer.protocol === "ssh" ? "" : String(computer.port),
                    domain: computer.domain,
                    username: computer.username,
                    password: "",
                    forgetPassword: false,
                    serverId: computer.serverId,
                    description: computer.description,
                    pathId: computer.pathId
                };
                setDraft(loaded);
                setSnapshot(JSON.stringify(loaded));
                setHasPassword(computer.hasPassword);
                setOwn(computer.ownPathId);
                setOwnSnapshot(computer.ownPathId);
            },
            (caught: unknown) =>
                live && setError(caught instanceof Error ? caught.message : t("errors.generic"))
        );
        return () => {
            live = false;
        };
    }, [computerId, t]);

    const problems = useMemo(() => (draft ? computerProblems(draft) : {}), [draft]);
    const draftDirty = draft !== null && JSON.stringify(draft) !== snapshot;
    const ownDirty = own !== ownSnapshot;
    const dirty = draftDirty || ownDirty;
    const close = (open: boolean) => (!open && landed ? onSaved(landed) : onOpenChange(open));
    const shared = paths.filter(sharedPath);
    const valid = Object.keys(problems).length === 0;

    const set = <K extends keyof ComputerDraft>(key: K, value: ComputerDraft[K]) => {
        setDraft((current) => (current ? { ...current, [key]: value } : current));
        setTouched((current) => ({ ...current, [key]: true }));
    };

    /** Shown once a field has been typed in and is not empty; an empty one is only required. */
    const shown = (key: keyof ComputerDraft): string | null => {
        const problem = problems[key];
        if (!problem || !touched[key] || !draft) return null;
        if (String(draft[key] ?? "").trim() === "" && key !== "serverId") return null;
        return t(`errors.${problem}` as Parameters<typeof t>[0]);
    };

    const submit = async (event: FormEvent) => {
        event.preventDefault();
        if (!draft || !valid || !dirty || saving) {
            setTouched({ name: true, host: true, port: true, serverId: true });
            return;
        }
        setSaving(true);
        setError(null);
        try {
            let latest = landed;
            if (draftDirty) {
                latest = (
                    await unwrap(() => actions.saveComputerAction(draft), t("errors.generic"))
                ).computer;
                setSnapshot(JSON.stringify(draft));
                setLanded(latest);
            }
            if (ownDirty && computerId) {
                await unwrap(
                    () => actions.setRouteAction({ computerId, pathId: own }),
                    t("errors.generic")
                );
                setOwnSnapshot(own);
                // The card shows the way this person travels, so read it back with the new one.
                latest = (
                    await unwrap(
                        () => actions.computerSettingsAction({ id: computerId }),
                        t("errors.generic")
                    )
                ).computer;
            }
            if (latest) onSaved(latest);
        } catch (caught) {
            setError(caught instanceof Error ? caught.message : t("errors.generic"));
        } finally {
            setSaving(false);
        }
    };

    const protocol = draft?.protocol ?? "rdp";
    const title = computerId
        ? t("form.editTitle", { name: draft?.name || "..." })
        : t("form.addTitle");
    const ServerPicker = hostUi.serverPicker.ServerPicker;

    return (
        <Dialog open onOpenChange={close}>
            <DialogContent className="max-w-lg">
                <DialogHeader>
                    <DialogTitle className="truncate">{title}</DialogTitle>
                </DialogHeader>
                {draft === null ? (
                    error ? (
                        <p className="text-sm text-danger">{error}</p>
                    ) : (
                        <div className="flex flex-col gap-3">
                            <Skeleton className="h-8" />
                            <Skeleton className="h-8" />
                            <Skeleton className="h-8" />
                        </div>
                    )
                ) : (
                    <form onSubmit={submit} className="flex min-w-0 flex-col gap-3" noValidate>
                        <Field label={t("form.name")} required problem={shown("name")}>
                            <Input
                                value={draft.name}
                                maxLength={80}
                                placeholder={t("form.namePlaceholder")}
                                onChange={(event) => set("name", event.target.value)}
                            />
                        </Field>
                        <Field label={t("form.protocol")} required>
                            <Select
                                value={protocol}
                                onValueChange={(value) => set("protocol", value as Protocol)}
                                options={PROTOCOLS.map((value) => ({
                                    value,
                                    label: t(`protocol.${value}`)
                                }))}
                                aria-label={t("form.protocol")}
                            />
                        </Field>
                        {protocol === "ssh" ? (
                            <Field
                                label={t("form.server")}
                                required
                                hint={t("form.serverHint")}
                                problem={shown("serverId")}
                            >
                                <ServerPicker
                                    value={draft.serverId}
                                    onValueChange={(id: string) => set("serverId", id || null)}
                                />
                            </Field>
                        ) : (
                            <>
                                <div className="grid grid-cols-[minmax(0,1fr)_6.5rem] gap-2">
                                    <Field
                                        label={t("form.host")}
                                        required
                                        hint={t("form.hostHint")}
                                        problem={shown("host")}
                                    >
                                        <Input
                                            value={draft.host}
                                            maxLength={253}
                                            placeholder="192.168.1.20"
                                            onChange={(event) => set("host", event.target.value)}
                                        />
                                    </Field>
                                    <Field label={t("form.port")} problem={shown("port")}>
                                        <Input
                                            value={String(draft.port)}
                                            inputMode="numeric"
                                            placeholder={String(DEFAULT_PORTS[protocol])}
                                            onChange={(event) =>
                                                set(
                                                    "port",
                                                    event.target.value
                                                        .replace(/\D/g, "")
                                                        .slice(0, 5)
                                                )
                                            }
                                        />
                                    </Field>
                                </div>
                                <Field label={t("form.path")} hint={t("form.pathHint")}>
                                    <Select
                                        value={draft.pathId ?? ""}
                                        onValueChange={(value) => set("pathId", value || null)}
                                        aria-label={t("form.path")}
                                        options={[
                                            { value: "", label: t("form.pathDirect") },
                                            ...shared.map((path) => ({
                                                value: path.id,
                                                label: `${path.name} · ${path.orgName ?? t("networks.scope.instance")}`
                                            }))
                                        ]}
                                    />
                                </Field>
                                {computerId && paths.length > 0 ? (
                                    <Field label={t("form.ownPath")} hint={t("route.body")}>
                                        <Select
                                            value={own ?? ""}
                                            onValueChange={(value) => setOwn(value || null)}
                                            aria-label={t("form.ownPath")}
                                            options={ownPathOptions(paths, t)}
                                        />
                                    </Field>
                                ) : null}
                                {computerId && !dirty ? (
                                    check && check.reach ? (
                                        <ReachNote
                                            reach={check.reach}
                                            host={draft.host}
                                            port={Number(draft.port) || DEFAULT_PORTS[protocol]}
                                            canEditComputer={false}
                                            onCheck={() => void runCheck()}
                                            checking={checking}
                                        />
                                    ) : (
                                        <div className="flex flex-wrap items-center gap-2">
                                            <Button
                                                type="button"
                                                size="sm"
                                                variant="outline"
                                                onClick={() => void runCheck()}
                                                disabled={checking}
                                            >
                                                {checking
                                                    ? t("reach.checking")
                                                    : t("actions.check")}
                                            </Button>
                                            {check?.failed ? (
                                                <span className="text-xs text-danger">
                                                    {t("reach.checkFailed")}
                                                </span>
                                            ) : null}
                                        </div>
                                    )
                                ) : null}
                                <p className="text-xs text-muted-foreground">
                                    {t("form.signInHint")}
                                </p>
                                {protocol === "rdp" ? (
                                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                                        <Field label={t("form.username")}>
                                            <Input
                                                value={draft.username}
                                                maxLength={120}
                                                autoComplete="off"
                                                onChange={(event) =>
                                                    set("username", event.target.value)
                                                }
                                            />
                                        </Field>
                                        <Field label={t("form.domain")} hint={t("form.domainHint")}>
                                            <Input
                                                value={draft.domain}
                                                maxLength={80}
                                                autoComplete="off"
                                                onChange={(event) =>
                                                    set("domain", event.target.value)
                                                }
                                            />
                                        </Field>
                                    </div>
                                ) : null}
                                {/* The computer's existing sign-in, typed so Polaris can open it - not a
                                    password being chosen for an account here, so neither a breach check nor an
                                    identity match applies. enigma:allow-no-breach-check enigma:allow-identity-password */}
                                <Field
                                    label={t("form.password")}
                                    hint={hasPassword ? t("form.passwordKeep") : undefined}
                                >
                                    <Input
                                        type="password"
                                        value={draft.password}
                                        maxLength={256}
                                        autoComplete="new-password"
                                        disabled={draft.forgetPassword}
                                        onChange={(event) => set("password", event.target.value)}
                                    />
                                </Field>
                                {hasPassword ? (
                                    <label className="flex items-center gap-2 text-sm">
                                        <Checkbox
                                            checked={draft.forgetPassword}
                                            onChange={(event) =>
                                                set("forgetPassword", event.target.checked)
                                            }
                                        />
                                        {t("form.forgetPassword")}
                                    </label>
                                ) : null}
                            </>
                        )}
                        <Field label={t("form.note")}>
                            <Textarea
                                value={draft.description}
                                maxLength={300}
                                rows={2}
                                placeholder={t("form.notePlaceholder")}
                                onChange={(event) => set("description", event.target.value)}
                            />
                        </Field>
                        {error ? <p className="text-sm text-danger">{error}</p> : null}
                        <DialogFooter>
                            <Button type="button" variant="outline" onClick={() => close(false)}>
                                {t("form.cancel")}
                            </Button>
                            <Button
                                type="submit"
                                aria-disabled={!valid || !dirty || saving}
                                className={!valid || !dirty ? "opacity-60" : undefined}
                            >
                                {saving ? t("form.saving") : t("form.save")}
                            </Button>
                        </DialogFooter>
                    </form>
                )}
            </DialogContent>
        </Dialog>
    );
}

export function Field({
    label,
    required,
    hint,
    problem,
    children
}: {
    label: string;
    required?: boolean;
    hint?: string;
    problem?: string | null;
    children: ReactNode;
}) {
    return (
        <label className="flex min-w-0 flex-col gap-1 text-sm">
            <span className="truncate">
                {label}
                {required ? <span aria-hidden> *</span> : null}
            </span>
            {children}
            {problem ? (
                <span className="text-xs text-danger">{problem}</span>
            ) : hint ? (
                <span className="text-xs text-muted-foreground">{hint}</span>
            ) : null}
        </label>
    );
}
