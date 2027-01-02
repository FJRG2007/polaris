"use client";

/**
 * New services from a Compose file: picked out of a repository or pasted. What the
 * file says is shown service by service before anything is created, with whatever
 * will be different here said beside it.
 */

import { Field } from "./form-field";
import { SaveTemplateButton } from "./own-templates";
import { ServerField, useDeployServers } from "./service-form";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { ForgeKind } from "@/lib/forges/address";
import { repoAddress } from "@/lib/repo-picker-accounts";
import { CodeEditor } from "@/components/json-view";
import { RepoHostMark, RepoPicker } from "@/components/repo-picker";
import { repositoriesAction, searchRepositoriesAction } from "./repository-actions";
import { LoginOnCreate, type LoginOnCreateValue } from "./service-login";
import { useEffect, useId, useRef, useState, useTransition } from "react";
import { FileText, HardDrive, Loader2, TriangleAlert } from "lucide-react";
import { Button, Checkbox, Input, Select, Skeleton, Switch } from "@polaris/ui";
import {
    createStackAction,
    readStackAction,
    type StackServiceView,
    type StackView
} from "./stack-actions";

/** A repository already chosen somewhere else in the dialog. */
export interface StackRepository {
    readonly url: string;
    readonly fullName: string;
    readonly host?: ForgeKind;
    readonly branch: string;
    /** The Compose file in it, when one was already chosen. */
    readonly path?: string;
}

interface Choice {
    readonly on: boolean;
    readonly web: boolean;
}

/** How long typing rests before the file is read again. */
const SETTLE_MS = 500;

export function NewStackForm({
    environmentId,
    initial,
    initialText,
    onDone
}: {
    environmentId: string;
    initial: StackRepository | null;
    /** Opens on this file, as if it had been pasted. */
    initialText?: string | null;
    onDone: () => void;
}) {
    const t = useTranslations("deploy");
    const [pasting, setPasting] = useState(Boolean(initialText));
    const fileId = useId();
    // Asked to paste it: the next key goes into the box.
    useEffect(() => {
        if (pasting) document.getElementById(fileId)?.focus();
    }, [pasting, fileId]);
    const [repository, setRepository] = useState<StackRepository | null>(initial);
    const [path, setPath] = useState<string | undefined>(initial?.path);
    const [text, setText] = useState(initialText ?? "");
    const [values, setValues] = useState<Record<string, string>>({});
    // Every name the file ever asked for: one that has been answered is no longer
    // missing, and its field has to stay to be corrected.
    const [asked, setAsked] = useState<StackView["needs"]>([]);
    const [stack, setStack] = useState<StackView | null>(null);
    const [choices, setChoices] = useState<Record<string, Choice>>({});
    const [reading, setReading] = useState(false);
    const [readError, setReadError] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [login, setLogin] = useState<LoginOnCreateValue>(null);
    const [pending, startTransition] = useTransition();
    const { servers, serverId, setServerId } = useDeployServers(environmentId);
    const latest = useRef(0);

    const forget = () => {
        setStack(null);
        setAsked([]);
        setValues({});
        setChoices({});
        setReadError(null);
        setError(null);
        setPath(undefined);
    };

    const ready = pasting ? text.trim() !== "" : Boolean(repository?.branch.trim());
    const source = pasting
        ? { kind: "text" as const, text }
        : {
              kind: "repository" as const,
              url: repository?.url ?? "",
              host: repository?.host,
              branch: repository?.branch.trim() ?? "",
              path
          };
    const request = JSON.stringify({ environmentId, source, values });

    useEffect(() => {
        const mine = ++latest.current;
        if (!ready) {
            setReading(false);
            return;
        }
        setReading(true);
        const timer = setTimeout(() => {
            void readStackAction(JSON.parse(request))
                .catch(() => ({ error: t("view.stack.unreachable"), stack: undefined }))
                .then((result) => {
                    if (mine !== latest.current) return;
                    setReading(false);
                    setReadError(result.error ?? null);
                    if (!result.stack) {
                        setStack(null);
                        return;
                    }
                    const read = result.stack;
                    setStack(read);
                    setAsked((before) => [
                        ...before,
                        ...read.needs.filter((need) => !before.some((one) => one.key === need.key))
                    ]);
                });
        }, SETTLE_MS);
        return () => clearTimeout(timer);
    }, [request, ready, t]);

    const choiceOf = (service: StackServiceView): Choice =>
        choices[service.key] ?? { on: !service.optional, web: service.web };
    const usable = (service: StackServiceView) => !service.problem && !service.taken;
    const chosen = (stack?.services ?? []).filter(
        (service) => usable(service) && choiceOf(service).on
    );
    // Named by a service being created, but not created with it nor there already.
    const missing = chosen.flatMap((service) =>
        service.after.filter((key) => {
            const other = stack?.services.find((one) => one.key === key);
            return other && !other.taken && !chosen.includes(other);
        })
    );
    const waiting = stack?.needs.length ?? 0;

    const submit = () =>
        startTransition(async () => {
            setError(null);
            const result = await createStackAction({
                environmentId,
                source: pasting ? source : { ...source, path: stack?.path ?? path },
                values,
                serverId,
                login: login ?? undefined,
                services: chosen.map((service) => ({
                    key: service.key,
                    web: choiceOf(service).web
                }))
            }).catch(() => ({ error: t("view.stack.unreachable") }));
            if (result.error) setError(result.error);
            else onDone();
        });

    return (
        <div className="flex min-w-0 flex-col gap-3">
            {pasting ? (
                <Field label={t("view.stack.file")} hint={t("view.stack.pasteHint")}>
                    <CodeEditor
                        id={fileId}
                        value={text}
                        onChange={setText}
                        language="yaml"
                        label={t("view.stack.file")}
                        // i18n-ignore: the start of a Compose file
                        placeholder={"services:\n  web:\n    image: nginx"}
                        className="h-40 resize-y"
                    />
                </Field>
            ) : repository ? (
                <>
                    <div className="flex items-center gap-2 rounded-md border border-border/60 px-3 py-2">
                        <RepoHostMark host={repository.host} className="size-4 shrink-0" />
                        <span className="min-w-0 flex-1 truncate text-sm" title={repository.fullName}>
                            {repository.fullName}
                        </span>
                        <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => {
                                setRepository(null);
                                forget();
                            }}
                        >
                            {t("view.github.change")}
                        </Button>
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2">
                        <Field label={t("view.github.branch")}>
                            <Input
                                value={repository.branch}
                                onChange={(event) =>
                                    setRepository({ ...repository, branch: event.target.value })
                                }
                                placeholder="main"
                                autoCapitalize="none"
                                autoCorrect="off"
                                spellCheck={false}
                            />
                        </Field>
                        {stack && stack.candidates.length > 1 && (
                            <Field label={t("view.stack.file")}>
                                <Select
                                    value={stack.path ?? ""}
                                    onValueChange={setPath}
                                    options={stack.candidates.map((value) => ({ value, label: value }))}
                                />
                            </Field>
                        )}
                    </div>
                </>
            ) : (
                <RepoPicker
                    cacheKey="deploy"
                    autoFocus
                    list={repositoriesAction}
                    search={searchRepositoriesAction}
                    onPick={(repo) =>
                        setRepository({
                            url: repoAddress(repo),
                            fullName: repo.fullName,
                            host: repo.host,
                            branch: repo.defaultBranch
                        })
                    }
                />
            )}
            {!repository && (
                <button
                    type="button"
                    onClick={() => {
                        setPasting(!pasting);
                        forget();
                    }}
                    className="self-start text-xs text-primary hover:underline"
                >
                    {t(pasting ? "view.stack.fromRepository" : "view.stack.paste")}
                </button>
            )}

            {asked.length > 0 && (
                <fieldset className="flex min-w-0 flex-col gap-2">
                    <legend className="mb-1 text-xs font-medium">{t("view.stack.values")}</legend>
                    {asked.map((need) => (
                        <label key={need.key} className="flex min-w-0 flex-wrap items-center gap-2">
                            <span
                                className="w-44 min-w-0 truncate font-mono text-xs text-muted-foreground"
                                title={need.key}
                            >
                                {need.key}
                            </span>
                            <Input
                                type={need.secret ? "password" : "text"}
                                value={values[need.key] ?? ""}
                                onChange={(event) =>
                                    setValues((before) => {
                                        const next = { ...before };
                                        if (event.target.value) next[need.key] = event.target.value;
                                        else delete next[need.key];
                                        return next;
                                    })
                                }
                                className="h-8 min-w-40 flex-1 font-mono"
                                autoComplete="off"
                                spellCheck={false}
                            />
                        </label>
                    ))}
                </fieldset>
            )}

            {readError && !reading && (
                <p role="alert" className="text-sm text-danger">
                    {readError}
                </p>
            )}
            {ready && reading && !stack && (
                <div className="flex flex-col gap-2" aria-busy="true">
                    <Skeleton className="h-14 w-full" />
                    <Skeleton className="h-14 w-full" />
                </div>
            )}
            {stack && (
                <>
                    <ul className="flex min-w-0 flex-col divide-y divide-border/60 rounded-md border border-border/60">
                        {stack.services.map((service) => (
                            <StackRow
                                key={service.key}
                                service={service}
                                usable={usable(service)}
                                waiting={waiting > 0}
                                choice={choiceOf(service)}
                                onChange={(choice) =>
                                    setChoices((before) => ({ ...before, [service.key]: choice }))
                                }
                            />
                        ))}
                    </ul>
                    {missing.length > 0 && (
                        <p className="text-xs text-warning">
                            {t("view.stack.leftOut", { names: [...new Set(missing)].join(", ") })}
                        </p>
                    )}
                    <ServerField servers={servers} value={serverId} onChange={setServerId} />
                    <LoginOnCreate environmentId={environmentId} value={login} onChange={setLogin} />
                </>
            )}
            {error && (
                <p role="alert" className="text-sm text-danger">
                    {error}
                </p>
            )}
            {stack && (
                <div className="flex flex-wrap items-center justify-end gap-3">
                    <SaveTemplateButton
                        environmentId={environmentId}
                        source={
                            source.kind === "text"
                                ? source
                                : { ...source, path: stack.path ?? path }
                        }
                    />
                    {waiting > 0 && (
                        <span className="text-xs text-muted-foreground">
                            {t("view.stack.fillIn", { count: waiting })}
                        </span>
                    )}
                    <Button
                        onClick={submit}
                        disabled={pending || reading || chosen.length === 0 || waiting > 0}
                    >
                        {pending && <Loader2 className="size-4 animate-spin" />}{" "}
                        {t("view.stack.deploy", { count: chosen.length })}
                    </Button>
                </div>
            )}
        </div>
    );
}

function StackRow({
    service,
    usable,
    waiting,
    choice,
    onChange
}: {
    service: StackServiceView;
    usable: boolean;
    waiting: boolean;
    choice: Choice;
    onChange: (choice: Choice) => void;
}) {
    const t = useTranslations("deploy");
    const from = service.image ?? (service.folder ? t("view.stack.builds", { folder: service.folder }) : "");
    const kept = [...service.volumes, ...service.files];
    // An image whose name waits for a value is not a mistake yet.
    const problem = service.taken
        ? t("view.stack.taken")
        : service.problem && !(service.problem === "noSource" && waiting)
          ? t(`view.stack.problem.${service.problem}`)
          : null;
    return (
        <li className="flex min-w-0 flex-col gap-1.5 px-3 py-2.5">
            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
                <label className="flex min-w-40 flex-1 items-center gap-3">
                    <Checkbox
                        checked={usable && choice.on}
                        disabled={!usable}
                        onChange={(event) => onChange({ ...choice, on: event.target.checked })}
                        aria-label={service.key}
                    />
                    <span className="min-w-0">
                        <span className="block truncate text-sm font-medium" title={service.key}>
                            {service.key}
                        </span>
                        <span className="block truncate text-xs text-muted-foreground" title={from}>
                            {from}
                        </span>
                    </span>
                </label>
                {usable && choice.on && (
                    <span className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
                        {service.port
                            ? t("view.stack.addressPort", { port: service.port })
                            : t("view.stack.address")}
                        <Switch
                            checked={choice.web}
                            onChange={(web) => onChange({ ...choice, web })}
                            aria-label={t("view.stack.addressFor", { name: service.key })}
                        />
                    </span>
                )}
            </div>
            {problem && <p className="ps-7 text-xs text-danger">{problem}</p>}
            {!problem && kept.length > 0 && (
                <p className="flex min-w-0 items-center gap-1.5 ps-7 text-xs text-muted-foreground">
                    {service.volumes.length > 0 ? (
                        <HardDrive className="size-3.5 shrink-0" aria-hidden />
                    ) : (
                        <FileText className="size-3.5 shrink-0" aria-hidden />
                    )}
                    <span className="min-w-0 truncate" title={kept.join("\n")}>
                        {kept.join(", ")}
                    </span>
                </p>
            )}
            {!problem &&
                service.notes.map((note, index) => {
                    const { code, ...params } = note;
                    return (
                        <p key={index} className="flex min-w-0 items-start gap-1.5 ps-7 text-xs text-warning">
                            <TriangleAlert className="mt-px size-3.5 shrink-0" aria-hidden />
                            <span className="min-w-0 break-words">
                                {t(`view.stack.note.${code}`, params)}
                            </span>
                        </p>
                    );
                })}
        </li>
    );
}
