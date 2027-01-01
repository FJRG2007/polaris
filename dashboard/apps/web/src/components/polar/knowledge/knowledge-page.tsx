"use client";

/**
 * One collection: its sources and how far each got, adding more (dropped files
 * too), trying a search, sharing it, its settings and deleting it. A passage an
 * answer cited opens over it.
 */

import { useDisplayFormat } from "@/components/display-format";
import { PAGE_TITLE } from "@/lib/polar/page-column";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AddSourceDialog, type AddKind } from "./add-source";
import { ShareDialog } from "@/components/access/share-dialog";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import * as actions from "@/app/(app)/polar/settings/knowledge-actions";
import { ArrowLeft, Plus, RefreshCw, Share2, Trash2, Upload } from "lucide-react";
import type { KnowledgeDetail, KnowledgeHit, SourceRow } from "@/lib/polar/knowledge/shared";
import {
    Badge,
    Button,
    ConfirmDeleteDialog,
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
    EmptyState,
    Input,
    Select,
    Skeleton,
    Textarea
} from "@polaris/ui";

interface Held {
    detail: KnowledgeDetail;
    sources: SourceRow[];
    next: string | null;
}

const held = new Map<string, Held>();

const ADD_KINDS: readonly AddKind[] = ["drive", "text", "note", "web", "database"];
const REFRESH = [60, 360, 1440, 10080] as const;
/** While something is still being read the list is asked again this often. */
const WATCH_MS = 3000;

const size = (bytes: number) =>
    bytes < 1024 ? `${bytes} B` : bytes < 1_048_576 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1_048_576).toFixed(1)} MB`;

export function KnowledgePage({ id, passage }: { id: string; passage: string | null }) {
    const display = useDisplayFormat();
    const t = useTranslations("polar");
    const router = useRouter();
    const [state, setState] = useState<Held | null>(held.get(id) ?? null);
    const [gone, setGone] = useState<"gone" | "load" | null>(null);
    const [adding, setAdding] = useState<AddKind | null>(null);
    const [sharing, setSharing] = useState(false);
    const [deleting, setDeleting] = useState(false);
    const [busy, setBusy] = useState(false);
    const [notice, setNotice] = useState("");
    const [dragging, setDragging] = useState(false);
    const [opened, setOpened] = useState(passage);
    const files = useRef<HTMLInputElement>(null);

    const load = useCallback(async () => {
        const [detail, sources] = await Promise.all([
            actions.knowledgeDetailAction(id),
            actions.listSourcesAction({ id })
        ]).catch(() => [null, null] as const);
        if (!detail?.ok || !sources?.ok) {
            const missing = detail && !detail.ok && detail.error === "gone";
            if (missing) {
                held.delete(id);
                setState(null);
            }
            return setGone(missing ? "gone" : "load");
        }
        setGone(null);
        setState((now) => {
            // Pages already asked for stay; the first one is read again.
            const fresh = new Set(sources.value.rows.map((row) => row.id));
            const older = now && now.sources.length > sources.value.rows.length ? now.sources.slice(sources.value.rows.length) : [];
            const next = {
                detail: detail.value,
                sources: [...sources.value.rows, ...older.filter((row) => !fresh.has(row.id))],
                next: older.length > 0 ? now!.next : sources.value.next
            };
            held.set(id, next);
            return next;
        });
    }, [id]);
    useEffect(() => void load(), [load]);

    const working = state?.sources.some((row) => row.status === "waiting" || row.status === "reading");
    useEffect(() => {
        if (!working) return;
        const timer = setInterval(() => document.visibilityState === "visible" && void load(), WATCH_MS);
        return () => clearInterval(timer);
    }, [working, load]);

    const upload = async (picked: FileList | null) => {
        if (!picked?.length) return;
        setBusy(true);
        setNotice("");
        for (const file of [...picked].slice(0, 50)) {
            const answer = await fetch(`/api/polar/knowledge/${id}/upload?name=${encodeURIComponent(file.name)}`, {
                method: "POST",
                body: file
            }).catch(() => null);
            if (!answer?.ok) {
                const code =
                    answer?.status === 413 ? "too_large" : answer?.status === 415 ? "unsupported" : "failed";
                setNotice(`${file.name}: ${t(`knowledge.errors.${code}`)}`);
            }
        }
        setBusy(false);
        await load();
    };

    const act = async (work: Promise<{ ok: boolean }>) => {
        const answer = await work.catch(() => null);
        setNotice(answer?.ok ? "" : t("knowledge.refusals.failed"));
        await load();
    };

    const more = async () => {
        if (!state?.next) return;
        const answer = await actions.listSourcesAction({ id, cursor: state.next });
        if (answer.ok)
            setState({ ...state, sources: [...state.sources, ...answer.value.rows], next: answer.value.next });
    };

    const back = (
        <Link href="/polar/settings/knowledge" className="flex w-fit items-center gap-1 text-sm text-muted-foreground">
            <ArrowLeft className="size-4" />
            {t("knowledge.title")}
        </Link>
    );
    if (gone === "gone")
        return (
            <div className="flex flex-col gap-4">
                {back}
                <EmptyState title={t("knowledge.refusals.gone")} />
            </div>
        );
    if (!state)
        return (
            <div className="flex flex-col gap-4">
                {back}
                {gone ? (
                    <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-danger">
                        {t("knowledge.refusals.load")}
                        <Button variant="ghost" onClick={() => void load()}>
                            {t("knowledge.retry")}
                        </Button>
                    </div>
                ) : (
                    <>
                        <Skeleton className="h-10 w-2/3" />
                        <Skeleton className="h-48 w-full" />
                    </>
                )}
            </div>
        );

    const { detail, sources } = state;
    const owner = detail.role === "owner";
    const edits = detail.role !== "view";

    return (
        <div
            className="flex min-w-0 flex-col gap-5"
            onDragOver={(event) => {
                if (!edits || !event.dataTransfer.types.includes("Files")) return;
                event.preventDefault();
                setDragging(true);
            }}
            onDragLeave={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node)) setDragging(false);
            }}
            onDrop={(event) => {
                if (!edits) return;
                event.preventDefault();
                setDragging(false);
                void upload(event.dataTransfer.files);
            }}
        >
            {back}
            <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1 basis-60">
                    <h1 className={`truncate ${PAGE_TITLE}`} title={detail.name}>
                        {detail.name}
                    </h1>
                    {detail.description ? (
                        <p className="break-words text-sm text-muted-foreground">{detail.description}</p>
                    ) : null}
                </div>
                <div className="flex flex-wrap gap-2">
                    {owner ? (
                        <>
                            <Button variant="ghost" onClick={() => setSharing(true)}>
                                <Share2 className="size-4" />
                                {t("knowledge.share")}
                            </Button>
                            <Button variant="ghost" aria-label={t("knowledge.delete")} onClick={() => setDeleting(true)}>
                                <Trash2 className="size-4" />
                            </Button>
                        </>
                    ) : null}
                    {edits ? (
                        <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                                <Button disabled={busy}>
                                    <Plus className="size-4" />
                                    {t("knowledge.addSource")}
                                </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                                <DropdownMenuItem onSelect={() => files.current?.click()}>
                                    {t("knowledge.add.upload")}
                                </DropdownMenuItem>
                                {ADD_KINDS.map((kind) => (
                                    <DropdownMenuItem key={kind} onSelect={() => setAdding(kind)}>
                                        {t(`knowledge.add.${kind}`)}
                                    </DropdownMenuItem>
                                ))}
                            </DropdownMenuContent>
                        </DropdownMenu>
                    ) : null}
                </div>
            </div>
            <input
                ref={files}
                type="file"
                multiple
                hidden
                onChange={(event) => {
                    void upload(event.target.files).then(() => (event.target.value = ""));
                }}
            />
            {notice ? (
                <p role="alert" className="break-words text-sm text-danger">
                    {notice}
                </p>
            ) : null}
            {dragging ? (
                <div className="flex items-center justify-center gap-2 rounded-lg border border-dashed border-border p-6 text-sm">
                    <Upload className="size-4" />
                    {t("knowledge.drop")}
                </div>
            ) : null}
            {sources.length === 0 ? (
                <EmptyState title={t("knowledge.noSources")} description={edits ? t("knowledge.noSourcesHint") : undefined} />
            ) : (
                <ul className="divide-y divide-border rounded-lg border border-border">
                    {sources.map((row) => (
                        <li key={row.id} className="flex min-w-0 flex-wrap items-center gap-2 px-3 py-2.5">
                            <div className="min-w-0 flex-1 basis-48">
                                <p className="truncate text-sm font-medium" title={row.label}>
                                    {row.label}
                                </p>
                                <p className="text-xs text-muted-foreground">
                                    {[
                                        t(`knowledge.kinds.${row.kind}`),
                                        row.bytes ? size(row.bytes) : null,
                                        row.readAt
                                            ? t("knowledge.readAt", { when: display.dateTime(row.readAt) })
                                            : null
                                    ]
                                        .filter(Boolean)
                                        .join(" · ")}
                                </p>
                                {row.error ? (
                                    <p className="text-xs text-danger">{t(`knowledge.errors.${row.error}`)}</p>
                                ) : null}
                            </div>
                            <div className="ms-auto flex shrink-0 items-center gap-1">
<Badge>{t(`knowledge.states.${row.status}`)}</Badge>
                            {edits ? (
                                <>
                                    <Button
                                        variant="ghost"
                                        aria-label={t("knowledge.readAgain")}
                                        title={t("knowledge.readAgain")}
                                        onClick={() => void act(actions.refreshSourceAction({ id, sourceId: row.id }))}
                                    >
                                        <RefreshCw className="size-4" />
                                    </Button>
                                    <Button
                                        variant="ghost"
                                        aria-label={t("knowledge.remove")}
                                        title={t("knowledge.remove")}
                                        onClick={() => void act(actions.removeSourceAction({ id, sourceId: row.id }))}
                                    >
                                        <Trash2 className="size-4" />
                                    </Button>
                                </>
                            ) : null}
</div>
                        </li>
                    ))}
                </ul>
            )}
            {state.next ? (
                <Button variant="ghost" className="self-center" onClick={() => void more()}>
                    {t("knowledge.more")}
                </Button>
            ) : null}
            <TrySearch id={id} />
            {owner ? <Settings key={`${detail.name}\n${detail.description}`} detail={detail} act={act} /> : null}
            {adding ? (
                <AddSourceDialog knowledgeId={id} kind={adding} onClose={() => setAdding(null)} onAdded={() => void load()} />
            ) : null}
            {sharing ? (
                <ShareDialog
                    open
                    onOpenChange={(open) => {
                        if (!open) setSharing(false);
                    }}
                    subject={"polar.knowledge" as never}
                    subjectId={id}
                    name={detail.name}
                />
            ) : null}
            <ConfirmDeleteDialog
                open={deleting}
                onOpenChange={setDeleting}
                name={detail.name}
                kind={t("knowledge.kind")}
                onConfirm={() => {
                    void actions.deleteKnowledgeAction(id).then((answer) => {
                        if (!answer.ok) return setNotice(t("knowledge.refusals.failed"));
                        held.delete(id);
                        router.push("/polar/settings/knowledge");
                    });
                }}
            />
            {opened ? <Passage chunkId={opened} onClose={() => setOpened(null)} /> : null}
        </div>
    );
}

function TrySearch({ id }: { id: string }) {
    const t = useTranslations("polar");
    const [query, setQuery] = useState("");
    const [hits, setHits] = useState<KnowledgeHit[] | null>(null);
    const [state, setState] = useState<"idle" | "searching" | "failed">("idle");
    const run = async () => {
        if (!query.trim()) return;
        setState("searching");
        const answer = await actions.searchKnowledgeAction({ id, query }).catch(() => null);
        if (!answer?.ok) return setState("failed");
        setHits(answer.value);
        setState("idle");
    };
    return (
        <section className="flex min-w-0 flex-col gap-2">
            <h2 className="text-sm font-semibold">{t("knowledge.try")}</h2>
            <form
                className="flex gap-2"
                onSubmit={(event) => {
                    event.preventDefault();
                    void run();
                }}
            >
                <Input
                    className="min-w-0 flex-1"
                    value={query}
                    maxLength={400}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder={t("knowledge.tryHint")}
                    aria-label={t("knowledge.try")}
                />
                <Button type="submit" disabled={!query.trim() || state === "searching"}>
                    {t("knowledge.search")}
                </Button>
            </form>
            {state === "searching" ? <Skeleton className="h-20 w-full" /> : null}
            {state === "failed" ? <p className="text-sm text-danger">{t("knowledge.refusals.failed")}</p> : null}
            {state === "idle" && hits ? (
                hits.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t("knowledge.noHits")}</p>
                ) : (
                    <ul className="flex flex-col gap-2">
                        {hits.map((hit) => (
                            <li key={hit.chunkId} className="min-w-0 rounded-lg border border-border p-3">
                                <div className="flex flex-wrap items-center gap-2">
                                    <span className="min-w-0 flex-1 truncate text-sm font-medium">
                                        {[hit.title, hit.heading].filter(Boolean).join(" > ")}
                                    </span>
                                    <Badge>{t(`knowledge.match.${hit.score}`)}</Badge>
                                </div>
                                <p className="mt-1 line-clamp-4 whitespace-pre-line break-words text-xs text-muted-foreground">
                                    {hit.text}
                                </p>
                            </li>
                        ))}
                    </ul>
                )
            ) : null}
        </section>
    );
}

function Settings({ detail, act }: { detail: KnowledgeDetail; act: (work: Promise<{ ok: boolean }>) => Promise<void> }) {
    const t = useTranslations("polar");
    const [name, setName] = useState(detail.name);
    const [about, setAbout] = useState(detail.description);
    const changed = name.trim() !== detail.name || about.trim() !== detail.description;
    return (
        <section className="flex min-w-0 flex-col gap-3">
            <h2 className="text-sm font-semibold">{t("knowledge.settings")}</h2>
            <label className="flex flex-col gap-1.5 text-sm">
                {t("knowledge.name")}
                <Input value={name} maxLength={80} onChange={(event) => setName(event.target.value)} />
            </label>
            <label className="flex flex-col gap-1.5 text-sm">
                {t("knowledge.about")}
                <Textarea value={about} maxLength={300} onChange={(event) => setAbout(event.target.value)} />
            </label>
            {changed ? (
                <Button
                    className="self-start"
                    disabled={!name.trim()}
                    onClick={() => void act(actions.updateKnowledgeAction({ id: detail.id, name, description: about }))}
                >
                    {t("knowledge.save")}
                </Button>
            ) : null}
            <label className="flex flex-col gap-1.5 text-sm">
                {t("knowledge.refresh")}
                <Select
                    value={String(detail.refreshMinutes)}
                    onValueChange={(value) =>
                        void act(actions.updateKnowledgeAction({ id: detail.id, refreshMinutes: Number(value) }))
                    }
                    options={REFRESH.map((minutes) => ({
                        value: String(minutes),
                        label: t(`knowledge.every.m${minutes}`)
                    }))}
                />
            </label>
            {detail.families.length > 0 ? (
                <label className="flex flex-col gap-1.5 text-sm">
                    {t("knowledge.model")}
                    <Select
                        value={detail.family ?? "words"}
                        onValueChange={(value) =>
                            void act(
                                actions.updateKnowledgeAction({ id: detail.id, family: value === "words" ? null : value })
                            )
                        }
                        options={[
                            { value: "words", label: t("knowledge.wordsOnly") },
                            ...detail.families.map((family) => ({ value: family, label: family }))
                        ]}
                    />
                    <span className="text-xs text-muted-foreground">{t("knowledge.modelHint")}</span>
                </label>
            ) : (
                <p className="text-xs text-muted-foreground">{t("knowledge.noModel")}</p>
            )}
        </section>
    );
}

function Passage({ chunkId, onClose }: { chunkId: string; onClose: () => void }) {
    const t = useTranslations("polar");
    const [shown, setShown] = useState<{ title: string; heading: string; around: string[] } | "gone" | null>(null);
    useEffect(() => {
        void actions.passageAction(chunkId).then((answer) => setShown(answer.ok ? answer.value : "gone"));
    }, [chunkId]);
    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent className="max-w-2xl">
                <DialogHeader>
                    <DialogTitle className="break-words">
                        {shown && shown !== "gone"
                            ? [shown.title, shown.heading].filter(Boolean).join(" > ")
                            : t("knowledge.passage")}
                    </DialogTitle>
                </DialogHeader>
                {!shown ? (
                    <Skeleton className="h-40 w-full" />
                ) : shown === "gone" ? (
                    <p className="text-sm text-muted-foreground">{t("knowledge.passageGone")}</p>
                ) : (
                    <p className="max-h-[60vh] overflow-y-auto overscroll-contain whitespace-pre-line break-words text-sm">
                        {shown.around.join("\n\n")}
                    </p>
                )}
            </DialogContent>
        </Dialog>
    );
}
