"use client";

/** What one tab shows: a conversation, or a session's checkout seen some way. */

import * as ui from "@polaris/ui";
import { FolderTree, GitCompare, Globe, SquareTerminal } from "lucide-react";
import { RawFileView } from "./file-view";
import { FileEditor } from "./file-editor";
import { byteView } from "@/lib/polar/workbench/file-kind";
import { useSessionFeed } from "./session-feed";
import { AgentPage } from "@/components/polar/agents-bench/agent-page";
import { pickForSession, usePolarPane } from "./pane";
import { PolarChat } from "@/components/polar/polar-panel";
import type { TabTarget } from "@/lib/polar/workbench/layout";
import { useCodeTheme } from "@/components/polar/polar-display";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { SessionPane } from "@/components/polar/polar-code-workspace";

export function TabContent({ target, userName }: { target: TabTarget; userName: string | null }) {
    if (target.kind === "view" || target.kind === "file") return <SessionTab target={target} />;
    if (target.kind === "agent") return <AgentPage agentId={target.agentId} />;
    return (
        // Always wrapped: a new tab becomes a chat without starting over.
        <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
            {target.kind === "new" ? <Borrow /> : null}
            <PolarChat fullPage userName={userName} />
        </div>
    );
}

const BORROWED = [
    ["terminal", SquareTerminal],
    ["browser", Globe],
    ["files", FolderTree],
    ["changes", GitCompare]
] as const;

/** An untouched new tab in a split offers the neighboring task's checkout. */
function Borrow() {
    const t = useTranslations("polar");
    const pane = usePolarPane();
    if (!pane?.borrowed || pane.access !== "manage") return null;
    return (
        <div
            role="group"
            aria-label={t("bench.borrow")}
            className="flex shrink-0 flex-wrap items-center justify-center gap-1.5 p-2"
        >
            <span className="text-xs text-muted-foreground">{t("bench.borrow")}</span>
            {BORROWED.map(([view, Icon]) => (
                <ui.Button key={view} size="sm" variant="outline" onClick={() => pane.borrow(view)}>
                    <Icon className="size-4" />
                    {t(`code.pane.${view}`)}
                </ui.Button>
            ))}
        </div>
    );
}

function SessionTab({ target }: { target: Extract<TabTarget, { kind: "view" | "file" }> }) {
    const t = useTranslations("polar");
    const theme = useCodeTheme();
    const pane = usePolarPane();
    const visible = pane?.visible ?? true;
    const { sessionId } = target;
    const { thread, failed } = useSessionFeed(sessionId, visible);
    const bytes = target.kind === "file" ? byteView(target.path) : null;
    if (!thread)
        return failed || thread === null ? (
            <p role="alert" className="p-4 text-sm text-muted-foreground">
                {t(thread === null ? "code.gone" : "code.unreachable")}
            </p>
        ) : (
            <div className="space-y-2 p-4" aria-busy>
                {[60, 85, 45, 70].map((width) => (
                    <ui.Skeleton key={width} className="h-4" style={{ width: `${width}%` }} />
                ))}
            </div>
        );
    if (!thread.canManage)
        return <p className="p-4 text-sm text-muted-foreground">{t("bench.dock.readOnly")}</p>;
    return (
        <div data-code-theme={theme} className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
            {target.kind === "file" && bytes ? (
                <RawFileView sessionId={sessionId} path={target.path} view={bytes} />
            ) : target.kind === "file" ? (
                <FileEditor
                    sessionId={sessionId}
                    path={target.path}
                    live={thread.session.live}
                    stamp={JSON.stringify(thread.lastEdit ?? null)}
                />
            ) : (
                <div className="min-h-0 flex-1 overflow-hidden p-3">
                    <SessionPane
                        session={thread.view}
                        pane={target.view}
                        live={thread.session.live}
                        active={visible}
                        lastEdit={thread.lastEdit ?? null}
                        lastTool={thread.lastTool ?? null}
                        onPick={(element) => {
                            // Its thread may be closed: opened, it is there to take the next one.
                            if (!pickForSession(sessionId, element))
                                pane?.open({ kind: "session", sessionId }, { beside: true });
                        }}
                    />
                </div>
            )}
        </div>
    );
}
