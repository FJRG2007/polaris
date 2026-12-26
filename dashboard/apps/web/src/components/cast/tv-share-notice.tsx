"use client";

/** The words and buttons of the sharing bar, under the words its wrapper hands down. */

import { Button } from "@polaris/ui";
import { MonitorUp, X } from "lucide-react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { stopTvShare, type TvShare } from "./tv-screen-share";

export function TvShareNotice({ share }: { share: TvShare }) {
    const t = useTranslations("cast");
    const text = share.reason
        ? t(`tv.reason.${share.reason}`, { device: share.device })
        : (share.error ??
          t(`tv.share.${share.phase === "stopped" ? "sharing" : share.phase}`, {
              device: share.device
          }));
    const stopped = share.phase === "stopped";
    return (
        <div
            role="status"
            className="fixed bottom-4 start-1/2 z-50 flex w-max max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-3 rounded-lg border border-border bg-background px-3 py-2 text-sm shadow-lg rtl:translate-x-1/2"
        >
            <MonitorUp className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            <span className="min-w-0 break-words">{text}</span>
            {stopped ? (
                <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    aria-label={t("tv.share.dismiss")}
                    title={t("tv.share.dismiss")}
                    onClick={stopTvShare}
                >
                    <X className="size-4" />
                </Button>
            ) : (
                <Button type="button" size="sm" variant="danger" onClick={stopTvShare}>
                    {t("tv.share.stop")}
                </Button>
            )}
        </div>
    );
}
