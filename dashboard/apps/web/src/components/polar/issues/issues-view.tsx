"use client";

/**
 * The issues of one repository, from whichever code host holds it: a list with
 * search, one issue with its thread, a new one, and closing or commenting as
 * the person's own account there. Everything a host sends is shown as text.
 */

import Link from "next/link";
import { HostWords } from "@/components/polar/host-words";
import * as ui from "@polaris/ui";
import { useEffect, useState } from "react";
import * as shapes from "@/lib/polar/issues/shapes";
import { PullParts } from "./pull-files";
import { TrackerBoard } from "./tracker-board";
import { readPoll, sendAction } from "@/lib/poll-fetch";
import { useConfirm } from "@/components/confirm-dialog";
import { RelativeTime } from "@/components/relative-time";
import { readStored, writeStored } from "@/lib/polar/stored";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { CircleCheck, CircleDot, ExternalLink, Plus } from "lucide-react";

const PATH = "/api/polar/issues";
const SOURCE_KEY = "polar.issues.source";
const SHAPE_KEY = "polar.issues.shape";
const draftKey = (url: string, number: number, kind: shapes.IssueKind = "issue") =>
    `polar.issues.draft:${url}#${kind === "pull" ? "!" : ""}${number}`;

const HOSTS: Record<shapes.IssueHost, string> = {
    github: "GitHub",
    gitlab: "GitLab",
    gitea: "Gitea",
    linear: "Linear",
    jira: "Jira"
};

type Failure =
    | "denied"
    | "missing"
    | "busy"
    | "refused"
    | "moved"
    | "unreachable"
    | "notConnected"
    | "offline";
type Answer<T> = T | { error: Failure };

interface Source {
    readonly url: string;
    readonly name: string;
    readonly host: shapes.IssueHost | "other";
}
interface Listed {
    readonly source: shapes.IssueSource;
    readonly items: readonly shapes.Issue[];
    readonly more: boolean;
}
interface Read {
    readonly source: shapes.IssueSource;
    readonly issue: shapes.IssueDetail;
}

const failed = <T extends object>(answer: Answer<T>): answer is { error: Failure } =>
    "error" in answer;

/** One read, again whenever `params` or `turn` change; null while it is on its
 *  way, and nothing asked while `params` is null. */
function useRead<T extends object>(params: Record<string, string> | null, turn = 0) {
    const [answer, setAnswer] = useState<Answer<T> | null>(null);
    const key = params ? JSON.stringify(params) : "";
    const [at, setAt] = useState("");
    useEffect(() => {
        if (!key) return;
        const controller = new AbortController();
        readPoll<Answer<T>>(PATH, JSON.parse(key) as Record<string, string>, controller.signal)
            .then((next) => {
                setAnswer(next);
                setAt(key);
            })
            .catch(() => {
                if (controller.signal.aborted) return;
                setAnswer({ error: "offline" });
                setAt(key);
            });
        return () => controller.abort();
    }, [key, turn]);
    return key && at === key ? answer : null;
}

const change = (body: shapes.IssueChange) =>
    sendAction<Answer<{ number: number }>>(PATH, body).catch((): { error: Failure } => ({
        error: "offline"
    }));

const statusesOf = (source: string, number: number): Promise<readonly string[] | null> =>
    readPoll<Answer<{ statuses: readonly string[] }>>(PATH, {
        source,
        number: String(number),
        part: "statuses"
    }).then(
        (answer) => (failed(answer) ? null : answer.statuses),
        () => null
    );

export function IssuesView({ kind = "issue" }: { kind?: shapes.IssueKind }) {
    const t = useTranslations("polar");
    const [source, setSource] = useState("");
    const [state, setState] = useState<shapes.IssueState>("open");
    const [typed, setTyped] = useState("");
    const [q, setQ] = useState("");
    const [page, setPage] = useState(1);
    const [number, setNumber] = useState<number | null>(null);
    const [turn, setTurn] = useState(0);
    const [writing, setWriting] = useState(false);
    const [shape, setShape] = useState<"list" | "board">("list");
    const toast = ui.useToast();
    useEffect(() => {
        if (readStored(SHAPE_KEY) === "board") setShape("board");
    }, []);
    const sources = useRead<readonly Source[]>({ sources: "1" });
    // A task tracker has no pull requests.
    const known =
        sources && !failed(sources)
            ? sources.filter(
                  (each) => kind === "issue" || each.host === "other" || !shapes.isTracker(each.host)
              )
            : null;

    useEffect(() => {
        if (!known || source) return;
        const kept = readStored(SOURCE_KEY);
        setSource(known.find((each) => each.url === kept)?.url ?? known[0]?.url ?? "");
    }, [known, source]);
    useEffect(() => {
        const timer = setTimeout(() => {
            setQ(typed.trim());
            setPage(1);
        }, 300);
        return () => clearTimeout(timer);
    }, [typed]);

    // Only a tracker has states of its own to lay out as columns.
    const host = known?.find((each) => each.url === source)?.host;
    const boards = host !== undefined && host !== "other" && shapes.isTracker(host);
    const asBoard = boards && shape === "board";
    const board = useRead<shapes.TrackerBoard>(asBoard ? { source, part: "board", q } : null, turn);
    const [keptBoard, setKeptBoard] = useState<shapes.TrackerBoard | null>(null);
    useEffect(() => {
        if (board && !failed(board)) setKeptBoard(board);
    }, [board]);
    // The last one read stays on screen while it is read again.
    const shownBoard =
        board && !failed(board) ? board : keptBoard?.source.url === source ? keptBoard : null;

    const list = useRead<Listed>(
        source && !asBoard ? { source, state, q, page: String(page), kind } : null,
        turn
    );
    const pick = (url: string) => {
        setSource(url);
        writeStored(SOURCE_KEY, url);
        setNumber(null);
        setPage(1);
    };
    const again = () => setTurn((now) => now + 1);
    const listed = list && !failed(list) ? list : null;
    const at = asBoard ? shownBoard?.source : listed?.source;

    return (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 p-3">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
                <h1 className="me-auto text-sm font-semibold">{t(kind === "pull" ? "issues.pulls.title" : "issues.title")}</h1>
                <div className="w-64 max-w-full min-w-0">
                    <ui.Select
                        searchable
                        value={source}
                        onValueChange={pick}
                        options={(known ?? []).map((each) => ({
                            value: each.url,
                            label: each.name
                        }))}
                        aria-label={t("issues.repository")}
                        disabled={!known}
                    />
                </div>
                {kind === "issue" ? (
                    <ui.Button
                    size="sm"
                    disabled={!at?.login}
                    onClick={() => setWriting(true)}
                    className="[@media(pointer:coarse)]:h-11"
                >
                    <Plus className="size-4" aria-hidden />
                    {t("issues.new")}
                </ui.Button>
                ) : null}
            </div>
            {sources && failed(sources) ? (
                <Problem error={sources.error} />
            ) : known && known.length === 0 ? (
                <ui.EmptyState icon={<CircleDot />} title={t("issues.noRepositories")} />
            ) : (
                <>
                {boards ? (
                    <div role="group" aria-label={t("issues.projects.view")} className="flex gap-1">
                        {(["list", "board"] as const).map((each) => (
                            <ui.Button
                                key={each}
                                size="sm"
                                variant={shape === each ? "outline" : "ghost"}
                                aria-pressed={shape === each}
                                className="[@media(pointer:coarse)]:h-11"
                                onClick={() => {
                                    setShape(each);
                                    writeStored(SHAPE_KEY, each);
                                    setNumber(null);
                                }}
                            >
                                {t(each === "list" ? "issues.list" : "issues.projects.board")}
                            </ui.Button>
                        ))}
                    </div>
                ) : null}
                {asBoard ? (
                    number !== null ? (
                        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain">
                            <Detail
                                key={`${source}#${number}`}
                                alone
                                kind={kind}
                                source={source}
                                number={number}
                                onBack={() => setNumber(null)}
                                onChanged={again}
                            />
                        </div>
                    ) : (
                        <>
                            <ui.Input
                                value={typed}
                                maxLength={200}
                                aria-label={t("issues.search")}
                                placeholder={t("issues.search")}
                                onChange={(event) => setTyped(event.target.value)}
                                className="w-full max-w-md shrink-0"
                            />
                            {board && failed(board) ? (
                                <Problem error={board.error} onRetry={again} />
                            ) : !shownBoard ? (
                                <Lines />
                            ) : shownBoard.cards.length === 0 ? (
                                <p className="p-2 text-[0.8125rem] text-muted-foreground">
                                    {t("issues.none")}
                                </p>
                            ) : (
                                <TrackerBoard
                                    key={source}
                                    board={shownBoard}
                                    onOpen={setNumber}
                                    statusesOf={(each) => statusesOf(source, each)}
                                    onMove={async (each, status) => {
                                        const answer = await change({
                                            op: "status",
                                            source,
                                            number: each,
                                            status
                                        });
                                        if (failed(answer))
                                            toast.show({ title: t(`issues.problem.${answer.error}`) });
                                        again();
                                        return !failed(answer);
                                    }}
                                />
                            )}
                        </>
                    )
                ) : (
                <div className="flex min-h-0 min-w-0 flex-1 gap-3">
                    <div
                        className={ui.cn(
                            "flex min-h-0 min-w-0 flex-1 flex-col gap-2 lg:max-w-md",
                            number !== null && "hidden lg:flex"
                        )}
                    >
                        <div className="flex min-w-0 flex-wrap gap-2">
                            <ui.Input
                                value={typed}
                                maxLength={200}
                                aria-label={t("issues.search")}
                                placeholder={t("issues.search")}
                                onChange={(event) => setTyped(event.target.value)}
                                className="min-w-0 flex-1"
                            />
                            <div role="group" aria-label={t("issues.state")} className="flex gap-1">
                                {shapes.ISSUE_STATES.map((each) => (
                                    <ui.Button
                                        key={each}
                                        size="sm"
                                        variant={state === each ? "outline" : "ghost"}
                                        aria-pressed={state === each}
                                        className="[@media(pointer:coarse)]:h-11"
                                        onClick={() => {
                                            setState(each);
                                            setPage(1);
                                        }}
                                    >
                                        {t(`issues.states.${each}`)}
                                    </ui.Button>
                                ))}
                            </div>
                        </div>
                        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
                            {list && failed(list) ? (
                                <Problem error={list.error} onRetry={again} />
                            ) : !listed ? (
                                <Lines />
                            ) : listed.items.length === 0 ? (
                                <p className="p-2 text-[0.8125rem] text-muted-foreground">
                                    {t("issues.none")}
                                </p>
                            ) : (
                                <ul>
                                    {listed.items.map((issue) => (
                                        <li key={issue.number}>
                                            <button
                                                type="button"
                                                aria-current={issue.number === number || undefined}
                                                onClick={() => setNumber(issue.number)}
                                                className="flex w-full min-w-0 items-start gap-2 rounded-md p-2 text-start hover:bg-foreground/[0.06] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring aria-[current=true]:bg-foreground/10"
                                            >
                                                <StateIcon open={issue.open} />
                                                <span className="min-w-0 flex-1">
                                                    <span className="block break-words text-[0.8125rem]">
                                                        {issue.title}
                                                    </span>
                                                    <span className="block truncate text-xs text-muted-foreground">
                                                        {issue.ref ?? `#${issue.number}`} {issue.author}
                                                        {issue.labels.length
                                                            ? ` - ${issue.labels.join(", ")}`
                                                            : ""}
                                                    </span>
                                                </span>
                                            </button>
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </div>
                        {page > 1 || listed?.more ? (
                            <div className="flex justify-between gap-2">
                                <ui.Button
                                    size="sm"
                                    variant="ghost"
                                    disabled={page === 1}
                                    onClick={() => setPage(page - 1)}
                                >
                                    {t("issues.previous")}
                                </ui.Button>
                                <ui.Button
                                    size="sm"
                                    variant="ghost"
                                    disabled={!listed?.more}
                                    onClick={() => setPage(page + 1)}
                                >
                                    {t("issues.next")}
                                </ui.Button>
                            </div>
                        ) : null}
                    </div>
                    <div
                        className={ui.cn(
                            "min-h-0 min-w-0 flex-[2] overflow-y-auto overscroll-contain",
                            number === null && "hidden lg:block"
                        )}
                    >
                        {number === null ? (
                            <p className="p-2 text-[0.8125rem] text-muted-foreground">
                                {t("issues.pickOne")}
                            </p>
                        ) : (
                            <Detail
                                key={`${source}#${number}`}
                                kind={kind}
                                source={source}
                                number={number}
                                onBack={() => setNumber(null)}
                                onChanged={again}
                            />
                        )}
                    </div>
                </div>
                )}
                </>
            )}
            {writing && at?.login ? (
                <NewIssue
                    source={at}
                    onClose={() => setWriting(false)}
                    onMade={(made) => {
                        setWriting(false);
                        setNumber(made);
                        again();
                    }}
                />
            ) : null}
        </div>
    );
}

function StateIcon({ open }: { open: boolean }) {
    const t = useTranslations("polar");
    const Icon = open ? CircleDot : CircleCheck;
    return (
        <Icon
            role="img"
            aria-label={t(open ? "issues.states.open" : "issues.states.closed")}
            className={ui.cn(
                "mt-0.5 size-4 shrink-0",
                open ? "text-success-ink" : "text-muted-foreground"
            )}
        />
    );
}

function Lines() {
    return (
        <div className="space-y-2 p-2" aria-busy>
            {[70, 90, 55, 80].map((width) => (
                <ui.Skeleton key={width} className="h-4" style={{ width: `${width}%` }} />
            ))}
        </div>
    );
}

function Problem({ error, onRetry }: { error: Failure; onRetry?: () => void }) {
    const t = useTranslations("polar");
    return (
        <div role="alert" className="space-y-2 p-2 text-[0.8125rem] text-muted-foreground">
            <p>{t(`issues.problem.${error}`)}</p>
            {error === "notConnected" || error === "denied" ? (
                <ui.Button asChild size="sm" variant="outline">
                    <Link href="/account/connections" prefetch={false}>
                        {t("issues.connections")}
                    </Link>
                </ui.Button>
            ) : onRetry ? (
                <ui.Button size="sm" variant="outline" onClick={onRetry}>
                    {t("code.retry")}
                </ui.Button>
            ) : null}
        </div>
    );
}

function Detail({
    kind,
    source,
    number,
    alone = false,
    onBack,
    onChanged
}: {
    /** Nothing beside it at any width, so the way back always shows. */
    alone?: boolean;
    kind: shapes.IssueKind;
    source: string;
    number: number;
    onBack: () => void;
    onChanged: () => void;
}) {
    const t = useTranslations("polar");
    const toast = ui.useToast();
    const [confirm, confirmDialog] = useConfirm();
    const [turn, setTurn] = useState(0);
    const [draft, setDraft] = useState(() => readStored(draftKey(source, number, kind)) ?? "");
    const [labels, setLabels] = useState<string | null>(null);
    const [assignees, setAssignees] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    // The last one read stays on screen while it is read again.
    const fresh = useRead<Read>({ source, number: String(number), kind }, turn);
    const [kept, setKept] = useState<Read | null>(null);
    useEffect(() => {
        if (fresh && !failed(fresh)) setKept(fresh);
    }, [fresh]);
    const read = fresh && !failed(fresh) ? fresh : kept;

    if (!read)
        return fresh && failed(fresh) ? (
            <Problem error={fresh.error} onRetry={() => setTurn((now) => now + 1)} />
        ) : (
            <Lines />
        );
    const { issue } = read;
    const { login, host, name } = read.source;
    const where = HOSTS[host];
    const write = (text: string) => {
        setDraft(text);
        writeStored(draftKey(source, number, kind), text);
    };
    const send = async (body: shapes.IssueChange) => {
        setBusy(true);
        const answer = await change(body);
        setBusy(false);
        if (failed(answer)) {
            toast.show({ title: t(`issues.problem.${answer.error}`) });
            return false;
        }
        setTurn((now) => now + 1);
        onChanged();
        return true;
    };
    const toggle = async () => {
        const yes = await confirm({
            title: t(
                kind === "pull"
                    ? issue.open
                        ? "issues.pulls.closeTitle"
                        : "issues.pulls.reopenTitle"
                    : issue.open
                      ? "issues.closeTitle"
                      : "issues.reopenTitle",
                { number }
            ),
            description: t("issues.actsAs", { login: login ?? "", host: where, name }),
            confirmLabel: t(
                kind === "pull"
                    ? issue.open
                        ? "issues.pulls.close"
                        : "issues.pulls.reopen"
                    : issue.open
                      ? "issues.close"
                      : "issues.reopen"
            )
        });
        if (yes) await send({ op: "state", source, number, open: !issue.open, kind });
    };
    const pull = issue.pull;
    const merge = async () => {
        if (!pull) return;
        const yes = await confirm({
            title: t("issues.pulls.mergeTitle", { number }),
            description: t("issues.pulls.mergeDescription", {
                from: pull.from,
                into: pull.into,
                commit: pull.sha.slice(0, 7),
                login: login ?? "",
                host: where
            }),
            confirmLabel: t("issues.pulls.merge")
        });
        if (yes) await send({ op: "merge", source, number, sha: pull.sha });
    };
    const start = new URLSearchParams({
        session: "new",
        prompt: t(kind === "pull" ? "issues.pulls.taskPrompt" : "issues.taskPrompt", {
                number: issue.ref ?? number,
                title: issue.title,
                url: issue.url
            })
    });
    if (host === "github") start.set("repo", name);

    return (
        <article className="min-w-0 space-y-3 p-2">
            {confirmDialog}
            <ui.Button size="sm" variant="ghost" className={alone ? "" : "lg:hidden"} onClick={onBack}>
                {t("issues.back")}
            </ui.Button>
            <header className="space-y-1">
                <h2 className="flex items-start gap-2 text-sm font-semibold">
                    <StateIcon open={issue.open} />
                    <span className="min-w-0 break-words">
                        {issue.title} <span className="text-muted-foreground">{issue.ref ?? `#${number}`}</span>
                    </span>
                </h2>
                <p className="break-words text-xs text-muted-foreground">
                    {[
                        issue.author,
                        issue.assignees.join(", "),
                        pull ? `${pull.from} -> ${pull.into}` : "",
                        pull?.draft ? t("issues.pulls.draft") : "",
                        pull?.merged ? t("issues.pulls.merged") : ""
                    ]
                        .filter(Boolean)
                        .join(" - ")}
                </p>
                <div className="flex flex-wrap gap-2 pt-1">
                    <ui.Button asChild size="sm" variant="primary">
                        <Link href={`/polar?${start.toString()}`} prefetch={false}>
                            {t("issues.startTask")}
                        </Link>
                    </ui.Button>
                    {pull && login && issue.open && !pull.draft ? (
                        <ui.Button size="sm" variant="outline" disabled={busy} onClick={merge}>
                            {t("issues.pulls.merge")}
                        </ui.Button>
                    ) : null}
                    {login && !shapes.isTracker(host) && !pull?.merged ? (
                        <ui.Button size="sm" variant="outline" disabled={busy} onClick={toggle}>
                            {t(
                                kind === "pull"
                                    ? issue.open
                                        ? "issues.pulls.close"
                                        : "issues.pulls.reopen"
                                    : issue.open
                                      ? "issues.close"
                                      : "issues.reopen"
                            )}
                        </ui.Button>
                    ) : null}
                    {issue.url ? (
                        <ui.Button asChild size="sm" variant="ghost">
                            <a href={issue.url} target="_blank" rel="noopener noreferrer">
                                <ExternalLink className="size-4" aria-hidden />
                                {where}
                            </a>
                        </ui.Button>
                    ) : null}
                </div>
            </header>
            {!shapes.isTracker(host) && login && kind === "issue" ? (
                <form
                    className="flex min-w-0 flex-wrap gap-2"
                    onSubmit={(event) => {
                        event.preventDefault();
                        const next = (assignees ?? "")
                            .split(",")
                            .map((each) => each.trim().replace(/^@/, ""))
                            .filter(Boolean)
                            .slice(0, 10);
                        void send({ op: "assignees", source, number, assignees: next }).then(
                            (done) => {
                                if (done) setAssignees(null);
                            }
                        );
                    }}
                >
                    <ui.Input
                        value={assignees ?? issue.assignees.join(", ")}
                        aria-label={t("issues.assignees")}
                        placeholder={t("issues.assignees")}
                        onChange={(event) => setAssignees(event.target.value)}
                        className="min-w-0 flex-1"
                    />
                    {assignees !== null ? (
                        <ui.Button type="submit" size="sm" variant="outline" disabled={busy}>
                            {t("issues.saveAssignees")}
                        </ui.Button>
                    ) : null}
                </form>
            ) : null}
            {host !== "gitea" && !shapes.isTracker(host) && login && kind === "issue" ? (
                <form
                    className="flex min-w-0 flex-wrap gap-2"
                    onSubmit={(event) => {
                        event.preventDefault();
                        const next = (labels ?? "")
                            .split(",")
                            .map((each) => each.trim())
                            .filter(Boolean)
                            .slice(0, 30);
                        void send({ op: "labels", source, number, labels: next }).then((done) => {
                            if (done) setLabels(null);
                        });
                    }}
                >
                    <ui.Input
                        value={labels ?? issue.labels.join(", ")}
                        aria-label={t("issues.labels")}
                        placeholder={t("issues.labels")}
                        onChange={(event) => setLabels(event.target.value)}
                        className="min-w-0 flex-1"
                    />
                    {labels !== null ? (
                        <ui.Button type="submit" size="sm" variant="outline" disabled={busy}>
                            {t("issues.saveLabels")}
                        </ui.Button>
                    ) : null}
                </form>
            ) : issue.labels.length ? (
                <p className="text-xs text-muted-foreground">{issue.labels.join(", ")}</p>
            ) : null}
            {shapes.isTracker(host) && login ? (
                <TrackerStatus
                    source={source}
                    number={number}
                    current={issue.labels[0] ?? ""}
                    disabled={busy}
                    onPick={async (status) => {
                        const yes = await confirm({
                            title: t("issues.projects.moveTitle", { column: status }),
                            description: t("issues.actsAs", { login, host: where, name }),
                            confirmLabel: t("issues.projects.move")
                        });
                        if (yes) await send({ op: "status", source, number, status });
                    }}
                />
            ) : null}
            <HostWords text={issue.body || t("issues.noDescription")} />
            {pull ? (
                <PullParts
                    source={source}
                    number={number}
                    sha={pull.sha}
                    actsAs={login ? t("issues.actsAs", { login, host: where, name }) : null}
                    onComment={(place, body) =>
                        send({ op: "line", source, number, sha: pull.sha, body, ...place })
                    }
                />
            ) : null}
            <ul className="space-y-2">
                {issue.thread.map((comment, index) => (
                    <li key={index} className="rounded-lg border border-border p-2">
                        <p className="flex gap-2 text-xs text-muted-foreground">
                            <span className="min-w-0 truncate font-medium" title={comment.author}>{comment.author}</span>
                            {comment.at ? <RelativeTime iso={comment.at} /> : null}
                        </p>
                        <HostWords text={comment.body} fold />
                    </li>
                ))}
            </ul>
            {login ? (
                <form
                    className="space-y-2"
                    onSubmit={(event) => {
                        event.preventDefault();
                        if (!draft.trim() || busy) return;
                        void send({ op: "comment", source, number, body: draft, kind }).then((done) => {
                            if (done) write("");
                        });
                    }}
                >
                    <ui.Textarea
                        value={draft}
                        rows={3}
                        maxLength={shapes.BODY_MAX}
                        aria-label={t("issues.comment")}
                        placeholder={t("issues.comment")}
                        onChange={(event) => write(event.target.value)}
                    />
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-xs text-muted-foreground">
                            {t("issues.actsAs", { login, host: where, name })}
                        </p>
                        <ui.Button type="submit" size="sm" disabled={busy || !draft.trim()}>
                            {t("issues.send")}
                        </ui.Button>
                    </div>
                </form>
            ) : null}
        </article>
    );
}

function TrackerStatus({
    source,
    number,
    current,
    disabled,
    onPick
}: {
    source: string;
    number: number;
    current: string;
    disabled: boolean;
    onPick: (status: string) => void;
}) {
    const t = useTranslations("polar");
    const read = useRead<{ statuses: readonly string[] }>(
        { source, number: String(number), part: "statuses" },
        // Read again once a change is done: where it can go next has changed.
        disabled ? 1 : 0
    );
    if (!read || failed(read)) return null;
    // Jira offers only where it can go from here, not where it is.
    const all = read.statuses.includes(current) || !current ? read.statuses : [current, ...read.statuses];
    return (
        <div className="w-56 max-w-full">
            <ui.Select
                value={current}
                onValueChange={(next) => (next !== current ? onPick(next) : undefined)}
                options={all.map((each) => ({ value: each, label: each }))}
                aria-label={t("issues.state")}
                disabled={disabled}
            />
        </div>
    );
}

function NewIssue({
    source,
    onClose,
    onMade
}: {
    source: shapes.IssueSource;
    onClose: () => void;
    onMade: (number: number) => void;
}) {
    const t = useTranslations("polar");
    const toast = ui.useToast();
    const key = draftKey(source.url, 0);
    const [kept] = useState(() => (readStored(key) ?? "").split("\n"));
    const [title, setTitle] = useState(kept[0] ?? "");
    const [body, setBody] = useState(kept.slice(1).join("\n"));
    const [asked, setAsked] = useState("");
    const [busy, setBusy] = useState(false);
    const tracker = shapes.isTracker(source.host);
    const places = useRead<{ targets: readonly { id: string; name: string }[] }>(
        tracker ? { source: source.url, part: "targets" } : null
    );
    const targets = places && !failed(places) ? places.targets : [];
    const [picked, setPicked] = useState("");
    const target = picked || targets[0]?.id || "";
    useEffect(() => {
        writeStored(key, title || body ? `${title}\n${body}` : "");
    }, [key, title, body]);
    useEffect(() => {
        const timer = setTimeout(() => setAsked(title.trim()), 500);
        return () => clearTimeout(timer);
    }, [title]);
    // Ones already filed with these words, to be read before another is.
    const like = useRead<Listed>(
        asked.length >= 8 ? { source: source.url, state: "all", q: asked, page: "1" } : null
    );
    const similar = like && !failed(like) ? like.items.slice(0, 5) : [];
    const submit = async () => {
        if (!title.trim() || busy || (tracker && !target)) return;
        setBusy(true);
        const answer = await change({
            op: "create",
            source: source.url,
            title: title.trim(),
            body,
            ...(tracker ? { target } : {})
        });
        setBusy(false);
        if (failed(answer)) return toast.show({ title: t(`issues.problem.${answer.error}`) });
        writeStored(key, "");
        onMade(answer.number);
    };
    return (
        <ui.Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
            <ui.DialogContent aria-describedby={undefined}>
                <ui.DialogTitle>{t("issues.new")}</ui.DialogTitle>
                <form
                    className="space-y-3"
                    onSubmit={(event) => {
                        event.preventDefault();
                        void submit();
                    }}
                >
                    {places && failed(places) ? <Problem error={places.error} /> : null}
                    {targets.length > 1 ? (
                        <ui.Select
                            value={target}
                            onValueChange={setPicked}
                            options={targets.map((each) => ({ value: each.id, label: each.name }))}
                            aria-label={t("issues.target")}
                        />
                    ) : null}
                    <ui.Input
                        autoFocus
                        value={title}
                        maxLength={shapes.TITLE_MAX}
                        aria-label={t("issues.titleField")}
                        placeholder={t("issues.titleField")}
                        onChange={(event) => setTitle(event.target.value)}
                    />
                    {similar.length ? (
                        <div className="rounded-lg bg-muted p-2 text-xs">
                            <p className="font-medium">{t("issues.similar")}</p>
                            <ul>
                                {similar.map((issue) => (
                                    <li key={issue.number} className="truncate">
                                        <a
                                            href={issue.url || undefined}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            className="hover:underline"
                                        >
                                            #{issue.number} {issue.title}
                                        </a>
                                    </li>
                                ))}
                            </ul>
                        </div>
                    ) : null}
                    <ui.Textarea
                        value={body}
                        rows={6}
                        maxLength={shapes.BODY_MAX}
                        aria-label={t("issues.description")}
                        placeholder={t("issues.description")}
                        onChange={(event) => setBody(event.target.value)}
                    />
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-xs text-muted-foreground">
                            {t("issues.actsAs", {
                                login: source.login ?? "",
                                host: HOSTS[source.host],
                                name: source.name
                            })}
                        </p>
                        <ui.Button type="submit" size="sm" disabled={busy || !title.trim()}>
                            {t("issues.create")}
                        </ui.Button>
                    </div>
                </form>
            </ui.DialogContent>
        </ui.Dialog>
    );
}
