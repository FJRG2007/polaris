"use client";

/**
 * A session's changes on a phone: what git has to say with its stage, discard,
 * commit and push (the workbench's panel), the files already committed, the
 * pull request, and each file's diff full width with notes for the agent.
 */

import * as ui from "@polaris/ui";
import { PhoneDiff } from "./diff";
import { useEffect, useMemo, useState } from "react";
import type { SessionView } from "@/lib/agents/session-service";
import type { ChangedFile } from "@/lib/agents/session-changes";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useGitFeed } from "@/components/polar/workbench/git-feed";
import * as polls from "@/components/agents/sessions/sessions-polls";
import { ClientMessages } from "@/components/i18n/client-namespaces";
import { Counts, GitPanel } from "@/components/polar/workbench/git-panel";
import { SessionTurns } from "@/components/agents/sessions/session-turns";
import { SessionPullTab } from "@/components/agents/sessions/session-pr-tab";

/** Under the word of each write, for one that never came. */
const REFRESH_MS = 30_000;

export function PhoneChanges({ session, live, wake }: { session: SessionView; live: boolean; wake: string }) {
    const t = useTranslations("polar");
    const [tab, setTab] = useState<"changes" | "pull">("changes");
    const [files, setFiles] = useState<readonly ChangedFile[]>([]);
    const [next, setNext] = useState<number | null>(null);
    const [reading, setReading] = useState(0);
    const [open, setOpen] = useState<string | null>(null);
    const { status } = useGitFeed(session.id, live, wake);

    useEffect(() => {
        const controller = new AbortController();
        const read = async () => {
            const answer = (
                await polls.sessionChanges({ sessionId: session.id, offset: 0 }, controller.signal).catch(() => null)
            )?.answer;
            // A failed read keeps what is on screen.
            if (answer?.kind !== "listing" || answer.listing.kind !== "ok") return;
            setFiles(answer.listing.files);
            setNext(answer.listing.next);
        };
        void read();
        const timer = window.setInterval(() => {
            if (live && document.visibilityState === "visible") void read();
        }, REFRESH_MS);
        return () => {
            controller.abort();
            window.clearInterval(timer);
        };
    }, [session.id, live, wake, reading]);

    const more = async () => {
        if (next === null) return;
        const answer = (await polls.sessionChanges({ sessionId: session.id, offset: next }).catch(() => null))?.answer;
        if (answer?.kind !== "listing" || answer.listing.kind !== "ok") return;
        const page = answer.listing;
        setFiles((now) => [...now, ...page.files]);
        setNext(page.next);
    };

    const counts = useMemo(() => new Map(files.map((file) => [file.path, file])), [files]);
    const dirty = useMemo(
        () =>
            status
                ? [
                      ...status.conflicts.map(({ path }) => path),
                      ...status.staged.map(({ path }) => path),
                      ...status.changed.map(({ path }) => path),
                      ...status.untracked
                  ]
                : [],
        [status]
    );
    const committed = useMemo(() => {
        const uncommitted = new Set(dirty);
        return files.filter((file) => !uncommitted.has(file.path));
    }, [files, dirty]);
    // The order the diff's previous and next walk: as the list reads.
    const order = useMemo(() => [...new Set([...dirty, ...committed.map((file) => file.path)])], [dirty, committed]);

    if (open !== null)
        return (
            <PhoneDiff
                sessionId={session.id}
                path={open}
                paths={order}
                count={counts.get(open)}
                stamp={`${wake}#${reading}`}
                live={live}
                onPath={setOpen}
                onBack={() => setOpen(null)}
                onChanged={() => setReading((turn) => turn + 1)}
            />
        );

    const extra = (
        <>
            {committed.length > 0 ? (
                <section aria-label={t("phone.git.committed")} className="pb-1">
                    <h3 className="px-2 py-2 text-[0.6875rem] font-semibold uppercase tracking-wide text-muted-foreground">
                        {t("phone.git.committed")} <span className="tabular-nums">{committed.length}</span>
                    </h3>
                    <ul>
                        {committed.map((file) => (
                            <li key={file.path}>
                                <button
                                    type="button"
                                    title={file.path}
                                    onClick={() => setOpen(file.path)}
                                    className="flex h-12 w-full items-center gap-2 rounded-md ps-5 pe-2 text-start text-[0.8125rem] active:bg-foreground/10"
                                >
                                    <span className="min-w-0 flex-1 truncate">{file.path}</span>
                                    <Counts of={file} />
                                </button>
                            </li>
                        ))}
                    </ul>
                </section>
            ) : null}
            {next !== null ? (
                <ui.Button variant="ghost" className="h-11 w-full" onClick={() => void more()}>
                    {t("phone.git.more")}
                </ui.Button>
            ) : null}
            <div className="[&_button]:min-h-11 [&_button]:min-w-11">
            <ClientMessages namespaces={["agents"]} fallback={null}>
                <SessionTurns session={session} onStepped={() => setReading((turn) => turn + 1)} />
            </ClientMessages>
            </div>
        </>
    );

    return (
        <div className="flex h-full min-h-0 flex-col gap-2">
            <div role="tablist" aria-label={t("code.pane.changes")} className="flex shrink-0 overflow-x-auto overscroll-x-contain rounded-lg bg-muted p-1">
                {(["changes", "pull"] as const).map((each) => (
                    <button
                        key={each}
                        type="button"
                        role="tab"
                        aria-selected={tab === each}
                        onClick={() => setTab(each)}
                        className={ui.cn(
                            "h-11 shrink-0 grow whitespace-nowrap rounded-md px-3 text-sm",
                            tab === each ? "bg-card font-medium text-foreground" : "text-muted-foreground"
                        )}
                    >
                        {t(`code.pane.${each}`)}
                    </button>
                ))}
            </div>
            {tab === "pull" ? (
                <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
                    <ClientMessages namespaces={["agents"]} fallback={<ui.Skeleton className="h-24 w-full" />}>
                        <SessionPullTab session={session} />
                    </ClientMessages>
                </div>
            ) : (
                <GitPanel
                    sessionId={session.id}
                    live={live}
                    stamp={wake}
                    undoable
                    counts={counts}
                    extra={extra}
                    onOpen={(target) => {
                        if (target.kind === "file") setOpen(target.path);
                    }}
                />
            )}
        </div>
    );
}
