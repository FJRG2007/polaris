"use client";

/** The inside of "Share to a TV" in the top bar (`header-cast-button`). */

import { Cast } from "lucide-react";
import { useState } from "react";
import { Popover, PopoverContent, PopoverTrigger, cn, settingType } from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { TvShowButtons } from "./tv-show-buttons";

export interface OwnTv {
    readonly keyId: string;
    readonly name: string;
}

export function HeaderCast({ tvs }: { tvs: readonly OwnTv[] }) {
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
