"use client";

/**
 * A GitHub Project as a board: its cards by Status, and a card moved to another
 * column after the person is told as whom. A card's words are shown as text.
 */

import Link from "next/link";
import * as ui from "@polaris/ui";
import { SquareKanban } from "lucide-react";
import { readPoll, sendAction } from "@/lib/poll-fetch";
import { useCallback, useEffect, useState } from "react";
import { useConfirm } from "@/components/confirm-dialog";
import { readStored, writeStored } from "@/lib/polar/stored";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { Board, BoardCard, ProjectRef } from "@/lib/polar/issues/projects";

const PATH = "/api/polar/github-projects";
const PROJECT_KEY = "polar.projects.picked";
/** The column of cards with no status; GitHub has no option for it. */
const NONE = "";

type Failure = "denied" | "missing" | "unreachable" | "notConnected" | "offline";

export function ProjectsView() {
    const t = useTranslations("polar");
    const [projects, setProjects] = useState<readonly ProjectRef[] | null>(null);
    const [picked, setPicked] = useState("");
    const [board, setBoard] = useState<Board | null>(null);
    const [problem, setProblem] = useState<Failure | null>(null);
    const [busy, setBusy] = useState("");
    const [turn, setTurn] = useState(0);
    const [confirm, confirmDialog] = useConfirm();
    const toast = ui.useToast();

    useEffect(() => {
        const controller = new AbortController();
        readPoll<{ projects: readonly ProjectRef[] } | { error: Failure }>(
            PATH,
            {},
            controller.signal
        )
            .then((answer) => {
                if ("error" in answer) return setProblem(answer.error);
                setProjects(answer.projects);
                const kept = readStored(PROJECT_KEY);
                setPicked(
                    answer.projects.find((each) => each.id === kept)?.id ??
                        answer.projects[0]?.id ??
                        ""
                );
            })
            .catch(() => !controller.signal.aborted && setProblem("offline"));
        return () => controller.abort();
    }, [turn]);

    const project = projects?.find((each) => each.id === picked);
    const id = project?.id ?? "";
    const login = project?.login ?? "";
    const load = useCallback(
        (signal?: AbortSignal) =>
            readPoll<{ board: Board } | { error: Failure }>(PATH, { project: id, login }, signal)
                .then((answer) => {
                    if ("error" in answer) return setProblem(answer.error);
                    setProblem(null);
                    setBoard(answer.board);
                })
                .catch(() => !signal?.aborted && setProblem("offline")),
        [id, login]
    );
    useEffect(() => {
        if (!id) return;
        const controller = new AbortController();
        setBoard(null);
        setProblem(null);
        void load(controller.signal);
        return () => controller.abort();
    }, [id, load]);

    const move = async (card: BoardCard, column: string) => {
        if (!board?.field || busy) return;
        const name = board.columns.find((each) => each.id === column)?.name ?? "";
        const yes = await confirm({
            title: t("issues.projects.moveTitle", { column: name }),
            description: t("issues.projects.actsAs", {
                card: card.ref || card.title,
                login: board.login,
                project: board.title
            }),
            confirmLabel: t("issues.projects.move")
        });
        if (!yes) return;
        setBusy(card.id);
        const answer = await sendAction<{ ok: true } | { error: Failure }>(PATH, {
            project: id,
            login,
            item: card.id,
            field: board.field,
            column
        }).catch((): { error: Failure } => ({ error: "offline" }));
        if ("error" in answer) toast.show({ title: t(`issues.problem.${answer.error}`) });
        else await load();
        setBusy("");
    };

    const columns = board
        ? [
              ...(board.cards.some((card) => !board.columns.some((each) => each.id === card.column))
                  ? [{ id: NONE, name: t("issues.projects.noStatus") }]
                  : []),
              ...board.columns
          ]
        : [];

    return (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 p-3">
            {confirmDialog}
            {projects?.length ? (
                <div className="w-72 max-w-full min-w-0">
                    <ui.Select
                        searchable
                        value={picked}
                        onValueChange={(next) => {
                            setPicked(next);
                            writeStored(PROJECT_KEY, next);
                        }}
                        options={projects.map((each) => ({
                            value: each.id,
                            label: `${each.owner} / ${each.title}`
                        }))}
                        aria-label={t("issues.projects.project")}
                    />
                </div>
            ) : null}
            {problem ? (
                <div role="alert" className="space-y-2 text-[0.8125rem] text-muted-foreground">
                    <p>{t(`issues.problem.${problem}`)}</p>
                    {problem === "denied" ? <p>{t("issues.projects.appSignIn")}</p> : null}
                    {problem === "notConnected" || problem === "denied" ? (
                        <ui.Button asChild size="sm" variant="outline">
                            <Link href="/account/connections" prefetch={false}>
                                {t("issues.connections")}
                            </Link>
                        </ui.Button>
                    ) : (
                        <ui.Button size="sm" variant="outline" onClick={() => setTurn(turn + 1)}>
                            {t("code.retry")}
                        </ui.Button>
                    )}
                </div>
            ) : projects && projects.length === 0 ? (
                <ui.EmptyState
                    icon={<SquareKanban />}
                    title={t("issues.projects.none")}
                    description={t("issues.projects.appSignIn")}
                    action={
                        <ui.Button asChild size="sm" variant="outline">
                            <Link href="/account/connections" prefetch={false}>
                                {t("issues.connections")}
                            </Link>
                        </ui.Button>
                    }
                />
            ) : !board ? (
                <ui.Skeleton className="h-40 w-full" />
            ) : (
                <>
                    {board.field === null ? (
                        <p className="text-xs text-muted-foreground">
                            {t("issues.projects.noColumns")}
                        </p>
                    ) : null}
                    {board.partial ? (
                        <p className="text-xs text-muted-foreground">
                            {t("issues.projects.partial", { count: board.cards.length })}
                        </p>
                    ) : null}
                    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-auto overscroll-contain md:flex-row">
                        {columns.map((column) => {
                            const cards = board.cards.filter((card) =>
                                column.id === NONE
                                    ? !board.columns.some((each) => each.id === card.column)
                                    : card.column === column.id
                            );
                            return (
                                <section
                                    key={column.id}
                                    aria-label={column.name}
                                    className="flex min-w-0 shrink-0 flex-col gap-2 md:w-64"
                                >
                                    <h2 className="flex gap-2 text-xs font-semibold">
                                        <span className="min-w-0 truncate">{column.name}</span>
                                        <span className="text-muted-foreground">
                                            {cards.length}
                                        </span>
                                    </h2>
                                    <ul className="space-y-2 md:min-h-0 md:overflow-y-auto md:overscroll-contain">
                                        {cards.map((card) => (
                                            <li
                                                key={card.id}
                                                aria-busy={busy === card.id || undefined}
                                                className="space-y-1.5 rounded-md border border-border p-2 text-[0.8125rem]"
                                            >
                                                {card.url ? (
                                                    <a
                                                        href={card.url}
                                                        target="_blank"
                                                        rel="noopener noreferrer"
                                                        className="block break-words hover:underline"
                                                    >
                                                        {card.title}
                                                    </a>
                                                ) : (
                                                    <p className="break-words">{card.title}</p>
                                                )}
                                                {card.ref ? (
                                                    <p className="truncate text-xs text-muted-foreground">
                                                        {card.ref}
                                                    </p>
                                                ) : null}
                                                {board.field ? (
                                                    <ui.Select
                                                        value={card.column}
                                                        onValueChange={(next) =>
                                                            void move(card, next)
                                                        }
                                                        options={board.columns.map((each) => ({
                                                            value: each.id,
                                                            label: each.name
                                                        }))}
                                                        aria-label={t("issues.projects.move")}
                                                        disabled={busy !== ""}
                                                    />
                                                ) : null}
                                            </li>
                                        ))}
                                    </ul>
                                </section>
                            );
                        })}
                    </div>
                </>
            )}
        </div>
    );
}
