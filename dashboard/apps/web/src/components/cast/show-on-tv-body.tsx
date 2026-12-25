"use client";

/** What "Show on TV" draws, under the words its wrapper hands down. */

import type { CastSource } from "@/lib/cast/grant";
import type { ShowMedia } from "@/lib/tv/show/shows";
import { CastPanel, type CastSession } from "./cast-panel";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@polaris/ui";

export interface ShowOnTvProps {
    title: string;
    source: CastSource | null;
    media?: ShowMedia;
    session?: CastSession | null;
    onClose: () => void;
}

export function Shown({ title, source, media, session, onClose }: ShowOnTvProps) {
    const t = useTranslations("cast");
    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent className="max-w-sm">
                <DialogHeader>
                    <DialogTitle>{t("tv.dialog.title")}</DialogTitle>
                </DialogHeader>
                <div className="flex min-w-0 flex-col gap-3">
                    <CastPanel
                        source={source}
                        media={media}
                        title={title}
                        initial={session ?? null}
                        resume={false}
                    />
                </div>
            </DialogContent>
        </Dialog>
    );
}
