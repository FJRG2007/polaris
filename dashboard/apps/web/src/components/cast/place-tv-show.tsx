"use client";

/**
 * "Share screen" and "Show a file" on a television of Places, when that
 * television runs the account's Polaris TV: the same two buttons as its row
 * under Account, TV. Otherwise the way to put Polaris TV on it.
 *
 * Drawn by Places through the host (`hostUi.tvShow`), which loads it when it is
 * first drawn.
 */

import Link from "next/link";
import { useEffect, useState } from "react";
import { Skeleton, settingType } from "@polaris/ui";
import { readSnapshot, writeSnapshot } from "@/lib/snapshot-cache";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { ClientMessages } from "@/components/i18n/client-namespaces";
import { TvShowButtons } from "@/app/(app)/account/tv/tv-show-buttons";
import type { PlaceTv } from "@/lib/tv/show/place-tv";
import { placeTvAction } from "./place-tv-actions";

/** A TV keeps its address for days; a minute-old answer is drawn at once and checked. */
const KEPT_MS = 60_000;

export function PlaceTvShow({ deviceId }: { deviceId: string }) {
    return (
        <ClientMessages namespaces={["cast"]} fallback={<Skeleton className="h-8 w-56" />}>
            <PlaceTvButtons deviceId={deviceId} />
        </ClientMessages>
    );
}

function PlaceTvButtons({ deviceId }: { deviceId: string }) {
    const t = useTranslations("cast");
    const key = `place-tv:${deviceId}`;
    // Undefined while nothing is known yet: the first paint and the server agree.
    const [tv, setTv] = useState<PlaceTv | null | undefined>(undefined);
    useEffect(() => {
        let live = true;
        const kept = readSnapshot<PlaceTv | null>(key, KEPT_MS);
        if (kept) setTv(kept.value);
        placeTvAction({ device: deviceId })
            .then((answer) => {
                if (!live || "busy" in answer) return;
                writeSnapshot(key, answer.tv);
                setTv(answer.tv);
            })
            .catch(() => {
                if (live && !kept) setTv(null);
            });
        return () => {
            live = false;
        };
    }, [deviceId, key]);

    if (tv === undefined) return <Skeleton className="h-8 w-56" aria-busy="true" />;
    if (tv) return <TvShowButtons keyId={tv.keyId} name={tv.name} />;
    return (
        <p className={settingType.hint}>
            {t("tv.place.none")}{" "}
            <Link href="/account/downloads" className="underline underline-offset-2">
                {t("tv.place.install")}
            </Link>
        </p>
    );
}
