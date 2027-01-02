"use client";

/** Reviewing the session's pull request here: the files it changes, comments on
 *  their lines, a review sent as one, and who it is asked of. */

import { useState } from "react";
import * as ui from "@polaris/ui";
import { sendAction } from "@/lib/poll-fetch";
import { ChevronRight } from "lucide-react";
import { patchRows } from "@/lib/agents/pr-patch";
import type * as pulls from "@/lib/agents/session-pr-review";
import { useTranslations } from "@/components/i18n/i18n-provider";

type Failure = { ok: false; problem: pulls.PullProblem; said?: string };
const OFFLINE: Failure = { ok: false, problem: "failed" };
const PATCH_LINES = 800;

const ask = <T,>(op: string, sessionId: string, input: object) =>
    sendAction<pulls.PullAnswer<T>>(`/api/agents/sessions/pull/${op}`, { sessionId, input }).catch(
        () => OFFLINE
    );

function Fold({
    title,
    open,
    onToggle,
    children
}: {
    title: string;
    open: boolean;
    onToggle: () => void;
    children: React.ReactNode;
}) {
    return (
        <section className="flex min-w-0 flex-col gap-2">
            <button
                type="button"
                aria-expanded={open}
                onClick={onToggle}
                className="flex min-h-6 items-center gap-1 rounded text-start text-sm font-semibold focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring [@media(pointer:coarse)]:min-h-11"
            >
                <ChevronRight
                    className={ui.cn("size-4 shrink-0 transition-transform", open && "rotate-90")}
                />
                {title}
            </button>
            {open ? children : null}
        </section>
    );
}

export function PullReviewPanel({
    sessionId,
    onReviewed
}: {
    sessionId: string;
    onReviewed: () => void;
}) {
    const t = useTranslations("agents");
    const [filesOpen, setFilesOpen] = useState(false);
    const [files, setFiles] = useState<readonly pulls.PullFile[] | null>(null);
    const [unread, setUnread] = useState(false);
    const [more, setMore] = useState(false);
    const [commit, setCommit] = useState<string>();
    const [openFile, setOpenFile] = useState<string | null>(null);
    const [comments, setComments] = useState<readonly pulls.LineComment[]>([]);
    const [draft, setDraft] = useState<{ key: string; body: string } | null>(null);
    const [body, setBody] = useState("");
    const [busy, setBusy] = useState(false);
    const [said, setSaid] = useState<{ error: boolean; text: string } | null>(null);
    const [choicesOpen, setChoicesOpen] = useState(false);
    const [choices, setChoices] = useState<pulls.Choices | null>(null);

    const fail = (answer: Failure) =>
        setSaid({
            error: true,
            text: [t(`session.pr.handReview.problems.${answer.problem}`), answer.said]
                .filter(Boolean)
                .join(" ")
        });

    const showFiles = async () => {
        setFilesOpen(!filesOpen);
        if (filesOpen) return;
        setUnread(false);
        setSaid(null);
        // Comments waiting to be sent name lines of what is on screen, so it
        // stays until they are sent or removed.
        if (files && comments.length > 0) return;
        const answer = await ask<{ files: pulls.PullFile[]; more: boolean; commit?: string }>(
            "files",
            sessionId,
            {}
        );
        if (answer.ok) {
            setMore(answer.more);
            setFiles(answer.files);
            setCommit(answer.commit);
        } else fail(answer);
        setUnread(!answer.ok);
    };
    const showChoices = async () => {
        setChoicesOpen(!choicesOpen);
        if (choicesOpen) return;
        const answer = await ask<pulls.Choices>("choices", sessionId, {});
        if (answer.ok) setChoices(answer);
        else fail(answer);
    };
    const choose = async (kind: pulls.PeopleKind, name: string, on: boolean) => {
        if (!choices) return;
        const before = choices;
        const list = on
            ? [...choices.chosen[kind], name]
            : choices.chosen[kind].filter((each) => each !== name);
        setChoices({ ...choices, chosen: { ...choices.chosen, [kind]: list } });
        setSaid(null);
        const answer = await ask<object>("choose", sessionId, { kind, name, on });
        if (answer.ok) return;
        setChoices(before);
        fail(answer);
    };
    const send = async (event: "APPROVE" | "REQUEST_CHANGES" | "COMMENT") => {
        if (busy) return;
        // GitHub wants words with anything that is not an approval.
        if (event !== "APPROVE" && !body.trim() && comments.length === 0)
            return setSaid({ error: true, text: t("session.pr.handReview.needsWords") });
        setBusy(true);
        setSaid(null);
        const answer = await ask<object>("review", sessionId, {
            event,
            body: body.trim(),
            comments,
            commit
        });
        setBusy(false);
        if (!answer.ok) return fail(answer);
        setBody("");
        setComments([]);
        setSaid({ error: false, text: t("session.pr.handReview.sent") });
        onReviewed();
    };

    return (
        <div className="flex min-w-0 flex-col gap-3">
            <Fold
                title={t("session.pr.handReview.files")}
                open={filesOpen}
                onToggle={() => void showFiles()}
            >
                {!files ? (
                    // Why it could not be read is said below; closing and opening
                    // the list reads it again.
                    unread ? null : <ui.Skeleton className="h-16 w-full" />
                ) : (
                    <ul className="flex min-w-0 flex-col gap-1">
                        {files.map((file) => (
                            <li key={file.path} className="min-w-0 rounded-md border border-border">
                                <button
                                    type="button"
                                    aria-expanded={openFile === file.path}
                                    onClick={() =>
                                        setOpenFile(openFile === file.path ? null : file.path)
                                    }
                                    className="flex w-full min-w-0 items-center gap-2 px-2 py-1 text-start font-mono text-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring [@media(pointer:coarse)]:min-h-11"
                                >
                                    <span className="min-w-0 flex-1 truncate" title={file.path}>
                                        {file.path}
                                    </span>
                                    <span className="text-success-ink">+{file.additions}</span>
                                    <span className="text-danger-ink">-{file.deletions}</span>
                                </button>
                                {openFile !== file.path ? null : !file.patch ? (
                                    <p className="px-2 pb-2 text-xs text-muted-foreground">
                                        {t("session.pr.handReview.noPatch")}
                                    </p>
                                ) : (
                                    <div className="max-h-96 overflow-auto overscroll-contain border-t border-border font-mono text-[0.6875rem]">
                                        {patchRows(file.patch)
                                            .slice(0, PATCH_LINES)
                                            .map((row, index) => {
                                                const key = `${file.path}\n${row.side}${row.line}`;
                                                const here = comments.filter(
                                                    (each) =>
                                                        each.path === file.path &&
                                                        each.line === row.line &&
                                                        each.side === row.side
                                                );
                                                return (
                                                    <div key={index}>
                                                        <button
                                                            type="button"
                                                            disabled={row.line === null}
                                                            aria-label={
                                                                row.line === null
                                                                    ? undefined
                                                                    : t("session.pr.handReview.comment", {
                                                                          line: row.line
                                                                      })
                                                            }
                                                            onClick={() =>
                                                                setDraft({ key, body: "" })
                                                            }
                                                            className={ui.cn(
                                                                "flex min-h-6 w-full gap-2 whitespace-pre px-2 text-start enabled:hover:bg-foreground/[0.06] [@media(pointer:coarse)]:min-h-9",
                                                                row.kind === "add" &&
                                                                    "text-success-ink",
                                                                row.kind === "del" &&
                                                                    "text-danger-ink",
                                                                row.kind === "hunk" &&
                                                                    "text-muted-foreground"
                                                            )}
                                                        >
                                                            <span className="w-8 shrink-0 text-end text-muted-foreground">
                                                                {row.line}
                                                            </span>
                                                            {row.text}
                                                        </button>
                                                        {here.map((each, at) => (
                                                            <p
                                                                key={at}
                                                                className="mx-2 my-1 rounded bg-muted p-2 font-sans text-xs"
                                                            >
                                                                {each.body}{" "}
                                                                <ui.Button
                                                                    size="sm"
                                                                    variant="ghost"
                                                                    onClick={() =>
                                                                        setComments((now) =>
                                                                            now.filter(
                                                                                (c) => c !== each
                                                                            )
                                                                        )
                                                                    }
                                                                >
                                                                    {t("session.pr.handReview.remove")}
                                                                </ui.Button>
                                                            </p>
                                                        ))}
                                                        {row.line !== null && draft?.key === key ? (
                                                            <div className="m-2 space-y-1 font-sans">
                                                                <ui.Textarea
                                                                    autoFocus
                                                                    rows={2}
                                                                    maxLength={10_000}
                                                                    value={draft.body}
                                                                    aria-label={t(
                                                                        "session.pr.handReview.comment",
                                                                        { line: row.line }
                                                                    )}
                                                                    onChange={(event) =>
                                                                        setDraft({
                                                                            key,
                                                                            body: event.target.value
                                                                        })
                                                                    }
                                                                />
                                                                <div className="flex gap-2">
                                                                    <ui.Button
                                                                        size="sm"
                                                                        disabled={!draft.body.trim()}
                                                                        onClick={() => {
                                                                            setComments((now) => [
                                                                                ...now,
                                                                                {
                                                                                    path: file.path,
                                                                                    line: row.line!,
                                                                                    side: row.side,
                                                                                    body: draft.body.trim()
                                                                                }
                                                                            ]);
                                                                            setDraft(null);
                                                                        }}
                                                                    >
                                                                        {t("session.pr.handReview.add")}
                                                                    </ui.Button>
                                                                    <ui.Button
                                                                        size="sm"
                                                                        variant="ghost"
                                                                        onClick={() => setDraft(null)}
                                                                    >
                                                                        {t("session.pr.handReview.cancel")}
                                                                    </ui.Button>
                                                                </div>
                                                            </div>
                                                        ) : null}
                                                    </div>
                                                );
                                            })}
                                    </div>
                                )}
                            </li>
                        ))}
                    </ul>
                )}
                {files && more ? (
                    <p className="text-xs text-muted-foreground">
                        {t("session.pr.handReview.moreFiles", { count: files.length })}
                    </p>
                ) : null}
                <ui.Textarea
                    rows={3}
                    maxLength={60_000}
                    value={body}
                    placeholder={t("session.pr.handReview.body")}
                    aria-label={t("session.pr.handReview.body")}
                    onChange={(event) => setBody(event.target.value)}
                />
                <div className="flex flex-wrap items-center gap-2">
                    {comments.length > 0 ? (
                        <span className="me-auto text-xs text-muted-foreground">
                            {t("session.pr.handReview.pending", { count: comments.length })}
                        </span>
                    ) : null}
                    <ui.Button size="sm" disabled={busy} onClick={() => void send("APPROVE")}>
                        {t("session.pr.handReview.approve")}
                    </ui.Button>
                    <ui.Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => void send("REQUEST_CHANGES")}
                    >
                        {t("session.pr.handReview.request")}
                    </ui.Button>
                    <ui.Button
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => void send("COMMENT")}
                    >
                        {t("session.pr.handReview.commentOnly")}
                    </ui.Button>
                </div>
            </Fold>
            <Fold
                title={t("session.pr.handReview.choices")}
                open={choicesOpen}
                onToggle={() => void showChoices()}
            >
                {!choices ? (
                    <ui.Skeleton className="h-16 w-full" />
                ) : (
                    (["reviewers", "assignees", "labels"] as const).map((kind) => (
                        <ChoiceList
                            key={kind}
                            title={t(`session.pr.handReview.${kind}`)}
                            all={kind === "labels" ? choices.labels : choices.people}
                            chosen={choices.chosen[kind]}
                            onChoose={(name, on) => void choose(kind, name, on)}
                        />
                    ))
                )}
            </Fold>
            {said ? (
                <p
                    role={said.error ? "alert" : "status"}
                    className={ui.cn(
                        "text-sm",
                        said.error ? "text-danger-ink" : "text-muted-foreground"
                    )}
                >
                    {said.text}
                </p>
            ) : null}
        </div>
    );
}

/** What is chosen first, then what a search finds. */
function ChoiceList({
    title,
    all,
    chosen,
    onChoose
}: {
    title: string;
    all: readonly string[];
    chosen: readonly string[];
    onChoose: (name: string, on: boolean) => void;
}) {
    const t = useTranslations("agents");
    const [query, setQuery] = useState("");
    const matches = query.trim()
        ? all.filter(
              (name) =>
                  !chosen.includes(name) && name.toLowerCase().includes(query.trim().toLowerCase())
          )
        : all.filter((name) => !chosen.includes(name));
    return (
        <fieldset className="min-w-0 space-y-1">
            <legend className="text-xs font-medium text-muted-foreground">{title}</legend>
            <ui.Input
                value={query}
                placeholder={t("session.pr.handReview.search")}
                aria-label={`${title}: ${t("session.pr.handReview.search")}`}
                onChange={(event) => setQuery(event.target.value)}
                className="h-7 text-xs [@media(pointer:coarse)]:h-11"
            />
            <div className="max-h-32 overflow-y-auto overscroll-contain">
                {[...chosen, ...matches.slice(0, 30)].map((name) => (
                    <label
                        key={name}
                        className="flex min-h-6 cursor-pointer items-center gap-2 text-sm [@media(pointer:coarse)]:min-h-11"
                    >
                        <ui.Checkbox
                            checked={chosen.includes(name)}
                            onChange={(event) => onChoose(name, event.target.checked)}
                        />
                        <span className="min-w-0 truncate">{name}</span>
                    </label>
                ))}
            </div>
        </fieldset>
    );
}
