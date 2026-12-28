"use client";

/**
 * "Share to a TV" in the top bar, the way a browser offers Cast from its menu:
 * this screen, or a file, on any of the account's Polaris TVs, from anywhere in
 * Polaris. Drawn only for somebody who has one; the list is the last one known,
 * checked again in the background.
 */

import { Cast } from "lucide-react";
import { useEffect, useState } from "react";
import { TV_PREFIX } from "@/lib/tv/show/media";
import { TvShowButtons } from "./tv-show-buttons";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { readSnapshot, writeSnapshot } from "@/lib/snapshot-cache";
import { ClientMessages } from "@/components/i18n/client-namespaces";
import { Popover, PopoverContent, PopoverTrigger, cn, settingType } from "@polaris/ui";

interface OwnTv {
    readonly keyId: string;
    readonly name: string;
}

const KEY = "header-cast:tvs";
const KEPT_MS = 5 * 60_000;

async function ownTvs(): Promise<OwnTv[] | null> {
    const response = await fetch("/api/cast/devices?only=polaris");
    if (!response.ok) return null;
    const { devices } = (await response.json()) as {
        devices: { id: string; name: string; transport: string | null }[];
    };
    return devices
        .filter((one) => one.transport === "polaris" && one.id.startsWith(TV_PREFIX))
        .map((one) => ({ keyId: one.id.slice(TV_PREFIX.length), name: one.name }));
}

function HeaderCast({ tvs }: { tvs: readonly OwnTv[] }) {
    const t = useTranslations("cast");
    const [open, setOpen] = useState(false);
    return (
        <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
                <button
                    type="button"
                    aria-label={t("header.label")}
                    className={cn(
                        "relative grid size-8 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground",
                        open && "bg-muted text-foreground"
                    )}
                >
                    <Cast className="size-4" />
                </button>
            </PopoverTrigger>
            <PopoverContent
                align="end"
                className="flex w-96 max-w-[calc(100vw-2rem)] flex-col gap-3 p-3"
            >
                <p className={cn(settingType.title, "min-w-0 truncate font-medium")}>{t("header.heading")}</p>
                {tvs.map((tv) => (
                    <div key={tv.keyId} className="flex min-w-0 flex-col gap-1.5">
                        <p className={cn(settingType.small, "min-w-0 truncate text-muted-foreground")} title={tv.name}>
                            {tv.name}
                        </p>
                        <TvShowButtons keyId={tv.keyId} name={tv.name} />
                    </div>
                ))}
            </PopoverContent>
        </Popover>
    );
}

export function HeaderCastButton() {
    const [tvs, setTvs] = useState<readonly OwnTv[]>([]);
    useEffect(() => {
        let live = true;
        const kept = readSnapshot<OwnTv[]>(KEY, KEPT_MS);
        if (kept) setTvs(kept.value);
        ownTvs()
            .then((found) => {
                if (!live || !found) return;
                writeSnapshot(KEY, found);
                setTvs(found);
            })
            .catch(() => undefined);
        return () => {
            live = false;
        };
    }, []);
    if (tvs.length === 0) return null;
    return (
        <ClientMessages namespaces={["cast"]} fallback={null}>
            <HeaderCast tvs={tvs} />
        </ClientMessages>
    );
}
