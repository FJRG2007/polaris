"use client";

/**
 * git by hand on a session's checkout: what is staged, changed and new, a
 * commit, and the branch kept level with its remote. The agent uses the same
 * checkout, so everything here is read again after every step.
 */

import * as ui from "@polaris/ui";
import { sendAction } from "@/lib/poll-fetch";
import { keepFiles } from "@/lib/polar/phone/undo";
import { runAction } from "@/lib/run-action";
import { useState, type ReactNode } from "react";
import { useConfirm } from "@/components/confirm-dialog";
import * as gitView from "@/lib/polar/workbench/git-view";
import { History } from "./history";
import { extraPath } from "@/lib/agents/extra-repos";
import { ExtraPull, RepoPicker, useExtraRepos } from "./git-repos";
import { BranchSwitch } from "./branch-switch";
import { drawGit, refreshGit, useGitFeed } from "./git-feed";
import type { TabTarget } from "@/lib/polar/workbench/layout";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { CheckoutStatus } from "@/lib/agents/checkout-status";
import type { GitStep, SyncStep, BringStep, HalfwayStep } from "@/lib/agents/checkout-scripts";
import { fileKey, showChanges } from "@/lib/polar/workbench/file-drafts";
import { useCommitDraft, writeCommitDraft } from "@/lib/polar/workbench/commit-draft";
import * as checkout from "@/components/agents/sessions/checkout-client";
import {
    ArrowDown,
    ArrowUp,
    Check,
    ChevronRight,
    Minus,
    Plus,
    RefreshCw,
    Sparkles,
    Undo2
} from "lucide-react";

/** The most paths one step takes (`MAX_PATHS`). */
const AT_ONCE = 500;
/** Rows of one section drawn at first, and added by each "show more". */
const ROWS = 300;
const ROW_BUTTON =
    "inline-flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-foreground/10 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-40 [@media(pointer:coarse)]:size-9 max-sm:!size-11 [&_svg]:size-3.5";

interface Row {
    readonly path: string;
    readonly mark: gitView.FileMark;
    readonly from?: string;
    readonly note?: string;
}

export function GitPanel(props: Omit<Parameters<typeof CheckoutPanel>[0], "dir">) {
    const [dir, setDir] = useState("");
    const repos = useExtraRepos(props.sessionId, props.live);
    // One that went away is not looked at anymore.
    const shown = repos.some((each) => each.dir === dir && !each.problem) ? dir : "";
    if (!repos.length) return <CheckoutPanel {...props} dir="" />;
    return (
        <div className="flex min-h-0 flex-1 flex-col">
            <RepoPicker repos={repos} value={shown} onChange={setDir} />
            <CheckoutPanel key={shown} {...props} dir={shown} />
        </div>
    );
}

function CheckoutPanel({
    sessionId,
    dir,
    live,
    stamp,
    onOpen,
    undoable = false,
    counts,
    extra
}: {
    /** The folder of another repository of the session; "" for its own. */
    dir: string;
    sessionId: string;
    live: boolean;
    stamp: string;
    onOpen: (target: TabTarget, preview: boolean) => void;
    /** A discard is done at once and can be undone, where the files allow it. */
    undoable?: boolean;
    /** Lines added and removed, by path. */
    counts?: ReadonlyMap<string, { added: number | null; removed: number | null }>;
    /** More of the list, under git's own sections. */
    extra?: ReactNode;
}) {
    const t = useTranslations("polar");
    // This checkout's own status and typed message.
    const key = checkout.checkoutKey(sessionId, dir);
    const inChanges = (path: string) => (dir ? extraPath(dir, path) : path);
    const { status, problem } = useGitFeed(key, live, stamp);
    const { message, amend } = useCommitDraft(key);
    const [busy, setBusy] = useState<string | null>(null);
    const [undo, setUndo] = useState<(() => Promise<boolean>) | null>(null);
    const [said, setSaid] = useState<{ error: boolean; text: string; detail?: string } | null>(
        null
    );
    // What the undo offered takes back, when it is not a discard.
    const [undone, setUndone] = useState<string | null>(null);
    const [confirm, confirmDialog] = useConfirm();

    if (!live)
        return (
            <p className="p-4 text-[0.8125rem] text-muted-foreground">{t("bench.problem.over")}</p>
        );
    if (!status)
        return problem ? (
            <div className="space-y-2 p-4 text-[0.8125rem] text-muted-foreground">
                <p role="alert">{t(`bench.problem.${problem}`)}</p>
                {/* Asking again does not give it a repository. */}
                {problem === "nocheckout" ? null : (
                    <ui.Button size="sm" variant="outline" onClick={() => void refreshGit(key)}>
                        {t("bench.editor.retry")}
                    </ui.Button>
                )}
            </div>
        ) : (
            <div className="space-y-2 p-3" aria-busy>
                {[60, 85, 45, 70].map((width) => (
                    <ui.Skeleton key={width} className="h-4" style={{ width: `${width}%` }} />
                ))}
            </div>
        );

    /** One step at a time, then git is asked how things are. */
    const run = async (name: string, work: () => Promise<checkout.StepAnswer>) => {
        if (busy) return false;
        setBusy(name);
        setSaid(null);
        setUndo(null);
        setUndone(null);
        const answer = await work().catch((): checkout.StepAnswer => ({
            ok: false,
            problem: "offline"
        }));
        await refreshGit(key);
        setBusy(null);
        if (!answer.ok)
            setSaid({
                error: true,
                text: t(`bench.problem.${answer.problem ?? "failed"}`),
                detail: answer.said
            });
        return answer.ok;
    };
    const files = async (step: GitStep, paths: readonly string[]) => {
        let back: (() => Promise<boolean>) | null = null;
        // Only the first repository's files can be kept to put back.
        if (step === "discard" && undoable && !dir && !busy) {
            setBusy(step);
            back = await keepFiles(sessionId, paths);
            setBusy(null);
        }
        if (step === "discard" && !back) {
            const ok = await confirm({
                title: t("bench.git.discardTitle", { count: paths.length }),
                description: t("bench.git.discardBody"),
                confirmLabel: t("bench.git.discard"),
                danger: true
            });
            if (!ok) return;
        }
        drawGit(key, (now) => after(now, step, new Set(paths)));
        const done = await run(step, async () => {
            for (let at = 0; at < paths.length; at += AT_ONCE) {
                const answer = await checkout.gitPaths(
                    key,
                    step,
                    paths.slice(at, at + AT_ONCE)
                );
                if (!answer.ok) return answer;
            }
            return { ok: true };
        });
        if (done && back) setUndo(() => back);
    };
    const putBack = async () => {
        if (!undo) return;
        const ok = await run("undo", async () => ({ ok: await undo() }));
        if (ok) setSaid({ error: false, text: t("phone.git.restored") });
        setUndone(null);
    };
    const everything = status.staged.length === 0;
    const count = everything
        ? status.changed.length + status.untracked.length
        : status.staged.length;
    const blocked = status.conflicts.length
        ? t("bench.git.resolveFirst")
        : !count && !amend
          ? t("bench.problem.nothing")
          : !message.trim()
            ? t("bench.git.needsMessage")
            : null;
    const commit = async () => {
        if (blocked || busy) return;
        const ok = await run("commit", () =>
            checkout.commit(key, { message: message.trim(), all: everything, amend })
        );
        if (!ok) return;
        writeCommitDraft(key, { message: "", amend: false });
        setSaid({ error: false, text: t("bench.git.committed") });
    };
    /** Written into the box, to be read and changed before it is committed. */
    const write = async () => {
        if (busy || (!count && !amend)) return;
        setBusy("write");
        setSaid(null);
        const answer = await checkout
            .writeMessage(key, { all: everything, amend })
            .catch(() => ({ ok: false as const, problem: "offline" as const }));
        setBusy(null);
        if (answer.ok) writeCommitDraft(key, { message: answer.message });
        else if (
            answer.problem === "busy" ||
            answer.problem === "limit" ||
            answer.problem === "no_model" ||
            answer.problem === "off"
        )
            setSaid({ error: true, text: t(`bench.git.write.${answer.problem}`) });
        else setSaid({ error: true, text: t(`bench.problem.${answer.problem}`) });
    };
    const finish = async (step: HalfwayStep) => {
        if (step === "abort") {
            const ok = await confirm({
                title: t("bench.git.abortTitle"),
                description: t("bench.git.abortBody"),
                confirmLabel: t("bench.git.abort"),
                danger: true
            });
            if (!ok) return;
        }
        let paused = false;
        const done = await run("halfway", async () => {
            const answer = await checkout.halfway(key, step);
            paused = answer.ok && answer.paused;
            return answer;
        });
        if (done && paused) setSaid({ error: false, text: t("bench.git.paused") });
    };
    const sync = (step: SyncStep) => void run(step, () => checkout.sync(key, step));
    const bring = async (step: BringStep) => {
        let merged: { from: string; to: string } | undefined;
        const done = await run(step, async () => {
            const answer = await checkout.bring(key, step);
            if (answer.ok) merged = answer.merged;
            return answer;
        });
        if (!done || !merged) return;
        const { from, to } = merged;
        setUndo(() => () => checkout.unbring(key, from, to).then((answer) => answer.ok));
        setUndone(t("bench.git.brought"));
    };
    const notice = (key: string, text: string, label: string, step: BringStep) => (
        <div
            key={key}
            className="mx-3 mb-2 flex flex-wrap items-center gap-2 rounded-lg border border-border bg-muted p-2 text-xs"
        >
            <span className="min-w-0 flex-1 basis-32 break-words">{text}</span>
            <ui.Button
                size="sm"
                variant="outline"
                className="max-sm:h-11"
                disabled={busy !== null || status.doing !== null}
                onClick={() => void bring(step)}
            >
                {label}
            </ui.Button>
        </div>
    );
    const askAgent = () =>
        void runAction(
            () =>
                sendAction<{ error?: string }>("/api/polar/code/prompt", {
                    sessionId,
                    text: t("bench.git.conflictPrompt", {
                        files: status.conflicts.map(({ path }) => inChanges(path)).join(", ")
                    }),
                    job: "conflicts",
                    attachments: []
                }),
            (text) => setSaid({ error: true, text })
        ).then((answer) => {
            if (answer?.error) setSaid({ error: true, text: answer.error });
            else if (answer) onOpen({ kind: "session", sessionId }, false);
        });
    const open = (path: string, keep: boolean) => {
        showChanges(fileKey(sessionId, inChanges(path)), true);
        onOpen({ kind: "file", sessionId, path: inChanges(path) }, !keep);
    };

    const stage = { step: "stage" as const, label: t("bench.git.stage"), icon: <Plus /> };
    const unstage = { step: "unstage" as const, label: t("bench.git.unstage"), icon: <Minus /> };
    const discard = { step: "discard" as const, label: t("bench.git.discard"), icon: <Undo2 /> };
    const section = (title: string, rows: readonly Row[], actions: readonly Action[]) => (
        <Section
            title={title}
            rows={rows}
            actions={actions}
            counts={counts}
            busy={busy !== null}
            onFiles={(step, paths) => void files(step, paths)}
            onOpen={open}
        />
    );
    const syncButton = (step: SyncStep, icon: ReactNode, amount: number) => (
        <button
            type="button"
            className={ui.cn(ROW_BUTTON, "w-auto min-w-6 gap-0.5 px-1 text-[0.6875rem] max-sm:min-w-11")}
            disabled={busy !== null || !status.hasRemote || !status.branch}
            aria-label={t(`bench.git.${step}`)}
            title={t(`bench.git.${step}`)}
            onClick={() => sync(step)}
        >
            <span className={ui.cn("flex", busy === step && "motion-safe:animate-pulse")}>
                {icon}
            </span>
            {amount > 0 ? amount : null}
        </button>
    );
    return (
        <div className="flex min-h-0 flex-1 flex-col">
            {confirmDialog}
            <div className="flex h-8 shrink-0 items-center gap-0.5 px-3">
                <BranchSwitch sessionId={key} branch={status.branch} />
                <span
                    className="me-auto min-w-0 truncate text-xs text-muted-foreground"
                    role="status"
                >
                    {status.branch === null
                        ? ""
                        : !status.hasRemote
                          ? t("bench.git.noRemote")
                          : !status.upstream
                            ? t("bench.git.unpublished")
                            : status.ahead || status.behind
                              ? t("bench.git.apart", { ahead: status.ahead, behind: status.behind })
                              : t("bench.git.level")}
                </span>
                {syncButton("fetch", <RefreshCw />, 0)}
                {syncButton("pull", <ArrowDown />, status.behind)}
                {syncButton("push", <ArrowUp />, status.ahead)}
            </div>
            {status.base
                ? notice(
                      "base",
                      t("bench.git.baseBehind", {
                          branch: status.base.name,
                          count: status.base.behind
                      }),
                      t("bench.git.bringIn"),
                      "update"
                  )
                : null}
            {status.shallow
                ? notice("shallow", t("bench.git.shallow"), t("bench.git.allHistory"), "history")
                : null}
            {dir ? (
                <ExtraPull checkoutKey={key} />
            ) : (
                <>
                    <ForkSync sessionId={sessionId} />
                    <BranchRename sessionId={sessionId} />
                </>
            )}
            {status.submodules
                ? notice(
                      "subs",
                      t("bench.git.submodules", { count: status.submodules }),
                      t("bench.git.getSubmodules"),
                      "submodules"
                  )
                : null}
            <div className="shrink-0 space-y-2 px-3 pb-2">
                <ui.Textarea
                    value={message}
                    rows={3}
                    maxLength={10_000}
                    placeholder={t("bench.git.message")}
                    aria-label={t("bench.git.message")}
                    onChange={(event) =>
                        writeCommitDraft(key, { message: event.target.value })
                    }
                    onKeyDown={(event) => {
                        if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
                            event.preventDefault();
                            void commit();
                        }
                    }}
                    className="min-h-16 resize-y text-[0.8125rem]"
                />
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                        <ui.Checkbox
                            checked={amend}
                            onChange={(event) =>
                                writeCommitDraft(key, { amend: event.target.checked })
                            }
                        />
                        {t("bench.git.amend")}
                    </label>
                    <ui.Button
                        size="sm"
                        variant="ghost"
                        className="ms-auto max-sm:h-11"
                        disabled={busy !== null || (!count && !amend)}
                        onClick={() => void write()}
                    >
                        <Sparkles className="size-3.5" />
                        {t(busy === "write" ? "bench.git.write.writing" : "bench.git.write.button")}
                    </ui.Button>
                    <ui.Button
                        size="sm"
                        aria-disabled={blocked !== null || busy !== null}
                        title={blocked ?? undefined}
                        className="aria-disabled:opacity-50 max-sm:h-11"
                        onClick={() =>
                            blocked ? setSaid({ error: true, text: blocked }) : void commit()
                        }
                    >
                        <Check className="size-3.5" />
                        {t(
                            busy === "commit"
                                ? "bench.git.committing"
                                : everything && count > 0
                                  ? "bench.git.commitAll"
                                  : "bench.git.commit"
                        )}
                    </ui.Button>
                </div>
                {undo ? (
                    <div role="status" className="flex items-center gap-2 rounded-lg bg-muted ps-3 text-[0.8125rem]">
                        <span className="min-w-0 flex-1 truncate">
                            {undone ?? t("phone.git.discarded")}
                        </span>
                        <ui.Button variant="ghost" className="h-11" onClick={() => void putBack()}>
                            <Undo2 className="size-4" />
                            {t("phone.git.undo")}
                        </ui.Button>
                    </div>
                ) : null}
                {said ? (
                    <div role={said.error ? "alert" : "status"} className="text-xs">
                        <p className={said.error ? "text-danger-ink" : "text-muted-foreground"}>
                            {said.text}
                        </p>
                        {said.detail ? (
                            <pre className="mt-1 max-h-32 overflow-auto overscroll-contain whitespace-pre-wrap rounded-md bg-background p-2 font-mono text-[0.6875rem]">
                                {said.detail}
                            </pre>
                        ) : null}
                    </div>
                ) : null}
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-1 pb-3">
                {status.doing ? (
                    <div className="space-y-1 px-2 py-1.5">
                        <p className="text-xs text-warning-ink">
                            {t(`bench.git.doing.${status.doing}`)}
                        </p>
                        <div className="flex flex-wrap gap-2">
                            <ui.Button
                                size="sm"
                                variant="outline"
                                className="max-sm:h-11"
                                disabled={busy !== null || status.conflicts.length > 0}
                                onClick={() => void finish("continue")}
                            >
                                {t("bench.git.continue")}
                            </ui.Button>
                            <ui.Button
                                size="sm"
                                variant="ghost"
                                className="text-danger-ink max-sm:h-11"
                                disabled={busy !== null}
                                onClick={() => void finish("abort")}
                            >
                                {t("bench.git.abort")}
                            </ui.Button>
                        </div>
                    </div>
                ) : null}
                {section(
                    t("bench.git.conflicts"),
                    status.conflicts.map(({ path, code }) => ({
                        path,
                        mark: gitView.CONFLICT_MARK,
                        note: t(`bench.git.conflict.${code}`)
                    })),
                    [{ ...stage, label: t("bench.git.resolved") }]
                )}
                {status.conflicts.length > 0 ? (
                    <div className="px-2 pb-2">
                        <ui.Button size="sm" variant="outline" onClick={askAgent}>
                            {t("bench.git.askAgent")}
                        </ui.Button>
                    </div>
                ) : null}
                {section(
                    t("bench.git.staged"),
                    status.staged.map((entry) => ({ ...entry, mark: gitView.markOf(entry.code) })),
                    [unstage]
                )}
                {section(
                    t("bench.git.changed"),
                    status.changed.map((entry) => ({ ...entry, mark: gitView.markOf(entry.code) })),
                    [discard, stage]
                )}
                {section(
                    t("bench.git.new"),
                    status.untracked.map((path) => ({ path, mark: gitView.NEW_MARK })),
                    [discard, stage]
                )}
                {count === 0 && status.conflicts.length === 0 ? (
                    <p className="px-2 py-3 text-[0.8125rem] text-muted-foreground">
                        {t("bench.git.clean")}
                    </p>
                ) : null}
                {extra}
                <History
                    sessionId={key}
                    head={`${status.branch} ${status.ahead} ${status.behind} ${stamp}`}
                />
                {status.truncated ? (
                    <p className="px-2 py-1.5 text-[0.6875rem] text-muted-foreground">
                        {t("bench.git.cut")}
                    </p>
                ) : null}
            </div>
        </div>
    );
}

/** A name for the branch from the work, shown before it is applied. */
function BranchRename({ sessionId }: { sessionId: string }) {
    const t = useTranslations("polar");
    const [confirm, confirmDialog] = useConfirm();
    const [busy, setBusy] = useState(false);
    const [said, setSaid] = useState("");
    const press = async () => {
        setBusy(true);
        setSaid("");
        const { sessionBranchRenameAction } = await import("@/components/agents/sessions/actions");
        const found = await runAction(() => sessionBranchRenameAction({ sessionId }), setSaid);
        if (found?.error) setSaid(found.error);
        else if (
            found?.name &&
            (await confirm({
                title: t("bench.git.rename.title", { name: found.name }),
                description: t("bench.git.rename.description"),
                confirmLabel: t("bench.git.rename.apply")
            }))
        ) {
            const done = await runAction(
                () => sessionBranchRenameAction({ sessionId, to: found.name }),
                setSaid
            );
            if (done?.error) setSaid(done.error);
            else if (done) await refreshGit(sessionId);
        }
        setBusy(false);
    };
    return (
        <div className="flex min-w-0 flex-wrap items-center gap-2">
            {confirmDialog}
            <ui.Button
                size="sm"
                variant="ghost"
                className="[@media(pointer:coarse)]:h-11"
                disabled={busy}
                onClick={() => void press()}
            >
                {t("bench.git.rename.open")}
            </ui.Button>
            {said ? (
                <p role="status" className="min-w-0 break-words text-xs text-muted-foreground">
                    {said}
                </p>
            ) : null}
        </div>
    );
}

/** Nothing is asked of GitHub until it is pressed. */
function ForkSync({ sessionId }: { sessionId: string }) {
    const t = useTranslations("polar");
    const [confirm, confirmDialog] = useConfirm();
    const [busy, setBusy] = useState(false);
    const [said, setSaid] = useState("");
    const press = async () => {
        setBusy(true);
        setSaid("");
        const { sessionForkSyncAction } = await import("@/components/agents/sessions/actions");
        const found = await runAction(() => sessionForkSyncAction({ sessionId }), setSaid);
        if (found?.error) setSaid(found.error);
        else if (found && !found.fork) setSaid(t("bench.git.fork.notFork"));
        else if (
            found?.fork &&
            (await confirm({
                title: t("bench.git.fork.title", { branch: found.fork.branch }),
                description: t("bench.git.fork.description", {
                    branch: found.fork.branch,
                    parent: found.fork.parent
                }),
                confirmLabel: t("bench.git.fork.sync")
            }))
        ) {
            const done = await runAction(
                () => sessionForkSyncAction({ sessionId, sync: true }),
                setSaid
            );
            if (done) setSaid(done.error ?? t("bench.git.fork.done"));
        }
        setBusy(false);
    };
    return (
        <div className="flex min-w-0 flex-wrap items-center gap-2">
            {confirmDialog}
            <ui.Button
                size="sm"
                variant="ghost"
                className="[@media(pointer:coarse)]:h-11"
                disabled={busy}
                onClick={() => void press()}
            >
                {t("bench.git.fork.sync")}
            </ui.Button>
            {said ? (
                <p role="status" className="min-w-0 break-words text-xs text-muted-foreground">
                    {said}
                </p>
            ) : null}
        </div>
    );
}

/** What the lists read once a step is done, to be drawn before it is. Pure. */
export function after(
    now: CheckoutStatus,
    step: GitStep,
    paths: ReadonlySet<string>
): CheckoutStatus {
    const rest = <T extends { path: string }>(list: readonly T[]) =>
        list.filter(({ path }) => !paths.has(path));
    const taken = <T extends { path: string }>(list: readonly T[]) =>
        list.filter(({ path }) => paths.has(path));
    if (step === "discard")
        return {
            ...now,
            changed: rest(now.changed),
            untracked: now.untracked.filter((path) => !paths.has(path))
        };
    if (step === "stage") {
        const fresh = now.untracked
            .filter((path) => paths.has(path))
            .map((path) => ({ path, code: "added" as const }));
        const moved = [...taken(now.changed), ...fresh].filter(
            ({ path }) => !now.staged.some((each) => each.path === path)
        );
        return {
            ...now,
            staged: [...now.staged, ...moved].sort((a, b) => (a.path < b.path ? -1 : 1)),
            changed: rest(now.changed),
            untracked: now.untracked.filter((path) => !paths.has(path)),
            conflicts: rest(now.conflicts)
        };
    }
    const back = taken(now.staged).filter(
        ({ path }) => !now.changed.some((each) => each.path === path)
    );
    return {
        ...now,
        staged: rest(now.staged),
        changed: [...now.changed, ...back.filter(({ code }) => code !== "added")].sort((a, b) =>
            a.path < b.path ? -1 : 1
        ),
        untracked: [
            ...now.untracked,
            ...back.filter(({ code }) => code === "added").map(({ path }) => path)
        ].sort()
    };
}

interface Action {
    readonly step: GitStep;
    readonly label: string;
    readonly icon: ReactNode;
}

function Section({
    title,
    rows,
    actions,
    counts,
    busy,
    onFiles,
    onOpen
}: {
    counts?: ReadonlyMap<string, { added: number | null; removed: number | null }>;
    title: string;
    rows: readonly Row[];
    actions: readonly Action[];
    busy: boolean;
    onFiles: (step: GitStep, paths: readonly string[]) => void;
    onOpen: (path: string, keep: boolean) => void;
}) {
    const t = useTranslations("polar");
    const [open, setOpen] = useState(true);
    const [most, setMost] = useState(ROWS);
    if (rows.length === 0) return null;
    const buttons = (paths: readonly string[], of: string) =>
        actions.map(({ step, label, icon }) => (
            <button
                key={step}
                type="button"
                className={ROW_BUTTON}
                disabled={busy}
                aria-label={`${label}: ${of}`}
                title={label}
                onClick={() => onFiles(step, paths)}
            >
                {icon}
            </button>
        ));
    return (
        <section className="pb-1">
            <div className="group/section flex h-7 items-center gap-1 pe-1 max-sm:h-11">
                <button
                    type="button"
                    aria-expanded={open}
                    onClick={() => setOpen(!open)}
                    className="flex min-w-0 flex-1 items-center gap-1 rounded px-1 max-sm:h-full text-[0.6875rem] font-semibold uppercase tracking-wide text-muted-foreground outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
                >
                    <ChevronRight
                        className={ui.cn(
                            "size-3 shrink-0 transition-transform",
                            open && "rotate-90"
                        )}
                    />
                    <span className="min-w-0 truncate" title={title}>
                        {title}
                    </span>
                    <span className="tabular-nums">{rows.length}</span>
                </button>
                {buttons(
                    rows.map(({ path }) => path),
                    title
                )}
            </div>
            {open ? (
                <ul>
                    {rows.slice(0, most).map((row) => {
                        const cut = row.path.lastIndexOf("/");
                        return (
                            <li
                                key={row.path}
                                className="group/row flex h-6 items-center gap-1 rounded-md pe-1 ps-5 text-[0.8125rem] focus-within:bg-foreground/[0.06] hover:bg-foreground/[0.06] [@media(pointer:coarse)]:h-10 max-sm:!h-12"
                            >
                                <button
                                    type="button"
                                    title={[
                                        row.from ? `${row.from} -> ${row.path}` : row.path,
                                        row.note
                                    ]
                                        .filter(Boolean)
                                        .join("\n")}
                                    onClick={() => onOpen(row.path, false)}
                                    onDoubleClick={() => onOpen(row.path, true)}
                                    className="flex h-full min-w-0 flex-1 items-center gap-1.5 text-start outline-none"
                                >
                                    <span
                                        className={ui.cn(
                                            "max-w-[70%] shrink-0 truncate",
                                            row.mark.tone === "deleted" && "line-through"
                                        )}
                                    >
                                        {row.path.slice(cut + 1)}
                                    </span>
                                    <span className="min-w-0 truncate text-[0.6875rem] text-muted-foreground">
                                        {row.note ?? row.path.slice(0, Math.max(0, cut))}
                                    </span>
                                </button>
                                <Counts of={counts?.get(row.path)} />
                                <span className="hidden shrink-0 group-focus-within/row:flex group-hover/row:flex [@media(pointer:coarse)]:flex">
                                    {buttons([row.path], row.path)}
                                </span>
                                <span
                                    className={ui.cn(
                                        "w-4 shrink-0 text-center font-mono text-[0.6875rem]",
                                        gitView.TONE_TEXT[row.mark.tone]
                                    )}
                                >
                                    {row.mark.letter}
                                </span>
                            </li>
                        );
                    })}
                    {rows.length > most ? (
                        <li>
                            <button
                                type="button"
                                onClick={() => setMost((now) => now + ROWS)}
                                className="w-full rounded-md py-1 pe-1 ps-5 text-start text-[0.6875rem] text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring [@media(pointer:coarse)]:min-h-11"
                            >
                                {t("bench.showMore", { count: Math.min(ROWS, rows.length - most) })}
                            </button>
                        </li>
                    ) : null}
                </ul>
            ) : null}
        </section>
    );
}

/** A file's lines added and removed, when they are known. */
export function Counts({ of }: { of?: { added: number | null; removed: number | null } }) {
    return of && of.added !== null ? (
        <span className="shrink-0 font-mono text-[0.6875rem] tabular-nums">
            <span className="text-success-ink">+{of.added}</span>{" "}
            <span className="text-danger-ink">-{of.removed ?? 0}</span>
        </span>
    ) : null;
}
