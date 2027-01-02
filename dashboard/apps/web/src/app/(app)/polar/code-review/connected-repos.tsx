"use client";

/**
 * The repositories code review is connected to, as a table: whether each is
 * reviewed, when it last ran, where it runs and on which model, with a search
 * and the one button that adds another. A row opens the repository's own
 * pages; the switch is the one setting worth changing from here.
 */

import Link from "next/link";
import { useEffect, useState } from "react";
import { runAction } from "@/lib/run-action";
import { Brain, GitBranch, Lock, Plus, Settings2 } from "lucide-react";
import { agentWord } from "@/lib/agents/words";
import { IntegrationLogo } from "@/components/logos";
import { RelativeTime } from "@/components/relative-time";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { ConnectedRepo } from "@/lib/code-review/connected-repos";
import { ReviewMemory } from "./review-memory";
import {
    Badge,
    Button,
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    EmptyState,
    Switch,
    cn,
    settingType
} from "@polaris/ui";
import {
    ACTIONS_CELL,
    ACTIONS_ROW,
    PagedTable,
    PagedTableToolbar,
    usePagedTable
} from "@/components/paged-list/paged-table";
import { repoPath } from "./repositories/[repoId]/sections";
import { listConnectedReposAction, setCodeReviewRepoAction } from "./actions";

const ROW_ESTIMATE = 53;

/** The last run states the page has a word for. */
const RUN_STATES = ["queued", "running", "succeeded", "failed", "cancelled"] as const;

const HOSTS = {
    github: "https://github.com",
    gitlab: "https://gitlab.com"
} as const;

const load = (
    cursor: string | null,
    params: { query: string },
    limit?: number
): ReturnType<typeof listConnectedReposAction> =>
    listConnectedReposAction(cursor, { query: params.query }, limit);

const rowKey = (row: ConnectedRepo) => `${row.provider}:${row.fullName}`;

export function ConnectedRepos({
    canManage,
    onAdd,
    version
}: {
    canManage: boolean;
    onAdd: () => void;
    /** Changes when a repository was added, so the list is read again. */
    version: number;
}) {
    const t = useTranslations("polar");
    const [remembering, setRemembering] = useState<{ projectId: number; name: string } | null>(
        null
    );
    const ta = useTranslations("agents");
    const table = usePagedTable<ConnectedRepo, Record<string, never>>({
        cacheKey: "code-review-connected",
        load,
        filter: {}
    });
    const [switches, setSwitches] = useState<Record<string, boolean>>({});
    const [errors, setErrors] = useState<Record<string, string>>({});
    const { refresh } = table.list;
    // A repository added from the dialog shows up without a reload.
    useEffect(() => {
        if (version > 0) void refresh();
    }, [version]);

    const toggle = async (row: ConnectedRepo, enabled: boolean) => {
        const key = rowKey(row);
        const before = switches[key] ?? row.on;
        if (before === enabled) return;
        setErrors(({ [key]: _gone, ...rest }) => rest);
        setSwitches((current) => ({ ...current, [key]: enabled }));
        const answer = await runAction(
            () =>
                setCodeReviewRepoAction({
                    provider: row.provider,
                    fullName: row.fullName,
                    projectId: row.projectId,
                    isPrivate: row.private,
                    enabled
                }),
            (message) => setErrors((current) => ({ ...current, [key]: message }))
        );
        if (!answer || answer.error) {
            setSwitches((current) => ({ ...current, [key]: before }));
            if (answer?.error) setErrors((current) => ({ ...current, [key]: answer.error! }));
        }
    };

    const columns = [
        { label: t("codeReview.table.repository"), className: "w-full max-w-0" },
        { label: t("codeReview.table.reviews") },
        { label: t("codeReview.table.lastRun"), className: "hidden md:table-cell" },
        { label: t("codeReview.table.runsOn"), className: "hidden lg:table-cell" },
        { label: t("codeReview.table.model"), className: "hidden lg:table-cell" },
        { label: t("codeReview.table.actions"), className: "sr-only" }
    ];

    return (
        <div className="flex min-w-0 flex-col gap-2">
            <PagedTableToolbar
                query={table.query}
                setQuery={table.setQuery}
                searchLabel={t("codeReview.repos.search")}
            />
            <PagedTable
                state={table}
                columns={columns}
                estimate={ROW_ESTIMATE}
                getKey={rowKey}
                noMatch={t("codeReview.repos.noMatch")}
                empty={
                    <EmptyState
                        icon={<GitBranch />}
                        title={t("codeReview.empty.title")}
                        description={t("codeReview.empty.body")}
                        action={
                            canManage ? (
                                <Button size="sm" onClick={onAdd}>
                                    <Plus className="size-4 shrink-0" aria-hidden />
                                    {t("codeReview.add.button")}
                                </Button>
                            ) : undefined
                        }
                    />
                }
                renderRow={(row, rowProps) => {
                    const key = rowKey(row);
                    const on = switches[key] ?? row.on;
                    const problem =
                        errors[key] ??
                        (row.error && row.provider === "gitlab"
                            ? t("codeReview.errors.hookFailed")
                            : row.error);
                    return (
                        <tr key={key} {...rowProps} className="border-t border-border">
                            <td className="w-full max-w-0 px-3 py-2">
                                <div className="flex min-w-0 items-center gap-2">
                                    <IntegrationLogo
                                        slug={row.provider}
                                        className="size-4 shrink-0"
                                    />
                                    {row.repoId ? (
                                        <Link
                                            href={repoPath(row.repoId)}
                                            className="min-w-0 truncate font-medium hover:underline"
                                            title={row.fullName}
                                        >
                                            {row.fullName}
                                        </Link>
                                    ) : (
                                        <a
                                            href={`${HOSTS[row.provider]}/${row.fullName}`}
                                            target="_blank"
                                            rel="noreferrer"
                                            className="min-w-0 truncate font-medium hover:underline"
                                            title={row.fullName}
                                        >
                                            {row.fullName}
                                        </a>
                                    )}
                                    {row.private ? (
                                        <Lock
                                            role="img"
                                            aria-label={t("codeReview.repos.private")}
                                            className="size-3.5 shrink-0 text-muted-foreground"
                                        />
                                    ) : null}
                                </div>
                                {problem ? (
                                    <p
                                        role="alert"
                                        className={cn(settingType.error, "break-words")}
                                    >
                                        {problem}
                                    </p>
                                ) : null}
                            </td>
                            <td className="px-3 py-2">
                                <div className="flex items-center gap-2">
                                    <Switch
                                        checked={on}
                                        disabled={!canManage}
                                        onChange={(next: boolean) => void toggle(row, next)}
                                        aria-label={
                                            on
                                                ? t("codeReview.repos.turnOff", {
                                                      name: row.fullName
                                                  })
                                                : t("codeReview.repos.turnOn", {
                                                      name: row.fullName
                                                  })
                                        }
                                    />
                                    <span className={cn(settingType.hint, "whitespace-nowrap")}>
                                        {on ? t("codeReview.repos.on") : t("codeReview.repos.off")}
                                    </span>
                                </div>
                            </td>
                            <td
                                className={cn(
                                    settingType.hint,
                                    "hidden whitespace-nowrap px-3 py-2 md:table-cell"
                                )}
                            >
                                {row.lastRunAt ? (
                                    <span className="flex items-center gap-1.5">
                                        {RUN_STATES.map((state) =>
                                            state === row.lastRunState ? (
                                                <Badge
                                                    key={state}
                                                    variant={
                                                        state === "failed"
                                                            ? "danger"
                                                            : state === "succeeded"
                                                              ? "success"
                                                              : "neutral"
                                                    }
                                                >
                                                    {t(`codeReview.pulls.states.${state}`)}
                                                </Badge>
                                            ) : null
                                        )}
                                        <RelativeTime iso={row.lastRunAt} />
                                    </span>
                                ) : (
                                    t("codeReview.table.never")
                                )}
                            </td>
                            <td
                                className={cn(
                                    settingType.hint,
                                    "hidden whitespace-nowrap px-3 py-2 lg:table-cell"
                                )}
                            >
                                {row.execution ? agentWord(ta, "execution", row.execution) : "-"}
                            </td>
                            <td
                                className={cn(
                                    settingType.hint,
                                    "hidden max-w-[12rem] px-3 py-2 lg:table-cell"
                                )}
                            >
                                {row.model ? (
                                    <span
                                        className="block truncate"
                                        title={row.model.id ?? ta("repoModel.automatic")}
                                    >
                                        {row.model.automatic
                                            ? ta("repoModel.automatic")
                                            : row.model.name}
                                    </span>
                                ) : (
                                    "-"
                                )}
                            </td>
                            <td className={ACTIONS_CELL}>
                                <div className={ACTIONS_ROW}>
                                    {row.repoId ? (
                                        <Button asChild variant="ghost" size="icon">
                                            <Link
                                                href={repoPath(row.repoId)}
                                                aria-label={t("codeReview.repos.settings")}
                                                title={t("codeReview.repos.settings")}
                                            >
                                                <Settings2 className="size-4 shrink-0" />
                                            </Link>
                                        </Button>
                                    ) : null}
                                    {row.projectId !== null ? (
                                        <Button
                                            variant="ghost"
                                            size="icon"
                                            aria-label={t("codeReview.memory.open")}
                                            title={t("codeReview.memory.open")}
                                            onClick={() =>
                                                setRemembering({
                                                    projectId: row.projectId!,
                                                    name: row.fullName
                                                })
                                            }
                                        >
                                            <Brain className="size-4 shrink-0" />
                                        </Button>
                                    ) : null}
                                </div>
                            </td>
                        </tr>
                    );
                }}
            />
            <Dialog open={remembering !== null} onOpenChange={() => setRemembering(null)}>
                <DialogContent className="max-h-[85dvh] overflow-y-auto overscroll-contain">
                    <DialogHeader>
                        <DialogTitle className="truncate" title={remembering?.name}>
                            {remembering?.name}
                        </DialogTitle>
                    </DialogHeader>
                    {remembering ? (
                        <ReviewMemory
                            target={{ projectId: remembering.projectId }}
                            canManage={canManage}
                        />
                    ) : null}
                </DialogContent>
            </Dialog>
        </div>
    );
}
