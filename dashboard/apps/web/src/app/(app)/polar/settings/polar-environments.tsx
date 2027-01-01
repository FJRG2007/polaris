"use client";

/**
 * Polar settings > Environments: the Code environments sessions start in, as
 * Claude Code on the web keeps its cloud environments - what a session's
 * container may reach (none, a list of hosts, anything), the variables and
 * secrets it is handed, the script that prepares it, and which repositories it
 * is for. The person's own, and the organization's for those who keep them.
 *
 * Every field is checked as it is typed with the same reader the server saves
 * with (`environments/schema.ts`); a field still empty is unfinished rather
 * than wrong, so "Required" waits until it was typed in and left, or a save was
 * tried. The variables are Deploy's own editor (`components/variables`), with
 * its raw .env editor, search, show and copy. A secret's value is typed once and never
 * shown again: the screen only ever holds the names the server sends - and
 * for a network secret, the host and header it is bound to.
 */

import { useMemo, useState, useTransition, type ReactNode } from "react";
import { Copy, Globe, KeyRound, Pencil, Plus, Star, Trash2, X } from "lucide-react";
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
    useToast,
    removingRow
} from "@polaris/ui";
import { CodeEditor } from "@/components/json-view";
import { VariablesEditor, type VariablesChange } from "@/components/variables/variables-editor";
import { localVariableSource } from "@/components/variables/local-variable-source";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { NamespaceTranslator } from "@/lib/i18n/types";
import * as schema from "@/lib/agents/environments/schema";
import type { EnvironmentView } from "@/lib/agents/environments/store";
import * as actions from "./environments-actions";
import { EnvironmentMachineButton } from "@/components/polar/machine/environment-machine";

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
    /** Network secrets as the server holds them: never a value. */
    readonly storedNetwork: schema.NetworkSecretMeta[];
    /** Network secrets added or changed here, a value only when one was typed. */
    readonly networkSet: schema.NetworkSecretChange[];
    readonly networkRemove: string[];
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
    storedNetwork: [],
    networkSet: [],
    networkRemove: [],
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
        storedNetwork: view.networkSecrets,
        networkSet: [],
        networkRemove: [],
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
        networkSecrets: { set: draft.networkSet, remove: draft.networkRemove },
        setupScript: draft.setupScript,
        repositories: draft.repositories
    };
}

/** The network secrets the environment will hold once saved, each marked
 *  when it was changed here. */
export function networkListOf(draft: Draft): (schema.NetworkSecretMeta & { unsaved: boolean })[] {
    const removed = new Set(draft.networkRemove.map((name) => name.toLowerCase()));
    const list = new Map<string, schema.NetworkSecretMeta & { unsaved: boolean }>();
    for (const entry of draft.storedNetwork)
        if (!removed.has(entry.name.toLowerCase())) list.set(entry.name.toLowerCase(), { ...entry, unsaved: false });
    for (const entry of draft.networkSet)
        list.set(entry.name.toLowerCase(), {
            name: entry.name,
            host: entry.host,
            header: entry.header,
            prefix: entry.prefix,
            unsaved: true
        });
    return [...list.values()].sort((a, b) => a.name.localeCompare(b.name));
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
                            <div
                                key={view.id}
                                inert={(pending && deleting?.id === view.id) || undefined}
                                className={cn(
                                    "flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3",
                                    pending && deleting?.id === view.id && removingRow
                                )}
                            >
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
                                                <EnvironmentMachineButton environmentId={view.id} name={view.name} />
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
export function summaryOf(
    view: Pick<EnvironmentView, "networkAccess" | "allowedHosts" | "secretNames" | "networkSecrets" | "variables" | "setupScript" | "description">,
    t: Translate
): string {
    const parts = [
        view.networkAccess === "limited"
            ? t("environments.summary.limited", { count: view.allowedHosts.length })
            : t(`environments.network.${view.networkAccess}.name`),
        view.variables.trim() ? t("environments.summary.variables", { count: view.variables.split("\n").filter(Boolean).length }) : null,
        view.secretNames.length > 0 ? t("environments.summary.secrets", { count: view.secretNames.length }) : null,
        view.networkSecrets.length > 0 ? t("environments.summary.networkSecrets", { count: view.networkSecrets.length }) : null,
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
    // Fields typed in and then left, and whether a save was tried: until then
    // an empty field is only unfinished, never "Required".
    const [left, setLeft] = useState<ReadonlySet<schema.EnvironmentIssue["field"]>>(new Set());
    const [tried, setTried] = useState(false);
    const [typedIn] = useState(() => new Set<schema.EnvironmentIssue["field"]>());
    const leave = (field: schema.EnvironmentIssue["field"]) => {
        if (typedIn.has(field)) setLeft((before) => new Set(before).add(field));
    };
    // The variables as they were saved, listed once: the editor keeps its own
    // changes against them and hands back the whole set.
    const [variableSource] = useState(() =>
        localVariableSource(
            Object.entries(schema.parseEnvText(initial.variables).variables).map(([key, value]) => ({ key, value }))
        )
    );
    const [variablesBlocked, setVariablesBlocked] = useState(false);
    const changeVariables = ({ entries, changed, blocked }: VariablesChange) => {
        setVariablesBlocked(blocked);
        change({
            // Nothing changed keeps the text exactly as it was, comments and all.
            variables: changed
                ? schema.formatEnvText(Object.fromEntries(entries.map((entry) => [entry.key, entry.value])))
                : initial.variables
        });
    };

    const change = (next: Partial<Draft>) => {
        setError(null);
        setServerIssues([]);
        setDraft((before) => ({ ...before, ...next }));
    };
    const checked = useMemo(() => schema.validateEnvironment(inputOf(draft)), [draft]);
    const networkList = useMemo(() => networkListOf(draft), [draft]);
    // The whole set, as the server checks it once merged: a host the network
    // no longer reaches is said here, beside the secret, before saving.
    const networkIssues = useMemo(() => schema.networkSecretsIssues(networkList, draft), [networkList, draft]);
    const valid = checked.ok && networkIssues.length === 0 && !variablesBlocked;
    const issues = [...(checked.ok ? [] : checked.issues), ...networkIssues, ...serverIssues].filter(
        (issue) => issue.problem !== "required" || tried || left.has(issue.field)
    );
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
        if (pending) return;
        if (!valid) return setTried(true);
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
                        <span aria-hidden className="text-danger-ink">
                            {" *"}
                        </span>
                    </label>
                    <Input
                        id="environment-name"
                        value={draft.name}
                        maxLength={schema.NAME_MAX}
                        aria-required
                        aria-invalid={of("name").length > 0}
                        onChange={(event) => {
                            typedIn.add("name");
                            change({ name: event.target.value });
                        }}
                        onBlur={() => leave("name")}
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
                <span className={cn(settingType.body, "font-medium")}>{t("environments.fields.variables")}</span>
                <p className={settingType.hint}>{t("environments.fields.variablesHint")}</p>
                <VariablesEditor source={variableSource} canWrite onChange={changeVariables} />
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

            <NetworkSecretsField
                draft={draft}
                list={networkList}
                change={change}
                issues={renderIssues("networkSecrets")}
            />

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
                <Button type="button" size="sm" aria-disabled={pending || !valid} onClick={save}>
                    {t("environments.save")}
                </Button>
            </div>
        </section>
    );
}

type PrefixChoice = "Bearer" | "Token" | "Basic" | "none" | "other";

function choiceOf(prefix: string): PrefixChoice {
    if (prefix === "") return "none";
    return schema.COMMON_PREFIXES.find((word): word is Exclude<(typeof schema.COMMON_PREFIXES)[number], ""> => word !== "" && word === prefix) ?? "other";
}

interface NetworkForm {
    /** The name of the secret being changed, or null for a new one. */
    readonly editing: string | null;
    readonly name: string;
    readonly host: string;
    readonly header: string;
    readonly choice: PrefixChoice;
    readonly other: string;
    readonly value: string;
}

const BLANK_NETWORK: NetworkForm = {
    editing: null,
    name: "",
    host: "",
    header: schema.DEFAULT_HEADER,
    choice: "Bearer",
    other: "",
    value: ""
};

/**
 * Network secrets: each bound to a host and a header that the session's
 * proxy adds, listed by name, host and header only. A value is typed when one
 * is added; changing one may leave it empty to keep the value already saved.
 */
function NetworkSecretsField({
    draft,
    list,
    change,
    issues
}: {
    draft: Draft;
    list: (schema.NetworkSecretMeta & { unsaved: boolean })[];
    change: (next: Partial<Draft>) => void;
    issues: ReactNode;
}) {
    const t = useTranslations("polar");
    const [form, setForm] = useState<NetworkForm>(BLANK_NETWORK);
    const edit = (next: Partial<NetworkForm>) => setForm((before) => ({ ...before, ...next }));

    const prefix = form.choice === "none" ? "" : form.choice === "other" ? form.other : form.choice;
    const stored = form.editing !== null && draft.storedNetwork.some((entry) => entry.name === form.editing);
    const typed: schema.NetworkSecretInput = {
        name: form.name,
        host: form.host,
        header: form.header,
        prefix,
        // Left out while changing a saved one with nothing typed: the server keeps its value.
        ...(form.value !== "" || !stored ? { value: form.value } : {})
    };
    const touched = form.name !== "" || form.host !== "" || form.value !== "";
    const result = schema.checkNetworkSecret(typed);
    // What is wrong with what was typed, not what is still missing: the
    // button stays off until it is all there.
    const typedIssues = touched && "issues" in result ? result.issues.filter((issue) => issue.problem !== "required") : [];
    const clash =
        "value" in result &&
        form.editing === null &&
        list.some((entry) => entry.name.toLowerCase() === result.value.name.toLowerCase());
    const canApply = "value" in result && !clash;

    const apply = () => {
        if (!("value" in result) || clash) return;
        const next = result.value;
        const key = (form.editing ?? next.name).toLowerCase();
        change({
            networkSet: [...draft.networkSet.filter((entry) => entry.name.toLowerCase() !== key), next],
            networkRemove: draft.networkRemove.filter((name) => name.toLowerCase() !== key)
        });
        setForm(BLANK_NETWORK);
    };
    const remove = (name: string) => {
        const key = name.toLowerCase();
        change({
            networkSet: draft.networkSet.filter((entry) => entry.name.toLowerCase() !== key),
            networkRemove: draft.storedNetwork.some((entry) => entry.name.toLowerCase() === key)
                ? [...new Set([...draft.networkRemove, name])]
                : draft.networkRemove
        });
        if (form.editing?.toLowerCase() === key) setForm(BLANK_NETWORK);
    };
    const startEditing = (entry: schema.NetworkSecretMeta) =>
        setForm({
            editing: entry.name,
            name: entry.name,
            host: entry.host,
            header: entry.header,
            choice: choiceOf(entry.prefix),
            other: choiceOf(entry.prefix) === "other" ? entry.prefix : "",
            value: ""
        });

    // The scheme words themselves, which no language translates.
    const prefixOptions: { value: PrefixChoice; label: string }[] = [
        ...schema.COMMON_PREFIXES.filter((word) => word !== "").map((word) => ({ value: word, label: word })),
        { value: "none", label: t("environments.prefixNone") },
        { value: "other", label: t("environments.prefixOther") }
    ];

    return (
        <div className="flex min-w-0 flex-col gap-2">
            <span className={cn(settingType.body, "font-medium")}>{t("environments.fields.networkSecrets")}</span>
            <p className={settingType.hint}>{t("environments.fields.networkSecretsHint")}</p>
            {list.length > 0 ? (
                <ul className="flex min-w-0 flex-col divide-y rounded-md border border-border">
                    {list.map((entry) => {
                        const binding = t("environments.networkBinding", {
                            host: entry.host,
                            header: entry.prefix ? `${entry.header}: ${entry.prefix}` : entry.header
                        });
                        return (
                            <li key={entry.name} className="flex min-w-0 items-center gap-2 px-3 py-1.5">
                                <Globe className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                                <div className="min-w-0 flex-1">
                                    <p className={cn(settingType.body, "truncate font-medium")} title={entry.name}>
                                        {entry.name}
                                    </p>
                                    <p className={cn(settingType.hint, "truncate font-mono")} title={binding}>
                                        {binding}
                                    </p>
                                </div>
                                {entry.unsaved ? <Badge variant="warning">{t("environments.secretUnsaved")}</Badge> : null}
                                <Button
                                    type="button"
                                    size="icon-sm"
                                    variant="ghost"
                                    aria-label={t("environments.editNetworkSecret", { name: entry.name })}
                                    title={t("environments.editNetworkSecret", { name: entry.name })}
                                    onClick={() => startEditing(entry)}
                                >
                                    <Pencil className="size-4 shrink-0" />
                                </Button>
                                <Button
                                    type="button"
                                    size="icon-sm"
                                    variant="ghost"
                                    aria-label={t("environments.removeNetworkSecret", { name: entry.name })}
                                    title={t("environments.removeNetworkSecret", { name: entry.name })}
                                    onClick={() => remove(entry.name)}
                                >
                                    <Trash2 className="size-4 shrink-0" />
                                </Button>
                            </li>
                        );
                    })}
                </ul>
            ) : null}
            <div className="grid min-w-0 gap-2 rounded-md border border-border p-3 sm:grid-cols-2">
                <Input
                    value={form.name}
                    onChange={(event) => edit({ name: event.target.value })}
                    // i18n-ignore: an example name, the same in every language
                    placeholder="Stripe API"
                    aria-label={t("environments.fields.networkName")}
                    maxLength={schema.NETWORK_SECRET_NAME_MAX}
                    disabled={form.editing !== null}
                    autoComplete="off"
                    className="min-w-0"
                />
                <Input
                    value={form.host}
                    onChange={(event) => edit({ host: event.target.value })}
                    placeholder="api.example.com"
                    aria-label={t("environments.fields.networkHost")}
                    maxLength={schema.HOST_MAX}
                    autoComplete="off"
                    spellCheck={false}
                    className="min-w-0 font-mono"
                />
                <Input
                    value={form.header}
                    onChange={(event) => edit({ header: event.target.value })}
                    placeholder={schema.DEFAULT_HEADER}
                    aria-label={t("environments.fields.networkHeader")}
                    maxLength={schema.HEADER_NAME_MAX}
                    autoComplete="off"
                    spellCheck={false}
                    className="min-w-0 font-mono"
                />
                <div className="flex min-w-0 gap-2">
                    <div className="min-w-0 flex-1">
                        <Select
                            value={form.choice}
                            onValueChange={(value) => edit({ choice: value as PrefixChoice })}
                            options={prefixOptions}
                            aria-label={t("environments.fields.networkPrefix")}
                        />
                    </div>
                    {form.choice === "other" ? (
                        <Input
                            value={form.other}
                            onChange={(event) => edit({ other: event.target.value })}
                            aria-label={t("environments.fields.networkPrefixOther")}
                            placeholder={t("environments.fields.networkPrefixOther")}
                            maxLength={schema.HEADER_PREFIX_MAX}
                            autoComplete="off"
                            spellCheck={false}
                            className="min-w-0 flex-1 font-mono"
                        />
                    ) : null}
                </div>
                <Input
                    type="password"
                    value={form.value}
                    onChange={(event) => edit({ value: event.target.value })}
                    aria-label={t("environments.fields.networkValue")}
                    placeholder={stored ? t("environments.fields.networkValueKeep") : t("environments.fields.networkValue")}
                    title={stored ? t("environments.fields.networkValueKeep") : undefined}
                    maxLength={schema.NETWORK_SECRET_VALUE_MAX}
                    autoComplete="new-password"
                    spellCheck={false}
                    className="min-w-0 sm:col-span-2"
                />
                {form.choice === "Basic" ? (
                    <p className={cn(settingType.hint, "sm:col-span-2")}>{t("environments.fields.networkBasicHint")}</p>
                ) : null}
                <div className="flex flex-wrap justify-end gap-2 sm:col-span-2">
                    {form.editing !== null ? (
                        <Button type="button" size="sm" variant="ghost" onClick={() => setForm(BLANK_NETWORK)}>
                            {t("environments.cancelNetworkSecret")}
                        </Button>
                    ) : null}
                    <Button type="button" size="sm" variant="outline" aria-disabled={!canApply} onClick={apply}>
                        {form.editing !== null ? (
                            <Pencil className="size-4 shrink-0" />
                        ) : (
                            <Plus className="size-4 shrink-0" />
                        )}
                        {form.editing !== null ? t("environments.updateNetworkSecret") : t("environments.addNetworkSecret")}
                    </Button>
                </div>
            </div>
            {typedIssues.length > 0 ? (
                <ul role="alert" className={cn(settingType.error, "flex min-w-0 flex-col gap-0.5")}>
                    {typedIssues.slice(0, 6).map((issue, index) => (
                        <li key={`${issue.problem}-${index}`} className="min-w-0 break-words">
                            {t(`environments.issue.${issue.problem}`)}
                        </li>
                    ))}
                </ul>
            ) : null}
            {clash ? <p className={settingType.error}>{t("environments.issue.duplicate")}</p> : null}
            {issues}
        </div>
    );
}
