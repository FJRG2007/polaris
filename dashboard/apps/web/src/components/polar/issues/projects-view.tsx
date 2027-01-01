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
    const [shape, setShape] = useState<"board" | "table">("board");
    /** The field the board's columns are; Status until another is picked. */
    const [by, setBy] = useState("");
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

    const grouped =
        board?.fields.find((each) => each.id === by) ??
        board?.fields.find((each) => each.id === board.field) ??
        null;
    const of = (card: BoardCard, fieldId: string) =>
        card.values?.[fieldId] ?? (fieldId === board?.field ? card.column : "");

    const move = async (card: BoardCard, field: string, column: string) => {
        if (!board || busy) return;
        const name =
            board.fields
                .find((each) => each.id === field)
                ?.options.find((each) => each.id === column)?.name ?? "";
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
            field,
            column
        }).catch((): { error: Failure } => ({ error: "offline" }));
        if ("error" in answer) toast.show({ title: t(`issues.problem.${answer.error}`) });
        else await load();
        setBusy("");
    };

    const columns =
        board && grouped
            ? [
                  ...(board.cards.some(
                      (card) => !grouped.options.some((each) => each.id === of(card, grouped.id))
                  )
                      ? [{ id: NONE, name: t("issues.projects.noStatus") }]
                      : []),
                  ...grouped.options
              ]
            : board
              ? [{ id: NONE, name: t("issues.projects.noStatus") }]
              : [];

    /** One field of one card, changed in place. */
    const picker = (card: BoardCard, field: NonNullable<typeof grouped>) => (
        <ui.Select
            key={field.id}
            value={of(card, field.id)}
            onValueChange={(next) => void move(card, field.id, next)}
            options={field.options.map((each) => ({ value: each.id, label: each.name }))}
            aria-label={`${field.name}: ${card.title}`}
            disabled={busy !== ""}
        />
    );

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
                    <div className="flex flex-wrap items-center gap-2">
                        <div role="group" aria-label={t("issues.projects.view")} className="flex gap-1">
                            {(["board", "table"] as const).map((each) => (
                                <ui.Button
                                    key={each}
                                    size="sm"
                                    variant={shape === each ? "outline" : "ghost"}
                                    aria-pressed={shape === each}
                                    className="[@media(pointer:coarse)]:h-11"
                                    onClick={() => setShape(each)}
                                >
                                    {t(`issues.projects.${each}`)}
                                </ui.Button>
                            ))}
                        </div>
                        {shape === "board" && board.fields.length > 1 ? (
                            <div className="w-48 max-w-full min-w-0">
                                <ui.Select
                                    value={grouped?.id ?? ""}
                                    onValueChange={setBy}
                                    options={board.fields.map((each) => ({
                                        value: each.id,
                                        label: each.name
                                    }))}
                                    aria-label={t("issues.projects.groupBy")}
                                />
                            </div>
                        ) : null}
                    </div>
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
                    {shape === "table" ? (
                        <div className="min-h-0 min-w-0 flex-1 overflow-auto overscroll-contain">
                            <table className="w-full text-start text-[0.8125rem]">
                                <thead>
                                    <tr className="text-xs text-muted-foreground">
                                        <th className="p-2 text-start font-semibold">
                                            {t("issues.projects.item")}
                                        </th>
                                        {board.fields.map((field) => (
                                            <th key={field.id} className="p-2 text-start font-semibold">
                                                {field.name}
                                            </th>
                                        ))}
                                    </tr>
                                </thead>
                                <tbody>
                                    {board.cards.map((card) => (
                                        <tr
                                            key={card.id}
                                            aria-busy={busy === card.id || undefined}
                                            className="border-t border-border"
                                        >
                                            <td className="min-w-48 break-words p-2">
                                                {card.url ? (
                                                    <a
                                                        href={card.url}
                                                        target="_blank"
                                                        rel="noopener noreferrer"
                                                        className="hover:underline"
                                                    >
                                                        {card.title}
                                                    </a>
                                                ) : (
                                                    card.title
                                                )}
                                                {card.ref ? (
                                                    <span className="block text-xs text-muted-foreground">
                                                        {card.ref}
                                                    </span>
                                                ) : null}
                                            </td>
                                            {board.fields.map((field) => (
                                                <td key={field.id} className="min-w-36 p-2">
                                                    {picker(card, field)}
                                                </td>
                                            ))}
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    ) : (
                    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-auto overscroll-contain md:flex-row">
                        {columns.map((column) => {
                            const cards = board.cards.filter((card) =>
                                !grouped
                                    ? true
                                    : column.id === NONE
                                      ? !grouped.options.some((each) => each.id === of(card, grouped.id))
                                      : of(card, grouped.id) === column.id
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
                                                {grouped ? picker(card, grouped) : null}
                                            </li>
                                        ))}
                                    </ul>
                                </section>
                            );
                        })}
                    </div>
                    )}
                </>
            )}
        </div>
    );
}
