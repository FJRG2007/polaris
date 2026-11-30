"use client";

/**
 * Polar settings > Environments: the Code environments sessions start in, as
 * Claude Code on the web keeps its cloud environments - what a session's
 * container may reach (none, a list of hosts, anything), the variables and
 * secrets it is handed, the script that prepares it, and which repositories it
 * is for. The person's own, and the organization's for those who keep them.
 *
 * Every field is checked as it is typed with the same reader the server saves
 * with (`environments/schema.ts`). A secret's value is typed once and never
 * shown again: the screen only ever holds the names the server sends.
 */

import { useMemo, useState, useTransition } from "react";
import { Copy, KeyRound, Pencil, Plus, Star, Trash2, X } from "lucide-react";
import {
    Badge,
    Button,
    Card,
    CardBody,
    ConfirmDeleteDialog,
    Input,
    ListField,
    Select,
    Switch,
    Textarea,
    cn,
    settingType,
    useToast
} from "@polaris/ui";
import { CodeEditor } from "@/components/json-view";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { NamespaceTranslator } from "@/lib/i18n/types";
import * as schema from "@/lib/agents/environments/schema";
import type { EnvironmentView } from "@/lib/agents/environments/store";
import * as actions from "./environments-actions";

interface Draft {
    readonly id: string | null;
    readonly name: string;
    readonly description: string;
    readonly scope: schema.EnvironmentScope;
    readonly networkAccess: schema.NetworkAccess;
    readonly allowedHosts: string[];
    readonly allowPackageManagers: boolean;
    readonly allowMcpServers: boolean;
    readonly variables: string;
    /** The names the server holds, as it sent them. */
    readonly storedSecrets: string[];
    /** Values typed here and not saved yet. Never filled from the server. */
    readonly secretSet: Record<string, string>;
    readonly secretRemove: string[];
    readonly setupScript: string;
    readonly repositories: string[];
}

const EMPTY: Draft = {
    id: null,
    name: "",
    description: "",
    scope: "personal",
    networkAccess: "limited",
    allowedHosts: [],
    allowPackageManagers: true,
    allowMcpServers: true,
    variables: "",
    storedSecrets: [],
    secretSet: {},
    secretRemove: [],
    setupScript: "",
    repositories: []
};

function draftOf(view: EnvironmentView): Draft {
    return {
        id: view.id,
        name: view.name,
        description: view.description,
        scope: view.scope,
        networkAccess: view.networkAccess,
        allowedHosts: view.allowedHosts,
        allowPackageManagers: view.allowPackageManagers,
        allowMcpServers: view.allowMcpServers,
        variables: view.variables,
        storedSecrets: view.secretNames,
        secretSet: {},
        secretRemove: [],
        setupScript: view.setupScript,
        repositories: view.repositories
    };
}

/** What the server is sent: every field, and the secrets as changes. */
export function inputOf(draft: Draft): schema.EnvironmentInput {
    return {
        name: draft.name,
        description: draft.description,
        scope: draft.scope,
        networkAccess: draft.networkAccess,
        allowedHosts: draft.allowedHosts,
        allowPackageManagers: draft.allowPackageManagers,
        allowMcpServers: draft.allowMcpServers,
        variables: draft.variables,
        secrets: { set: draft.secretSet, remove: draft.secretRemove },
        setupScript: draft.setupScript,
        repositories: draft.repositories
    };
}

function sorted(list: EnvironmentView[]): EnvironmentView[] {
    return [...list].sort((a, b) => (a.scope === b.scope ? a.name.localeCompare(b.name) : a.scope === "personal" ? -1 : 1));
}

export function PolarEnvironments({
    initial,
    manageOrganization,
    readOnly
}: {
    initial: EnvironmentView[];
    manageOrganization: boolean;
    readOnly: boolean;
}) {
    const t = useTranslations("polar");
    const toast = useToast();
    const [list, setList] = useState<EnvironmentView[]>(() => sorted(initial));
    const [editing, setEditing] = useState<Draft | null>(null);
    const [deleting, setDeleting] = useState<EnvironmentView | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [pending, startTransition] = useTransition();

    const replace = (view: EnvironmentView) =>
        setList((before) => sorted([...before.filter((entry) => entry.id !== view.id), view]));

    const duplicate = (view: EnvironmentView) =>
        startTransition(async () => {
            setError(null);
            const result = await actions.duplicateEnvironment(view.id);
            if (!result.ok) return setError(result.error);
            replace(result.value);
            toast.show({ title: t("environments.duplicated", { name: result.value.name }) });
        });

    const makeDefault = (view: EnvironmentView | null) =>
        startTransition(async () => {
            setError(null);
            const result = await actions.setDefaultEnvironment(view?.id ?? null);
            if (!result.ok) return setError(result.error);
            setList((before) => before.map((entry) => ({ ...entry, isDefault: entry.id === view?.id })));
        });

    const remove = (view: EnvironmentView) =>
        startTransition(async () => {
            setError(null);
            const result = await actions.deleteEnvironment(view.id);
            setDeleting(null);
            if (!result.ok) return setError(result.error);
            setList((before) => before.filter((entry) => entry.id !== view.id));
            toast.show({ title: t("environments.deleted", { name: view.name }) });
        });

    if (editing) {
        return (
            <EnvironmentEditor
                draft={editing}
                manageOrganization={manageOrganization}
                onCancel={() => setEditing(null)}
                onSaved={(view) => {
                    replace(view);
                    setEditing(null);
                    toast.show({ title: t("environments.saved", { name: view.name }) });
                }}
            />
        );
    }

    return (
        <section className="flex min-w-0 flex-col gap-4">
            <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-[1_1_16rem]">
                    <h2 className="text-sm font-medium text-foreground">{t("environments.title")}</h2>
                    <p className={settingType.hint}>{t("environments.intro")}</p>
                    <p className={settingType.hint}>{t("environments.whenItApplies")}</p>
                </div>
                {!readOnly ? (
                    <Button type="button" size="sm" className="shrink-0" onClick={() => setEditing(EMPTY)}>
                        <Plus className="size-4 shrink-0" />
                        {t("environments.add")}
                    </Button>
                ) : null}
            </div>
            {error ? (
                <p role="alert" className={settingType.error}>
                    {error}
                </p>
            ) : null}
            {list.length === 0 ? (
                <p className={cn(settingType.body, "text-muted-foreground")}>{t("environments.empty")}</p>
            ) : (
                <Card>
                    <CardBody className="flex flex-col divide-y p-0">
                        {list.map((view) => (
                            <div key={view.id} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
                                <div className="min-w-0 flex-[1_1_14rem]">
                                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                                        <p className={cn(settingType.body, "min-w-0 truncate font-medium")} title={view.name}>
                                            {view.name}
                                        </p>
                                        {view.isDefault ? <Badge variant="primary">{t("environments.isDefault")}</Badge> : null}
                                        {view.scope === "organization" ? (
                                            <Badge>{t("environments.scope.organization")}</Badge>
                                        ) : null}
                                    </div>
                                    <p className={cn(settingType.hint, "truncate")} title={summaryOf(view, t)}>
                                        {summaryOf(view, t)}
                                    </p>
                                </div>
                                {!readOnly ? (
                                    <div className="flex shrink-0 items-center gap-1">
                                        <Button
                                            type="button"
                                            size="icon"
                                            variant="ghost"
                                            aria-label={view.isDefault ? t("environments.clearDefault") : t("environments.makeDefault")}
                                            title={view.isDefault ? t("environments.clearDefault") : t("environments.makeDefault")}
                                            aria-pressed={view.isDefault}
                                            aria-disabled={pending}
                                            onClick={() => !pending && makeDefault(view.isDefault ? null : view)}
                                        >
                                            <Star className={cn("size-4 shrink-0", view.isDefault && "fill-current text-primary")} />
                                        </Button>
                                        <Button
                                            type="button"
                                            size="icon"
                                            variant="ghost"
                                            aria-label={t("environments.duplicate")}
                                            title={t("environments.duplicate")}
                                            aria-disabled={pending}
                                            onClick={() => !pending && duplicate(view)}
                                        >
                                            <Copy className="size-4 shrink-0" />
                                        </Button>
                                        {view.canEdit ? (
                                            <>
                                                <Button
                                                    type="button"
                                                    size="icon"
                                                    variant="ghost"
                                                    aria-label={t("environments.edit")}
                                                    title={t("environments.edit")}
                                                    onClick={() => setEditing(draftOf(view))}
                                                >
                                                    <Pencil className="size-4 shrink-0" />
                                                </Button>
                                                <Button
                                                    type="button"
                                                    size="icon"
                                                    variant="ghost"
                                                    aria-label={t("environments.delete")}
                                                    title={t("environments.delete")}
                                                    onClick={() => setDeleting(view)}
                                                >
                                                    <Trash2 className="size-4 shrink-0" />
                                                </Button>
                                            </>
                                        ) : null}
                                    </div>
                                ) : null}
                            </div>
                        ))}
                    </CardBody>
                </Card>
            )}
            <ConfirmDeleteDialog
                open={deleting !== null}
                onOpenChange={(next) => !next && setDeleting(null)}
                name={deleting?.name ?? ""}
                requireTyping={deleting?.scope === "organization"}
                kind={t("environments.kind")}
                description={t("environments.deleteHint")}
                pending={pending}
                onConfirm={() => deleting && remove(deleting)}
            />
        </section>
    );
}

type Translate = NamespaceTranslator<"polar">;

/** One line under an environment's name: its network, and what else it carries. */
export function summaryOf(view: Pick<EnvironmentView, "networkAccess" | "allowedHosts" | "secretNames" | "variables" | "setupScript" | "description">, t: Translate): string {
    const parts = [
        view.networkAccess === "limited"
            ? t("environments.summary.limited", { count: view.allowedHosts.length })
            : t(`environments.network.${view.networkAccess}.name`),
        view.variables.trim() ? t("environments.summary.variables", { count: view.variables.split("\n").filter(Boolean).length }) : null,
        view.secretNames.length > 0 ? t("environments.summary.secrets", { count: view.secretNames.length }) : null,
        view.setupScript.trim() ? t("environments.summary.script") : null,
        view.description || null
    ];
    return parts.filter((part): part is string => part !== null).join(" - ");
}

/** The words for one problem the reader reported. */
function issueLine(issue: schema.EnvironmentIssue, t: Translate): string {
    const said = t(`environments.issue.${issue.problem}`);
    return issue.at ? `${issue.at}: ${said}` : said;
}

function EnvironmentEditor({
    draft: initial,
    manageOrganization,
    onCancel,
    onSaved
}: {
    draft: Draft;
    manageOrganization: boolean;
    onCancel: () => void;
    onSaved: (view: EnvironmentView) => void;
}) {
    const t = useTranslations("polar");
    const [draft, setDraft] = useState<Draft>(initial);
    const [secretName, setSecretName] = useState("");
    const [secretValue, setSecretValue] = useState("");
    const [error, setError] = useState<string | null>(null);
    const [serverIssues, setServerIssues] = useState<schema.EnvironmentIssue[]>([]);
    const [pending, startTransition] = useTransition();

    const change = (next: Partial<Draft>) => {
        setError(null);
        setServerIssues([]);
        setDraft((before) => ({ ...before, ...next }));
    };
    const checked = useMemo(() => schema.validateEnvironment(inputOf(draft)), [draft]);
    const issues = [...(checked.ok ? [] : checked.issues), ...serverIssues];
    const of = (field: schema.EnvironmentIssue["field"]) => issues.filter((issue) => issue.field === field);

    const secretNames = [
        ...draft.storedSecrets.filter((name) => !draft.secretRemove.includes(name) && !(name in draft.secretSet)),
        ...Object.keys(draft.secretSet)
    ].sort();
    const typedNameProblem = secretName ? schema.variableNameProblem(secretName.trim()) : null;
    const typedValueProblem =
        secretValue.length > schema.SECRET_VALUE_MAX ? "tooLong" : schema.hasBadControl(secretValue) ? "control" : null;
    const canAddSecret = secretName.trim() !== "" && secretValue !== "" && !typedNameProblem && !typedValueProblem;

    const addSecret = () => {
        if (!canAddSecret) return;
        const name = secretName.trim();
        change({
            secretSet: { ...draft.secretSet, [name]: secretValue },
            secretRemove: draft.secretRemove.filter((entry) => entry !== name)
        });
        setSecretName("");
        setSecretValue("");
    };
    const removeSecret = (name: string) => {
        const { [name]: _dropped, ...rest } = draft.secretSet;
        change({
            secretSet: rest,
            secretRemove: draft.storedSecrets.includes(name) ? [...new Set([...draft.secretRemove, name])] : draft.secretRemove
        });
    };

    const save = () => {
        if (pending || !checked.ok) return;
        startTransition(async () => {
            const result = await actions.saveEnvironment(draft.id, inputOf(draft));
            if (!result.ok) {
                setError(result.error);
                setServerIssues(result.issues ?? []);
                return;
            }
            onSaved(result.value);
        });
    };

    const scriptBytes = new TextEncoder().encode(draft.setupScript).length;
    const renderIssues = (field: schema.EnvironmentIssue["field"]) => {
        const found = of(field);
        if (found.length === 0) return null;
        return (
            <ul role="alert" className={cn(settingType.error, "flex min-w-0 flex-col gap-0.5")}>
                {found.slice(0, 20).map((issue, index) => (
                    <li key={`${issue.at ?? ""}-${issue.problem}-${index}`} className="min-w-0 break-words">
                        {issueLine(issue, t)}
                    </li>
                ))}
            </ul>
        );
    };

    return (
        <section className="flex min-w-0 flex-col gap-5" aria-labelledby="environment-editor-title">
            <div className="flex min-w-0 items-center justify-between gap-2">
                <h2 id="environment-editor-title" className="min-w-0 truncate text-sm font-medium text-foreground">
                    {draft.id ? t("environments.editTitle") : t("environments.newTitle")}
                </h2>
                <Button type="button" size="icon-sm" variant="ghost" aria-label={t("environments.cancel")} onClick={onCancel}>
                    <X className="size-4 shrink-0" />
                </Button>
            </div>

            <div className="grid min-w-0 gap-4 sm:grid-cols-2">
                <div className={cn(settingType.body, "flex min-w-0 flex-col gap-1.5")}>
                    <label htmlFor="environment-name" className="font-medium">
                        {t("environments.fields.name")}
                    </label>
                    <Input
                        id="environment-name"
                        value={draft.name}
                        maxLength={schema.NAME_MAX}
                        aria-invalid={of("name").length > 0}
                        onChange={(event) => change({ name: event.target.value })}
                    />
                    {renderIssues("name")}
                </div>
                <label className={cn(settingType.body, "flex min-w-0 flex-col gap-1.5")}>
                    <span className="font-medium">{t("environments.fields.scope")}</span>
                    {draft.id === null && manageOrganization ? (
                        <Select
                            value={draft.scope}
                            onValueChange={(value) => change({ scope: value as schema.EnvironmentScope })}
                            options={schema.ENVIRONMENT_SCOPES.map((scope) => ({
                                value: scope,
                                label: t(`environments.scope.${scope}`)
                            }))}
                        />
                    ) : (
                        <span className={cn(settingType.body, "py-2 text-muted-foreground")}>
                            {t(`environments.scope.${draft.scope}`)}
                        </span>
                    )}
                </label>
            </div>
            <div className={cn(settingType.body, "flex min-w-0 flex-col gap-1.5")}>
                <label htmlFor="environment-description" className="font-medium">
                    {t("environments.fields.description")}
                </label>
                <Textarea
                    id="environment-description"
                    value={draft.description}
                    rows={2}
                    maxLength={schema.DESCRIPTION_MAX}
                    onChange={(event) => change({ description: event.target.value })}
                />
                {renderIssues("description")}
            </div>

            <div className="flex min-w-0 flex-col gap-2">
                <label className={cn(settingType.body, "flex min-w-0 flex-col gap-1.5")}>
                    <span className="font-medium">{t("environments.fields.network")}</span>
                    <Select
                        value={draft.networkAccess}
                        onValueChange={(value) => change({ networkAccess: value as schema.NetworkAccess })}
                        options={schema.NETWORK_ACCESS.map((level) => ({
                            value: level,
                            label: t(`environments.network.${level}.name`)
                        }))}
                    />
                </label>
                <p className={settingType.hint}>{t(`environments.network.${draft.networkAccess}.hint`)}</p>
                {draft.networkAccess !== "unrestricted" ? (
                    <p className={settingType.hint}>{t("environments.network.always")}</p>
                ) : null}
                {draft.networkAccess === "limited" ? (
                    <div className="flex min-w-0 flex-col gap-3 rounded-md border border-border p-3">
                        <div className="flex min-w-0 flex-col gap-1.5">
                            <span className={cn(settingType.body, "font-medium")}>{t("environments.fields.hosts")}</span>
                            <span className={settingType.hint}>{t("environments.fields.hostsHint")}</span>
                            <ListField
                                value={draft.allowedHosts}
                                onChange={(next) => change({ allowedHosts: next.map(schema.normalizeHost) })}
                                max={schema.HOSTS_MOST}
                                maxLength={schema.HOST_MAX}
                                caseInsensitive
                                placeholder="api.example.com"
                                aria-label={t("environments.fields.hosts")}
                            />
                            {renderIssues("allowedHosts")}
                        </div>
                        <div className="flex min-w-0 items-center justify-between gap-3">
                            <div className="min-w-0">
                                <p className={settingType.title}>{t("environments.fields.packages")}</p>
                                <p className={settingType.hint}>{t("environments.fields.packagesHint")}</p>
                            </div>
                            <Switch
                                checked={draft.allowPackageManagers}
                                onChange={(on) => change({ allowPackageManagers: on })}
                                aria-label={t("environments.fields.packages")}
                            />
                        </div>
                        <div className="flex min-w-0 items-center justify-between gap-3">
                            <div className="min-w-0">
                                <p className={settingType.title}>{t("environments.fields.mcp")}</p>
                                <p className={settingType.hint}>{t("environments.fields.mcpHint")}</p>
                            </div>
                            <Switch
                                checked={draft.allowMcpServers}
                                onChange={(on) => change({ allowMcpServers: on })}
                                aria-label={t("environments.fields.mcp")}
                            />
                        </div>
                    </div>
                ) : null}
            </div>

            <div className="flex min-w-0 flex-col gap-1.5">
                <label htmlFor="environment-variables" className={cn(settingType.body, "font-medium")}>
                    {t("environments.fields.variables")}
                </label>
                <p className={settingType.hint}>{t("environments.fields.variablesHint")}</p>
                <CodeEditor
                    id="environment-variables"
                    language={null}
                    value={draft.variables}
                    onChange={(next) => change({ variables: next })}
                    invalid={of("variables").length > 0}
                    maxLength={schema.VARIABLES_BYTES_MOST}
                    // i18n-ignore: an example .env, the same in every language
                    placeholder={"NODE_ENV=development\nLOG_LEVEL=debug"}
                    className="max-h-72 min-h-24"
                />
                {renderIssues("variables")}
            </div>

            <div className="flex min-w-0 flex-col gap-2">
                <span className={cn(settingType.body, "font-medium")}>{t("environments.fields.secrets")}</span>
                <p className={settingType.hint}>{t("environments.fields.secretsHint")}</p>
                {secretNames.length > 0 ? (
                    <ul className="flex min-w-0 flex-col divide-y rounded-md border border-border">
                        {secretNames.map((name) => (
                            <li key={name} className="flex min-w-0 items-center gap-2 px-3 py-1.5">
                                <KeyRound className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                                <code className={cn(settingType.body, "min-w-0 flex-1 truncate")} title={name}>
                                    {name}
                                </code>
                                {name in draft.secretSet ? (
                                    <Badge variant="warning">{t("environments.secretUnsaved")}</Badge>
                                ) : null}
                                <Button
                                    type="button"
                                    size="icon-sm"
                                    variant="ghost"
                                    aria-label={t("environments.removeSecret", { name })}
                                    title={t("environments.removeSecret", { name })}
                                    onClick={() => removeSecret(name)}
                                >
                                    <Trash2 className="size-4 shrink-0" />
                                </Button>
                            </li>
                        ))}
                    </ul>
                ) : null}
                <div className="flex min-w-0 flex-wrap items-start gap-2">
                    <Input
                        value={secretName}
                        onChange={(event) => setSecretName(event.target.value)}
                        placeholder="API_TOKEN"
                        aria-label={t("environments.fields.secretName")}
                        maxLength={schema.VARIABLE_NAME_MAX}
                        autoComplete="off"
                        spellCheck={false}
                        className="min-w-0 flex-[1_1_10rem] font-mono"
                    />
                    <Input
                        type="password"
                        value={secretValue}
                        onChange={(event) => setSecretValue(event.target.value)}
                        aria-label={t("environments.fields.secretValue")}
                        placeholder={t("environments.fields.secretValue")}
                        maxLength={schema.SECRET_VALUE_MAX}
                        autoComplete="new-password"
                        spellCheck={false}
                        className="min-w-0 flex-[2_1_12rem]"
                    />
                    <Button type="button" size="sm" variant="outline" aria-disabled={!canAddSecret} onClick={addSecret}>
                        <Plus className="size-4 shrink-0" />
                        {t("environments.addSecret")}
                    </Button>
                </div>
                {typedNameProblem ? <p className={settingType.error}>{t(`environments.issue.${typedNameProblem}`)}</p> : null}
                {typedValueProblem ? <p className={settingType.error}>{t(`environments.issue.${typedValueProblem}`)}</p> : null}
                {renderIssues("secrets")}
            </div>

            <div className="flex min-w-0 flex-col gap-1.5">
                <div className="flex min-w-0 items-center justify-between gap-2">
                    <label htmlFor="environment-setup" className={cn(settingType.body, "min-w-0 truncate font-medium")}>
                        {t("environments.fields.setup")}
                    </label>
                    <span className={cn(settingType.small, "shrink-0 text-muted-foreground")}>
                        {t("environments.fields.setupSize", {
                            used: Math.ceil(scriptBytes / 1024),
                            most: schema.SETUP_SCRIPT_BYTES / 1024
                        })}
                    </span>
                </div>
                <p className={settingType.hint}>{t("environments.fields.setupHint")}</p>
                <CodeEditor
                    id="environment-setup"
                    language="bash"
                    value={draft.setupScript}
                    onChange={(next) => change({ setupScript: next })}
                    invalid={of("setupScript").length > 0}
                    maxLength={schema.SETUP_SCRIPT_BYTES}
                    placeholder={"#!/bin/bash\napt-get update && apt-get install -y shellcheck"}
                    className="max-h-96 min-h-32"
                />
                {renderIssues("setupScript")}
            </div>

            <div className="flex min-w-0 flex-col gap-1.5">
                <span className={cn(settingType.body, "font-medium")}>{t("environments.fields.repositories")}</span>
                <p className={settingType.hint}>{t("environments.fields.repositoriesHint")}</p>
                <ListField
                    value={draft.repositories}
                    onChange={(next) => change({ repositories: next.map((entry) => entry.trim().toLowerCase()) })}
                    max={schema.REPOSITORIES_MOST}
                    maxLength={201}
                    caseInsensitive
                    placeholder="owner/name"
                    aria-label={t("environments.fields.repositories")}
                />
                {renderIssues("repositories")}
            </div>

            {error ? (
                <p role="alert" className={settingType.error}>
                    {error}
                </p>
            ) : null}
            <div className="flex flex-wrap justify-end gap-2">
                <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
                    {t("environments.cancel")}
                </Button>
                <Button type="button" size="sm" aria-disabled={pending || !checked.ok} onClick={save}>
                    {t("environments.save")}
                </Button>
            </div>
        </section>
    );
}
