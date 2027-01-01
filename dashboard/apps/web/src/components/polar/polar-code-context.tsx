"use client";

/**
 * Where a Code task works, and who works on it.
 *
 * The repository and its branch are one chip under the composer. Its menu (a
 * portal with collision handling) searches the connected repositories, picks
 * an empty workspace, gives Polaris's GitHub App more repositories on GitHub -
 * with a refresh for when the person comes back - and opens the repository's
 * branches in a submenu.
 */

import type { FinishMode } from "@/lib/polar/finish";
import { FinishItems } from "@/components/polar/code-finish";
import type { NamespaceTranslator } from "@/lib/i18n/types";
import Link from "next/link";
import { settingsSection } from "@/lib/polar/settings-path";
import type { PolarCodeChoices } from "@/lib/polar/code";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useOverflowItem } from "@/components/polar/composer-overflow";
import { useEffect, useState, type ReactNode } from "react";
import type { PolarCodeBranches, PolarCodeComputer } from "@/lib/polar/code";
import { readPoll } from "@/lib/poll-fetch";
import { desktopBridge } from "@/lib/desktop-bridge";
import { ComputersEmpty, openComputersDialog } from "@/components/polar/computers/computers-dialog";
import { MODEL_TRIGGER, type ModelEffort } from "@/components/polar/elements/model-selector";
import * as core from "@polaris/core";
import * as acpProviders from "@/lib/agents/acp/providers";
import {
    Bot,
    Check,
    ChevronDown,
    ExternalLink,
    Folder,
    FolderGit2,
    Github,
    HardDrive,
    FolderPlus,
    Laptop,
    MessageSquare,
    Server,
    CircleDot,
    GitBranch,
    Plus,
    RefreshCw,
    ShieldCheck,
    SquareTerminal,
    Wand2,
    X
} from "lucide-react";
import type { RepoIssue } from "@/lib/github-service";
import {
    cn,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuSub,
    DropdownMenuSubContent,
    DropdownMenuSubTrigger,
    DropdownMenuTrigger,
    MenuSearch,
    menuSearchMatches
} from "@polaris/ui";
import {
    SheetMenu,
    SheetMenuContent,
    SheetMenuItem,
    SheetMenuLabel,
    SheetMenuSeparator,
    SheetMenuTrigger
} from "@/components/polar/elements/sheet-menu";

/** The repository picker's "none": a workspace with nothing checked out. */
export const NO_REPO = "workspace";

/** The bar's row, drawn the same for a new task and a session. */
function BarRow({ fullPage, children }: { fullPage: boolean; children: ReactNode }) {
    return (
        <div className="shrink-0 border-b border-border">
            <div
                className={cn(
                    "flex h-9 min-w-0 items-center gap-2 text-xs text-muted-foreground",
                    fullPage ? "mx-auto w-full max-w-3xl px-4" : "px-3"
                )}
            >
                {children}
            </div>
        </div>
    );
}

/** "owner/repo" and the branch, each cut to the room there is. */
function Where({ repo, branch }: { repo: string; branch?: string }) {
    return (
        <>
            <FolderGit2 className="size-3.5 shrink-0" aria-hidden />
            <span className="min-w-0 truncate text-foreground" title={repo}>
                {repo}
            </span>
            {branch ? (
                <>
                    <GitBranch className="size-3.5 shrink-0" aria-hidden />
                    <span className="min-w-0 max-w-[40%] shrink-[2] truncate" title={branch}>
                        {branch}
                    </span>
                </>
            ) : null}
        </>
    );
}

/** A session's place, read-only: it was set when the session started. */
export function CodeSessionBar({
    fullPage,
    repo,
    branch,
    children
}: {
    fullPage: boolean;
    repo: string;
    branch: string;
    /** The session's state and its full page, at the end of the row. */
    children?: ReactNode;
}) {
    const t = useTranslations("polar");
    const name = repo || t("code.workspace");
    return (
        <BarRow fullPage={fullPage}>
            <span
                className="flex min-w-0 flex-1 items-center gap-1.5"
                title={branch ? `${name} - ${branch}` : name}
            >
                <Where repo={name} branch={branch} />
            </span>
            {children}
        </BarRow>
    );
}

/** Where the composer reads a page of repositories: searched, continued or by id. */
export const REPOS_ROUTE = "/api/polar/code/repos";

interface RepoEntry {
    id: string;
    name: string;
}
type RepoPage = { items: RepoEntry[]; next: string | null } | null;

/** The name of every repository this page has listed, by id, so a pick from
 *  a searched or later page - or one still being connected - names itself on
 *  the chip the frame it is clicked rather than after a read. */
const repoNames = new Map<string, string>();

/** Remember a repository's name for the chip. */
export function rememberRepoName(id: string, name: string): void {
    repoNames.set(id, name);
}

/** A repository's name this page has already seen, or null. */
export function knownRepoName(id: string): string | null {
    return repoNames.get(id) ?? null;
}

/** One connected repository by id, or null when it is gone or not this person's. */
export async function readRepo(id: string): Promise<RepoEntry | null> {
    const page = await readPoll<RepoPage>(REPOS_ROUTE, { id });
    return page?.items[0] ?? null;
}

/**
 * The repositories the menu lists: with no search, the first page the choices
 * brought and any pages read after it; with one, the matches the server found.
 * Only what somebody scrolled to is ever in the browser.
 */
function useRepoList(choices: PolarCodeChoices | null, query: string) {
    const wanted = query.trim();
    const [pages, setPages] = useState<{
        key: string;
        items: RepoEntry[];
        next: string | null;
    } | null>(null);
    const [loading, setLoading] = useState(false);
    // A refresh brings a new first page, and the pages read after the old one go.
    useEffect(() => setPages(null), [choices]);
    useEffect(() => {
        if (!wanted) return;
        const controller = new AbortController();
        const timer = setTimeout(() => {
            setLoading(true);
            readPoll<RepoPage>(REPOS_ROUTE, { query: wanted }, controller.signal)
                .then((page) =>
                    setPages({ key: wanted, items: page?.items ?? [], next: page?.next ?? null })
                )
                .catch(() => undefined)
                .finally(() => setLoading(false));
        }, 200);
        return () => {
            clearTimeout(timer);
            controller.abort();
        };
    }, [wanted]);
    const first = choices
        ? { key: "", items: choices.repos, next: choices.reposNext ?? null }
        : null;
    const list = pages?.key === wanted ? pages : wanted ? null : first;
    const more = () => {
        if (!list?.next || loading) return;
        setLoading(true);
        readPoll<RepoPage>(REPOS_ROUTE, { query: wanted, cursor: list.next })
            .then((page) => {
                const seen = new Set(list.items.map((entry) => entry.id));
                setPages({
                    key: wanted,
                    items: [
                        ...list.items,
                        ...(page?.items ?? []).filter((entry) => !seen.has(entry.id))
                    ],
                    next: page?.next ?? null
                });
            })
            .catch(() => undefined)
            .finally(() => setLoading(false));
    };
    return { items: list?.items ?? [], next: list?.next ?? null, loading, more };
}

/** The name of a chosen repository no list on screen holds - one past the
 *  first page - read once by its id. */
export function useRepoName(repoId: string, known: readonly RepoEntry[]): string | null {
    const [named, setNamed] = useState<RepoEntry | null>(null);
    const remembered = knownRepoName(repoId);
    const missing =
        repoId !== "" &&
        repoId !== NO_REPO &&
        remembered === null &&
        !known.some((entry) => entry.id === repoId);
    useEffect(() => {
        if (!missing) return;
        let live = true;
        readRepo(repoId)
            .then((entry) => {
                if (!entry) return;
                rememberRepoName(entry.id, entry.name);
                if (live) setNamed(entry);
            })
            .catch(() => undefined);
        return () => {
            live = false;
        };
    }, [missing, repoId]);
    return remembered ?? (named?.id === repoId ? named.name : null);
}

/** A new task's place: the button that opens the repository menu. */
/** The repository list: search, the empty workspace, every connected
 *  repository a page at a time, and the ways to connect more. */
function RepoItems({
    choices,
    repoId,
    onRepo,
    onRefresh,
    refreshing,
    query,
    onQuery
}: {
    choices: PolarCodeChoices | null;
    repoId: string;
    onRepo: (id: string) => void;
    onRefresh: () => void;
    refreshing: boolean;
    query: string;
    onQuery: (query: string) => void;
}) {
    const t = useTranslations("polar");
    const list = useRepoList(choices, query);
    const repos = choices?.repos ?? [];
    const shown = list.items;
    const searching = query.trim().length > 0;
    return (
        <>
            {repos.length > 0 ? (
                <MenuSearch value={query} onChange={onQuery} placeholder={t("code.searchRepos")} />
            ) : null}
            {searching ? null : (
                <DropdownMenuItem onSelect={() => onRepo(NO_REPO)} className="items-start">
                    <FolderGit2 className="mt-0.5 size-3.5 shrink-0" />
                    <span className="flex min-w-0 flex-col">
                        <span className="truncate">{t("code.workspace")}</span>
                        <span className="text-xs text-muted-foreground">
                            {t("code.workspaceHint")}
                        </span>
                    </span>
                    <Mark on={repoId === NO_REPO} />
                </DropdownMenuItem>
            )}
            {shown.map((entry) => (
                <DropdownMenuItem
                    key={entry.id}
                    onSelect={() => {
                        rememberRepoName(entry.id, entry.name);
                        onRepo(entry.id);
                    }}
                >
                    <FolderGit2 className="size-3.5 shrink-0" />
                    <span className="min-w-0 truncate" title={entry.name}>
                        {entry.name}
                    </span>
                    <Mark on={entry.id === repoId} />
                </DropdownMenuItem>
            ))}
            {list.next ? (
                <DropdownMenuItem
                    disabled={list.loading}
                    onSelect={(event) => {
                        // Stays open: the next page lands right here.
                        event.preventDefault();
                        list.more();
                    }}
                >
                    <ChevronDown className="size-3.5 shrink-0" />
                    <span className="min-w-0 truncate">{t("code.moreRepos")}</span>
                </DropdownMenuItem>
            ) : null}
            {searching && shown.length === 0 && !list.loading ? (
                <p className="px-2 py-3 text-center text-xs text-muted-foreground">
                    {t("code.noRepoMatch")}
                </p>
            ) : null}
            <DropdownMenuSeparator />
            {choices?.installUrl ? (
                <DropdownMenuItem asChild className="items-start">
                    <a href={choices.installUrl} target="_blank" rel="noopener noreferrer">
                        <Plus className="mt-0.5 size-3.5 shrink-0" />
                        <span className="flex min-w-0 flex-col">
                            <span className="truncate">{t("code.addRepos")}</span>
                            <span className="text-xs text-muted-foreground">
                                {t("code.addReposHint")}
                            </span>
                        </span>
                        <ExternalLink className="ms-auto mt-0.5 size-3.5 shrink-0" />
                    </a>
                </DropdownMenuItem>
            ) : (
                <DropdownMenuItem disabled className="items-start">
                    <Plus className="mt-0.5 size-3.5 shrink-0" />
                    <span className="flex min-w-0 flex-col">
                        <span className="truncate">{t("code.addRepos")}</span>
                        <span className="text-xs">{t("code.addReposUnavailable")}</span>
                    </span>
                </DropdownMenuItem>
            )}
            {choices?.githubConnected === false ? (
                <DropdownMenuItem asChild>
                    <Link href="/account/connections">
                        <Github className="size-3.5 shrink-0" />
                        <span className="min-w-0 truncate">{t("code.connectGithub")}</span>
                    </Link>
                </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem
                disabled={refreshing}
                onSelect={(event) => {
                    // Stays open: the list it refreshes is right here.
                    event.preventDefault();
                    onRefresh();
                }}
            >
                <RefreshCw
                    className={cn("size-3.5 shrink-0", refreshing && "motion-safe:animate-spin")}
                />
                <span className="min-w-0 truncate">{t("code.refresh")}</span>
            </DropdownMenuItem>
        </>
    );
}

/** Branch lists already read, by repository, so reopening the chip is instant. */
const branchCache = new Map<string, { value: PolarCodeBranches; at: number }>();

/** How long a cached list is shown without asking GitHub again. */
const BRANCH_TTL_MS = 30_000;

function sameBranches(a: PolarCodeBranches, b: PolarCodeBranches): boolean {
    return (
        a.defaultBranch === b.defaultBranch &&
        a.branches.length === b.branches.length &&
        a.branches.every((name, at) => name === b.branches[at])
    );
}

/** The chip's list for one repository: the cached one at once, read again in
 *  the background once it is older than `BRANCH_TTL_MS`. */
function useBranches(repoId: string, enabled: boolean) {
    const [state, setState] = useState<{
        repoId: string;
        value: PolarCodeBranches | null;
        failed: boolean;
    }>(() => ({ repoId, value: branchCache.get(repoId)?.value ?? null, failed: false }));
    useEffect(() => {
        if (!enabled) return;
        const cached = branchCache.get(repoId) ?? null;
        setState({ repoId, value: cached?.value ?? null, failed: false });
        if (cached && Date.now() - cached.at < BRANCH_TTL_MS) return;
        let live = true;
        fetch(`/api/polar/code/branches?repo=${encodeURIComponent(repoId)}`)
            .then(async (response) => {
                const body = response.ok
                    ? ((await response.json()) as { value?: PolarCodeBranches | null })
                    : null;
                if (!live) return;
                if (body?.value && Array.isArray(body.value.branches)) {
                    const value = body.value;
                    branchCache.set(repoId, { value, at: Date.now() });
                    setState((current) =>
                        current.repoId === repoId &&
                        current.value !== null &&
                        sameBranches(current.value, value)
                            ? current
                            : { repoId, value, failed: false }
                    );
                } else if (!cached) setState({ repoId, value: null, failed: true });
            })
            .catch(() => {
                if (live && !cached) setState({ repoId, value: null, failed: true });
            });
        return () => {
            live = false;
        };
    }, [repoId, enabled]);
    return state.repoId === repoId ? state : { repoId, value: null, failed: false };
}

/** Most branches the list draws at once; a search reaches the rest. */
const BRANCHES_SHOWN = 100;

/**
 * Where a new task works, as one chip under the composer: the repository and
 * the branch it starts from. The menu lists the repositories; the branch is a
 * submenu at its top, searchable, the default one first, and takes a name that
 * is not listed yet. An empty branch means the repository's default, which the
 * chip names once it is known.
 */
export function CodeWhereChip({
    choices,
    repoId,
    onRepo,
    onRefresh,
    refreshing,
    branch,
    onBranch,
    disabled,
    pendingRepo = null
}: {
    /** Null while the choices are on their way. */
    choices: PolarCodeChoices | null;
    repoId: string;
    onRepo: (id: string) => void;
    onRefresh: () => void;
    refreshing: boolean;
    /** The branch typed or chosen; empty for the default one. */
    branch: string;
    onBranch: (branch: string) => void;
    disabled: boolean;
    /** A repository picked from GitHub while it is being connected: named on
     *  the chip at once, and dropped back to the last one if it fails. */
    pendingRepo?: string | null;
}) {
    const t = useTranslations("polar");
    const [open, setOpen] = useState(false);
    const [repoQuery, setRepoQuery] = useState("");
    const [query, setQuery] = useState("");
    const known = choices?.repos ?? [];
    const chosenRepo = useRepoName(repoId, known);
    const pendingName = pendingRepo ? knownRepoName(pendingRepo) : null;
    const repoName =
        pendingName ??
        known.find((entry) => entry.id === repoId)?.name ??
        chosenRepo ??
        t("code.workspace");
    const hasRepo = repoId !== "" && repoId !== NO_REPO;
    const { value, failed } = useBranches(repoId, hasRepo);
    const fallback = value?.defaultBranch ?? null;
    const chosen = branch.trim();
    const branchName = chosen || fallback || t("code.branchPlaceholder");
    const typed = query.trim();
    const matches = (value?.branches ?? []).filter((name) => menuSearchMatches(name, query));
    const listed = value?.branches.includes(typed) ?? false;
    const label = hasRepo && !pendingName ? `${repoName} - ${branchName}` : repoName;
    const choose = (name: string) => {
        onBranch(name === fallback ? "" : name);
        setOpen(false);
    };

    return (
        <DropdownMenu
            open={open}
            onOpenChange={(next) => {
                if (!next) {
                    setRepoQuery("");
                    setQuery("");
                }
                setOpen(next);
            }}
        >
            <DropdownMenuTrigger asChild disabled={disabled || (choices === null && refreshing)}>
                <button
                    type="button"
                    aria-label={`${t("code.where")}: ${label}`}
                    title={label}
                    className="flex h-7 min-w-0 max-w-full items-center gap-1.5 rounded-md border border-border px-2 text-xs text-muted-foreground transition-colors hover:bg-card-hover hover:text-foreground disabled:opacity-60 [@media(pointer:coarse)]:h-11"
                >
                    <FolderGit2 className="size-3.5 shrink-0" aria-hidden />
                    <span className="min-w-0 truncate text-foreground">{repoName}</span>
                    {hasRepo && !pendingName ? (
                        <>
                            <GitBranch className="size-3.5 shrink-0" aria-hidden />
                            <span className="min-w-0 max-w-[40%] shrink-[2] truncate">
                                {branchName}
                            </span>
                        </>
                    ) : null}
                    <ChevronDown className="size-3.5 shrink-0" aria-hidden />
                </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
                align="start"
                className="max-h-[min(26rem,var(--radix-dropdown-menu-content-available-height))] w-72 max-w-[calc(100vw-2rem)] overflow-y-auto overscroll-contain pt-2"
                onEscapeKeyDown={(event) => {
                    if (!repoQuery) return;
                    event.preventDefault();
                    setRepoQuery("");
                }}
            >
                {hasRepo && !repoQuery.trim() ? (
                    <>
                        <DropdownMenuSub onOpenChange={(next) => (next ? undefined : setQuery(""))}>
                            <DropdownMenuSubTrigger
                                aria-label={`${t("code.branch")}: ${branchName}`}
                            >
                                <GitBranch className="size-3.5 shrink-0" />
                                <span className="min-w-0 truncate" title={branchName}>
                                    {branchName}
                                </span>
                            </DropdownMenuSubTrigger>
                            <DropdownMenuSubContent
                                className="max-h-[min(24rem,var(--radix-dropdown-menu-content-available-height))] w-72 max-w-[calc(100vw-2rem)] pt-2"
                                onEscapeKeyDown={(event) => {
                                    if (!query) return;
                                    event.preventDefault();
                                    setQuery("");
                                }}
                            >
                                <MenuSearch
                                    value={query}
                                    onChange={setQuery}
                                    placeholder={t("code.searchBranches")}
                                />
                                {value === null && !failed ? (
                                    <div className="space-y-1.5 px-2 py-1.5" aria-hidden>
                                        {[0, 1, 2].map((key) => (
                                            <div
                                                key={key}
                                                className="h-5 rounded bg-muted motion-safe:animate-pulse"
                                            />
                                        ))}
                                    </div>
                                ) : null}
                                {failed ? (
                                    <p className="px-2 py-1.5 text-xs text-muted-foreground">
                                        {t("code.branchesFailed")}
                                    </p>
                                ) : null}
                                {matches.slice(0, BRANCHES_SHOWN).map((name) => (
                                    <DropdownMenuItem key={name} onSelect={() => choose(name)}>
                                        <GitBranch className="size-3.5 shrink-0" />
                                        <span className="min-w-0 truncate" title={name}>
                                            {name}
                                        </span>
                                        {name === fallback ? (
                                            <span
                                                className="min-w-0 max-w-full shrink-0 truncate rounded bg-muted px-1 text-[0.6875rem] text-muted-foreground"
                                                title={t("code.branchDefault")}
                                            >
                                                {t("code.branchDefault")}
                                            </span>
                                        ) : null}
                                        <Mark on={chosen ? name === chosen : name === fallback} />
                                    </DropdownMenuItem>
                                ))}
                                {value !== null && typed && matches.length === 0 && !listed ? (
                                    <p className="px-2 py-1.5 text-center text-xs text-muted-foreground">
                                        {t("code.noBranchMatch")}
                                    </p>
                                ) : null}
                                {typed && !listed ? (
                                    <DropdownMenuItem onSelect={() => choose(typed)}>
                                        <Plus className="size-3.5 shrink-0" />
                                        <span className="min-w-0 truncate" title={typed}>
                                            {t("code.branchUse", { name: typed })}
                                        </span>
                                    </DropdownMenuItem>
                                ) : null}
                            </DropdownMenuSubContent>
                        </DropdownMenuSub>
                        <DropdownMenuSeparator />
                    </>
                ) : null}
                <RepoItems
                    choices={choices}
                    repoId={repoId}
                    onRepo={(id) => {
                        onRepo(id);
                        setOpen(false);
                    }}
                    onRefresh={onRefresh}
                    refreshing={refreshing}
                    query={repoQuery}
                    onQuery={setRepoQuery}
                />
            </DropdownMenuContent>
        </DropdownMenu>
    );
}

function Mark({ on }: { on: boolean }) {
    return <Check className={cn("ms-auto size-3.5 shrink-0 text-primary", !on && "opacity-0")} />;
}

/** Where the picked effort is kept, so the next task starts on it. */
export const CODE_EFFORT_KEY = "polar.code.effort";

/** The effort a new task starts on: the one picked last, or none (the tool's
 *  own default). */
export function readCodeEffort(stored: string | null): core.AgentEffortLevel | null {
    return core.isAgentEffortLevel(stored) ? stored : null;
}

/** The effort steps a coding tool offers, for the model menu; null for a tool
 *  without an effort flag (`AgentCli.effort`). */
export function codeEffort(
    cli: string,
    value: core.AgentEffortLevel | null,
    onChange: (level: core.AgentEffortLevel) => void,
    t: ReturnType<typeof useTranslations>
): ModelEffort | null {
    const levels = core.agentEffortLevels(cli);
    if (levels.length === 0) return null;
    return {
        levels,
        value,
        onChange: (level) => onChange(level as core.AgentEffortLevel),
        labelOf: (level) => t(`effort.levels.${level as core.AgentEffortLevel}`)
    };
}

/** Where the picked place is kept (a computer's or server's id, or empty for
 *  Polaris), so the next task starts there. */
export const CODE_PLACE_KEY = "polar.code.place";

/** The computers last read, so the picker opens on them without a wait. */
let computersCache: PolarCodeComputer[] | null = null;

/** The person's computers: the last list at once, then a fresh read. */
export function useCodeComputers(enabled: boolean): PolarCodeComputer[] | null {
    const [computers, setComputers] = useState<PolarCodeComputer[] | null>(() => computersCache);
    useEffect(() => {
        if (!enabled) return;
        const controller = new AbortController();
        readPoll<PolarCodeComputer[]>("/api/polar/code/computers", {}, controller.signal)
            .then((list) => {
                computersCache = Array.isArray(list) ? list : [];
                setComputers(computersCache);
            })
            .catch(() => undefined);
        return () => controller.abort();
    }, [enabled]);
    return computers;
}

/**
 * Where a new task runs: on Polaris, on one of the person's own computers
 * through its runner, or on one of their servers. Offline ones are listed,
 * disabled, with why; a person with no computer is told how to get one.
 */
export function CodePlacePicker({
    computers,
    value,
    onChange,
    disabled
}: {
    computers: PolarCodeComputer[] | null;
    /** The picked computer's id, or null for Polaris. */
    value: string | null;
    onChange: (computerId: string | null) => void;
    disabled: boolean;
}) {
    const t = useTranslations("polar");
    const picked = value ? (computers?.find((computer) => computer.id === value) ?? null) : null;
    const label = picked ? picked.name : t("code.place.polaris");
    const Icon = picked?.kind === "server" ? HardDrive : picked ? Laptop : Server;
    return (
        <SheetMenu>
            <SheetMenuTrigger disabled={disabled}>
                <button
                    type="button"
                    title={label}
                    aria-label={`${t("code.place.label")}: ${label}`}
                    className={cn(MODEL_TRIGGER, "max-w-48 disabled:opacity-60")}
                >
                    <Icon className="size-3.5 shrink-0" aria-hidden />
                    <span className="min-w-0 truncate text-foreground">{label}</span>
                </button>
            </SheetMenuTrigger>
            <SheetMenuContent
                title={t("code.place.label")}
                align="start"
                className="w-72 max-w-[calc(100vw-2rem)]"
            >
                <SheetMenuLabel>{t("code.place.label")}</SheetMenuLabel>
                <CodePlaceItems computers={computers} value={value} onChange={onChange} />
            </SheetMenuContent>
        </SheetMenu>
    );
}

/** Polaris and the person's computers as menu rows, with Your computers
 *  (or how to get one when there is none), for the picker and the start
 *  options. */
export function CodePlaceItems({
    computers,
    value,
    onChange
}: {
    computers: PolarCodeComputer[] | null;
    value: string | null;
    onChange: (computerId: string | null) => void;
}) {
    const t = useTranslations("polar");
    return (
        <>
            <SheetMenuItem onSelect={() => onChange(null)} className="items-start">
                <Server className="mt-0.5 size-4 shrink-0" aria-hidden />
                <span className="flex min-w-0 flex-col">
                    <span className="truncate">{t("code.place.polaris")}</span>
                    <span className="text-xs text-muted-foreground">
                        {t("code.place.polarisHint")}
                    </span>
                </span>
                <Mark on={value === null} />
            </SheetMenuItem>
            {computers === null ? (
                <div className="px-2 py-1.5" aria-hidden>
                    <div className="h-8 animate-pulse rounded bg-muted" />
                </div>
            ) : (
                computers.map((computer) => (
                    <SheetMenuItem
                        key={computer.id}
                        disabled={!computer.online}
                        onSelect={() => onChange(computer.id)}
                        className="items-start"
                    >
                        {computer.kind === "server" ? (
                            <HardDrive className="mt-0.5 size-4 shrink-0" aria-hidden />
                        ) : (
                            <Laptop className="mt-0.5 size-4 shrink-0" aria-hidden />
                        )}
                        <span className="flex min-w-0 flex-col">
                            <span className="truncate" title={computer.name}>
                                {computer.name}
                            </span>
                            <span className="text-xs text-muted-foreground">
                                {computer.kind === "server"
                                    ? computer.online
                                        ? t("code.place.server")
                                        : t("code.place.serverOffline")
                                    : computer.off
                                      ? t("computers.list.off")
                                      : computer.online
                                        ? t("code.place.online")
                                        : t("code.place.offline")}
                            </span>
                        </span>
                        <Mark on={computer.id === value} />
                    </SheetMenuItem>
                ))
            )}
            <SheetMenuSeparator />
            {computers !== null && !computers.some((computer) => computer.kind !== "server") ? (
                <div className="px-2 py-1.5">
                    <ComputersEmpty compact />
                </div>
            ) : null}
            <SheetMenuItem onSelect={openComputersDialog}>
                <Laptop className="size-4 shrink-0" aria-hidden />
                <span className="truncate">{t("code.place.manage")}</span>
            </SheetMenuItem>
        </>
    );
}

/** This computer, when Polaris is open in the desktop app and the app is
 *  paired here as a runner that can pick folders: its runner id and the
 *  folders chosen on it. Null in a browser, on an older app, or unpaired. */
export interface ThisComputer {
    readonly runnerId: string;
    readonly folders: readonly string[];
}

export function useThisComputer(): {
    computer: ThisComputer | null;
    pick: () => Promise<string | null>;
} {
    const [runnerId, setRunnerId] = useState<string | null>(null);
    const [folders, setFolders] = useState<readonly string[]>([]);
    useEffect(() => {
        const bridge = desktopBridge()?.computer;
        if (!bridge?.pickFolder) return;
        let live = true;
        const apply = (state: { paired: boolean; runnerId?: string } | null) => {
            if (live) setRunnerId(state?.paired && state.runnerId ? state.runnerId : null);
        };
        bridge.state().then(apply, () => apply(null));
        bridge.folders?.().then(
            (list) => live && setFolders(list),
            () => undefined
        );
        const stop = bridge.onState(apply);
        return () => {
            live = false;
            stop();
        };
    }, []);
    const pick = async (): Promise<string | null> => {
        const outcome = await desktopBridge()
            ?.computer?.pickFolder?.()
            .catch(() => null);
        if (!outcome || !outcome.ok) return null;
        setFolders(outcome.folders);
        return outcome.folder;
    };
    return { computer: runnerId ? { runnerId, folders } : null, pick };
}

/** The last part of a folder's path, for a chip too narrow for all of it. */
function folderName(folder: string): string {
    return (
        folder
            .replace(/[\\/]+$/, "")
            .split(/[\\/]/)
            .pop() || folder
    );
}

/**
 * Work in a folder on this computer instead of a clone. Drawn only inside the
 * desktop app paired here (`useThisComputer`); picking a folder also moves the
 * task onto this computer.
 */
export function CodeFolderChip({
    computer,
    value,
    onChange,
    onPick,
    disabled
}: {
    computer: ThisComputer;
    /** The folder in use, or null for none. */
    value: string | null;
    onChange: (folder: string | null) => void;
    onPick: () => Promise<string | null>;
    disabled: boolean;
}) {
    const t = useTranslations("polar");
    const label = value ? folderName(value) : t("code.folder.none");
    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild disabled={disabled}>
                <button
                    type="button"
                    title={value ?? t("code.folder.label")}
                    aria-label={`${t("code.folder.label")}: ${value ?? label}`}
                    className={cn(MODEL_TRIGGER, "max-w-56 disabled:opacity-60")}
                >
                    <Folder className="size-3.5 shrink-0" aria-hidden />
                    <span className="min-w-0 truncate text-foreground">{label}</span>
                    <ChevronDown className="size-3 shrink-0 opacity-60" aria-hidden />
                </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-80 max-w-[calc(100vw-2rem)]">
                <DropdownMenuLabel>{t("code.folder.label")}</DropdownMenuLabel>
                <DropdownMenuItem onSelect={() => onChange(null)}>
                    <X className="size-4 shrink-0" aria-hidden />
                    <span className="truncate">{t("code.folder.none")}</span>
                    <Mark on={value === null} />
                </DropdownMenuItem>
                {computer.folders.map((folder) => (
                    <DropdownMenuItem key={folder} onSelect={() => onChange(folder)}>
                        <Folder className="size-4 shrink-0" aria-hidden />
                        <span className="min-w-0 truncate" title={folder}>
                            {folder}
                        </span>
                        <Mark on={folder === value} />
                    </DropdownMenuItem>
                ))}
                <DropdownMenuSeparator />
                <DropdownMenuItem
                    onSelect={() => {
                        void onPick().then((folder) => folder && onChange(folder));
                    }}
                >
                    <FolderPlus className="size-4 shrink-0" aria-hidden />
                    <span className="truncate">{t("code.folder.choose")}</span>
                </DropdownMenuItem>
            </DropdownMenuContent>
        </DropdownMenu>
    );
}

/** Where the picked surface is kept, so the next task starts on it. */
export const SURFACE_KEY = "polar.code.surface";

/** Where the picked permission mode is kept, so the next task starts on it. */
export const PERMISSION_MODE_KEY = "polar.code.permissionMode";

/** The mode a new task starts on: the one picked last, or full access - what a
 *  session in its own machine always did. */
export function readPermissionMode(stored: string | null): core.SessionPermissionMode {
    return core.sessionPermissionMode(stored) ?? "full";
}

/** A permission mode's name and hint. Auto's words live with the session
 *  lifecycle, which added it; the four before it keep theirs. */
export function permissionModeWords(
    t: NamespaceTranslator<"polar">,
    mode: core.SessionPermissionMode
): { name: string; hint: string } {
    if (mode === "auto")
        return {
            name: t("sessionLifecycle.mode.autoName"),
            hint: t("sessionLifecycle.mode.autoHint")
        };
    return { name: t(`code.mode.${mode}.name`), hint: t(`code.mode.${mode}.hint`) };
}

/** How the agent asks before it acts, picked beside the agent. Only for a tool
 *  whose questions Polaris can answer. */
export function PermissionModePicker({
    value,
    onChange,
    finish = null,
    disabled
}: {
    value: core.SessionPermissionMode;
    onChange: (mode: core.SessionPermissionMode) => void;
    /** What the work does once it is done; null where it has no repository. */
    finish?: { value: FinishMode | null; onChange: (mode: FinishMode | null) => void } | null;
    disabled: boolean;
}) {
    const t = useTranslations("polar");
    const words = permissionModeWords(t, value);
    return (
        <SheetMenu>
            <SheetMenuTrigger disabled={disabled}>
                <button
                    type="button"
                    title={words.hint}
                    aria-label={`${t("code.mode.label")}: ${words.name}`}
                    className={cn(MODEL_TRIGGER, "disabled:opacity-60")}
                >
                    <ShieldCheck className="size-3.5 shrink-0" aria-hidden />
                    <span className="truncate text-foreground">{words.name}</span>
                </button>
            </SheetMenuTrigger>
            <SheetMenuContent
                title={t("code.mode.label")}
                align="start"
                className="w-72 max-w-[calc(100vw-2rem)]"
            >
                <SheetMenuLabel>{t("code.mode.label")}</SheetMenuLabel>
                <PermissionModeItems value={value} onChange={onChange} />
                {finish ? (
                    <>
                        <SheetMenuSeparator />
                        <SheetMenuLabel>{t("code.finish.label")}</SheetMenuLabel>
                        <FinishItems value={finish.value} onChange={finish.onChange} />
                    </>
                ) : null}
            </SheetMenuContent>
        </SheetMenu>
    );
}

/** The permission modes as menu rows, for the picker and the start options. */
export function PermissionModeItems({
    value,
    onChange
}: {
    value: core.SessionPermissionMode;
    onChange: (mode: core.SessionPermissionMode) => void;
}) {
    const t = useTranslations("polar");
    return core.SESSION_PERMISSION_MODES.map((mode) => (
        <SheetMenuItem key={mode} onSelect={() => onChange(mode)} className="items-start">
            <span className="flex min-w-0 flex-col">
                <span className="truncate">{permissionModeWords(t, mode).name}</span>
                <span className="text-xs text-muted-foreground">
                    {permissionModeWords(t, mode).hint}
                </span>
            </span>
            <Mark on={mode === value} />
        </SheetMenuItem>
    ));
}
/**
 * Where a running session's conversation is held: its agent's own terminal, or
 * Polaris's chat over the Agent Client Protocol. Shown only for an agent that
 * can be driven in Chat.
 */
export function SessionSurfacePicker({
    value,
    onChange,
    disabled
}: {
    value: acpProviders.SessionSurface;
    onChange: (surface: acpProviders.SessionSurface) => void;
    disabled: boolean;
}) {
    const t = useTranslations("polar");
    const Icon = value === "chat" ? MessageSquare : SquareTerminal;
    const other = value === "chat" ? "terminal" : "chat";
    const onPhone = useOverflowItem({
        id: "surface",
        label: `${t("code.surface.label")}: ${t(`code.surface.${other}.name`)}`,
        Icon: other === "chat" ? MessageSquare : SquareTerminal,
        disabled,
        onSelect: () => onChange(other)
    });
    return (
        <SheetMenu>
            <SheetMenuTrigger disabled={disabled}>
                <button
                    type="button"
                    title={t(`code.surface.${value}.hint`)}
                    aria-label={`${t("code.surface.label")}: ${t(`code.surface.${value}.name`)}`}
                    className={cn(MODEL_TRIGGER, "disabled:opacity-60", onPhone)}
                >
                    <Icon className="size-3.5 shrink-0" aria-hidden />
                    <span className="truncate text-foreground">
                        {t(`code.surface.${value}.name`)}
                    </span>
                </button>
            </SheetMenuTrigger>
            <SheetMenuContent
                title={t("code.surface.label")}
                align="start"
                className="w-72 max-w-[calc(100vw-2rem)]"
            >
                <SheetMenuLabel>{t("code.surface.label")}</SheetMenuLabel>
                <SessionSurfaceItems value={value} onChange={onChange} />
            </SheetMenuContent>
        </SheetMenu>
    );
}

/** Terminal or Chat as menu rows, for the picker and the start options. */
export function SessionSurfaceItems({
    value,
    onChange
}: {
    value: acpProviders.SessionSurface;
    onChange: (surface: acpProviders.SessionSurface) => void;
}) {
    const t = useTranslations("polar");
    return acpProviders.SESSION_SURFACES.map((surface) => (
        <SheetMenuItem key={surface} onSelect={() => onChange(surface)} className="items-start">
            <span className="flex min-w-0 flex-col">
                <span className="truncate">{t(`code.surface.${surface}.name`)}</span>
                <span className="text-xs text-muted-foreground">
                    {t(`code.surface.${surface}.hint`)}
                </span>
            </span>
            <Mark on={surface === value} />
        </SheetMenuItem>
    ));
}
const CHIP =
    "flex h-7 min-w-0 max-w-full items-center gap-1.5 rounded-md border border-border px-2 text-xs text-muted-foreground transition-colors hover:bg-card-hover hover:text-foreground disabled:opacity-60 [@media(pointer:coarse)]:h-11";
const CHIP_MENU =
    "max-h-[min(24rem,var(--radix-dropdown-menu-content-available-height))] w-80 max-w-[calc(100vw-2rem)] overflow-y-auto overscroll-contain pt-2";

/** An issue the task starts from, as the chip names it. */
export type PickedIssue = Pick<RepoIssue, "number" | "title">;

/** How long typing settles before GitHub is searched. */
const ISSUE_SEARCH_MS = 300;

/** Each repository's open issues as last read, unsearched: the chip opens on
 *  them at once and reads them again behind. */
const issueCache = new Map<string, readonly RepoIssue[]>();

/** The issues already held that answer what is typed: "#12" or "12" by
 *  number, anything else by every word in the title. Pure. */
export function localIssueMatches(items: readonly RepoIssue[], query: string): RepoIssue[] {
    const asked = query.trim().toLowerCase();
    if (!asked) return [...items];
    const number = /^#?(\d{1,9})$/.exec(asked)?.[1];
    if (number) return items.filter((item) => String(item.number).startsWith(number));
    const words = asked.split(/\s+/);
    return items.filter((item) => {
        const title = item.title.toLowerCase();
        return words.every((word) => title.includes(word));
    });
}

/** The repository's open issues for the chip: what this page already holds
 *  first - the last list, filtered as it is typed - then GitHub's own search
 *  for what is typed once the typing settles, the stale answer dropped. */
function useIssues(repoId: string, query: string, open: boolean) {
    const [state, setState] = useState<{
        key: string;
        items: readonly RepoIssue[] | null;
        failed: boolean;
    }>({ key: "", items: null, failed: false });
    const [attempt, setAttempt] = useState(0);
    const asked = query.trim();
    const key = `${repoId}:${asked}`;
    useEffect(() => {
        if (!open) return;
        const controller = new AbortController();
        const timer = setTimeout(
            () => {
                readPoll<{ items: RepoIssue[] } | null>(
                    "/api/polar/code/issues",
                    { repo: repoId, q: asked },
                    controller.signal
                )
                    .then((answer) => {
                        if (answer && !asked) issueCache.set(repoId, answer.items);
                        setState({ key, items: answer?.items ?? null, failed: answer === null });
                    })
                    .catch(() => {
                        if (!controller.signal.aborted)
                            setState({ key, items: null, failed: true });
                    });
            },
            asked ? ISSUE_SEARCH_MS : 0
        );
        return () => {
            clearTimeout(timer);
            controller.abort();
        };
    }, [asked, attempt, key, open, repoId]);
    const retry = () => {
        setState({ key: "", items: null, failed: false });
        setAttempt((count) => count + 1);
    };
    if (state.key === key && (state.items !== null || !issueCache.has(repoId)))
        return { ...state, retry };
    // Nothing read for this search yet, or it failed with a list in hand: the
    // list held, filtered here, rather than an empty menu.
    const held = issueCache.get(repoId);
    return { key, items: held ? localIssueMatches(held, asked) : null, failed: false, retry };
}

/** Start the task from one of the repository's open issues. */
export function CodeIssueChip({
    repoId,
    issue,
    onIssue,
    disabled
}: {
    repoId: string;
    issue: PickedIssue | null;
    onIssue: (issue: PickedIssue | null) => void;
    disabled: boolean;
}) {
    const t = useTranslations("polar");
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState("");
    const { items, failed, retry } = useIssues(repoId, query, open);
    const shown = issue ? `#${issue.number} ${issue.title}` : t("code.issue.label");
    return (
        <span className="flex min-w-0 max-w-full items-center gap-0.5">
            <DropdownMenu
                open={open}
                onOpenChange={(next) => {
                    if (!next) setQuery("");
                    setOpen(next);
                }}
            >
                <DropdownMenuTrigger asChild disabled={disabled}>
                    <button
                        type="button"
                        aria-label={`${t("code.issue.label")}: ${issue ? shown : t("code.issue.none")}`}
                        title={issue ? shown : t("code.issue.pick")}
                        className={CHIP}
                    >
                        <CircleDot className="size-3.5 shrink-0" aria-hidden />
                        <span className="min-w-0 truncate">{shown}</span>
                        <ChevronDown className="size-3.5 shrink-0" aria-hidden />
                    </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                    align="start"
                    className={CHIP_MENU}
                    onEscapeKeyDown={(event) => {
                        if (!query) return;
                        event.preventDefault();
                        setQuery("");
                    }}
                >
                    <MenuSearch
                        value={query}
                        onChange={setQuery}
                        placeholder={t("code.issue.search")}
                    />
                    {items === null && !failed ? (
                        <div className="space-y-1.5 px-2 py-1.5" aria-hidden>
                            {[0, 1, 2].map((key) => (
                                <div
                                    key={key}
                                    className="h-5 rounded bg-muted motion-safe:animate-pulse"
                                />
                            ))}
                        </div>
                    ) : null}
                    {failed ? (
                        <div className="flex flex-col items-start gap-1 px-2 py-1.5">
                            <p className="text-xs text-muted-foreground">
                                {t("code.issue.failed")}
                            </p>
                            <DropdownMenuItem
                                onSelect={(event) => {
                                    // Stays open: the list lands right here.
                                    event.preventDefault();
                                    retry();
                                }}
                            >
                                <RefreshCw className="size-3.5 shrink-0" aria-hidden />
                                {t("code.issue.retry")}
                            </DropdownMenuItem>
                        </div>
                    ) : null}
                    {items?.map((item) => (
                        <DropdownMenuItem
                            key={item.number}
                            onSelect={() => onIssue({ number: item.number, title: item.title })}
                            className="items-start"
                        >
                            <span className="shrink-0 tabular-nums text-muted-foreground">
                                #{item.number}
                            </span>
                            <span className="flex min-w-0 flex-col">
                                <span className="min-w-0 truncate" title={item.title}>
                                    {item.title}
                                </span>
                                {item.labels.length > 0 ? (
                                    <span
                                        className="min-w-0 truncate text-xs text-muted-foreground"
                                        title={item.labels.join(", ")}
                                    >
                                        {item.labels.join(", ")}
                                    </span>
                                ) : null}
                            </span>
                            <Mark on={issue?.number === item.number} />
                        </DropdownMenuItem>
                    ))}
                    {items !== null && items.length === 0 ? (
                        <p className="px-2 py-3 text-center text-xs text-muted-foreground">
                            {query.trim() ? t("code.issue.noMatch") : t("code.issue.empty")}
                        </p>
                    ) : null}
                </DropdownMenuContent>
            </DropdownMenu>
            {issue ? (
                <ChipClear label={t("code.issue.clear")} onClear={() => onIssue(null)} />
            ) : null}
        </span>
    );
}

/** A skill the composer offers: the person's own, by name. */
export interface CodeSkillOption {
    readonly name: string;
    readonly description: string;
}

/** The skill picked with "/" for the task: named, and removable. Skills are
 *  chosen from the box's "/" menu, as in Claude Code, not from a chip. */
export function CodeSkillTag({
    skill,
    onClear,
    disabled
}: {
    skill: string;
    onClear: () => void;
    disabled: boolean;
}) {
    const t = useTranslations("polar");
    return (
        <span className="flex min-w-0 max-w-full items-center gap-0.5">
            <span
                title={`${t("code.skill.label")}: /${skill}`}
                aria-label={`${t("code.skill.label")}: /${skill}`}
                className={cn(CHIP, "hover:bg-transparent hover:text-muted-foreground")}
            >
                <Wand2 className="size-3.5 shrink-0" aria-hidden />
                <span className="min-w-0 truncate">/{skill}</span>
            </span>
            {disabled ? null : <ChipClear label={t("code.skill.clear")} onClear={onClear} />}
        </span>
    );
}

/** One of the person's own agents, as the chip offers it. */
export interface CodePersonaOption {
    readonly id: string;
    readonly name: string;
    readonly description: string;
}

/** "Agent: <name>": the person's own agent whose instructions lead the task,
 *  over whatever model is picked. */
export function CodePersonaChip({
    personas,
    persona,
    onPersona,
    disabled
}: {
    personas: readonly CodePersonaOption[];
    persona: string | null;
    onPersona: (id: string | null) => void;
    disabled: boolean;
}) {
    const t = useTranslations("polar");
    const [query, setQuery] = useState("");
    const picked = personas.find((option) => option.id === persona) ?? null;
    const shown = personas.filter((option) =>
        menuSearchMatches(`${option.name} ${option.description}`, query)
    );
    const label = picked ? t("code.persona.named", { name: picked.name }) : t("code.persona.label");
    return (
        <span className="flex min-w-0 max-w-full items-center gap-0.5">
            <DropdownMenu onOpenChange={(next) => (next ? undefined : setQuery(""))}>
                <DropdownMenuTrigger asChild disabled={disabled}>
                    <button type="button" aria-label={label} title={label} className={CHIP}>
                        <Bot className="size-3.5 shrink-0" aria-hidden />
                        <span className="min-w-0 truncate">{label}</span>
                        <ChevronDown className="size-3.5 shrink-0" aria-hidden />
                    </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className={CHIP_MENU}>
                    {personas.length > 6 ? (
                        <MenuSearch
                            value={query}
                            onChange={setQuery}
                            placeholder={t("code.persona.search")}
                        />
                    ) : null}
                    {shown.map((option) => (
                        <DropdownMenuItem
                            key={option.id}
                            onSelect={() => onPersona(option.id)}
                            className="items-start"
                        >
                            <span className="flex min-w-0 flex-col">
                                <span className="min-w-0 truncate" title={option.name}>
                                    {option.name}
                                </span>
                                {option.description ? (
                                    <span
                                        className="line-clamp-2 text-xs text-muted-foreground"
                                        title={option.description}
                                    >
                                        {option.description}
                                    </span>
                                ) : null}
                            </span>
                            <Mark on={persona === option.id} />
                        </DropdownMenuItem>
                    ))}
                    {shown.length === 0 ? (
                        <p className="px-2 py-3 text-center text-xs text-muted-foreground">
                            {t("code.persona.noMatch")}
                        </p>
                    ) : null}
                    <DropdownMenuSeparator />
                    <DropdownMenuItem asChild>
                        <Link href={settingsSection("agents")}>{t("code.editAgents")}</Link>
                    </DropdownMenuItem>
                </DropdownMenuContent>
            </DropdownMenu>
            {picked ? (
                <ChipClear label={t("code.persona.clear")} onClear={() => onPersona(null)} />
            ) : null}
        </span>
    );
}

function ChipClear({ label, onClear }: { label: string; onClear: () => void }) {
    return (
        <button
            type="button"
            onClick={onClear}
            aria-label={label}
            title={label}
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-card-hover hover:text-foreground [@media(pointer:coarse)]:size-11"
        >
            <X className="size-3.5" aria-hidden />
        </button>
    );
}
