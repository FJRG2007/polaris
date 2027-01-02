"use client";

/**
 * The panel docked to the right of the tabs: the files, changes and pull
 * request of the session on screen, always the one being looked at. What is
 * opened from it opens as a tab.
 */

import * as ui from "@polaris/ui";
import { STRIP_BUTTON } from "./tab-strip";
import { GitPanel } from "./git-panel";
import { PortsPanel } from "./status-ports";
import { FileExplorer } from "./file-explorer";
import { ContentSearch } from "./content-search";
import { fileKey, goToLine } from "@/lib/polar/workbench/file-drafts";
import { useSessionFeed } from "./session-feed";
import type { TabTarget } from "@/lib/polar/workbench/layout";
import { useCodeTheme } from "@/components/polar/polar-display";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { SessionPane } from "@/components/polar/polar-code-workspace";
import {
    FileBox,
    FolderTree,
    GitBranch,
    GitCommitHorizontal,
    FileDiff,
    GitPullRequest,
    Network,
    PanelRight,
    Search
} from "lucide-react";

export const DOCK_VIEWS = ["files", "find", "git", "changes", "pull", "ports", "artifacts"] as const;
export type DockView = (typeof DOCK_VIEWS)[number];

const ICONS = {
    files: FolderTree,
    find: Search,
    git: GitCommitHorizontal,
    changes: FileDiff,
    pull: GitPullRequest,
    ports: Network,
    artifacts: FileBox
} as const;

export function WorkbenchDock({
    sessionId,
    file,
    view,
    onView,
    onOpen,
    onMoved,
    onHide
}: {
    /** The session on screen; null while a chat is. */
    sessionId: string | null;
    /** The file on screen, marked in the tree. */
    file: string | null;
    view: DockView;
    onView: (view: DockView) => void;
    onOpen: (target: TabTarget, how: { preview: boolean; beside?: boolean }) => void;
    /** A file or folder of the session was moved, or with null deleted. */
    onMoved: (sessionId: string, from: string, to: string | null) => void;
    onHide: () => void;
}) {
    const t = useTranslations("polar");
    const theme = useCodeTheme();
    const { thread, failed } = useSessionFeed(sessionId, true);
    const session = thread?.view ?? null;
    const branch = thread?.session.branch ?? "";
    const stamp = JSON.stringify(thread?.lastEdit ?? null);
    return (
        <div data-code-theme={theme} className="flex h-full min-h-0 min-w-0 flex-col bg-muted">
            <div className="flex h-9 shrink-0 items-center gap-1 border-b border-border px-2 [@media(pointer:coarse)]:h-12">
                <div
                    role="tablist"
                    aria-label={t("bench.dock.title")}
                    className="no-scrollbar flex min-w-0 flex-1 gap-1 overflow-x-auto overflow-y-hidden"
                >
                    {DOCK_VIEWS.map((each) => {
                        const Icon = ICONS[each];
                        return (
                            <button
                                key={each}
                                type="button"
                                role="tab"
                                aria-selected={view === each}
                                aria-label={t(`code.pane.${each}`)}
                                title={t(`code.pane.${each}`)}
                                onClick={() => onView(each)}
                                className={ui.cn(
                                    STRIP_BUTTON,
                                    "size-7 shrink-0",
                                    view === each && "bg-foreground/[0.14] text-foreground"
                                )}
                            >
                                <Icon />
                            </button>
                        );
                    })}
                </div>
                <button
                    type="button"
                    className={STRIP_BUTTON}
                    aria-label={t("bench.dock.hide")}
                    title={t("bench.dock.hide")}
                    onClick={onHide}
                >
                    <PanelRight />
                </button>
            </div>
            {!sessionId ? (
                <p className="p-4 text-[0.8125rem] leading-5 text-muted-foreground">
                    {t("bench.dock.noSession")}
                </p>
            ) : !session ? (
                failed || thread === null ? (
                    <p role="alert" className="p-4 text-[0.8125rem] text-muted-foreground">
                        {t(thread === null ? "code.gone" : "code.unreachable")}
                    </p>
                ) : (
                    <div className="space-y-2 p-3" aria-busy>
                        {[60, 85, 45, 70].map((width) => (
                            <ui.Skeleton
                                key={width}
                                className="h-4"
                                style={{ width: `${width}%` }}
                            />
                        ))}
                    </div>
                )
            ) : !thread!.canManage ? (
                <p className="p-4 text-[0.8125rem] leading-5 text-muted-foreground">
                    {t("bench.dock.readOnly")}
                </p>
            ) : (
                <>
                    {branch || session.repoFullName ? (
                        <div
                            className="flex h-8 shrink-0 items-center gap-1.5 px-3 text-xs text-muted-foreground"
                            title={[session.repoFullName, branch].filter(Boolean).join(" - ")}
                        >
                            <GitBranch className="size-3.5 shrink-0" aria-hidden />
                            <span className="min-w-0 truncate font-mono text-foreground">
                                {branch || session.repoFullName}
                            </span>
                        </div>
                    ) : null}
                    {view === "files" ? (
                        <FileExplorer
                            key={sessionId}
                            sessionId={sessionId}
                            live={thread!.session.live}
                            stamp={stamp}
                            active={file}
                            onOpen={(path, { keep, beside }) =>
                                onOpen(
                                    { kind: "file", sessionId, path },
                                    { preview: !keep, beside }
                                )
                            }
                            onMoved={(from, to) => onMoved(sessionId, from, to)}
                        />
                    ) : view === "find" ? (
                        <ContentSearch
                            key={sessionId}
                            sessionId={sessionId}
                            live={thread!.session.live}
                            onOpen={(path, line, keep) => {
                                goToLine(fileKey(sessionId, path), line);
                                onOpen({ kind: "file", sessionId, path }, { preview: !keep });
                            }}
                        />
                    ) : view === "ports" ? (
                        <PortsPanel
                            key={sessionId}
                            sessionId={sessionId}
                            onPreview={() =>
                                onOpen(
                                    { kind: "view", sessionId, view: "preview" },
                                    { preview: false }
                                )
                            }
                        />
                    ) : view === "git" ? (
                        <GitPanel
                            key={sessionId}
                            sessionId={sessionId}
                            live={thread!.session.live}
                            stamp={stamp}
                            onOpen={(target, preview) => onOpen(target, { preview })}
                        />
                    ) : (
                        <div
                            key={`${sessionId}-${view}`}
                            className="min-h-0 flex-1 overflow-hidden px-3 pb-3"
                        >
                            <SessionPane
                                session={session}
                                pane={view}
                                live={thread!.session.live}
                                active
                                lastEdit={thread!.lastEdit ?? null}
                                lastTool={thread!.lastTool ?? null}
                            />
                        </div>
                    )}
                </>
            )}
        </div>
    );
}
