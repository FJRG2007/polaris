"use client";

/**
 * Polar > Settings > Code review: which repositories Polar reviews on its own,
 * and how.
 *
 * Two cards. Repositories lists one code host at a time, searched and paged on
 * the server, with a switch per repository. Personal preferences are the
 * defaults every repository without its own switch follows. Every change is
 * shown at once and put back if the server refuses it; a change that changes
 * nothing is never sent.
 */

import Link from "next/link";
import * as core from "@polaris/core";
import { Search, Settings2, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
    Badge,
    Button,
    Card,
    CardBody,
    CardHeader,
    CardTitle,
    ConfirmDeleteDialog,
    EmptyState,
    Input,
    SegmentedControl,
    Select,
    SettingRow,
    Skeleton,
    Switch,
    cn,
    settingType
} from "@polaris/ui";
import { runAction } from "@/lib/run-action";
import { codeReviewRepos } from "./repos-poll";
import { IntegrationLogo } from "@/components/logos";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { AgentRepoView } from "@/lib/agents/agent-repo-service";
import { SecurityCard, type SecurityRow } from "./security-card";
import { RepoDialog } from "@/app/(app)/automations/code-review/repo-dialog";
import { removeRepoAction } from "@/app/(app)/automations/code-review/actions";
import { useAiProvidersHref, useConnectionsHref } from "@/components/use-connections-href";
import type { CodeReviewRepoPage, CodeReviewRepoRow } from "@/lib/code-review/repo-listing";
import {
    codeReviewRepoDetailAction,
    saveCodeReviewPreferencesAction,
    setCodeReviewRepoAction
} from "./actions";

const PROVIDER_NAMES: Record<core.CodeReviewProvider, string> = {
    github: "GitHub", // i18n-ignore: product name
    gitlab: "GitLab" // i18n-ignore: product name
};

const HOSTS: Record<core.CodeReviewProvider, string> = {
    github: "https://github.com",
    gitlab: "https://gitlab.com"
};

/** How long typing rests before the search is asked. */
const SEARCH_REST_MS = 250;

/** The last first page of each list, so reopening the page paints it at once. */
const CACHE_PREFIX = "polaris.codeReview.repos";
const CACHE_TTL_MS = 60_000;
const PROVIDER_KEY = "polaris.codeReview.provider";

function cacheKey(provider: core.CodeReviewProvider, search: string): string {
    return `${CACHE_PREFIX}:${provider}:${search.trim().toLowerCase()}`;
}

function readCache(key: string): CodeReviewRepoPage | null {
    try {
        const raw = window.sessionStorage.getItem(key);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as { at: number; page: CodeReviewRepoPage };
        return Date.now() - parsed.at < CACHE_TTL_MS ? parsed.page : null;
    } catch {
        return null;
    }
}

function writeCache(key: string, page: CodeReviewRepoPage | null): void {
    try {
        if (page) window.sessionStorage.setItem(key, JSON.stringify({ at: Date.now(), page }));
        else window.sessionStorage.removeItem(key);
    } catch {
        // Not kept; the next visit waits for the list instead.
    }
}

/** Forget every cached list, after a change the server made. */
function clearCache(): void {
    try {
        for (const key of Object.keys(window.sessionStorage))
            if (key.startsWith(CACHE_PREFIX)) window.sessionStorage.removeItem(key);
    } catch {
        // Nothing cached to forget.
    }
}

export function CodeReviewSettings({
    initialPreferences,
    canManage,
    hasModel,
    githubNotice = null,
    healthNotice = null,
    setup = null,
    securityRows = [],
    initialSearch = ""
}: {
    initialPreferences: core.CodeReviewPreferences;
    canManage: boolean;
    /** Whether an AI provider is connected, without which nothing can be reviewed. */
    hasModel: boolean;
    /** What GitHub still needs before its repositories can run, shown on its tab. */
    githubNotice?: ReactNode;
    /** Why nothing may be happening, streamed in behind the page. */
    healthNotice?: ReactNode;
    /** Model, where it runs and how it reviews: the Agents defaults card. */
    setup?: ReactNode;
    securityRows?: SecurityRow[];
    /** A repository named in the address, searched for on arrival. */
    initialSearch?: string;
}) {
    const t = useTranslations("polar");
    const keysHref = useAiProvidersHref();
    const [provider, setProvider] = useState<core.CodeReviewProvider>("github");
    return (
        <div className="flex flex-col gap-6">
            <div className="flex flex-col gap-1">
                <h1 className="text-base font-semibold tracking-tight">{t("codeReview.title")}</h1>
                <p className={settingType.hint}>{t("codeReview.intro")}</p>
            </div>
            {provider === "github" ? githubNotice : null}
            {healthNotice}
            {/* GitHub's notice already says this when it is the next step. */}
            {!hasModel && provider === "gitlab" ? (
                <p className={cn(settingType.body, "text-muted-foreground")}>
                    {t.rich("codeReview.noModel", {
                        link: (chunks) => (
                            <Link href={keysHref} className="text-primary underline">
                                {chunks}
                            </Link>
                        )
                    })}
                </p>
            ) : null}
            {!canManage ? <p className={settingType.hint}>{t("codeReview.readOnly")}</p> : null}
            <RepositoriesCard
                canManage={canManage}
                provider={provider}
                setProvider={setProvider}
                initialSearch={initialSearch}
            />
            <PreferencesCard initial={initialPreferences} canManage={canManage} />
            {setup}
            <SecurityCard rows={securityRows} canManage={canManage} />
        </div>
    );
}

function RepositoriesCard({
    canManage,
    provider,
    setProvider,
    initialSearch
}: {
    canManage: boolean;
    provider: core.CodeReviewProvider;
    setProvider: (provider: core.CodeReviewProvider) => void;
    initialSearch: string;
}) {
    const t = useTranslations("polar");
    const [typed, setTyped] = useState(initialSearch);
    const [search, setSearch] = useState(initialSearch);
    const [page, setPage] = useState<CodeReviewRepoPage | null>(null);
    const [loading, setLoading] = useState(true);
    const [more, setMore] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [rowErrors, setRowErrors] = useState<Record<string, string>>({});
    const [editing, setEditing] = useState<AgentRepoView | null>(null);
    const [removing, setRemoving] = useState<CodeReviewRepoRow | null>(null);
    const request = useRef<AbortController | null>(null);
    const connectHref = useConnectionsHref(provider);

    // The host last looked at, remembered for the tab.
    useEffect(() => {
        try {
            const stored = window.sessionStorage.getItem(PROVIDER_KEY);
            if (stored === "github" || stored === "gitlab") setProvider(stored);
        } catch {
            // The default host it is.
        }
    }, [setProvider]);

    useEffect(() => {
        const timer = window.setTimeout(() => setSearch(typed.trim()), SEARCH_REST_MS);
        return () => window.clearTimeout(timer);
    }, [typed]);

    const load = useCallback(
        async (cursor: string | null) => {
            request.current?.abort();
            const controller = new AbortController();
            request.current = controller;
            const key = cacheKey(provider, search);
            if (cursor === null) {
                // What was last seen paints at once; the answer replaces it.
                const cached = readCache(key);
                setPage(cached);
                setLoading(cached === null);
            } else {
                setMore(true);
            }
            setError(null);
            try {
                const answer = await codeReviewRepos(
                    { provider, search, cursor },
                    controller.signal
                );
                if (controller.signal.aborted) return;
                if (answer.error) {
                    setError(answer.error);
                    return;
                }
                if (cursor === null) {
                    setPage(answer);
                    writeCache(key, answer);
                } else {
                    setPage((current) =>
                        current ? { ...answer, repos: [...current.repos, ...answer.repos] } : answer
                    );
                }
            } catch {
                if (!controller.signal.aborted) setError(t("codeReview.errors.listFailed"));
            } finally {
                if (!controller.signal.aborted) {
                    setLoading(false);
                    setMore(false);
                }
            }
        },
        [provider, search, t]
    );

    useEffect(() => {
        void load(null);
        return () => request.current?.abort();
    }, [load]);

    const rowKey = (row: CodeReviewRepoRow) => `${row.provider}:${row.fullName}`;

    const patchRow = (key: string, patch: Partial<CodeReviewRepoRow>) =>
        setPage((current) =>
            current
                ? {
                      ...current,
                      repos: current.repos.map((row) =>
                          rowKey(row) === key ? { ...row, ...patch } : row
                      )
                  }
                : current
        );

    const toggle = async (row: CodeReviewRepoRow, enabled: boolean) => {
        if (row.on === enabled) return;
        const key = rowKey(row);
        const input = {
            provider: row.provider,
            fullName: row.fullName,
            projectId: row.projectId,
            isPrivate: row.private,
            enabled
        };
        if (!core.codeReviewRepoToggleSchema.safeParse(input).success) return;
        setRowErrors(({ [key]: _gone, ...rest }) => rest);
        patchRow(key, { on: enabled, own: enabled });
        const answer = await setCodeReviewRepoAction(input).catch(() => ({
            error: t("codeReview.errors.saveFailed"),
            on: undefined
        }));
        if (answer.error) {
            patchRow(key, { on: row.on, own: row.own });
            setRowErrors((current) => ({ ...current, [key]: answer.error! }));
            return;
        }
        clearCache();
        // A repository just added has an id for its settings now.
        if (row.provider === "github" && row.repoId === null) void load(null);
    };

    const openSettings = async (row: CodeReviewRepoRow) => {
        if (!row.repoId) return;
        const answer = await codeReviewRepoDetailAction({ repoId: row.repoId });
        if (answer.repo) setEditing(answer.repo);
        else setRowErrors((current) => ({ ...current, [rowKey(row)]: answer.error ?? "" }));
    };

    const name = PROVIDER_NAMES[provider];
    const rows = page?.repos ?? [];

    return (
        <Card>
            <CardHeader>
                <CardTitle>{t("codeReview.repos.title")}</CardTitle>
            </CardHeader>
            <CardBody className="flex flex-col gap-3">
                <div className="flex flex-wrap items-center gap-2">
                    <SegmentedControl
                        aria-label={t("codeReview.repos.provider")}
                        value={provider}
                        onValueChange={(next) => {
                            setProvider(next);
                            try {
                                window.sessionStorage.setItem(PROVIDER_KEY, next);
                            } catch {
                                // Not remembered.
                            }
                        }}
                        options={core.CODE_REVIEW_PROVIDERS.map((value) => ({
                            value,
                            label: (
                                <span className="flex items-center gap-1.5">
                                    <IntegrationLogo slug={value} className="size-3.5 shrink-0" />
                                    {PROVIDER_NAMES[value]}
                                </span>
                            )
                        }))}
                    />
                    <div className="relative min-w-[12rem] flex-1">
                        <Search className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                        <Input
                            type="search"
                            value={typed}
                            maxLength={100}
                            onChange={(event) => setTyped(event.target.value)}
                            placeholder={t("codeReview.repos.search")}
                            aria-label={t("codeReview.repos.search")}
                            className="ps-8"
                            disabled={page?.connected === false}
                        />
                    </div>
                </div>

                {error ? (
                    <div className="flex flex-wrap items-center gap-2">
                        <p role="alert" className={settingType.error}>
                            {error}
                        </p>
                        <Button variant="ghost" size="sm" onClick={() => void load(null)}>
                            {t("codeReview.repos.retry")}
                        </Button>
                    </div>
                ) : null}

                {loading && !page ? (
                    <div className="flex flex-col gap-2" aria-busy="true">
                        {Array.from({ length: 5 }, (_, index) => (
                            <Skeleton key={index} className="h-9 w-full" />
                        ))}
                    </div>
                ) : page?.connected === false ? (
                    <EmptyState
                        bare
                        title={t("codeReview.repos.notConnected", { provider: name })}
                        description={t("codeReview.repos.notConnectedHint")}
                        action={
                            <Button asChild size="sm">
                                <Link href={connectHref}>
                                    {t("codeReview.repos.connect", { provider: name })}
                                </Link>
                            </Button>
                        }
                    />
                ) : rows.length === 0 && page ? (
                    <p className={cn(settingType.body, "py-6 text-center text-muted-foreground")}>
                        {search ? t("codeReview.repos.noMatch") : t("codeReview.repos.none")}
                    </p>
                ) : (
                    <ul className="flex flex-col divide-y divide-border">
                        {rows.map((row) => {
                            const key = rowKey(row);
                            const rowError =
                                rowErrors[key] ??
                                (row.error && row.provider === "gitlab"
                                    ? t("codeReview.errors.hookFailed")
                                    : row.error);
                            return (
                                <li
                                    key={key}
                                    className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2"
                                >
                                    <div className="flex min-w-0 flex-[1_1_14rem] flex-col">
                                        <div className="flex min-w-0 items-center gap-2">
                                            <a
                                                href={`${HOSTS[row.provider]}/${row.fullName}`}
                                                target="_blank"
                                                rel="noreferrer"
                                                className={cn(
                                                    settingType.body,
                                                    "min-w-0 truncate hover:underline"
                                                )}
                                                title={row.fullName}
                                            >
                                                {row.fullName}
                                            </a>
                                            {row.private ? (
                                                <Badge variant="neutral" className="shrink-0">
                                                    {t("codeReview.repos.private")}
                                                </Badge>
                                            ) : null}
                                        </div>
                                        {row.on && row.own === null ? (
                                            <span className={settingType.hint}>
                                                {t("codeReview.repos.followsDefault")}
                                            </span>
                                        ) : null}
                                        {rowError ? (
                                            <span
                                                role="alert"
                                                className={cn(settingType.error, "break-words")}
                                            >
                                                {rowError}
                                            </span>
                                        ) : null}
                                    </div>
                                    <div className="flex shrink-0 items-center gap-1">
                                        {row.repoId ? (
                                            <>
                                                <Button
                                                    variant="ghost"
                                                    size="icon"
                                                    aria-label={t("codeReview.repos.settings")}
                                                    title={t("codeReview.repos.settings")}
                                                    onClick={() => void openSettings(row)}
                                                >
                                                    <Settings2 className="size-4 shrink-0" />
                                                </Button>
                                                {canManage ? (
                                                    <Button
                                                        variant="ghost"
                                                        size="icon"
                                                        aria-label={t("codeReview.repos.remove")}
                                                        title={t("codeReview.repos.remove")}
                                                        onClick={() => setRemoving(row)}
                                                    >
                                                        <Trash2 className="size-4 shrink-0" />
                                                    </Button>
                                                ) : null}
                                            </>
                                        ) : null}
                                        <Switch
                                            checked={row.on}
                                            disabled={!canManage}
                                            onChange={(next: boolean) => void toggle(row, next)}
                                            aria-label={
                                                row.on
                                                    ? t("codeReview.repos.turnOff", {
                                                          name: row.fullName
                                                      })
                                                    : t("codeReview.repos.turnOn", {
                                                          name: row.fullName
                                                      })
                                            }
                                        />
                                    </div>
                                </li>
                            );
                        })}
                    </ul>
                )}

                {page?.next ? (
                    <div className="flex justify-center">
                        <Button
                            variant="ghost"
                            size="sm"
                            disabled={more}
                            onClick={() => void load(page.next)}
                        >
                            {t("codeReview.repos.more")}
                        </Button>
                    </div>
                ) : null}
            </CardBody>

            {editing ? (
                <RepoDialog
                    repo={editing}
                    onClose={() => {
                        setEditing(null);
                        clearCache();
                        void load(null);
                    }}
                />
            ) : null}
            {removing && removing.repoId ? (
                <ConfirmDeleteDialog
                    open
                    onOpenChange={(open) => !open && setRemoving(null)}
                    name={removing.fullName}
                    kind={t("codeReview.repos.kind")}
                    requireTyping={false}
                    description={t("codeReview.repos.removeBody")}
                    confirmLabel={t("codeReview.repos.remove")}
                    onConfirm={async () => {
                        const target = removing;
                        const report = (message: string) =>
                            setRowErrors((current) => ({ ...current, [rowKey(target)]: message }));
                        const result = await runAction(
                            () => removeRepoAction({ repoId: target.repoId }),
                            report
                        );
                        if (result?.error) report(result.error);
                        setRemoving(null);
                        clearCache();
                        void load(null);
                    }}
                />
            ) : null}
        </Card>
    );
}

function PreferencesCard({
    initial,
    canManage
}: {
    initial: core.CodeReviewPreferences;
    canManage: boolean;
}) {
    const t = useTranslations("polar");
    const [value, setValue] = useState(initial);
    const saved = useRef(initial);
    const [error, setError] = useState<string | null>(null);

    const change = async (patch: Partial<core.CodeReviewPreferences>) => {
        const next = { ...value, ...patch };
        const parsed = core.codeReviewPreferencesSchema.safeParse(next);
        if (!parsed.success) {
            setError(t("codeReview.errors.checkSettings"));
            return;
        }
        if (core.samePreferences(parsed.data, value)) return;
        setError(null);
        setValue(parsed.data);
        if (core.samePreferences(parsed.data, saved.current)) return;
        const answer = await saveCodeReviewPreferencesAction(parsed.data).catch(() => ({
            error: t("codeReview.errors.saveFailed"),
            saved: undefined
        }));
        if (answer.error || !answer.saved) {
            setValue(saved.current);
            setError(answer.error ?? t("codeReview.errors.saveFailed"));
            return;
        }
        saved.current = answer.saved;
        clearCache();
    };

    return (
        <Card>
            <CardHeader>
                <CardTitle>{t("codeReview.prefs.title")}</CardTitle>
            </CardHeader>
            <CardBody className="flex flex-col gap-4">
                {error ? (
                    <p role="alert" className={settingType.error}>
                        {error}
                    </p>
                ) : null}
                <SettingRow
                    id="code-review-auto"
                    label={t("codeReview.prefs.autoReview")}
                    hint={t("codeReview.prefs.autoReviewHint")}
                >
                    <Switch
                        checked={value.autoReview}
                        disabled={!canManage}
                        onChange={(next: boolean) => void change({ autoReview: next })}
                        aria-label={t("codeReview.prefs.autoReview")}
                        aria-describedby="code-review-auto-hint"
                    />
                </SettingRow>
                <SettingRow
                    id="code-review-trigger"
                    label={t("codeReview.prefs.trigger")}
                    hint={
                        value.trigger === "smart"
                            ? t("codeReview.prefs.smartHint")
                            : t("codeReview.prefs.triggerHint")
                    }
                >
                    <Select
                        value={value.trigger}
                        disabled={!canManage}
                        onValueChange={(next) =>
                            void change({ trigger: next as core.ReviewTrigger })
                        }
                        aria-label={t("codeReview.prefs.trigger")}
                        className="w-56 max-w-full"
                        options={[
                            { value: "open", label: t("codeReview.prefs.triggers.open") },
                            { value: "push", label: t("codeReview.prefs.triggers.push") },
                            { value: "smart", label: t("codeReview.prefs.triggers.smart") }
                        ]}
                    />
                </SettingRow>
                <SettingRow
                    id="code-review-exhaustive"
                    label={t("codeReview.prefs.exhaustive")}
                    hint={t("codeReview.prefs.exhaustiveHint")}
                >
                    <Switch
                        checked={value.exhaustive}
                        disabled={!canManage}
                        onChange={(next: boolean) => void change({ exhaustive: next })}
                        aria-label={t("codeReview.prefs.exhaustive")}
                        aria-describedby="code-review-exhaustive-hint"
                    />
                </SettingRow>
                <Link
                    href="/automations/code-review/settings"
                    className={cn(settingType.small, "text-primary hover:underline")}
                >
                    {t("codeReview.prefs.more")}
                </Link>
            </CardBody>
        </Card>
    );
}
