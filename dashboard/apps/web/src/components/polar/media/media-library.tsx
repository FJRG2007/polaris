"use client";

/**
 * Everything this person made: pictures and videos, newest first, a page at a
 * time, with a box to make another and the default model for each job.
 */

import { PAGE_COLUMN, PAGE_TITLE } from "@/lib/polar/page-column";
import dynamic from "next/dynamic";
import * as catalog from "@/lib/polar/media/catalog";
import { useCallback, useEffect, useState } from "react";
import * as api from "@/components/polar/media/media-api";
import { VideoPreview } from "@/components/video-preview";
import type { MediaItem } from "@/lib/polar/media/shared";
import { Choice } from "@/components/polar/media/make-chip";
import { ModelPick } from "@/components/polar/media/model-pick";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Clapperboard, Image as ImageIcon, Trash2 } from "lucide-react";
import { MediaActions, MediaPlaceholder, MediaProblem } from "@/components/polar/media/media-card";
import {
    Button,
    ConfirmDeleteDialog,
    EmptyState,
    SegmentedControl,
    Skeleton,
    Textarea
} from "@polaris/ui";

const MediaEditor = dynamic(() =>
    import("@/components/polar/media/media-editor").then((module) => module.MediaEditor)
);

const POLL_MS = 4000;

type Filter = "all" | catalog.MediaKind;
interface Page {
    items: MediaItem[];
    cursor: string | null;
}

export function MediaLibrary() {
    const t = useTranslations("polar");
    const models = api.useMediaModels();
    const [filter, setFilter] = useState<Filter>("all");
    const [items, setItems] = useState<MediaItem[] | null>(null);
    const [cursor, setCursor] = useState<string | null>(null);
    const [problem, setProblem] = useState<string | null>(null);
    const [editing, setEditing] = useState<string | null>(null);
    const [doomed, setDoomed] = useState<MediaItem | null>(null);
    const [deleting, setDeleting] = useState(false);
    const [round, setRound] = useState(0);
    const reload = useCallback(() => setRound((now) => now + 1), []);

    const pageUrl = useCallback(
        (after: string | null) => {
            const query = new URLSearchParams();
            if (filter !== "all") query.set("kind", filter);
            if (after) query.set("cursor", after);
            return `/api/polar/media?${query}`;
        },
        [filter]
    );

    useEffect(() => {
        let gone = false;
        void api.mediaCall<Page>(pageUrl(null)).then((answer) => {
            if (gone) return;
            if (!answer.ok) return setProblem(answer.code);
            setProblem(null);
            // The first page again; what was loaded after it stays.
            setItems((now) => {
                const fresh = answer.data.items;
                const last = fresh.at(-1)?.id;
                const older = now && last ? now.filter((item) => item.id < last) : [];
                if (older.length === 0) setCursor(answer.data.cursor);
                return [...fresh, ...older];
            });
        });
        return () => {
            gone = true;
        };
    }, [pageUrl, round]);

    const waiting = items?.some((item) => item.status === "running") ?? false;
    useEffect(() => {
        if (!waiting) return;
        const timer = window.setInterval(reload, POLL_MS);
        return () => window.clearInterval(timer);
    }, [waiting, reload]);

    const more = async () => {
        const answer = await api.mediaCall<Page>(pageUrl(cursor));
        if (!answer.ok) return setProblem(answer.code);
        setItems((now) => [...(now ?? []), ...answer.data.items]);
        setCursor(answer.data.cursor);
    };

    const remove = async () => {
        if (!doomed) return;
        setDeleting(true);
        const answer = await api.mediaCall(`/api/polar/media/${doomed.id}`, { method: "DELETE" });
        setDeleting(false);
        if (!answer.ok) return setProblem(answer.code);
        setItems((now) => now?.filter((item) => item.id !== doomed.id) ?? null);
        setDoomed(null);
    };

    const held = models.data?.models ?? [];
    const settings = models.data?.settings;

    return (
        <div className={PAGE_COLUMN}>
            <div className="flex flex-wrap items-center justify-between gap-2">
                <h1 className={PAGE_TITLE}>{t("media.library")}</h1>
                <SegmentedControl<Filter>
                    size="sm"
                    value={filter}
                    onValueChange={(next) => {
                        setItems(null);
                        setFilter(next);
                    }}
                    options={[
                        { value: "all", label: t("media.all") },
                        { value: "image", label: t("media.images") },
                        { value: "video", label: t("media.videos") }
                    ]}
                />
            </div>

            <Composer
                models={models.data}
                failed={models.failed}
                onMade={(item) => {
                    setItems((now) => [item, ...(now ?? [])]);
                    reload();
                }}
            />

            {held.length > 0 && settings ? (
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                    <span>{t("media.defaults")}</span>
                    {(
                        [
                            ["imageModel", "image", false],
                            ["editModel", "image", true],
                            ["videoModel", "video", false]
                        ] as const
                    )
                        .filter(([, kind]) => held.some((model) => model.kind === kind))
                        .map(([key, kind, edit]) => (
                            <span key={key} className="flex min-w-0 items-center gap-1">
                                <span>{t(`media.${key}`)}</span>
                                <ModelPick
                                    models={held}
                                    kind={kind}
                                    edit={edit}
                                    value={settings[key]}
                                    onChange={(model) => models.save({ [key]: model })}
                                    label={t(`media.${key}`)}
                                />
                            </span>
                        ))}
                </div>
            ) : null}

            {problem ? (
                <div className="flex flex-wrap items-center gap-2">
                    <MediaProblem code={problem} />
                    <Button variant="outline" size="sm" onClick={reload}>
                        {t("media.retry")}
                    </Button>
                </div>
            ) : null}

            {!items ? (
                problem ? null : (
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                        {[0, 1, 2, 3, 4, 5].map((index) => (
                            <Skeleton key={index} className="aspect-square w-full rounded-lg" />
                        ))}
                    </div>
                )
            ) : items.length === 0 ? (
                <EmptyState
                    icon={<ImageIcon />}
                    title={t("media.empty")}
                    description={t("media.emptyHint")}
                />
            ) : (
                <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    {items.map((item) => (
                        <li
                            key={item.id}
                            className="flex min-w-0 flex-col gap-2 rounded-lg border border-border p-2"
                        >
                            <Tile
                                item={item}
                                onOpen={() => setEditing(item.id)}
                                onCancel={async () => {
                                    await api.mediaCall(`/api/polar/media/${item.id}`, {
                                        method: "POST"
                                    });
                                    reload();
                                }}
                            />
                            <p className="line-clamp-2 text-sm" title={item.prompt}>
                                {item.prompt}
                            </p>
                            <div className="mt-auto flex items-center justify-between gap-2">
                                <span className="min-w-0 truncate text-xs text-muted-foreground">
                                    {item.modelName}
                                </span>
                                <span className="flex shrink-0 items-center">
                                    <MediaActions item={item} onEdit={() => setEditing(item.id)} />
                                    <Button
                                        variant="ghost"
                                        size="icon-sm"
                                        aria-label={t("media.delete")}
                                        title={t("media.delete")}
                                        onClick={() => setDoomed(item)}
                                    >
                                        <Trash2 />
                                    </Button>
                                </span>
                            </div>
                        </li>
                    ))}
                </ul>
            )}
            {items && cursor ? (
                <div className="flex justify-center">
                    <Button variant="outline" size="sm" onClick={() => void more()}>
                        {t("media.more")}
                    </Button>
                </div>
            ) : null}

            {editing ? (
                <MediaEditor
                    mediaId={editing}
                    onClose={() => {
                        setEditing(null);
                        reload();
                    }}
                />
            ) : null}
            <ConfirmDeleteDialog
                open={doomed !== null}
                onOpenChange={(open) => (open ? undefined : setDoomed(null))}
                name={doomed?.prompt.slice(0, 60) ?? ""}
                kind={t(doomed?.kind === "video" ? "media.video" : "media.image")}
                requireTyping={false}
                description={t("media.deleteHint")}
                pending={deleting}
                onConfirm={() => void remove()}
            />
        </div>
    );
}

function Tile({
    item,
    onOpen,
    onCancel
}: {
    item: MediaItem;
    onOpen: () => void;
    onCancel: () => void;
}) {
    const t = useTranslations("polar");
    if (item.status === "running") {
        return (
            <MediaPlaceholder
                kind={item.kind}
                aspect={item.aspect}
                label={t(item.kind === "video" ? "media.makingVideo" : "media.makingImage")}
                progress={item.progress}
                onCancel={item.kind === "video" ? onCancel : undefined}
            />
        );
    }
    if (item.status !== "done" || !item.url) {
        return (
            <div className="flex aspect-square items-center justify-center rounded-md bg-muted p-3 text-center">
                {item.status === "cancelled" ? (
                    <p className="text-sm text-muted-foreground">{t("media.cancelled")}</p>
                ) : (
                    <MediaProblem code={item.failure ?? "failed"} />
                )}
            </div>
        );
    }
    return item.kind === "video" ? (
        <VideoPreview
            src={item.url}
            name={item.prompt}
            download={`${item.url}?download=1`}
            className="aspect-square"
        />
    ) : (
        <button
            type="button"
            onClick={onOpen}
            aria-label={t("media.open")}
            className="block overflow-hidden rounded-md bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
                src={item.url}
                alt={item.prompt}
                loading="lazy"
                className="aspect-square w-full object-contain"
            />
        </button>
    );
}

function Composer({
    models,
    failed,
    onMade
}: {
    models: api.MediaModels | null;
    failed: boolean;
    onMade: (item: MediaItem) => void;
}) {
    const t = useTranslations("polar");
    const [kind, setKind] = useState<catalog.MediaKind>("image");
    const [prompt, setPrompt] = useState("");
    const [model, setModel] = useState<string | null>(null);
    const [aspect, setAspect] = useState<catalog.MediaAspect | null>(null);
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);
    if (failed) return <MediaProblem code="failed" />;
    const held = models?.models ?? [];
    const usable = held.some((entry) => entry.kind === kind);
    const video = kind === "video";

    const make = async () => {
        if (!prompt.trim() || busy || !usable) return;
        setBusy(true);
        setProblem(null);
        const answer = await api.post<{ item: MediaItem }>("/api/polar/media", {
            action: kind,
            prompt: prompt.trim(),
            model,
            aspect
        });
        setBusy(false);
        if (!answer.ok) return setProblem(answer.code);
        setPrompt("");
        onMade(answer.data.item);
    };

    return (
        <div className="space-y-2 rounded-lg border border-border p-3">
            <Textarea
                value={prompt}
                rows={2}
                maxLength={catalog.MEDIA_PROMPT_MAX}
                placeholder={t(video ? "media.describeVideo" : "media.describeImage")}
                aria-label={t(video ? "media.describeVideo" : "media.describeImage")}
                onChange={(event) => setPrompt(event.target.value)}
            />
            {models && !usable ? <MediaProblem code="no_model" /> : null}
            {problem ? <MediaProblem code={problem} /> : null}
            <div className="flex flex-wrap items-center gap-2">
                <SegmentedControl<catalog.MediaKind>
                    size="sm"
                    value={kind}
                    onValueChange={(next) => {
                        setKind(next);
                        setModel(null);
                        setAspect(null);
                    }}
                    options={[
                        { value: "image", label: t("media.image") },
                        { value: "video", label: t("media.video") }
                    ]}
                />
                <ModelPick
                    models={held}
                    kind={kind}
                    value={model}
                    fallback={video ? models?.settings.videoModel : models?.settings.imageModel}
                    onChange={setModel}
                    label={t(video ? "media.videoModel" : "media.imageModel")}
                />
                <Choice
                    label={t("media.shape")}
                    value={aspect ?? t("media.auto")}
                    options={(video ? catalog.VIDEO_ASPECTS : catalog.MEDIA_ASPECTS).map(
                        (entry) => ({ label: entry, pick: () => setAspect(entry) })
                    )}
                />
                <Button
                    size="sm"
                    className="ms-auto"
                    disabled={!prompt.trim() || busy || !usable}
                    onClick={() => void make()}
                >
                    {video ? <Clapperboard /> : <ImageIcon />}
                    {t(busy ? "media.working" : "media.create")}
                </Button>
            </div>
        </div>
    );
}
