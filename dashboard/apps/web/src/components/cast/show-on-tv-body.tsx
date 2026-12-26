"use client";

/** What "Show on TV" draws, under the words its wrapper hands down. */

import dynamic from "next/dynamic";
import { useState } from "react";
import type { ShowableSource } from "@/lib/tv/show/media";
import type { ShowMedia } from "@/lib/tv/show/shows";
import { CastPanel, type CastSession } from "./cast-panel";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@polaris/ui";

export interface ShowOnTvProps {
    title: string;
    source: ShowableSource | null;
    media?: ShowMedia;
    session?: CastSession | null;
    onClose: () => void;
}

/** Slides and their drawing, fetched only once somebody presents. */
const TvPresenter = dynamic(async () => (await import("./tv-presenter")).TvPresenter, { ssr: false });

export function Shown({ title, source, media, session, onClose }: ShowOnTvProps) {
    const t = useTranslations("cast");
    const [presenting, setPresenting] = useState<CastSession | null>(null);
    // In place of the dialog, which would otherwise hold the focus and the keys.
    if (presenting) return <TvPresenter session={presenting} onClose={onClose} />;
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
                        onPresent={setPresenting}
                    />
                </div>
            </DialogContent>
        </Dialog>
    );
}
