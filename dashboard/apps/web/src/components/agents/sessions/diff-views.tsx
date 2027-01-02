"use client";

/**
 * The ways a session's diff is drawn beyond the painted block: wrapped lines,
 * an image before and after, and one section of the all-files view.
 */

import * as ui from "@polaris/ui";
import { useEffect, useRef, useState } from "react";
import { CodeSurface } from "@/components/code-surface";
import { useTranslations } from "@/components/i18n/i18n-provider";

/** A diff, painted as a code block or with its long lines wrapped. */
export function DiffText({ text, wrap, label }: { text: string; wrap: boolean; label: string }) {
    const code = text.replace(/\n$/, "");
    if (!wrap) return <CodeSurface code={code} language="diff" ariaLabel={label} />;
    return (
        <pre
            aria-label={label}
            tabIndex={0}
            className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain whitespace-pre-wrap p-4 font-mono text-xs leading-relaxed [overflow-wrap:anywhere]"
        >
            {code.split("\n").map((line, index) => (
                <div
                    key={index}
                    className={ui.cn(
                        line.startsWith("@@") && "text-muted-foreground",
                        line.startsWith("+") && "text-success",
                        line.startsWith("-") && "text-danger"
                    )}
                >
                    {line || " "}
                </div>
            ))}
        </pre>
    );
}

/** An image as it was where the comparison starts, beside how it is now. */
export function ImageDiff({
    sessionId,
    path,
    compare,
    version
}: {
    sessionId: string;
    path: string;
    compare: string;
    /** Moves when the file may have changed, so the image is read again. */
    version: number;
}) {
    const t = useTranslations("agents");
    const query = new URLSearchParams({ sessionId, path });
    const now = `/api/agents/sessions/raw?${query}&at=${version}`;
    query.set("version", "base");
    if (compare) query.set("compare", compare);
    const before = `/api/agents/sessions/raw?${query}&at=${version}`;
    return (
        <div className="grid min-h-0 grid-cols-1 gap-3 overflow-auto overscroll-contain p-3 sm:grid-cols-2">
            <Side key={before} src={before} label={t("session.changes.before")} />
            <Side key={now} src={now} label={t("session.changes.after")} />
        </div>
    );
}

function Side({ src, label }: { src: string; label: string }) {
    const t = useTranslations("agents");
    const [state, setState] = useState<"loading" | "shown" | "none">("loading");
    return (
        <figure className="flex min-w-0 flex-col gap-1">
            <figcaption className="text-xs text-muted-foreground">{label}</figcaption>
            {state === "none" ? (
                <p className="text-sm text-muted-foreground">{t("session.changes.noImage")}</p>
            ) : (
                <>
                    {state === "loading" ? <ui.Skeleton className="h-32 w-full" /> : null}
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                        src={src}
                        alt={label}
                        onLoad={() => setState("shown")}
                        onError={() => setState("none")}
                        className={ui.cn(
                            "max-h-96 max-w-full self-start rounded-md border border-border object-contain",
                            state === "loading" && "h-0 opacity-0"
                        )}
                    />
                </>
            )}
        </figure>
    );
}

/**
 * One file of the all-files view. It asks for its diff only once it comes into
 * sight, so a session that touched two hundred files is not two hundred reads.
 */
export function LazySection({
    id,
    wanted,
    read,
    children
}: {
    id: string;
    /** Whether its diff is missing or older than the list. */
    wanted: boolean;
    read: () => void;
    children: React.ReactNode;
}) {
    const here = useRef<HTMLDivElement>(null);
    const [seen, setSeen] = useState(false);
    useEffect(() => {
        const node = here.current;
        if (!node || typeof IntersectionObserver === "undefined") return setSeen(true);
        const observer = new IntersectionObserver((entries) =>
            setSeen(entries.some((entry) => entry.isIntersecting))
        );
        observer.observe(node);
        return () => observer.disconnect();
    }, []);
    useEffect(() => {
        if (seen && wanted) read();
    }, [read, seen, wanted]);
    return (
        <div ref={here} id={id} className="min-h-24 min-w-0">
            {children}
        </div>
    );
}
