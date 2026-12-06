"use client";

/**
 * Add or edit a network path. Checked as it is typed against the schema the
 * server checks (`model/networks.ts`). Saving tries the sign-in first and is
 * refused in words when it does not work; a saved password or key is never
 * sent back, and an edit keeps it unless a new one is typed. The kinds this
 * Polaris cannot run yet are listed switched off, with the sentence that says so.
 */

import { Field } from "./computer-dialog";
import { unwrap, useRemoteT } from "./i18n";
import * as actions from "../actions/computers";
import { useMemo, useState, type FormEvent } from "react";
import { Button, Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, Input, Select, Textarea } from "@polaris/ui";
import { PATH_KINDS, PATH_KIND_AVAILABLE, pathProblems, type PathDraft, type PathKind, type PathOrg, type PathScope, type PathView } from "../model/networks";

function draftOf(path: PathView | null, scopes: readonly PathScope[]): PathDraft {
    return {
        id: path?.id ?? null,
        name: path?.name ?? "",
        scope: path?.scope ?? scopes[0] ?? "personal",
        orgId: path?.orgId ?? null,
        kind: path?.kind ?? "ssh",
        host: path?.host ?? "",
        port: path ? String(path.port) : "",
        username: path?.username ?? "",
        authMethod: path?.authMethod ?? "password",
        password: "",
        privateKey: "",
        passphrase: ""
    };
}

export function PathDialog({
    path,
    scopes,
    orgs,
    onOpenChange,
    onSaved
}: {
    path: PathView | null;
    scopes: readonly PathScope[];
    orgs: readonly PathOrg[];
    onOpenChange: (open: boolean) => void;
    onSaved: (path: PathView) => void;
}) {
    const t = useRemoteT();
    const initial = useMemo(() => draftOf(path, scopes), [path, scopes]);
    const [draft, setDraft] = useState<PathDraft>(initial);
    const [touched, setTouched] = useState<Partial<Record<keyof PathDraft, boolean>>>({});
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const problems = useMemo(() => pathProblems(draft), [draft]);
    const dirty = JSON.stringify(draft) !== JSON.stringify(initial);
    const valid = Object.keys(problems).length === 0;
    const managedOrgs = orgs.filter((org) => org.manages);
    const available = PATH_KIND_AVAILABLE[draft.kind];

    const set = <K extends keyof PathDraft>(key: K, value: PathDraft[K]) => {
        setDraft((current) => ({ ...current, [key]: value }));
        setTouched((current) => ({ ...current, [key]: true }));
    };

    /** Shown once a field was typed in and is not empty; an empty one is only required. */
    const shown = (key: keyof PathDraft): string | null => {
        const problem = problems[key];
        if (!problem || !touched[key]) return null;
        if (String(draft[key] ?? "").trim() === "" && key !== "orgId") return null;
        return t(`errors.${problem}` as Parameters<typeof t>[0]);
    };

    const submit = async (event: FormEvent) => {
        event.preventDefault();
        if (!valid || !dirty || saving) {
            setTouched({ name: true, host: true, port: true, username: true, orgId: true, password: true, privateKey: true });
            return;
        }
        setSaving(true);
        setError(null);
        try {
            onSaved((await unwrap(() => actions.savePathAction(draft), t("errors.generic"))).path);
        } catch (caught) {
            setError(caught instanceof Error ? caught.message : t("errors.generic"));
        } finally {
            setSaving(false);
        }
    };

    return (
        <Dialog open onOpenChange={onOpenChange}>
            <DialogContent className="max-w-lg">
                <DialogHeader>
                    <DialogTitle className="truncate">{path ? t("networks.editTitle", { name: path.name }) : t("networks.addTitle")}</DialogTitle>
                </DialogHeader>
                <form onSubmit={submit} className="flex min-w-0 flex-col gap-3" noValidate>
                    <Field label={t("form.name")} required problem={shown("name")}>
                        <Input value={draft.name} maxLength={80} onChange={(event) => set("name", event.target.value)} />
                    </Field>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <Field label={t("networks.scopeField")} required>
                            <Select
                                value={draft.scope}
                                onValueChange={(value) => set("scope", value as PathScope)}
                                aria-label={t("networks.scopeField")}
                                options={scopes.map((value) => ({ value, label: t(`networks.scope.${value}`) }))}
                            />
                        </Field>
                        {draft.scope === "organization" ? (
                            <Field label={t("networks.org")} required problem={shown("orgId")}>
                                <Select
                                    value={draft.orgId ?? ""}
                                    onValueChange={(value) => set("orgId", value || null)}
                                    aria-label={t("networks.org")}
                                    options={managedOrgs.map((org) => ({ value: org.id, label: org.name }))}
                                />
                            </Field>
                        ) : null}
                    </div>
                    <Field label={t("networks.kindField")} required hint={available ? t("networks.sshHint") : undefined}>
                        <Select
                            value={draft.kind}
                            onValueChange={(value) => set("kind", value as PathKind)}
                            aria-label={t("networks.kindField")}
                            options={PATH_KINDS.map((value) => ({ value, label: t(`networks.kind.${value}`), disabled: !PATH_KIND_AVAILABLE[value] }))}
                        />
                    </Field>
                    {!available ? <p className="text-sm text-muted-foreground">{t("networks.off")}</p> : null}
                    <div className="grid grid-cols-[minmax(0,1fr)_6.5rem] gap-2">
                        <Field label={t("networks.host")} required problem={shown("host")}>
                            <Input value={draft.host} maxLength={253} placeholder="bastion.example.com" onChange={(event) => set("host", event.target.value)} />
                        </Field>
                        <Field label={t("networks.port")} problem={shown("port")}>
                            <Input
                                value={String(draft.port)}
                                inputMode="numeric"
                                placeholder="22"
                                onChange={(event) => set("port", event.target.value.replace(/\D/g, "").slice(0, 5))}
                            />
                        </Field>
                    </div>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <Field label={t("networks.username")} required problem={shown("username")}>
                            <Input value={draft.username} maxLength={64} autoComplete="off" onChange={(event) => set("username", event.target.value)} />
                        </Field>
                        <Field label={t("networks.auth")} required>
                            <Select
                                value={draft.authMethod}
                                onValueChange={(value) => set("authMethod", value as PathDraft["authMethod"])}
                                aria-label={t("networks.auth")}
                                options={[
                                    { value: "password", label: t("networks.authPassword") },
                                    { value: "key", label: t("networks.authKey") }
                                ]}
                            />
                        </Field>
                    </div>
                    {/* The jump host's existing sign-in, typed so Polaris can use it - not a password
                        chosen for an account here. enigma:allow-no-breach-check enigma:allow-identity-password */}
                    {draft.authMethod === "password" ? (
                        <Field label={t("form.password")} required={!path} hint={path?.hasSecret ? t("networks.secretKeep") : undefined} problem={shown("password")}>
                            <Input type="password" value={draft.password} maxLength={256} autoComplete="new-password" onChange={(event) => set("password", event.target.value)} />
                        </Field>
                    ) : (
                        <>
                            <Field
                                label={t("networks.authKey")}
                                required={!path}
                                hint={path?.hasSecret ? t("networks.secretKeep") : t("networks.privateKeyHint")}
                                problem={shown("privateKey")}
                            >
                                <Textarea
                                    value={draft.privateKey}
                                    rows={4}
                                    spellCheck={false}
                                    className="font-mono text-xs"
                                    onChange={(event) => set("privateKey", event.target.value)}
                                />
                            </Field>
                            <Field label={t("networks.passphrase")}>
                                <Input type="password" value={draft.passphrase} maxLength={256} autoComplete="off" onChange={(event) => set("passphrase", event.target.value)} />
                            </Field>
                        </>
                    )}
                    {error ? <p className="text-sm text-danger">{error}</p> : null}
                    <DialogFooter>
                        <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                            {t("form.cancel")}
                        </Button>
                        <Button type="submit" aria-disabled={!valid || !dirty || saving} className={!valid || !dirty ? "opacity-60" : undefined}>
                            {saving ? t("networks.saving") : t("form.save")}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}
