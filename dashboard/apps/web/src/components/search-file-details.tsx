"use client";

/**
 * The side of the palette's Files list that shows the selected file: a preview
 * on top and its metadata under it - Raycast's "list with detail".
 *
 * Everything the listing already knew (name, size, dates, where it is) paints
 * at once; only what has to be read out of the file (dimensions, EXIF, the
 * opening lines of a text file) waits, and only that block has a skeleton. A
 * file looked at once is remembered for the rest of the visit, so walking back
 * up the list does not ask again.
 */

import { Folder } from "lucide-react";
import { useEffect, useState } from "react";
import { formatBytes } from "@polaris/core";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { FileHit } from "@/lib/search/file-hits";
import { fileIconFor } from "@/app/(app)/drive/file-icons";
import { categoryOfExtension, extensionOf } from "@/app/(app)/drive/file-categories";
import { viewerKind } from "@/app/(app)/drive/viewer/kind";
import { thumbnailKind } from "@/lib/drive-thumbnail-kind";
import type { FileDetails } from "@/lib/search/file-details";
import { useDisplayFormat } from "@/components/display-format";
import { driveThumbnailUrls } from "@/app/(app)/drive/entry-thumbnail";
import { CodeSurface } from "@/components/code-surface";
import { languageForFile } from "@/lib/code-language";

const detailsCache = new Map<string, FileDetails>();
const MAX_CACHED = 100;

function cacheKey(file: FileHit): string {
    return `${file.connectionId}:${file.path}:${file.modifiedAt}:${file.size}`;
}

/** Read one file's details, the remembered answer first. */
function useFileDetails(file: FileHit): { details: FileDetails | null; failed: boolean } {
    const key = cacheKey(file);
    const [state, setState] = useState<{ key: string; details: FileDetails | null; failed: boolean }>(() => ({
        key,
        details: detailsCache.get(key) ?? null,
        failed: false
    }));
    useEffect(() => {
        const cached = detailsCache.get(key);
        if (cached) {
            setState({ key, details: cached, failed: false });
            return;
        }
        setState({ key, details: null, failed: false });
        const controller = new AbortController();
        // A short pause, so walking down the list with the arrow keys does not
        // read every file it passes.
        const timer = setTimeout(() => {
            const query = `c=${encodeURIComponent(file.connectionId)}&p=${encodeURIComponent(file.path)}`;
            fetch(`/api/search/files/details?${query}`, { cache: "no-store", signal: controller.signal })
                .then(async (response) => {
                    if (!response.ok) throw new Error(String(response.status));
                    const details = (await response.json()) as FileDetails;
                    if (detailsCache.size >= MAX_CACHED) {
                        const oldest = detailsCache.keys().next().value;
                        if (oldest !== undefined) detailsCache.delete(oldest);
                    }
                    detailsCache.set(key, details);
                    if (!controller.signal.aborted) setState({ key, details, failed: false });
                })
                .catch((caught: unknown) => {
                    if (caught instanceof DOMException && caught.name === "AbortError") return;
                    setState({ key, details: null, failed: true });
                });
        }, 120);
        return () => {
            clearTimeout(timer);
            controller.abort();
        };
    }, [key, file.connectionId, file.path]);
    return state.key === key ? { details: state.details, failed: state.failed } : { details: null, failed: false };
}

/** "1:02:03" or "4:05", the way a player shows a length. */
export function formatDuration(seconds: number): string {
    const whole = Math.max(0, Math.round(seconds));
    const h = Math.floor(whole / 3600);
    const m = Math.floor((whole % 3600) / 60);
    const s = whole % 60;
    const pad = (value: number) => String(value).padStart(2, "0");
    return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

function Fact({ label, value, title }: { label: string; value: string; title?: string }) {
    return (
        <div className="flex min-w-0 items-baseline justify-between gap-3 py-1">
            <dt className="shrink-0 text-xs text-muted-foreground">{label}</dt>
            <dd className="min-w-0 truncate text-end text-xs" title={title ?? value}>
                {value}
            </dd>
        </div>
    );
}

function Preview({ file, onDuration }: { file: FileHit; onDuration: (seconds: number) => void }) {
    const t = useTranslations("components");
    const [broken, setBroken] = useState(false);
    useEffect(() => setBroken(false), [file.connectionId, file.path]);
    if (file.kind === "dir") {
        return (
            <div className="flex h-36 items-center justify-center rounded-md border border-border bg-background">
                <Folder className="size-10 text-muted-foreground" aria-hidden="true" />
            </div>
        );
    }
    const urls = driveThumbnailUrls(file.connectionId, file.path, `${file.modifiedAt}-${file.size}`);
    const viewer = viewerKind(file.name);
    if (viewer === "video" || viewer === "audio") {
        const Media = viewer === "video" ? "video" : "audio";
        return (
            <div className="flex h-36 items-center justify-center overflow-hidden rounded-md border border-border bg-background">
                <Media
                    src={urls.video}
                    preload="metadata"
                    controls
                    muted
                    aria-label={t("search.files.preview", { name: file.name })}
                    className={viewer === "video" ? "max-h-full max-w-full" : "w-full px-2"}
                    onLoadedMetadata={(event) => {
                        const seconds = event.currentTarget.duration;
                        if (Number.isFinite(seconds)) onDuration(seconds);
                    }}
                />
            </div>
        );
    }
    if (thumbnailKind(file.name) && !broken) {
        return (
            <div className="flex h-36 items-center justify-center overflow-hidden rounded-md border border-border bg-background">
                {/* eslint-disable-next-line @next/next/no-img-element -- a private, already-sized thumbnail */}
                <img
                    src={urls.picture}
                    alt={t("search.files.preview", { name: file.name })}
                    className="max-h-full max-w-full object-contain"
                    onError={() => setBroken(true)}
                />
            </div>
        );
    }
    const { icon: Icon, className } = fileIconFor(file.name);
    return (
        <div className="flex h-36 items-center justify-center rounded-md border border-border bg-background">
            <Icon className={`size-10 ${className}`} aria-hidden="true" />
        </div>
    );
}

export function FileDetailPanel({ file }: { file: FileHit }) {
    const t = useTranslations("components");
    const format = useDisplayFormat();
    const { details, failed } = useFileDetails(file);
    const [duration, setDuration] = useState<{ path: string; seconds: number } | null>(null);
    const slash = file.path.lastIndexOf("/");
    const folder = slash > 0 ? file.path.slice(0, slash) : "";
    const location = folder ? `${file.connectionName} / ${folder}` : file.connectionName;
    const category = file.kind === "dir" ? "folder" : (categoryOfExtension(extensionOf(file.name)) ?? "file");
    const kindLabel = t(`search.files.kinds.${category}`);
    const extension = file.kind === "file" && file.name.includes(".") ? file.name.split(".").pop()!.toUpperCase() : "";
    const exif = details?.exif;
    const camera = [exif?.make, exif?.model].filter(Boolean).join(" ");
    const reads = file.kind === "file" && file.size !== "0";

    return (
        <aside
            aria-label={t("search.files.details", { name: file.name })}
            data-testid="search-file-details"
            className="flex min-w-0 flex-col gap-3 overflow-y-auto overscroll-contain p-3"
        >
            <Preview
                file={file}
                onDuration={(seconds) => setDuration({ path: file.path, seconds })}
            />
            <h3 className="min-w-0 truncate text-sm font-medium" title={file.name}>
                {file.name}
            </h3>
            {details?.excerpt ? (
                <CodeSurface
                    code={details.excerpt}
                    language={languageForFile(file.name)?.id ?? null}
                    ariaLabel={t("search.files.preview", { name: file.name })}
                    className="max-h-32 flex-none rounded-md border border-border bg-background"
                />
            ) : null}
            <dl className="divide-y divide-border">
                <Fact label={t("search.files.kind")} value={extension ? `${kindLabel} (${extension})` : kindLabel} />
                {file.kind === "file" ? <Fact label={t("search.files.size")} value={formatBytes(BigInt(file.size))} /> : null}
                <Fact label={t("search.files.location")} value={location} />
                <Fact label={t("search.files.created")} value={format.dateTime(file.createdAt)} />
                <Fact label={t("search.files.modified")} value={format.dateTime(file.modifiedAt)} />
                {duration && duration.path === file.path ? (
                    <Fact label={t("search.files.duration")} value={formatDuration(duration.seconds)} />
                ) : null}
                {details?.image ? (
                    <Fact
                        label={t("search.files.dimensions")}
                        value={t("search.files.pixels", { width: details.image.width, height: details.image.height })}
                    />
                ) : null}
                {camera ? <Fact label={t("search.files.camera")} value={camera} /> : null}
                {exif?.lens ? <Fact label={t("search.files.lens")} value={exif.lens} /> : null}
                {exif?.taken ? <Fact label={t("search.files.taken")} value={format.dateTime(exif.taken.replace(" ", "T"))} /> : null}
                {exif?.exposure || exif?.aperture || exif?.iso || exif?.focalLength ? (
                    <Fact
                        label={t("search.files.exposure")}
                        value={[exif.exposure, exif.aperture, exif.iso ? `ISO ${exif.iso}` : null, exif.focalLength]
                            .filter(Boolean)
                            .join("  ")}
                    />
                ) : null}
                {exif?.gps ? (
                    <Fact
                        label={t("search.files.position")}
                        value={`${exif.gps.latitude.toFixed(5)}, ${exif.gps.longitude.toFixed(5)}`}
                    />
                ) : details?.gpsHidden ? (
                    <Fact label={t("search.files.position")} value={t("search.files.positionHidden")} />
                ) : null}
            </dl>
            {reads && !details && !failed ? (
                <div className="flex flex-col gap-1.5" data-testid="search-file-details-loading" aria-hidden="true">
                    <span className="h-3 w-2/3 animate-pulse rounded bg-muted" />
                    <span className="h-3 w-1/2 animate-pulse rounded bg-muted" />
                </div>
            ) : null}
            {failed ? <p className="text-xs text-muted-foreground">{t("search.files.detailsFailed")}</p> : null}
        </aside>
    );
}
