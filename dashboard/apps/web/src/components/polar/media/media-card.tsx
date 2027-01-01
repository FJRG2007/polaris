"use client";

/**
 * A picture or video in an answer: a placeholder of its shape while it is made,
 * what went wrong in words, then the picture (opened large to edit) or the
 * player. A picture with later versions shows the newest.
 */

import Link from "next/link";
import { useState } from "react";
import dynamic from "next/dynamic";
import * as shared from "@/lib/polar/media/shared";
import { Copy, Download, Pencil } from "lucide-react";
import type { MediaItem } from "@/lib/polar/media/shared";
import * as api from "@/components/polar/media/media-api";
import { copyImage } from "@/components/image-actions";
import { MediaPlayer } from "@/components/media-player";
import { saveFile } from "@/components/transfers/move-file";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Button, ProgressBar, Skeleton, useToast } from "@polaris/ui";

const MediaEditor = dynamic(() =>
    import("@/components/polar/media/media-editor").then((module) => module.MediaEditor)
);

/** The box a picture will fill, so the answer does not jump when it arrives. */
export function MediaPlaceholder({
    kind,
    aspect,
    label,
    progress = null,
    onCancel
}: {
    kind: "image" | "video";
    aspect: string | null;
    label: string;
    progress?: number | null;
    onCancel?: () => void;
}) {
    const t = useTranslations("polar");
    return (
        <div className="w-full max-w-md space-y-2" role="status">
            <div
                className="relative w-full overflow-hidden rounded-lg border border-border"
                style={{ aspectRatio: shared.aspectRatio(aspect, kind) }}
            >
                <Skeleton className="absolute inset-0 size-full rounded-none" />
                <span className="absolute inset-0 flex items-center justify-center p-4 text-center text-sm text-muted-foreground">
                    {label}
                    {progress !== null ? ` ${progress}%` : ""}
                </span>
            </div>
            {progress !== null ? <ProgressBar value={progress} aria-label={label} /> : null}
            {kind === "video" ? (
                <p className="text-xs text-muted-foreground">{t("media.leave")}</p>
            ) : null}
            {onCancel ? (
                <Button variant="ghost" size="sm" onClick={onCancel}>
                    {t("media.cancel")}
                </Button>
            ) : null}
        </div>
    );
}

export function MediaProblem({ code }: { code: string }) {
    const t = useTranslations("polar");
    return (
        <p role="alert" className="max-w-md text-sm text-muted-foreground">
            {t(`media.errors.${shared.mediaErrorCode(code)}`)}
            {shared.mediaErrorCode(code) === "no_model" ? (
                <>
                    {" "}
                    <Link href="/polar/settings/providers" className="text-primary hover:underline">
                        {t("media.openProviders")}
                    </Link>
                </>
            ) : null}
        </p>
    );
}

export function MediaActions({ item, onEdit }: { item: MediaItem; onEdit?: () => void }) {
    const t = useTranslations("polar");
    const toast = useToast();
    if (!item.url) return null;
    const { url } = item;
    return (
        <div className="flex flex-wrap items-center gap-1">
            {onEdit && item.kind === "image" ? (
                <Button variant="ghost" size="sm" onClick={onEdit}>
                    <Pencil />
                    {t("media.edit")}
                </Button>
            ) : null}
            {item.kind === "image" ? (
                <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t("media.copy")}
                    title={t("media.copy")}
                    onClick={async () => {
                        const done = (await copyImage(url)) === "copied";
                        toast.show({ title: t(done ? "media.copied" : "media.copyFailed") });
                    }}
                >
                    <Copy />
                </Button>
            ) : null}
            {item.kind === "video" ? (
                <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t("media.download")}
                    title={t("media.download")}
                    onClick={() => saveFile(url, item.prompt, { asFile: true })}
                >
                    <Download />
                </Button>
            ) : (
                <Button asChild variant="ghost" size="icon-sm">
                    <a
                        href={url}
                        download
                        aria-label={t("media.download")}
                        title={t("media.download")}
                    >
                        <Download />
                    </a>
                </Button>
            )}
        </div>
    );
}

export function MediaCard({ mediaId }: { mediaId: string }) {
    const t = useTranslations("polar");
    const { detail, error, reload } = api.useMediaDetail(mediaId);
    const [editing, setEditing] = useState(false);
    if (!detail) {
        return error && error !== "failed" ? (
            <MediaProblem code={error} />
        ) : (
            <Skeleton className="aspect-square w-full max-w-md rounded-lg" />
        );
    }
    const done = detail.versions.filter((version) => version.status === "done");
    const shown = shared.shownOnCard(detail.item, detail.versions);
    if (shown.status === "running") {
        return (
            <MediaPlaceholder
                kind={shown.kind}
                aspect={shown.aspect}
                label={t(shown.kind === "video" ? "media.makingVideo" : "media.makingImage")}
                progress={shown.progress}
                onCancel={async () => {
                    await api.mediaCall(`/api/polar/media/${shown.id}`, { method: "POST" });
                    reload();
                }}
            />
        );
    }
    if (shown.status === "cancelled") {
        return <p className="text-sm text-muted-foreground">{t("media.cancelled")}</p>;
    }
    if (shown.status === "failed" || !shown.url) {
        return <MediaProblem code={shown.failure ?? "failed"} />;
    }
    return (
        <figure className="w-full max-w-md space-y-1">
            {shown.kind === "video" ? (
                <MediaPlayer
                    kind="video"
                    src={shown.url}
                    name={shown.prompt}
                    download={`${shown.url}?download=1`}
                    maxVideoHeight="60dvh"
                    className="overflow-hidden rounded-lg border border-border bg-muted"
                />
            ) : (
                <button
                    type="button"
                    onClick={() => setEditing(true)}
                    title={shown.prompt}
                    className="block w-full overflow-hidden rounded-lg border border-border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={shown.url} alt={shown.prompt} className="w-full" />
                </button>
            )}
            <figcaption className="flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0 truncate text-xs text-muted-foreground">
                    {shown.modelName}
                    {done.length > 1 ? ` · ${t("media.versions", { count: done.length })}` : ""}
                </span>
                <MediaActions item={shown} onEdit={() => setEditing(true)} />
            </figcaption>
            {editing ? (
                <MediaEditor
                    mediaId={shown.id}
                    onClose={() => {
                        setEditing(false);
                        reload();
                    }}
                />
            ) : null}
        </figure>
    );
}
