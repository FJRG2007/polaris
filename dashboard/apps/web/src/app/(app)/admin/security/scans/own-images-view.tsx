"use client";

/**
 * Polaris's own images, one row each with the newest scan's counts; a row
 * opens its findings, and "Scan again" queues that image. A link with
 * `?scan=<id>` (an alert's) opens that image's findings straight away.
 */

import * as actions from "./actions";
import { Loader2, Package } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { useLiveRead } from "@/components/use-live-resource";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Button, Card, CardBody, cn, EmptyState, settingType, Skeleton } from "@polaris/ui";
import type { ImageFindingRow, OwnImage } from "@/lib/security/image-findings";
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

export function OwnImagesView() {
    const t = useTranslations("imageScans");
    const admin = useTranslations("admin");
    const linked = useSearchParams()?.get("scan") ?? null;
    const [busy, setBusy] = useState(false);
    const [open, setOpen] = useState<string | null>(null);
    const [findings, setFindings] = useState<Findings | null>(null);
    const [pending, setPending] = useState<string | null>(null);
    const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);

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
        setFindings(
            "error" in result
                ? { scanId, rows: [], failed: true }
                : { scanId, rows: result.findings, failed: false }
        );
    }, []);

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
                {message && (
                    <p
                        className={cn(settingType.small, message.error ? "text-danger-ink" : "text-muted-foreground")}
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
                                                  title={[image.server, ...image.users].filter(Boolean).join(", ")}
                                              >
                                                  {image.server ? `${t("onServer", { server: image.server })} - ` : null}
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
                                                      pending === rowKey(image) || scanBusy(image.scan)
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
