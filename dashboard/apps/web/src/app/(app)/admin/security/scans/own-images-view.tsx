"use client";

/**
 * Polaris's own images, one row each with the newest scan's counts; a row
 * opens its findings, and "Scan again" queues that image. A link with
 * `?scan=<id>` (an alert's) opens that image's findings straight away.
 * Each image, or all of them, exports as Markdown, JSON or CSV with the
 * filters set on the findings.
 */

import * as actions from "./actions";
import { useSearchParams } from "next/navigation";
import { downloadBytes } from "@/lib/download";
import { Download, Loader2, Package } from "lucide-react";
import { copyText } from "@/lib/context-menu/editing";
import { useCallback, useEffect, useRef, useState } from "react";
import { useLiveRead } from "@/components/use-live-resource";
import { useTranslations } from "@/components/i18n/i18n-provider";
import * as scanExport from "@/lib/security/image-scan-export";
import type { ImageFindingRow, OwnImage } from "@/lib/security/image-findings";
import {
    Button,
    Card,
    CardBody,
    cn,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
    EmptyState,
    settingType,
    Skeleton,
    type FindingFilters
} from "@polaris/ui";
import {
    ImageScanFindings,
    imageScanErrorKey,
    ScanWhen,
    scanBusy,
    SeverityCounts
} from "@/components/security/image-scan";

type Findings = { scanId: string; rows: ImageFindingRow[] | null; failed: boolean };

/** One row per image per server: the same reference on two servers is two
 *  images to keep up to date. */
function rowKey(image: OwnImage): string {
    return `${image.server ?? ""}|${image.ref}`;
}

type ExportFormat = "markdown" | "json" | "csv";

/** Findings read at once for "Export all": a few, not one per image at once. */
const EXPORT_READS = 4;

/** The Export button and its three ways out. */
function ExportMenu({
    label,
    text,
    busy,
    onExport
}: {
    label: string;
    text?: string;
    busy: boolean;
    onExport: (format: ExportFormat) => void;
}) {
    const t = useTranslations("imageScans");
    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <Button size="xs" variant="ghost" disabled={busy} aria-label={label} title={label}>
                    {busy ? (
                        <Loader2 className="size-3 animate-spin" aria-hidden />
                    ) : (
                        <Download className="size-3" aria-hidden />
                    )}
                    {text ?? t("export.button")}
                </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => onExport("markdown")}>
                    {t("export.markdown")}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => onExport("json")}>
                    {t("export.json")}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => onExport("csv")}>
                    {t("export.csv")}
                </DropdownMenuItem>
            </DropdownMenuContent>
        </DropdownMenu>
    );
}

export function OwnImagesView() {
    const t = useTranslations("imageScans");
    const admin = useTranslations("admin");
    const linked = useSearchParams()?.get("scan") ?? null;
    const [busy, setBusy] = useState(false);
    const [open, setOpen] = useState<string | null>(null);
    const [findings, setFindings] = useState<Findings | null>(null);
    const [pending, setPending] = useState<string | null>(null);
    const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
    // One set of filters for every image's findings, so an export of all of
    // them keeps what the reader narrowed the one they looked at to.
    const [filters, setFilters] = useState<FindingFilters>(scanExport.NO_FILTERS);
    const [exportBusy, setExportBusy] = useState<string | null>(null);
    // Findings already read, by scan: a finished scan's findings never change.
    const kept = useRef(new Map<string, ImageFindingRow[]>());

    // Read through the shared live read, so two admin tabs on this list ask
    // once between them while a scan is running, and a revisit paints the rows
    // it showed last straight away.
    const read = useCallback(async () => {
        const result = await actions.ownImagesAction().catch(() => ({ error: "failed" }) as const);
        if ("error" in result) throw new Error("failed");
        return result.images;
    }, []);
    const live = useLiveRead({
        load: read,
        cacheKey: "admin-own-images",
        intervalMs: 8000,
        // Polled only while a scan is waiting or running, as before.
        paused: !busy
    });
    // A kept copy whose first read failed is a failed first read: the screen
    // renders what it rendered before there was a kept copy at all.
    const images = live.firstFailed ? null : live.data;
    const failed = live.error !== null || live.firstFailed;
    const load = live.refresh;

    const readFindings = useCallback(async (scanId: string) => {
        setFindings({ scanId, rows: null, failed: false });
        const result = await actions
            .ownImageFindingsAction(scanId)
            .catch(() => ({ error: "failed" }) as const);
        if (!("error" in result)) kept.current.set(scanId, result.findings);
        setFindings(
            "error" in result
                ? { scanId, rows: [], failed: true }
                : { scanId, rows: result.findings, failed: false }
        );
    }, []);

    /** An image's findings for an export: kept, or read now; null when the
     *  scan has not finished or the read failed. */
    const findingsOf = useCallback(async (image: OwnImage): Promise<ImageFindingRow[] | null> => {
        if (image.scan.state !== "done") return null;
        const known = kept.current.get(image.scan.id);
        if (known) return known;
        const result = await actions
            .ownImageFindingsAction(image.scan.id)
            .catch(() => ({ error: "failed" }) as const);
        if ("error" in result) return null;
        kept.current.set(image.scan.id, result.findings);
        return result.findings;
    }, []);

    const gather = useCallback(
        async (list: readonly OwnImage[]): Promise<scanExport.ExportedImage[]> => {
            const out: scanExport.ExportedImage[] = new Array(list.length);
            let next = 0;
            const worker = async () => {
                while (next < list.length) {
                    const index = next++;
                    const image = list[index]!;
                    out[index] = {
                        ref: image.ref,
                        server: image.server,
                        users: image.users,
                        scan: image.scan,
                        findings: await findingsOf(image)
                    };
                }
            };
            await Promise.all(Array.from({ length: Math.min(EXPORT_READS, list.length) }, worker));
            return out;
        },
        [findingsOf]
    );

    // The image an alert linked to opens once the list has arrived, also when
    // a newer scan of it has replaced the linked one since.
    const [linkedRef, setLinkedRef] = useState<{ scan: string; ref: string | null } | null>(null);
    useEffect(() => {
        if (!images || !linked || linkedRef?.scan === linked) return;
        const image = images.find((row) => row.scan.id === linked);
        if (image) return setLinkedRef({ scan: linked, ref: image.ref });
        let cancelled = false;
        void actions
            .ownScanRefAction(linked)
            .catch(() => ({ error: "failed" }) as const)
            .then((result) => {
                if (!cancelled)
                    setLinkedRef({ scan: linked, ref: "ref" in result ? result.ref : null });
            });
        return () => {
            cancelled = true;
        };
    }, [images, linked, linkedRef]);
    // Opened once per link; later reloads of the list keep what the reader chose.
    useEffect(() => {
        const image = linkedRef?.ref ? images?.find((row) => row.ref === linkedRef.ref) : null;
        if (!image) return;
        setOpen(rowKey(image));
        if (image.scan.state === "done") void readFindings(image.scan.id);
    }, [linkedRef, readFindings]);

    const scanning = images?.some((image) => scanBusy(image.scan)) ?? false;
    useEffect(() => {
        setBusy(scanning);
    }, [scanning]);

    async function scanAgain(image: OwnImage) {
        setPending(rowKey(image));
        setMessage(null);
        const result = await actions
            .scanOwnImageAction(image.scan.id)
            .catch(() => ({ error: "failed" }) as const);
        setPending(null);
        if ("error" in result) {
            setMessage({ text: t(imageScanErrorKey(result.error) as never), error: true });
            return;
        }
        setMessage({ text: t("queued"), error: false });
        load();
    }

    async function runExport(scope: OwnImage | null, format: ExportFormat) {
        const list = scope ? [scope] : (images ?? []);
        if (list.length === 0) return;
        setExportBusy(scope ? rowKey(scope) : "all");
        setMessage(null);
        const now = new Date();
        const shown = { ...filters };
        const gathered = gather(list);
        try {
            if (format === "markdown") {
                const labels: scanExport.ExportLabels = {
                    title: t("export.title"),
                    exportedAt: (when) => t("export.exportedAt", { when }),
                    filters: (names) => t("export.filters", { list: names }),
                    noFilters: t("export.noFilters"),
                    fixedOnly: t("fixedOnly"),
                    severityName: (severity) => t(`level.${severity}` as never),
                    onServer: (server) => t("onServer", { server }),
                    vulnerability: t("vulnerability"),
                    severity: t("severity"),
                    package: t("package"),
                    installed: t("export.installed"),
                    fix: t("fix"),
                    noFix: t("noFix"),
                    clean: t("clean"),
                    noMatch: t("noMatch"),
                    unavailable: t("export.unavailable")
                };
                // Handed over as a promise, so the copy keeps the click that
                // asked for it while the findings are still being read.
                const copied = await copyText(
                    gathered.then((rows) => scanExport.scanMarkdown(rows, shown, labels, now))
                );
                if (!copied) return setMessage({ text: t("export.copyFailed"), error: true });
            } else {
                const rows = await gathered;
                const body =
                    format === "json"
                        ? scanExport.scanJson(rows, shown, now)
                        : scanExport.scanCsv(rows, shown);
                downloadBytes(
                    new Blob([body], {
                        type: format === "json" ? "application/json" : "text/csv;charset=utf-8"
                    }),
                    scanExport.exportFileName(scope?.ref ?? null, shown, now, format)
                );
            }
            const rows = await gathered;
            const missing = rows.some((row) => row.scan.state === "done" && row.findings === null);
            setMessage(
                missing
                    ? { text: t("export.partial"), error: true }
                    : {
                          text: t(format === "markdown" ? "export.copied" : "export.saved"),
                          error: false
                      }
            );
        } catch {
            setMessage({ text: t("errors.failed"), error: true });
        } finally {
            setExportBusy(null);
        }
    }

    function toggle(image: OwnImage) {
        if (open === rowKey(image)) return setOpen(null);
        setOpen(rowKey(image));
        if (image.scan.state === "done") void readFindings(image.scan.id);
    }

    if (failed && !images) {
        return (
            <EmptyState
                icon={<Package />}
                title={t("failed")}
                action={<Button onClick={() => void load()}>{t("tryAgain")}</Button>}
            />
        );
    }
    if (images && images.length === 0) {
        return (
            <EmptyState
                icon={<Package />}
                title={admin("images.emptyTitle")}
                description={admin("images.emptyBody")}
            />
        );
    }

    return (
        <Card>
            <CardBody className="flex flex-col gap-1">
                {images && images.some((image) => image.scan.state === "done") ? (
                    <div className="flex justify-end">
                        <ExportMenu
                            label={t("export.allLabel")}
                            text={t("export.all")}
                            busy={exportBusy === "all"}
                            onExport={(format) => void runExport(null, format)}
                        />
                    </div>
                ) : null}
                {message && (
                    <p
                        className={cn(
                            settingType.small,
                            message.error ? "text-danger-ink" : "text-muted-foreground"
                        )}
                        role="status"
                    >
                        {message.text}
                    </p>
                )}
                <ul className="flex flex-col">
                    {images === null
                        ? [0, 1, 2].map((row) => (
                              <li
                                  key={row}
                                  className="flex items-center gap-3 border-t border-border py-2 first:border-t-0"
                              >
                                  <Skeleton className="h-4 w-56 max-w-full" />
                                  <Skeleton className="ms-auto h-6 w-20" />
                              </li>
                          ))
                        : images.map((image) => {
                              const expanded = open === rowKey(image);
                              const shown = findings?.scanId === image.scan.id ? findings : null;
                              return (
                                  <li
                                      key={rowKey(image)}
                                      className="flex flex-col gap-2 border-t border-border py-2 first:border-t-0"
                                  >
                                      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                                          <div className="min-w-0 flex-[1_1_16rem]">
                                              <span
                                                  className="block truncate font-mono text-sm font-medium"
                                                  title={
                                                      image.imageId
                                                          ? `${image.ref}\n${image.imageId}`
                                                          : image.ref
                                                  }
                                              >
                                                  {image.ref}
                                              </span>
                                              <span
                                                  className={cn(settingType.hint, "block truncate")}
                                                  title={[image.server, ...image.users]
                                                      .filter(Boolean)
                                                      .join(", ")}
                                              >
                                                  {image.server
                                                      ? `${t("onServer", { server: image.server })} - `
                                                      : null}
                                                  {image.users.length > 0
                                                      ? `${image.users.join(", ")} - `
                                                      : null}
                                                  <ScanWhen scan={image.scan} />
                                              </span>
                                          </div>
                                          {image.scan.state === "done" && (
                                              <SeverityCounts scan={image.scan} />
                                          )}
                                          <div className="ms-auto flex shrink-0 items-center gap-1">
                                              {image.scan.state === "done" && (
                                                  <ExportMenu
                                                      label={t("export.imageLabel", {
                                                          image: image.ref
                                                      })}
                                                      busy={exportBusy === rowKey(image)}
                                                      onExport={(format) =>
                                                          void runExport(image, format)
                                                      }
                                                  />
                                              )}
                                              <Button
                                                  size="xs"
                                                  variant="ghost"
                                                  aria-expanded={expanded}
                                                  onClick={() => toggle(image)}
                                              >
                                                  {expanded ? t("hide") : t("details")}
                                              </Button>
                                              <Button
                                                  size="xs"
                                                  variant="outline"
                                                  disabled={
                                                      pending === rowKey(image) ||
                                                      scanBusy(image.scan)
                                                  }
                                                  onClick={() => void scanAgain(image)}
                                              >
                                                  {pending === rowKey(image) && (
                                                      <Loader2
                                                          className="size-3 animate-spin"
                                                          aria-hidden
                                                      />
                                                  )}
                                                  {t("scanAgain")}
                                              </Button>
                                          </div>
                                      </div>
                                      {expanded && (
                                          <ImageScanFindings
                                              scan={image.scan}
                                              findings={shown?.rows ?? null}
                                              failed={shown?.failed ?? false}
                                              onRetry={() => void readFindings(image.scan.id)}
                                              filters={filters}
                                              onFiltersChange={setFilters}
                                          />
                                      )}
                                  </li>
                              );
                          })}
                </ul>
            </CardBody>
        </Card>
    );
}
