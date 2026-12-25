"use client";

/** "Play on ..." for whatever Polaris is playing: the button over a player. */

import { useState } from "react";
import { Cast } from "lucide-react";
import { CastPanel } from "./cast-panel";
import type { CastSource } from "@/lib/cast/grant";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Button, Popover, PopoverContent, PopoverTrigger, cn } from "@polaris/ui";

export function CastButton({
    source,
    title,
    className
}: {
    source: CastSource;
    title: string;
    className?: string;
}) {
    const t = useTranslations("cast");
    const [open, setOpen] = useState(false);
    return (
        <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
                <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={t("button.label")}
                    title={t("button.title")}
                    className={cn(
                        "size-8 rounded-full bg-background/80 text-foreground hover:bg-background",
                        className
                    )}
                >
                    <Cast className="size-4" />
                </Button>
            </PopoverTrigger>
            <PopoverContent
                align="start"
                className="flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-3 p-3"
            >
                <CastPanel source={source} title={title} />
            </PopoverContent>
        </Popover>
    );
}
