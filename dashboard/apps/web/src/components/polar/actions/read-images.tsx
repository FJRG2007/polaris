"use client";

/**
 * Small pictures of the images the agent read, read from the session's files.
 * One that cannot be read (the file moved, the machine is asleep or gone)
 * leaves no trace: the step's own line still names it.
 */

import { useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";

export function ReadImages({
    sessionId,
    paths
}: {
    sessionId: string;
    paths: readonly string[];
}) {
    const t = useTranslations("polar");
    const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
    const shown = paths.filter((path) => !gone.has(path));
    if (shown.length === 0) return null;
    return (
        <ul className="flex min-w-0 flex-wrap gap-2 px-6 py-1">
            {shown.map((path) => {
                const name = path.slice(path.lastIndexOf("/") + 1);
                // `thumb` never wakes a sleeping machine.
                const query = new URLSearchParams({ sessionId, path, thumb: "1" });
                const source = `/api/agents/sessions/raw?${query.toString()}`;
                return (
                    <li key={path}>
                        <a
                            href={source}
                            target="_blank"
                            rel="noreferrer"
                            aria-label={t("code.openPicture", { name })}
                            className="block rounded-md border border-border bg-muted focus-visible:outline-2 focus-visible:outline-ring"
                        >
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                                src={source}
                                alt={name}
                                loading="lazy"
                                decoding="async"
                                onError={() => setGone((now) => new Set(now).add(path))}
                                className="size-16 rounded-md object-cover"
                            />
                        </a>
                    </li>
                );
            })}
        </ul>
    );
}
