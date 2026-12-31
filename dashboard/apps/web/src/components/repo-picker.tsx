"use client";

/**
 * Finding a GitHub repository.
 *
 * One field takes everything: a name to search for, `owner/repo`, a URL copied
 * from the browser, an SSH remote, or - where the caller allows it - a git URL
 * somewhere other than GitHub. Repositories the connected account can already see
 * are matched locally as the operator types (fuzzy, so a typo still lands);
 * anything else is looked up on GitHub once the typing settles, which is what
 * makes a public repository nobody here owns reachable, including with GitHub not
 * connected at all.
 *
 * A switcher narrows everything to one account or organization - the ones the
 * connected GitHub reaches - for the list, the local matching and the search
 * on GitHub alike. The last few repositories picked are offered first.
 *
 * The two reads are props rather than imports because each app gates them on its
 * own permission - Deploy on `deploy.manage`, Agents on `agents.manage`, Runners
 * on its own - and a picker that reached for one of them would hand every screen
 * the widest gate of the three.
 */

import { searchItems, type SearchField } from "@polaris/core/search-text";
import { Button, Input, SearchableSelect } from "@polaris/ui";
import { GitHubMark } from "@/components/brand-icons";
import { IntegrationLogo } from "@/components/logos";
import type { ForgeKind } from "@/lib/forges/address";
import { externalGitUrl } from "@/lib/repo-reference";
import { accountsOf, inAccount, repoAddress, withRecent } from "@/lib/repo-picker-accounts";
import { Globe, Loader2, Lock, RefreshCw, Search } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";

/** A repository, as every picker row renders one. */
export interface PickerRepo {
    fullName: string;
    defaultBranch: string;
    private: boolean;
    /** Where it is, for one that is not on GitHub. */
    url?: string;
    host?: ForgeKind;
}

/** The mark of the server a repository is on. */
export function RepoHostMark({ host, className }: { host?: ForgeKind; className?: string }) {
    return host ? (
        <IntegrationLogo slug={host} className={className} />
    ) : (
        <GitHubMark className={`${className ?? ""} text-muted-foreground`} />
    );
}

/** A repository is found by its "owner/name". */
const REPO_FIELDS: readonly SearchField<PickerRepo>[] = [{ text: (repo) => repo.fullName }];

/** What the connected account can reach. */
export interface RepoListResult {
    connected: boolean;
    repos: PickerRepo[];
}

/** How long the typing has to settle before GitHub is asked. Repositories already
 *  loaded are matched on every keystroke regardless; only the call waits. */
const SEARCH_DEBOUNCE_MS = 350;

/**
 * Session caches, one entry per caller.
 *
 * Keyed rather than shared: the three screens read the list through different
 * permission gates, and one cache would let a screen render a list its own gate
 * would not have returned. Reopening the same dialog is instant; the refresh
 * button re-asks GitHub.
 */
const listCache = new Map<string, RepoListResult>();
const searchCache = new Map<string, PickerRepo[]>();

/** What the switcher stores for "every account". */
const ALL_ACCOUNTS = "__all__";

const recentKey = (cacheKey: string) => `polaris:repo-picker:recent:${cacheKey}`;

/** The repositories picked here before, newest first. Never throws: storage may be off. */
function readRecent(cacheKey: string): PickerRepo[] {
    try {
        const parsed: unknown = JSON.parse(window.localStorage.getItem(recentKey(cacheKey)) ?? "[]");
        if (!Array.isArray(parsed)) return [];
        return parsed.filter(
            (entry): entry is PickerRepo =>
                typeof entry?.fullName === "string" &&
                typeof entry?.defaultBranch === "string" &&
                typeof entry?.private === "boolean"
        );
    } catch {
        return [];
    }
}

function writeRecent(cacheKey: string, repos: readonly PickerRepo[]): void {
    try {
        window.localStorage.setItem(recentKey(cacheKey), JSON.stringify(repos));
    } catch {
        // Not remembered; the pick itself still happened.
    }
}

export interface RepoPickerProps {
    /** Names the session cache. One per screen. */
    cacheKey: string;
    /** The connected account's own repositories. */
    list: () => Promise<RepoListResult>;
    /** Anything the loaded list does not hold, asked of GitHub. */
    search: (query: string, owner?: string) => Promise<{ repos: PickerRepo[] }>;
    onPick: (repo: PickerRepo) => void;
    /** Offered when the input is a clonable git URL outside GitHub. Without this
     *  the picker only ever answers with a GitHub repository. */
    onPickUrl?: (url: string) => void;
    /** Repositories already chosen, so the list can mark them. */
    selected?: readonly string[];
    placeholder?: string;
    autoFocus?: boolean;
    /** Rows visible before the list scrolls. */
    maxHeightClass?: string;
}

export function RepoPicker({
    cacheKey,
    list,
    search,
    onPick,
    onPickUrl,
    selected = [],
    placeholder: placeholderGiven,
    autoFocus = false,
    maxHeightClass = "max-h-56"
}: RepoPickerProps) {
    const cached = listCache.get(cacheKey);
    const t = useTranslations("components");
    const placeholder = placeholderGiven ?? t("repoPicker.placeholder");
    const [loading, setLoading] = useState(cached === undefined);
    const [connected, setConnected] = useState(cached?.connected ?? false);
    const [repos, setRepos] = useState<PickerRepo[]>(cached?.repos ?? []);
    const [query, setQuery] = useState("");
    const [found, setFound] = useState<PickerRepo[]>([]);
    const [searching, setSearching] = useState(false);
    const [owner, setOwner] = useState<string | null>(null);
    const [recent, setRecent] = useState<PickerRepo[]>([]);

    // The action props are recreated on every render of the caller, so they are
    // read through a ref: depending on them would re-run the load on every
    // keystroke of an unrelated field.
    const actions = useRef({ list, search });
    actions.current = { list, search };

    const load = useCallback(
        (force: boolean) => {
            const stored = listCache.get(cacheKey);
            if (!force && stored !== undefined) {
                setRepos(stored.repos);
                setConnected(stored.connected);
                setLoading(false);
                return;
            }
            setLoading(true);
            void actions.current
                .list()
                .then((result) => {
                    listCache.set(cacheKey, result);
                    setRepos(result.repos);
                    setConnected(result.connected);
                })
                .catch(() => undefined)
                .finally(() => setLoading(false));
        },
        [cacheKey]
    );

    useEffect(() => {
        load(false);
    }, [load]);

    // Read after mount: the server render has no storage to read.
    useEffect(() => setRecent(readRecent(cacheKey)), [cacheKey]);

    const pick = (repo: PickerRepo) => {
        const next = withRecent(recent, repo);
        setRecent(next);
        writeRecent(cacheKey, next);
        onPick(repo);
    };

    const trimmed = query.trim();
    const external = onPickUrl ? externalGitUrl(trimmed) : null;

    const accounts = useMemo(() => accountsOf(repos), [repos]);
    const inScope = useMemo(() => inAccount(repos, owner), [repos, owner]);
    const recentHere = useMemo(() => (trimmed ? [] : inAccount(recent, owner)), [recent, owner, trimmed]);
    const mine = useMemo(() => {
        if (trimmed) return searchItems(inScope, trimmed, REPO_FIELDS, { limit: 20 });
        const shown = new Set(recentHere.map(repoAddress));
        return inScope.filter((repo) => !shown.has(repoAddress(repo)));
    }, [inScope, trimmed, recentHere]);

    // Ask GitHub for whatever the loaded list does not already hold. A URL that is
    // not GitHub's is nothing to search for - it is the answer already.
    useEffect(() => {
        const term = query.trim();
        if (term.length < 2 || (onPickUrl && externalGitUrl(term))) {
            setFound([]);
            setSearching(false);
            return;
        }
        const cacheAt = `${owner ?? ""}\n${term}`;
        const stored = searchCache.get(cacheAt);
        if (stored) {
            setFound(stored);
            setSearching(false);
            return;
        }
        setSearching(true);
        let live = true;
        const timer = setTimeout(() => {
            void actions.current
                .search(term, owner ?? undefined)
                .then((result) => {
                    searchCache.set(cacheAt, result.repos);
                    if (live) setFound(result.repos);
                })
                .catch(() => undefined)
                .finally(() => {
                    if (live) setSearching(false);
                });
        }, SEARCH_DEBOUNCE_MS);
        return () => {
            live = false;
            clearTimeout(timer);
        };
    }, [query, onPickUrl, owner]);

    const owned = new Set([...mine, ...recentHere].map(repoAddress));
    const discovered = inAccount(found, owner).filter((repo) => !owned.has(repoAddress(repo)));
    const empty = !external && mine.length === 0 && discovered.length === 0 && recentHere.length === 0;

    return (
        <div className="flex flex-col gap-2">
            {accounts.length > 1 || owner !== null ? (
                <SearchableSelect
                    value={owner ?? ALL_ACCOUNTS}
                    onValueChange={(next) => setOwner(next === ALL_ACCOUNTS ? null : next)}
                    aria-label={t("repoPicker.account")}
                    searchPlaceholder={t("repoPicker.searchAccounts")}
                    emptyText={t("repoPicker.noAccount")}
                    options={[
                        { value: ALL_ACCOUNTS, label: t("repoPicker.allAccounts") },
                        ...accounts.map((account) => ({
                            value: account.owner,
                            label: account.owner,
                            hint: String(account.count)
                        }))
                    ]}
                />
            ) : null}
            <div className="flex items-center gap-2">
                <div className="relative flex-1">
                    <Search className="absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                    <Input
                        autoFocus={autoFocus}
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                        placeholder={placeholder}
                        autoCapitalize="none"
                        autoCorrect="off"
                        spellCheck={false}
                        inputMode="url"
                        aria-label={t("repoPicker.repository")}
                        className="ps-8 pe-8"
                    />
                    {searching && (
                        <Loader2 className="absolute end-2.5 top-1/2 size-4 -translate-y-1/2 animate-spin text-muted-foreground" />
                    )}
                </div>
                {connected && (
                    <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        title={t("repoPicker.refresh")}
                        aria-label={t("repoPicker.refresh")}
                        disabled={loading}
                        onClick={() => load(true)}
                    >
                        <RefreshCw className={`size-4 ${loading ? "animate-spin" : ""}`} />
                    </Button>
                )}
            </div>

            <div
                className={`${maxHeightClass} overflow-auto overscroll-contain rounded-md border border-border/60`}
            >
                {external && onPickUrl ? (
                    <button
                        type="button"
                        onClick={() => onPickUrl(external)}
                        className="flex w-full items-center gap-2 px-3 py-2 text-start text-[0.8125rem] transition-colors hover:bg-muted"
                    >
                        <Globe
                            className="size-4 shrink-0 text-muted-foreground"
                            aria-hidden="true"
                        />
                        <span className="min-w-0 flex-1 truncate" title={external}>
                            {external}
                        </span>
                        <span className="min-w-0 max-w-full shrink-0 truncate text-[0.6875rem] text-muted-foreground" title={t("repoPicker.useUrl")}>
                            {t("repoPicker.useUrl")}
                        </span>
                    </button>
                ) : loading && repos.length === 0 ? (
                    <div className="flex items-center justify-center gap-2 py-8 text-[0.8125rem] text-muted-foreground">
                        <Loader2 className="size-4 animate-spin" /> {t("repoPicker.loading")}
                    </div>
                ) : empty ? (
                    <p className="px-3 py-8 text-center text-[0.8125rem] text-muted-foreground">
                        {searching
                            ? t("repoPicker.searching")
                            : trimmed
                              ? t("repoPicker.noMatch")
                              : t("repoPicker.typeName")}
                    </p>
                ) : (
                    <>
                        {recentHere.length > 0 && (
                            <RepoGroup
                                label={t("repoPicker.recent")}
                                repos={recentHere}
                                selected={selected}
                                onPick={pick}
                            />
                        )}
                        {mine.length > 0 && (
                            <RepoGroup
                                label={
                                    connected ? t("repoPicker.yours") : t("repoPicker.repositories")
                                }
                                repos={mine}
                                selected={selected}
                                onPick={pick}
                            />
                        )}
                        {discovered.length > 0 && (
                            <RepoGroup
                                label={t("repoPicker.public")}
                                repos={discovered}
                                selected={selected}
                                onPick={pick}
                            />
                        )}
                    </>
                )}
            </div>
        </div>
    );
}

/** One labeled block of repository rows. Both sources render the same row, so a
 *  repository looks the same whether it came from the account or from a search. */
function RepoGroup({
    label,
    repos,
    selected,
    onPick
}: {
    label: string;
    repos: PickerRepo[];
    selected: readonly string[];
    onPick: (repo: PickerRepo) => void;
}) {
    return (
        <div>
            <p className="sticky top-0 bg-surface/95 px-3 py-1 text-[0.6875rem] font-medium uppercase tracking-wide text-muted-foreground backdrop-blur">
                {label}
            </p>
            {repos.map((repo) => (
                <button
                    key={repoAddress(repo)}
                    type="button"
                    onClick={() => onPick(repo)}
                    aria-pressed={selected.includes(repo.fullName)}
                    className={`flex w-full items-center gap-2 px-3 py-2 text-start text-[0.8125rem] transition-colors hover:bg-muted ${
                        selected.includes(repo.fullName) ? "bg-muted/60" : ""
                    }`}
                >
                    <RepoHostMark host={repo.host} className="size-4 shrink-0" />
                    <span className="min-w-0 flex-1 truncate" title={repo.fullName}>
                        {repo.fullName}
                    </span>
                    <span className="flex shrink-0 items-center gap-2 ps-2 text-[0.6875rem] text-muted-foreground">
                        {repo.private && <Lock className="size-3.5" />}
                        {repo.defaultBranch}
                    </span>
                </button>
            ))}
        </div>
    );
}

/** Forget a cached list, so the next picker that opens re-reads it. Called after
 *  something that changes what the account can see, such as connecting an
 *  account or installing the App somewhere new. */
export function forgetPickerCache(cacheKey: string): void {
    listCache.delete(cacheKey);
}
