"use client";

/** A question's picture in a frame of fixed height, so the answers under it do
 *  not move when it arrives or fails to. */

import { useState } from "react";
import { cn } from "@polaris/ui";
import { useArcadeT } from "../i18n";
import { ImageOff } from "lucide-react";

export function QuestionImage({ src }: { src: string }) {
    const t = useArcadeT();
    const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
    return (
        <div
            aria-busy={state === "loading"}
            className={cn(
                "flex h-64 w-full max-w-lg items-center justify-center rounded-md",
                state !== "ready" && "bg-muted",
                state === "loading" && "animate-pulse motion-reduce:animate-none"
            )}
        >
            {state === "failed" ? (
                <span
                    role="img"
                    aria-label={t("party.imageMissing")}
                    title={t("party.imageMissing")}
                    className="text-muted-foreground"
                >
                    <ImageOff className="h-8 w-8" aria-hidden />
                </span>
            ) : (
                <img
                    src={src}
                    alt=""
                    onLoad={() => setState("ready")}
                    onError={() => setState("failed")}
                    className="h-full w-full rounded-md object-contain"
                />
            )}
        </div>
    );
}
