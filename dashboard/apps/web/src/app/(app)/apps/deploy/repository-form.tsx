"use client";

/** The step of the new-service dialog that deploys from a repository. */

import { Field } from "./form-field";
import * as deployActions from "./actions";
import { RepoAppsField } from "./repo-apps-field";
import type { StackRepository } from "./stack-form";
import { Globe, Loader2, Lock } from "lucide-react";
import type { ImportedConfig } from "@polaris/deploy";
import type { ForgeKind } from "@/lib/forges/address";
import type { RepoApp } from "@/lib/deploy/repo-apps";
import { repoAddress } from "@/lib/repo-picker-accounts";
import { RepoConfigPreview } from "./repo-config-preview";
import type { NamespaceTranslator } from "@/lib/i18n/types";
import { ServerField, useDeployServers } from "./service-form";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useCallback, useRef, useState, useTransition } from "react";
import { useConnectionsHref } from "@/components/use-connections-href";
import { Button, Input, Select, type SelectOption } from "@polaris/ui";
import { LoginOnCreate, type LoginOnCreateValue } from "./service-login";
import { RepoHostMark, RepoPicker, type PickerRepo } from "@/components/repo-picker";
import {
    inspectRepositoryAction,
    repositoriesAction,
    searchRepositoriesAction
} from "./repository-actions";

/** What the picker settled on. `fullName` is null for an address on a server
 *  that can only be cloned from: nothing about it is known until it builds. */
interface RepoChoice {
    url: string;
    fullName: string | null;
    host?: ForgeKind;
    defaultBranch: string;
    private: boolean;
}

type Builder = "dockerfile" | "nixpacks";

const builderOptions = (t: NamespaceTranslator<"deploy">): SelectOption[] => [
    // i18n-ignore: a file name
    { value: "dockerfile", label: "Dockerfile" },
    { value: "nixpacks", label: t("view.github.nixpacks") }
];

/** The service name a plain git URL suggests: its last path segment. */
function nameFromUrl(url: string): string {
    const last = url.split("?")[0]?.split("#")[0]?.replace(/\/+$/, "").split("/").pop() ?? "";
    return last.replace(/\.git$/i, "");
}

/**
 * Choosing what to deploy.
 *
 * The repository field is the shared picker; everything below it is what only a
 * deploy asks for - the name, the branch, the builder and where it runs.
 */
export function NewGithubForm({
    environmentId,
    onDone,
    onStack
}: {
    environmentId: string;
    onDone: () => void;
    /** Create every service its Compose file describes instead. */
    onStack: (repository: StackRepository) => void;
}) {
    // Null until the picker's first read answers, so the "not connected" notice
    // does not flash before anybody has been asked.
    const t = useTranslations("deploy");
    const connectionsLink = useConnectionsHref("github");
    const [connected, setConnected] = useState<boolean | null>(null);
    const [choice, setChoice] = useState<RepoChoice | null>(null);
    const asked = useRef(0);
    const [name, setName] = useState("");
    const [branch, setBranch] = useState("");
    const [builder, setBuilder] = useState<Builder>("dockerfile");
    const [dockerfilePath, setDockerfilePath] = useState("Dockerfile");
    const [rootDirectory, setRootDirectory] = useState("");
    const [framework, setFramework] = useState<string | null>(null);
    const [imported, setImported] = useState<ImportedConfig | null>(null);
    const [useRepoConfig, setUseRepoConfig] = useState(true);
    const [inspecting, setInspecting] = useState(false);
    const [hasStack, setHasStack] = useState(false);
    const [apps, setApps] = useState<readonly RepoApp[]>([]);
    /** The folders to deploy, each as a service of its own. None is the whole repository. */
    const [folders, setFolders] = useState<ReadonlySet<string>>(new Set());
    const [appNames, setAppNames] = useState<ReadonlyMap<string, string>>(new Map());
    const { servers, serverId, setServerId } = useDeployServers(environmentId);
    const [error, setError] = useState<string | null>(null);
    const [login, setLogin] = useState<LoginOnCreateValue>(null);
    const [pending, startTransition] = useTransition();

    // Whether the account is connected decides one line of copy here and whether
    // the clone is authenticated, so it is read alongside the picker's own load.
    const listRepos = useCallback(async () => {
        const result = await repositoriesAction();
        setConnected(result.connected);
        return result;
    }, []);

    function pickRepo(repo: PickerRepo) {
        const url = repoAddress(repo);
        setChoice({ ...repo, url });
        setName(repo.fullName.split("/").pop() ?? "");
        setBranch(repo.defaultBranch);
        setFramework(null);
        setImported(null);
        setUseRepoConfig(true);
        setHasStack(false);
        inspect(url, repo.defaultBranch);
    }

    /** Fill in how to build what was chosen. An answer about a repository that is
     *  no longer the one chosen is dropped. */
    function inspect(url: string, known?: string) {
        const mine = ++asked.current;
        setInspecting(true);
        setApps([]);
        setFolders(new Set());
        setAppNames(new Map());
        void inspectRepositoryAction({ url, branch: known })
            .then((found) => {
                if (mine !== asked.current || !found) return;
                const { inspection, repo } = found;
                if (repo) {
                    setChoice({ ...repo, url: repoAddress(repo) });
                    setBranch((typed) => typed || repo.defaultBranch);
                }
                setBuilder(inspection.builder);
                setDockerfilePath(inspection.dockerfile ?? "Dockerfile");
                setFramework(inspection.framework);
                setImported(inspection.imported);
                setHasStack((inspection.stackFiles?.length ?? 0) > 0);
                setApps(inspection.apps ?? []);
            })
            .catch(() => undefined)
            .finally(() => {
                if (mine === asked.current) setInspecting(false);
            });
    }

    /** A git address outside GitHub. One on a server that can be asked fills in
     *  its branch and builder; any other leaves them for the operator to state. */
    function pickUrl(url: string) {
        setChoice({ url, fullName: null, defaultBranch: "", private: false });
        setName(nameFromUrl(url));
        setBranch("");
        setBuilder("nixpacks");
        setFramework(null);
        setImported(null);
        setUseRepoConfig(true);
        setHasStack(false);
        inspect(url);
    }

    function clearChoice() {
        asked.current += 1;
        setInspecting(false);
        setChoice(null);
        setHasStack(false);
        setApps([]);
        setFolders(new Set());
        setAppNames(new Map());
        setName("");
        setBranch("");
    }

    const several = apps
        .filter((app) => folders.has(app.directory))
        .map((app) => ({ ...app, name: (appNames.get(app.directory) ?? app.name).trim() }));
    const named = several.length > 0 ? several.every((app) => app.name) : Boolean(name.trim());
    const canSubmit = named && choice !== null;

    /** One service per folder ticked. What could not be made stays ticked, to try again. */
    async function createEach(from: RepoChoice) {
        const failed = new Set<string>();
        let why: string | null = null;
        for (const app of several) {
            const result = await deployActions
                .createApplicationAction({
                    login: login ?? undefined,
                    environmentId,
                    name: app.name,
                    sourceType: app.builder,
                    repoUrl: from.url,
                    branch: branch.trim() || undefined,
                    rootDirectory: app.directory,
                    provider: from.fullName ? (from.host ?? "github") : undefined,
                    serverId,
                    // Settings at the top of the repository describe one service, not each.
                    useRepoConfig: imported === null
                })
                .catch(() => ({ error: t("view.stack.unreachable") }));
            if (!result.error) continue;
            why ??= result.error;
            // Made, with something to say about it: trying again would make it twice.
            if (!("applicationId" in result && result.applicationId)) failed.add(app.directory);
        }
        if (!why) return onDone();
        setFolders(failed);
        setError(
            failed.size === several.length || failed.size === 0
                ? why
                : t("view.repoApps.some", { names: [...failed].join(", "), why })
        );
    }

    function submit() {
        if (!choice) return;
        setError(null);
        startTransition(async () => {
            if (several.length > 0) return createEach(choice);
            const result = await deployActions.createApplicationAction({
                login: login ?? undefined,
                environmentId,
                name,
                sourceType: builder,
                repoUrl: choice.url,
                branch: branch.trim() || undefined,
                dockerfilePath:
                    builder === "dockerfile" ? dockerfilePath.trim() || undefined : undefined,
                rootDirectory: rootDirectory.trim() || undefined,
                provider: choice.fullName ? (choice.host ?? "github") : undefined,
                serverId,
                useRepoConfig: imported !== null && useRepoConfig
            });
            if (result.error) setError(result.error);
            else onDone();
        });
    }

    return (
        <div className="flex flex-col gap-3">
            {connected === false && (
                <p className="rounded-md border border-border/60 bg-surface/40 px-3 py-2 text-xs text-muted-foreground">
                    {t.rich("view.github.publicOnly", {
                        link: (chunks) => (
                            <a
                                key="link"
                                href={connectionsLink}
                                className="text-primary hover:underline"
                            >
                                {chunks}
                            </a>
                        )
                    })}
                </p>
            )}

            {choice ? (
                <div className="flex items-center gap-2 rounded-md border border-border/60 px-3 py-2">
                    {choice.fullName ? (
                        <RepoHostMark host={choice.host} className="size-4 shrink-0" />
                    ) : (
                        <Globe
                            className="size-4 shrink-0 text-muted-foreground"
                            aria-hidden="true"
                        />
                    )}
                    <span className="min-w-0 flex-1 truncate text-sm">
                        {choice.fullName ?? choice.url}
                    </span>
                    {choice.private && <Lock className="size-3.5 shrink-0 text-muted-foreground" />}
                    <Button type="button" variant="ghost" size="sm" onClick={clearChoice}>
                        {t("view.github.change")}
                    </Button>
                </div>
            ) : (
                <RepoPicker
                    cacheKey="deploy"
                    autoFocus
                    list={listRepos}
                    search={searchRepositoriesAction}
                    onPick={pickRepo}
                    onPickUrl={pickUrl}
                />
            )}

            {choice?.fullName && hasStack && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/60 bg-surface/40 px-3 py-2">
                    <p className="min-w-0 flex-1 basis-48 text-xs text-muted-foreground">
                        {t("view.stack.found")}
                    </p>
                    <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() =>
                            onStack({
                                url: choice.url,
                                host: choice.host,
                                fullName: choice.fullName ?? "",
                                branch: branch.trim() || choice.defaultBranch
                            })
                        }
                    >
                        {t("view.stack.useIt")}
                    </Button>
                </div>
            )}
            {choice && apps.length > 0 && (
                <RepoAppsField
                    apps={apps}
                    chosen={folders}
                    names={appNames}
                    onChange={setFolders}
                    onName={(directory, typed) =>
                        setAppNames((names) => new Map(names).set(directory, typed))
                    }
                />
            )}
            {choice && several.length > 0 && (
                <>
                    <Field label={t("view.github.branch")}>
                        <Input
                            value={branch}
                            onChange={(event) => setBranch(event.target.value)}
                            placeholder="main"
                            autoCapitalize="none"
                            autoCorrect="off"
                            spellCheck={false}
                        />
                    </Field>
                    <ServerField servers={servers} value={serverId} onChange={setServerId} />
                </>
            )}
            {choice && several.length === 0 && (
                <>
                    <div className="grid grid-cols-2 gap-3">
                        <Field label={t("view.name")}>
                            <Input
                                value={name}
                                onChange={(event) => setName(event.target.value)}
                                // i18n-ignore: an example service name
                                placeholder="my-app"
                            />
                        </Field>
                        <Field label={t("view.github.branch")}>
                            <Input
                                value={branch}
                                onChange={(event) => setBranch(event.target.value)}
                                placeholder="main"
                                autoCapitalize="none"
                                autoCorrect="off"
                                spellCheck={false}
                            />
                        </Field>
                    </div>
                    <Field
                        label={t("view.github.builder")}
                        hint={
                            inspecting
                                ? t("view.github.detecting")
                                : framework
                                  ? t("view.github.detected", { framework })
                                  : t("view.github.noDockerfile")
                        }
                    >
                        <Select
                            value={builder}
                            onValueChange={(value) => setBuilder(value as Builder)}
                            options={builderOptions(t)}
                        />
                    </Field>
                    <Field
                        label={t("view.github.rootDirectory")}
                        hint={t("view.github.rootDirectoryHint")}
                    >
                        <Input
                            value={rootDirectory}
                            onChange={(event) => setRootDirectory(event.target.value)}
                            placeholder="apps/web"
                            autoCapitalize="none"
                            autoCorrect="off"
                            spellCheck={false}
                        />
                    </Field>
                    {builder === "dockerfile" && (
                        <Field
                            label={t("view.github.dockerfilePath")}
                            hint={
                                rootDirectory.trim()
                                    ? t("view.github.relativeTo", {
                                          directory: rootDirectory.trim()
                                      })
                                    : undefined
                            }
                        >
                            <Input
                                value={dockerfilePath}
                                onChange={(event) => setDockerfilePath(event.target.value)}
                                // i18n-ignore: a file name
                                placeholder="Dockerfile"
                            />
                        </Field>
                    )}
                    <ServerField servers={servers} value={serverId} onChange={setServerId} />
                    {imported && (
                        <RepoConfigPreview
                            imported={imported}
                            use={useRepoConfig}
                            onUse={setUseRepoConfig}
                        />
                    )}
                </>
            )}

            <LoginOnCreate environmentId={environmentId} value={login} onChange={setLogin} />
            {error && <p className="text-sm text-danger">{error}</p>}
            <div className="flex justify-end">
                <Button onClick={submit} disabled={pending || !canSubmit}>
                    {pending && <Loader2 className="size-4 animate-spin" />}{" "}
                    {several.length > 0
                        ? t("view.repoApps.deploy", { count: several.length })
                        : t("view.github.deploy")}
                </Button>
            </div>
        </div>
    );
}
