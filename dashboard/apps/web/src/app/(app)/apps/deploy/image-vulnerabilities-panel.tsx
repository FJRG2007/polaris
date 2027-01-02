"use client";

/**
 * What the scans found in the image a service runs now: the counts, when it
 * was scanned, every finding with its fix, and "Scan now" for whoever may
 * deploy it. Polls while a scan is waiting or running; a failed read offers to
 * try again.
 */

import { Button } from "@polaris/ui";
import { Loader2 } from "lucide-react";
import { useProjectCan } from "./access-context";
import { useCallback, useEffect, useState } from "react";
import { useLiveRead } from "@/components/use-live-resource";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { ImageFindingRow, ImageScanView } from "@/lib/security/image-findings";
import { scanServiceImageAction, serviceImageFindingsAction } from "./image-scan-actions";
import {
    ImageScanFindings,
    imageScanErrorKey,
    ScanWhen,
    scanBusy,
    SeverityCounts
} from "@/components/security/image-scan";

type Loaded =
    | { status: "loading" }
    | { status: "failed" }
    | {
          status: "ready";
          image: string | null;
          scan: ImageScanView | null;
          /** The last scan that finished, while the newest one has not. Absent from a
           *  copy kept by an older version. */
          earlier?: ImageScanView | null;
          findings: ImageFindingRow[];
      };

export function ImageVulnerabilitiesPanel({ applicationId }: { applicationId: string }) {
    const t = useTranslations("imageScans");
    const can = useProjectCan();
    const [busy, setBusy] = useState(false);
    const [pending, setPending] = useState(false);
    const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);

    // Read through the shared live read, so two tabs on this service ask once
    // between them while a scan is running, and a tab that comes back to it
    // paints the last findings it showed straight away.
    const load = useCallback(async () => {
        const result = await serviceImageFindingsAction(applicationId).catch(
            () => ({ error: "failed" }) as const
        );
        if ("error" in result) throw new Error("failed");
        return result;
    }, [applicationId]);
    const live = useLiveRead({
        load,
        cacheKey: `deploy-image-findings:${applicationId}`,
        intervalMs: 8000,
        // Polled only while a scan is waiting or running, as before.
        paused: !busy
    });
    // A failed read over findings already on screen keeps them; a retry over
    // nothing shows the skeleton again until it answers.
    // A kept copy whose first read failed is a failed first read: the panel
    // renders what it rendered before there was a kept copy at all.
    const loaded: Loaded =
        live.data && !live.firstFailed
            ? { status: "ready", ...live.data }
            : (live.error !== null || live.firstFailed) && !live.refreshing
              ? { status: "failed" }
              : { status: "loading" };
    const read = live.refresh;

    const scan = loaded.status === "ready" ? loaded.scan : null;
    const earlier = (loaded.status === "ready" && loaded.earlier) || null;
    const finished = scan?.state === "done" ? scan : earlier;
    const scanning = scanBusy(scan);
    useEffect(() => {
        setBusy(scanning);
    }, [scanning]);

    async function scanNow() {
        setPending(true);
        setMessage(null);
        const result = await scanServiceImageAction(applicationId).catch(
            () => ({ error: "failed" }) as const
        );
        setPending(false);
        if ("error" in result) {
            setMessage({ text: t(imageScanErrorKey(result.error) as never), error: true });
            return;
        }
        setMessage({ text: t("queued"), error: false });
        read();
    }

    const image = loaded.status === "ready" ? loaded.image : null;
    const mayScan = can("deploy.run");
    return (
        <section className="flex flex-col gap-2" aria-label={t("title")}>
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    {t("title")}
                </h3>
                {image && (
                    <span
                        className="min-w-0 flex-[1_1_16rem] truncate font-mono text-xs text-muted-foreground"
                        title={image}
                    >
                        {image}
                    </span>
                )}
                {loaded.status === "ready" && (
                    <Button
                        size="xs"
                        variant="outline"
                        className="ms-auto shrink-0"
                        disabled={!mayScan || pending || scanning || !image}
                        title={
                            !mayScan ? t("noScanRight") : !image ? t("notRunningHint") : undefined
                        }
                        onClick={() => void scanNow()}
                    >
                        {pending && <Loader2 className="size-3 animate-spin" aria-hidden />}
                        {scan ? t("scanAgain") : t("scanNow")}
                    </Button>
                )}
            </div>
            {finished && (
                <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <SeverityCounts scan={finished} />
                    <span>
                        <ScanWhen scan={finished} />
                    </span>
                </div>
            )}
            {message && (
                <p
                    className={`text-xs ${message.error ? "text-danger-ink" : "text-muted-foreground"}`}
                    role="status"
                >
                    {message.text}
                </p>
            )}
            {earlier && (
                // How the newest scan stands, over what the one before it found.
                <ImageScanFindings scan={scan} findings={null} />
            )}
            {earlier && <p className="text-xs text-muted-foreground">{t("earlier")}</p>}
            <ImageScanFindings
                scan={finished ?? scan}
                findings={loaded.status === "ready" ? loaded.findings : null}
                failed={loaded.status === "failed"}
                loading={loaded.status === "loading"}
                onRetry={() => void read()}
                notYet={image ? t("notYet") : t("notRunningHint")}
            />
        </section>
    );
}
