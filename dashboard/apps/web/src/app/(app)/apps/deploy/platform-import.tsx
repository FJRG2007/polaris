"use client";

/**
 * Bringing what runs on another platform: where it is and a key for it, then
 * everything it has, to tick what comes. Nothing there is changed, and the key is
 * forgotten when this closes.
 */

import { Field } from "./form-field";
import * as actions from "./platform-actions";
import { useId, useState, useTransition } from "react";
import * as schema from "@/lib/deploy/platform-import/schema";
import { ServerField, useDeployServers } from "./service-form";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { sentInClear } from "@/lib/deploy/platform-import/address";
import { Database, Loader2, TriangleAlert, Upload } from "lucide-react";
import { useChooseFiles } from "@/components/file-picker/use-choose-files";
import { Button, Checkbox, Input, Skeleton, Switch } from "@polaris/ui";

export type PlatformId = schema.PlatformAccess["kind"];
/** In the order offered. */
export const PLATFORM_IDS: readonly PlatformId[] = [
    "coolify",
    "dokploy",
    "caprover",
    "portainer",
    "kubernetes",
    "kamal",
    "containers"
];

interface Typed {
    readonly address: string;
    readonly key: string;
    readonly code: string;
    readonly file: { readonly name: string; readonly text: string } | null;
    readonly repository: string;
    readonly branch: string;
}
const EMPTY: Typed = { address: "", key: "", code: "", file: null, repository: "", branch: "main" };
type FieldName = "address" | "key" | "file" | "repository" | "branch";

function accessOf(platform: PlatformId, typed: Typed, serverId: string): Record<string, unknown> {
    if (platform === "containers") return { kind: platform, serverId };
    if (platform === "kubernetes") return { kind: platform, file: typed.file?.text ?? "" };
    if (platform === "kamal")
        return { kind: platform, repository: typed.repository, branch: typed.branch };
    return {
        kind: platform,
        address: typed.address,
        key: typed.key,
        ...(platform === "caprover" ? { code: typed.code } : {})
    };
}

const CLUSTER_FILE_MOST = 512 * 1024;

export function PlatformImport({
    platform,
    onStarted,
    onCancel
}: {
    platform: PlatformId;
    onStarted: (id: string) => void;
    onCancel: () => void;
}) {
    const t = useTranslations("deploySafety");
    const deploy = useTranslations("deploy");
    const id = useId();
    const [chooseFiles, chooser] = useChooseFiles();
    const [typed, setTyped] = useState<Typed>(EMPTY);
    const [left, setLeft] = useState<ReadonlySet<FieldName>>(new Set());
    const [view, setView] = useState<actions.PlatformView | null>(null);
    const [off, setOff] = useState<ReadonlySet<string>>(new Set());
    const [copyFrom, setCopyFrom] = useState<Readonly<Record<string, string>>>({});
    const [values, setValues] = useState<Readonly<Record<string, string>>>({});
    const [asked, setAsked] = useState<actions.PlatformView["needs"]>([]);
    const [domains, setDomains] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [reading, startReading] = useTransition();
    const [starting, startImporting] = useTransition();
    const { servers, serverId, setServerId } = useDeployServers();

    const access = accessOf(platform, typed, serverId);
    const checked = schema.accessSchema.safeParse(access);
    const problem = (field: FieldName): string | undefined => {
        const wrong = !checked.success && checked.error.issues.some((issue) => issue.message === field);
        const empty = field === "file" ? !typed.file : !typed[field].trim();
        return wrong && !empty && left.has(field) ? t(`importPlatform.field.${field}`) : undefined;
    };
    const change = (next: Partial<Typed>) => {
        setTyped((before) => ({ ...before, ...next }));
        setView(null);
        setError(null);
    };
    const leave = (field: FieldName) => () => setLeft((before) => new Set([...before, field]));

    const read = () =>
        startReading(async () => {
            setError(null);
            const result = await actions
                .readPlatformAction({ access, values })
                .catch(() => ({ error: t("importSite.unreachable"), platform: undefined }));
            if (!result.platform) return setError(result.error ?? t("importSite.unreachable"));
            const found = result.platform;
            setView(found);
            setOff(new Set());
            setAsked((before) => [
                ...before,
                ...found.needs.filter((need) => !before.some((one) => one.key === need.key))
            ]);
        });

    const environments = view?.projects.flatMap((project) => project.environments) ?? [];
    const services = environments
        .flatMap((entry) => entry.services)
        .filter((entry) => !entry.problem && !off.has(entry.id));
    const databases = environments.flatMap((entry) => entry.databases).filter((entry) => !off.has(entry.id));
    const unanswered = asked.filter((need) => !values[need.key]).length;
    const badCopy = databases.some(
        (entry) => copyFrom[entry.id]?.trim() && !schema.copyAddress(copyFrom[entry.id] as string, entry.engine)
    );
    const hasDomains = services.some((entry) => entry.domains.length > 0);
    const total = services.length + databases.length;

    const start = () =>
        startImporting(async () => {
            setError(null);
            const result = await actions
                .importPlatformAction({
                    access,
                    values,
                    serverId,
                    domains,
                    services: services.map((entry) => entry.id),
                    databases: databases.map((entry) => ({
                        id: entry.id,
                        copyFrom: copyFrom[entry.id]?.trim() || undefined
                    }))
                })
                .catch(() => ({ error: t("importSite.unreachable"), id: undefined }));
            if (result.id) onStarted(result.id);
            else setError(result.error ?? t("importSite.unreachable"));
        });

    const toggle = (ids: readonly string[], on: boolean) =>
        setOff((before) => {
            const next = new Set(before);
            for (const one of ids) if (on) next.delete(one); else next.add(one);
            return next;
        });

    async function pickFile(file: File | undefined) {
        if (!file) return;
        if (file.size > CLUSTER_FILE_MOST) return setError(t("importPlatform.field.file"));
        change({ file: { name: file.name, text: await file.text() } });
    }

    const plainInput = { autoCapitalize: "none", autoCorrect: "off", spellCheck: false, autoComplete: "off" } as const;
    return (
        <form
            className="flex min-w-0 flex-col gap-3 text-sm"
            onSubmit={(event) => {
                event.preventDefault();
                if (view) {
                    if (total > 0 && unanswered === 0 && !badCopy && !starting) start();
                } else if (checked.success && !reading) read();
            }}
        >
            {platform === "containers" ? (
                <ServerField
                    servers={servers}
                    value={serverId}
                    onChange={(next) => {
                        setServerId(next);
                        change({});
                    }}
                />
            ) : platform === "kubernetes" ? (
                <div className="flex min-w-0 flex-wrap items-center gap-3">
                    <Button
                        type="button"
                        variant="outline"
                        onClick={() =>
                            void chooseFiles({ onFailed: setError }).then((files) => pickFile(files[0]))
                        }
                    >
                        <Upload className="size-4" />
                        {t("importPlatform.accessFile")}
                    </Button>
                    <span className="min-w-0 flex-1 basis-40 truncate text-muted-foreground" title={typed.file?.name}>
                        {typed.file?.name ?? t("importPlatform.accessFileHint")}
                    </span>
                    {chooser}
                </div>
            ) : platform === "kamal" ? (
                <div className="grid gap-3 sm:grid-cols-[2fr_1fr]">
                    <Field label={t("importPlatform.repository")} error={problem("repository")}>
                        <Input
                            {...plainInput}
                            value={typed.repository}
                            onChange={(event) => change({ repository: event.target.value })}
                            onBlur={leave("repository")}
                            // i18n-ignore: an address
                            placeholder="https://github.com/acme/shop"
                        />
                    </Field>
                    <Field label={deploy("view.github.branch")} error={problem("branch")}>
                        <Input
                            {...plainInput}
                            value={typed.branch}
                            onChange={(event) => change({ branch: event.target.value })}
                            onBlur={leave("branch")}
                        />
                    </Field>
                </div>
            ) : (
                <>
                    <Field
                        label={t("importPlatform.address")}
                        error={problem("address")}
                        hint={sentInClear(typed.address) ? t("importPlatform.inClear") : undefined}
                    >
                        <Input
                            {...plainInput}
                            type="url"
                            inputMode="url"
                            value={typed.address}
                            onChange={(event) => change({ address: event.target.value })}
                            onBlur={leave("address")}
                            // i18n-ignore: an address
                            placeholder="https://panel.example.com"
                        />
                    </Field>
                    <Field
                        label={t(platform === "caprover" ? "importPlatform.password" : "importPlatform.key")}
                        hint={platform === "caprover" ? undefined : t(`importPlatform.keyHint.${platform}`)}
                        error={problem("key")}
                    >
                        <Input
 type="password"
                            value={typed.key}
                            onChange={(event) => change({ key: event.target.value })}
                            onBlur={leave("key")}
                            autoComplete="off"
                        />
                    </Field>
                    {platform === "caprover" && (
                        <Field label={t("importPlatform.code")}>
                            <Input
                                {...plainInput}
                                inputMode="numeric"
                                value={typed.code}
                                onChange={(event) => change({ code: event.target.value.replace(/\D/g, "").slice(0, 8) })}
                            />
                        </Field>
                    )}
                </>
            )}

            {reading && !view && (
                <div className="flex flex-col gap-2" aria-busy="true">
                    <Skeleton className="h-14 w-full" />
                    <Skeleton className="h-14 w-full" />
                </div>
            )}
            {view && (
                <>
                    {view.valuesHidden && (
                        <Notice>{t("importPlatform.valuesHidden")}</Notice>
                    )}
                    {asked.length > 0 && (
                        <fieldset className="flex min-w-0 flex-col gap-2">
                            <legend className="mb-1 text-xs font-medium">{deploy("view.stack.values")}</legend>
                            {asked.map((need) => (
                                <label key={need.key} className="flex min-w-0 flex-wrap items-center gap-2">
                                    <span className="w-44 min-w-0 truncate font-mono text-xs text-muted-foreground" title={need.key}>
                                        {need.key}
                                    </span>
                                    <Input
                                        type={need.secret ? "password" : "text"}
                                        value={values[need.key] ?? ""}
                                        onChange={(event) =>
                                            setValues((before) => ({ ...before, [need.key]: event.target.value }))
                                        }
                                        className="h-8 min-w-40 flex-1 font-mono"
                                        autoComplete="off"
                                        spellCheck={false}
                                    />
                                </label>
                            ))}
                        </fieldset>
                    )}
                    {view.projects.map((project) => {
                        const ids = project.environments.flatMap((entry) => [
                            ...entry.databases.map((one) => one.id),
                            ...entry.services.filter((one) => !one.problem).map((one) => one.id)
                        ]);
                        const on = ids.filter((one) => !off.has(one)).length;
                        return (
                            <section key={project.id} className="min-w-0 rounded-md border border-border/60">
                                <label className="flex min-w-0 items-center gap-3 border-b border-border/60 px-3 py-2.5">
                                    <Checkbox
                                        checked={on > 0}
                                        indeterminate={on > 0 && on < ids.length}
                                        disabled={ids.length === 0}
                                        onChange={() => toggle(ids, on < ids.length)}
                                    />
                                    <span className="min-w-0 flex-1 truncate font-medium" title={project.name}>
                                        {project.name}
                                    </span>
                                    <span className="shrink-0 text-xs text-muted-foreground">
                                        {t("importPlatform.chosen", { on, total: ids.length })}
                                    </span>
                                </label>
                                {project.environments.map((environment) => (
                                    <div key={environment.name} className="min-w-0">
                                        {project.environments.length > 1 && (
                                            <p className="truncate px-3 pt-2.5 text-xs font-medium text-muted-foreground">
                                                {environment.name}
                                            </p>
                                        )}
                                        <ul className="flex min-w-0 flex-col divide-y divide-border/60">
                                            {environment.databases.map((entry) => (
                                                <DatabaseRow
                                                    key={entry.id}
                                                    database={entry}
                                                    on={!off.has(entry.id)}
                                                    copyFrom={copyFrom[entry.id] ?? ""}
                                                    onToggle={(value) => toggle([entry.id], value)}
                                                    onCopyFrom={(value) =>
                                                        setCopyFrom((before) => ({ ...before, [entry.id]: value }))
                                                    }
                                                />
                                            ))}
                                            {environment.services.map((entry) => (
                                                <ServiceRow
                                                    key={entry.id}
                                                    service={entry}
                                                    on={!off.has(entry.id)}
                                                    onToggle={(value) => toggle([entry.id], value)}
                                                />
                                            ))}
                                            {environment.left.map((entry) => (
                                                <li key={`${entry.name}-${entry.reason}`} className="px-3 py-2.5 text-xs text-muted-foreground">
                                                    <span className="font-medium">{entry.name}</span>:{" "}
                                                    {t(`importPlatform.left.${entry.reason}`)}
                                                </li>
                                            ))}
                                        </ul>
                                    </div>
                                ))}
                            </section>
                        );
                    })}
                    {hasDomains && (
                        <div className="flex min-w-0 items-center justify-between gap-3">
                            <span className="min-w-0">
                                <span id={`${id}-domains`} className="block font-medium">
                                    {t("importPlatform.domains")}
                                </span>
                                <span className="block text-xs text-muted-foreground">
                                    {t(platform === "containers" ? "importPlatform.domainsHere" : "importPlatform.domainsHint")}
                                </span>
                            </span>
                            <Switch checked={domains} onChange={setDomains} aria-labelledby={`${id}-domains`} />
                        </div>
                    )}
                    {platform === "containers" ? (
                        <p className="text-xs text-muted-foreground">{t("importPlatform.stillRunning")}</p>
                    ) : (
                        <ServerField servers={servers} value={serverId} onChange={setServerId} />
                    )}
                </>
            )}
            {error && (
                <p role="alert" className="break-words text-danger">
                    {error}
                </p>
            )}
            <div className="flex flex-wrap items-center justify-end gap-2">
                {view && unanswered > 0 && (
                    <span className="text-xs text-muted-foreground">
                        {deploy("view.stack.fillIn", { count: unanswered })}
                    </span>
                )}
                <Button type="button" variant="ghost" onClick={onCancel}>
                    {t("importSite.cancel")}
                </Button>
                {view ? (
                    <Button type="submit" disabled={starting || total === 0 || unanswered > 0 || badCopy}>
                        {starting && <Loader2 className="size-4 animate-spin" />}
                        {t("importPlatform.start", { count: total })}
                    </Button>
                ) : (
                    <Button type="submit" disabled={reading || !checked.success}>
                        {reading && <Loader2 className="size-4 animate-spin" />}
                        {t("importPlatform.read")}
                    </Button>
                )}
            </div>
        </form>
    );
}

function Notice({ children }: { children: React.ReactNode }) {
    return (
        <p className="flex min-w-0 items-start gap-1.5 text-xs text-warning">
            <TriangleAlert className="mt-px size-3.5 shrink-0" aria-hidden />
            <span className="min-w-0 break-words">{children}</span>
        </p>
    );
}

function DatabaseRow({
    database,
    on,
    copyFrom,
    onToggle,
    onCopyFrom
}: {
    database: actions.PlatformDatabaseView;
    on: boolean;
    copyFrom: string;
    onToggle: (on: boolean) => void;
    onCopyFrom: (value: string) => void;
}) {
    const t = useTranslations("deploySafety");
    const wrong = copyFrom.trim() !== "" && !schema.copyAddress(copyFrom, database.engine);
    return (
        <li className="flex min-w-0 flex-col gap-2 px-3 py-2.5">
            <label className="flex min-w-0 items-center gap-3">
                <Checkbox checked={on} onChange={(event) => onToggle(event.target.checked)} aria-label={database.name} />
                <Database className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium" title={database.name}>
                        {database.name}
                    </span>
                    <span className="block truncate text-xs text-muted-foreground">
                        {database.kind} · {t(`importPlatform.data.${database.data}`)}
                    </span>
                </span>
            </label>
            {on && database.others.length > 0 && (
                <div className="min-w-0 ps-7">
                    <Notice>{t("importPlatform.others", { names: database.others.join(", ") })}</Notice>
                </div>
            )}
            {on && database.data === "ask" && (
                <div className="min-w-0 ps-7">
                    <Field
                        label={t("importPlatform.copyFrom")}
                        error={wrong ? t("importPlatform.copyFromWrong") : undefined}
                    >
                        <Input
 type="password"
                            value={copyFrom}
                            onChange={(event) => onCopyFrom(event.target.value)}
                            placeholder={t("importPlatform.copyFromNone")}
                            autoComplete="off"
                        />
                    </Field>
                </div>
            )}
        </li>
    );
}

function ServiceRow({
    service,
    on,
    onToggle
}: {
    service: actions.PlatformServiceView;
    on: boolean;
    onToggle: (on: boolean) => void;
}) {
    const t = useTranslations("deploySafety");
    const deploy = useTranslations("deploy");
    const facts = [
        service.port ? t("importPlatform.port", { port: service.port }) : null,
        service.variables > 0 ? t("importPlatform.variables", { count: service.variables }) : null,
        ...service.domains
    ].filter(Boolean);
    return (
        <li className="flex min-w-0 flex-col gap-1 px-3 py-2.5">
            <label className="flex min-w-0 items-center gap-3">
                <Checkbox
                    checked={on && !service.problem}
                    disabled={Boolean(service.problem)}
                    onChange={(event) => onToggle(event.target.checked)}
                    aria-label={service.name}
                />
                <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium" title={service.name}>
                        {service.name}
                    </span>
                    <span className="block truncate text-xs text-muted-foreground" title={service.from}>
                        {service.from}
                    </span>
                    {facts.length > 0 && (
                        <span className="block truncate text-xs text-muted-foreground" title={facts.join("\n")}>
                            {facts.join(" · ")}
                        </span>
                    )}
                </span>
            </label>
            {service.problem && (
                <p className="ps-7 text-xs text-danger">{deploy(`view.stack.problem.${service.problem}`)}</p>
            )}
            {!service.problem &&
                service.volumes > 0 &&
                (service.filesCome ? (
                    <p className="ps-7 text-xs text-muted-foreground">
                        {t("importPlatform.filesCome", { count: service.volumes })}
                    </p>
                ) : (
                    <div className="ps-7">
                        <Notice>{t("importPlatform.volumes", { count: service.volumes })}</Notice>
                    </div>
                ))}
            {!service.problem &&
                service.notes.map((note, index) => {
                    const { code, ...params } = note;
                    return (
                        <div key={index} className="ps-7">
                            <Notice>{deploy(`view.stack.note.${code}`, params)}</Notice>
                        </div>
                    );
                })}
        </li>
    );
}
