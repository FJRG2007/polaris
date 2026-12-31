"use client";

/** Forge accounts, their pipelines, and the dialogs that add them. */

import * as ui from "@polaris/ui";
import * as actions from "./actions";
import * as core from "@polaris/core";
import { useRouter } from "next/navigation";
import { Plus, Trash2, X } from "lucide-react";
import type { ForgeRepo } from "@/lib/forges/api";
import type { NamespaceKey } from "@/lib/i18n/types";
import { useConfirm } from "@/components/confirm-dialog";
import { useEffect, useState, useTransition } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";

type Key = NamespaceKey<"runnerForges">;

/** The forges' own names, which no language translates. */
const NAMES: Record<core.ForgeKind, string> = {
    github: "GitHub", // i18n-ignore
    gitlab: "GitLab", // i18n-ignore
    gitea: "Gitea", // i18n-ignore
    forgejo: "Forgejo", // i18n-ignore
    bitbucket: "Bitbucket Cloud" // i18n-ignore
};

const DIALOG = "max-h-[85vh] max-w-lg overflow-y-auto overscroll-contain";

interface Run {
    id: string;
    ref: string;
    sha: string;
    trigger: string;
    state: string;
    log: string | null;
    createdAt: string;
}

interface Pipeline {
    id: string;
    repo: string;
    workflow: string | null;
    triggers: core.ForgeTrigger[];
    enabled: boolean;
    gaps: { file: string; gaps: core.WorkflowGap[] }[];
    pool: { name: string };
    runs: Run[];
}

interface Account {
    id: string;
    kind: core.ForgeKind;
    baseUrl: string;
    login: string;
    pipelines: Pipeline[];
}

interface Pool {
    id: string;
    name: string;
}

export function ForgesView({ accounts, pools }: { accounts: Account[]; pools: Pool[] }) {
    const t = useTranslations("runnerForges");
    const [confirm, confirmDialog] = useConfirm();
    const router = useRouter();
    const [connecting, setConnecting] = useState(false);
    const [adding, setAdding] = useState<Account | null>(null);
    const [error, setError] = useState<string>();
    const [pending, start] = useTransition();

    const change = (work: () => Promise<{ error?: string }>): void =>
        start(async () => {
            setError((await work()).error);
            router.refresh();
        });

    const busy = accounts.some((account) =>
        account.pipelines.some((pipeline) =>
            pipeline.runs.some((run) => run.state === "queued" || run.state === "running")
        )
    );
    // Only while something is under way; a still screen asks for nothing.
    useEffect(() => {
        if (!busy) return;
        const timer = setInterval(() => router.refresh(), 10_000);
        return () => clearInterval(timer);
    }, [busy, router]);

    const connect = (
        <ui.Button onClick={() => setConnecting(true)}>
            <Plus className="size-4" />
            {t("connect.add")}
        </ui.Button>
    );

    return (
        <div className="flex flex-col gap-4">
            {error ? <p className="text-sm text-destructive">{error}</p> : null}
            {accounts.length === 0 ? (
                <ui.EmptyState title={t("empty")} description={t("emptyHint")} action={connect} />
            ) : (
                <div>{connect}</div>
            )}
            {accounts.map((account) => (
                <ui.Card key={account.id}>
                    <ui.CardBody className="flex flex-col gap-3">
                        <div className="flex flex-wrap items-center gap-2">
                            <div className="min-w-0 flex-1">
                                <p className="truncate font-medium">
                                    {NAMES[account.kind]} - {account.login}
                                </p>
                                <p className="truncate text-sm text-muted-foreground">
                                    {account.baseUrl}
                                </p>
                            </div>
                            <ui.Button variant="secondary" onClick={() => setAdding(account)}>
                                {t("pipeline.add")}
                            </ui.Button>
                            <ui.Button
                                variant="ghost"
                                aria-label={t("remove")}
                                disabled={pending}
                                onClick={async () => {
                                    if (await confirm({ title: t("removeAccount"), danger: true }))
                                        change(() => actions.removeForgeAction(account.id));
                                }}
                            >
                                <Trash2 className="size-4" />
                            </ui.Button>
                        </div>
                        {account.pipelines.map((pipeline) => (
                            <PipelineRow
                                key={pipeline.id}
                                pipeline={pipeline}
                                pending={pending}
                                onToggle={(enabled) =>
                                    change(() =>
                                        actions.setPipelineEnabledAction({
                                            id: pipeline.id,
                                            enabled
                                        })
                                    )
                                }
                                onRemove={async () => {
                                    if (await confirm({ title: t("removePipeline"), danger: true }))
                                        change(() => actions.removePipelineAction(pipeline.id));
                                }}
                            />
                        ))}
                    </ui.CardBody>
                </ui.Card>
            ))}
            {confirmDialog}
            {connecting ? <ConnectDialog onClose={() => setConnecting(false)} /> : null}
            {adding ? (
                <PipelineDialog account={adding} pools={pools} onClose={() => setAdding(null)} />
            ) : null}
        </div>
    );
}

function PipelineRow({
    pipeline,
    pending,
    onToggle,
    onRemove
}: {
    pipeline: Pipeline;
    pending: boolean;
    onToggle: (enabled: boolean) => void;
    onRemove: () => void;
}) {
    const t = useTranslations("runnerForges");
    const [shown, setShown] = useState<string | null>(null);
    return (
        <div className="flex flex-col gap-2 border-t border-border pt-3">
            <div className="flex flex-wrap items-center gap-2">
                <div className="min-w-0 flex-1">
                    <p className="truncate font-medium" title={pipeline.repo}>{pipeline.repo}</p>
                    <p className="text-sm text-muted-foreground">
                        {pipeline.workflow ?? t("pipeline.allWorkflows")} - {pipeline.pool.name} -{" "}
                        {pipeline.triggers
                            .map((trigger) => t(`triggers.${trigger.type}` as Key))
                            .join(", ")}
                    </p>
                </div>
                <ui.Switch
                    checked={pipeline.enabled}
                    disabled={pending}
                    onChange={onToggle}
                    aria-label={t("pipeline.enabled")}
                />
                <ui.Button variant="ghost" aria-label={t("remove")} onClick={onRemove}>
                    <Trash2 className="size-4" />
                </ui.Button>
            </div>
            <Gaps files={pipeline.gaps} />
            {pipeline.runs.map((run) => (
                <div key={run.id} className="flex flex-col gap-1">
                    <button
                        type="button"
                        className="flex flex-wrap items-center gap-2 text-start text-sm"
                        onClick={() => setShown(shown === run.id ? null : run.id)}
                    >
                        <ui.Badge>{t(`states.${run.state}` as Key)}</ui.Badge>
                        <span className="min-w-0 truncate" title={run.ref}>{run.ref}</span>
                        <code className="text-muted-foreground">{run.sha.slice(0, 7)}</code>
                        <span className="text-muted-foreground">
                            {new Date(run.createdAt).toLocaleString()}
                        </span>
                    </button>
                    {shown === run.id ? (
                        <pre className="max-h-72 overflow-auto rounded-md border border-border p-2 text-xs">
                            {run.log || t("pipeline.noOutput")}
                        </pre>
                    ) : null}
                </div>
            ))}
        </div>
    );
}

/** What in each workflow will not run here, said before anything runs. */
function Gaps({ files }: { files: { file: string; gaps: core.WorkflowGap[] }[] }) {
    const t = useTranslations("runnerForges");
    const some = files.filter((file) => file.gaps.length > 0);
    if (some.length === 0) return null;
    return (
        <ul className="text-sm text-warning">
            {some.map((file) => (
                <li key={file.file}>
                    {file.file}: {file.gaps.map((gap) => t(`gaps.${gap}` as Key)).join("; ")}
                </li>
            ))}
        </ul>
    );
}

function ConnectDialog({ onClose }: { onClose: () => void }) {
    const t = useTranslations("runnerForges");
    const router = useRouter();
    const [kind, setKind] = useState<core.ForgeKind>("gitlab");
    const [address, setAddress] = useState("");
    const [token, setToken] = useState("");
    const [workspace, setWorkspace] = useState("");
    const [error, setError] = useState<string>();
    const [pending, start] = useTransition();
    const bitbucket = kind === "bitbucket";
    const complete = token.trim() !== "" && (!bitbucket || workspace.trim() !== "");

    const save = (): void =>
        start(async () => {
            const result = await actions.connectForgeAction({ kind, address, token, workspace });
            if (result.error) return setError(result.error);
            router.refresh();
            onClose();
        });

    return (
        <ui.Dialog open onOpenChange={(next) => (next || pending ? undefined : onClose())}>
            <ui.DialogContent className={DIALOG}>
                <ui.DialogHeader>
                    <ui.DialogTitle>{t("connect.add")}</ui.DialogTitle>
                    <ui.DialogDescription>
                        {t(`connect.scopes.${kind}` as Key)}
                    </ui.DialogDescription>
                </ui.DialogHeader>
                <form
                    className="flex flex-col gap-3"
                    onSubmit={(event) => {
                        event.preventDefault();
                        if (complete) save();
                    }}
                >
                    <ui.Select
                        value={kind}
                        onValueChange={(value) => setKind(value as core.ForgeKind)}
                        options={core.FORGE_KINDS.map((value) => ({
                            value,
                            label: NAMES[value]
                        }))}
                    />
                    {bitbucket ? (
                        <label className="flex flex-col gap-1 text-sm">
                            {t("connect.workspace")} *
                            <ui.Input
                                value={workspace}
                                onChange={(event) => setWorkspace(event.target.value)}
                            />
                        </label>
                    ) : (
                        <label className="flex flex-col gap-1 text-sm">
                            {t("connect.address")}
                            <ui.Input
                                value={address}
                                placeholder={core.FORGE_DEFAULT_URLS[kind]}
                                onChange={(event) => setAddress(event.target.value)}
                            />
                        </label>
                    )}
                    <label className="flex flex-col gap-1 text-sm">
                        {t("connect.token")} *
                        <ui.Input
                            type="password"
                            autoComplete="off"
                            value={token}
                            onChange={(event) => setToken(event.target.value)}
                        />
                    </label>
                    {error ? <p className="text-sm text-destructive">{error}</p> : null}
                    <ui.Button type="submit" disabled={!complete || pending}>
                        {pending ? t("connect.checking") : t("connect.save")}
                    </ui.Button>
                </form>
            </ui.DialogContent>
        </ui.Dialog>
    );
}

interface Draft {
    type: core.ForgeTriggerType;
    branches: string;
    ignoreBranches: string;
    paths: string;
    ignorePaths: string;
    phrase: string;
    cron: string;
    branch: string;
}

const emptyDraft = (type: core.ForgeTriggerType): Draft => ({
    type,
    branches: "",
    ignoreBranches: "",
    paths: "",
    ignorePaths: "",
    phrase: "",
    cron: "",
    branch: ""
});

const list = (value: string): string[] =>
    value
        .split(",")
        .map((entry) => entry.trim())
        .filter(Boolean);

const FILTERS = ["branches", "ignoreBranches", "paths", "ignorePaths"] as const;

function PipelineDialog({
    account,
    pools,
    onClose
}: {
    account: Account;
    pools: Pool[];
    onClose: () => void;
}) {
    const t = useTranslations("runnerForges");
    const router = useRouter();
    const [search, setSearch] = useState("");
    const [repos, setRepos] = useState<ForgeRepo[] | null>(null);
    const [repo, setRepo] = useState("");
    const [files, setFiles] = useState<{ file: string; gaps: core.WorkflowGap[] }[] | null>(null);
    const [workflow, setWorkflow] = useState("");
    const [poolId, setPoolId] = useState(pools[0]?.id ?? "");
    const [triggers, setTriggers] = useState<Draft[]>([emptyDraft("all-pushes")]);
    const [allowForks, setAllowForks] = useState(false);
    const [secrets, setSecrets] = useState("");
    const [error, setError] = useState<string>();
    const [pending, start] = useTransition();
    const offered = core.forgeTriggers(account.kind);
    const label = (type: core.ForgeTriggerType): string => t(`triggers.${type}` as Key);

    useEffect(() => {
        let current = true;
        // Waits for typing to pause, so a search is one call to the forge.
        const timer = setTimeout(async () => {
            const result = await actions.searchForgeReposAction({ accountId: account.id, search });
            if (!current) return;
            setRepos(result.data ?? []);
            setError(result.error);
        }, 300);
        return () => {
            current = false;
            clearTimeout(timer);
        };
    }, [account.id, search]);

    useEffect(() => {
        setFiles(null);
        setWorkflow("");
        if (!repo) return;
        let current = true;
        void actions.inspectForgeRepoAction({ accountId: account.id, repo }).then((result) => {
            if (!current) return;
            setFiles(result.data?.files ?? []);
            setError(result.error);
        });
        return () => {
            current = false;
        };
    }, [account.id, repo]);

    const update = (index: number, patch: Partial<Draft>): void =>
        setTriggers((all) => all.map((one, at) => (at === index ? { ...one, ...patch } : one)));
    const complete =
        repo !== "" &&
        poolId !== "" &&
        (files?.length ?? 0) > 0 &&
        triggers.length > 0 &&
        triggers.every((one) => one.type !== "schedule" || one.cron.trim() !== "");

    const save = (): void =>
        start(async () => {
            const result = await actions.addPipelineAction({
                accountId: account.id,
                poolId,
                repo,
                workflow: workflow || null,
                allowForks,
                secrets,
                triggers: triggers.map((one) => ({
                    type: one.type,
                    branches: list(one.branches),
                    ignoreBranches: list(one.ignoreBranches),
                    paths: list(one.paths),
                    ignorePaths: list(one.ignorePaths),
                    phrase: one.phrase.trim() || undefined,
                    cron: one.cron.trim() || undefined,
                    branch: one.branch.trim() || undefined
                }))
            });
            if (result.error) return setError(result.error);
            router.refresh();
            onClose();
        });

    const chosen = workflow ? (files ?? []).filter((file) => file.file === workflow) : files;

    return (
        <ui.Dialog open onOpenChange={(next) => (next || pending ? undefined : onClose())}>
            <ui.DialogContent className={DIALOG}>
                <ui.DialogHeader>
                    <ui.DialogTitle>{t("pipeline.add")}</ui.DialogTitle>
                    <ui.DialogDescription>{t("pipeline.intro")}</ui.DialogDescription>
                </ui.DialogHeader>
                <div className="flex flex-col gap-3">
                    <ui.Input
                        value={search}
                        placeholder={t("pipeline.search")}
                        aria-label={t("pipeline.search")}
                        onChange={(event) => setSearch(event.target.value)}
                    />
                    {repos === null ? (
                        <ui.Skeleton className="h-9 w-full" />
                    ) : (
                        <ui.Select
                            value={repo}
                            onValueChange={setRepo}
                            options={[
                                // The picked one stays listed while the search moves on.
                                ...new Set([repo, ...repos.map((one) => one.fullName)])
                            ]
                                .filter(Boolean)
                                .map((value) => ({ value, label: value }))}
                        />
                    )}
                    {repo && files === null ? <ui.Skeleton className="h-9 w-full" /> : null}
                    {files?.length === 0 ? (
                        <p className="text-sm text-muted-foreground">
                            {t("pipeline.noWorkflows")}
                        </p>
                    ) : null}
                    {files && files.length > 0 ? (
                        <>
                            <ui.Select
                                value={workflow || "*"}
                                onValueChange={(value) => setWorkflow(value === "*" ? "" : value)}
                                options={[
                                    { value: "*", label: t("pipeline.allWorkflows") },
                                    ...files.map(({ file }) => ({ value: file, label: file }))
                                ]}
                            />
                            <Gaps files={chosen ?? []} />
                        </>
                    ) : null}
                    {pools.length === 0 ? (
                        <p className="text-sm text-muted-foreground">{t("pipeline.noPool")}</p>
                    ) : (
                        <ui.Select
                            value={poolId}
                            onValueChange={setPoolId}
                            options={pools.map((pool) => ({ value: pool.id, label: pool.name }))}
                        />
                    )}
                    {triggers.map((one, index) => (
                        <div
                            key={index}
                            className="flex flex-col gap-2 rounded-md border border-border p-2"
                        >
                            <div className="flex items-center gap-2">
                                <div className="min-w-0 flex-1">
                                    <ui.Select
                                        value={one.type}
                                        onValueChange={(value) =>
                                            update(index, { type: value as core.ForgeTriggerType })
                                        }
                                        options={offered.map((value) => ({
                                            value,
                                            label: label(value)
                                        }))}
                                    />
                                </div>
                                <ui.Button
                                    variant="ghost"
                                    aria-label={t("remove")}
                                    disabled={triggers.length === 1}
                                    onClick={() =>
                                        setTriggers((all) => all.filter((_, at) => at !== index))
                                    }
                                >
                                    <X className="size-4" />
                                </ui.Button>
                            </div>
                            {one.type === "pr-label" || one.type === "pr-comment" ? (
                                <ui.Input
                                    value={one.phrase}
                                    placeholder={core.DEFAULT_TRIGGER_PHRASE}
                                    aria-label={t("pipeline.phrase")}
                                    onChange={(event) =>
                                        update(index, { phrase: event.target.value })
                                    }
                                />
                            ) : null}
                            {one.type === "schedule" ? (
                                <div className="flex flex-wrap gap-2">
                                    <ui.Input
                                        value={one.cron}
                                        placeholder={t("pipeline.cron")}
                                        aria-label={t("pipeline.cron")}
                                        onChange={(event) =>
                                            update(index, { cron: event.target.value })
                                        }
                                    />
                                    <ui.Input
                                        value={one.branch}
                                        placeholder={t("pipeline.branch")}
                                        aria-label={t("pipeline.branch")}
                                        onChange={(event) =>
                                            update(index, { branch: event.target.value })
                                        }
                                    />
                                </div>
                            ) : null}
                            {one.type === "schedule" || one.type === "api" ? null : (
                                <details>
                                    <summary className="cursor-pointer text-sm text-muted-foreground">
                                        {t("pipeline.filters")}
                                    </summary>
                                    <div className="mt-2 flex flex-col gap-2">
                                        {FILTERS.map((name) => (
                                            <ui.Input
                                                key={name}
                                                value={one[name]}
                                                placeholder={t(`pipeline.${name}` as Key)}
                                                aria-label={t(`pipeline.${name}` as Key)}
                                                onChange={(event) =>
                                                    update(index, { [name]: event.target.value })
                                                }
                                            />
                                        ))}
                                    </div>
                                </details>
                            )}
                        </div>
                    ))}
                    <ui.Button
                        variant="secondary"
                        disabled={triggers.length >= 20}
                        onClick={() => setTriggers((all) => [...all, emptyDraft("tag-pushes")])}
                    >
                        {t("pipeline.addTrigger")}
                    </ui.Button>
                    <label className="flex items-center justify-between gap-2 text-sm">
                        {t("pipeline.allowForks")}
                        <ui.Switch checked={allowForks} onChange={setAllowForks} />
                    </label>
                    <label className="flex flex-col gap-1 text-sm">
                        {t("pipeline.secrets")}
                        <ui.Textarea
                            rows={3}
                            value={secrets}
                            placeholder="NAME=value" // i18n-ignore
                            autoComplete="off"
                            spellCheck={false}
                            onChange={(event) => setSecrets(event.target.value)}
                        />
                    </label>
                    {error ? <p className="text-sm text-destructive">{error}</p> : null}
                    <ui.Button disabled={!complete || pending} onClick={save}>
                        {pending ? t("connect.checking") : t("pipeline.save")}
                    </ui.Button>
                </div>
            </ui.DialogContent>
        </ui.Dialog>
    );
}
