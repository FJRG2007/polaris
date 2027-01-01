"use client";

/** The reviews, each stack a tree that opens, and the way to start one. */

import { PAGE_COLUMN, PAGE_TITLE } from "@/lib/polar/page-column";
import Link from "next/link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import type { BoardSummary } from "@/lib/review-boards/store";
import { ChevronDown, ChevronRight, Plus } from "lucide-react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Badge, Button, Dialog, DialogContent, DialogTitle, EmptyState, Input, Select } from "@polaris/ui";
import {
    childBoardsAction,
    createChildAction,
    createReviewAction,
    listBoardsAction
} from "@/app/(app)/polar/reviews/actions";

const KINDS = ["pullRequest", "branch", "stack"] as const;

function CreateDialog({ repositories, onClose }: { repositories: string[]; onClose: () => void }) {
    const t = useTranslations("polar");
    const router = useRouter();
    const [repository, setRepository] = useState("");
    const [kind, setKind] = useState<(typeof KINDS)[number]>("pullRequest");
    const [number, setNumber] = useState("");
    const [head, setHead] = useState("");
    const [base, setBase] = useState("main");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const ready = repository && (kind === "branch" ? head.trim() && base.trim() : Number(number) > 0);
    return (
        <Dialog open onOpenChange={(open) => (open ? null : onClose())}>
            <DialogContent>
                <DialogTitle>{t("reviews.create.title")}</DialogTitle>
                {!repositories.length ? (
                    <div className="flex flex-col gap-3">
                        <p className="text-sm text-muted-foreground">{t("reviews.create.noRepositories")}</p>
                        <Button asChild className="self-start">
                            <Link href="/polar/code-review" prefetch={false}>
                                {t("reviews.create.connect")}
                            </Link>
                        </Button>
                    </div>
                ) : (
                    <form
                        className="flex flex-col gap-3"
                        onSubmit={async (event) => {
                            event.preventDefault();
                            if (!ready || busy) return;
                            setBusy(true);
                            setError(null);
                            const result = await createReviewAction(
                                kind === "branch"
                                    ? { kind, repository, head: head.trim(), base: base.trim() }
                                    : { kind, repository, number: Number(number) }
                            ).catch(() => ({ ok: false as const, error: t("reviews.failed") }));
                            setBusy(false);
                            if (result.ok) router.push(`/polar/reviews/${result.value}`);
                            else setError(result.error);
                        }}
                    >
                        <Select
                            value={repository}
                            onValueChange={setRepository}
                            aria-label={t("reviews.create.repository")}
                            placeholder={t("reviews.create.pickRepository")}
                            options={repositories.map((name) => ({ value: name, label: name }))}
                        />
                        <Select
                            value={kind}
                            onValueChange={(value) => setKind(value as typeof kind)}
                            aria-label={t("reviews.create.from")}
                            options={KINDS.map((value) => ({ value, label: t(`reviews.create.${value}`) }))}
                        />
                        {kind === "branch" ? (
                            <>
                                <Input value={head} onChange={(e) => setHead(e.target.value)} aria-label={t("reviews.create.head")} placeholder={t("reviews.create.head")} />
                                <Input value={base} onChange={(e) => setBase(e.target.value)} aria-label={t("reviews.create.base")} placeholder={t("reviews.create.base")} />
                            </>
                        ) : (
                            <Input
                                value={number}
                                inputMode="numeric"
                                onChange={(e) => setNumber(e.target.value.replace(/\D/g, ""))}
                                aria-label={t("reviews.create.number")}
                                placeholder={t("reviews.create.number")}
                            />
                        )}
                        {error ? <p className="text-sm text-danger-ink">{error}</p> : null}
                        <div className="flex flex-wrap justify-end gap-2">
                            <Button type="button" variant="ghost" onClick={onClose}>
                                {t("reviews.cancel")}
                            </Button>
                            <Button type="submit" disabled={!ready || busy}>
                                {busy ? t("reviews.loading") : t("reviews.confirm")}
                            </Button>
                        </div>
                    </form>
                )}
            </DialogContent>
        </Dialog>
    );
}

function Row({ board }: { board: BoardSummary }) {
    const t = useTranslations("polar");
    const router = useRouter();
    const [children, setChildren] = useState<BoardSummary[] | null>(null);
    const [open, setOpen] = useState(false);
    const title = board.title || t("reviews.untitled");
    const stacked = board.children > 0;
    return (
        <li>
            <div className="group/row flex items-center gap-1 rounded-md px-1 py-1 hover:bg-card-hover">
                {stacked ? (
                    <button
                        type="button"
                        aria-expanded={open}
                        aria-label={t(open ? "reviews.collapse" : "reviews.expand", { title })}
                        onClick={async () => {
                            setOpen(!open);
                            if (!open) setChildren(await childBoardsAction(board.id));
                        }}
                        className="rounded p-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                        {open ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
                    </button>
                ) : (
                    <span className="w-5 shrink-0" />
                )}
                <Link href={`/polar/reviews/${board.id}`} prefetch={false} className="min-w-0 flex-1 truncate text-sm" title={title}>
                    {title}
                </Link>
                {!board.mine ? <Badge>{t("reviews.shared")}</Badge> : null}
                {board.repository ? (
                    <span className="hidden max-w-48 truncate text-xs text-muted-foreground sm:inline">
                        {board.repository}
                        {board.prNumber ? `#${board.prNumber}` : ""}
                    </span>
                ) : null}
                {board.mine && !board.parentId ? (
                    <Button
                        size="xs"
                        variant="ghost"
                        aria-label={t("reviews.addChild", { title })}
                        title={t("reviews.addChild", { title })}
                        className="opacity-0 focus-visible:opacity-100 group-hover/row:opacity-100 [@media(pointer:coarse)]:opacity-100"
                        onClick={async () => {
                            const result = await createChildAction(board.id);
                            if (result.ok) router.push(`/polar/reviews/${result.value}`);
                        }}
                    >
                        <Plus />
                    </Button>
                ) : null}
            </div>
            {open && children ? (
                <ul className="ps-5">
                    {children.map((child) => (
                        <Row key={child.id} board={child} />
                    ))}
                </ul>
            ) : null}
        </li>
    );
}

export function BoardsList({
    initial,
    next,
    repositories
}: {
    initial: BoardSummary[];
    next: string | null;
    repositories: string[];
}) {
    const t = useTranslations("polar");
    const [boards, setBoards] = useState(initial);
    const [cursor, setCursor] = useState(next);
    const [creating, setCreating] = useState(false);
    const start = (
        <Button onClick={() => setCreating(true)}>
            <Plus /> {t("reviews.new")}
        </Button>
    );
    return (
        <div className={PAGE_COLUMN}>
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                    <h1 className={PAGE_TITLE}>{t("reviews.title")}</h1>
                    <p className="text-sm text-muted-foreground">{t("reviews.intro")}</p>
                </div>
                {boards.length ? start : null}
            </div>
            {boards.length ? (
                <ul>
                    {boards.map((board) => (
                        <Row key={board.id} board={board} />
                    ))}
                </ul>
            ) : (
                <EmptyState title={t("reviews.empty")} action={start} />
            )}
            {cursor ? (
                <Button
                    variant="outline"
                    size="sm"
                    className="self-start"
                    onClick={async () => {
                        const page = await listBoardsAction(cursor);
                        setBoards((now) => [...now, ...page.boards.filter((b) => !now.some((x) => x.id === b.id))]);
                        setCursor(page.next);
                    }}
                >
                    {t("reviews.more")}
                </Button>
            ) : null}
            {creating ? <CreateDialog repositories={repositories} onClose={() => setCreating(false)} /> : null}
        </div>
    );
}
