"use client";

/**
 * One session's own history, opened from its row on the sessions screen. Where
 * this provider is absent, the row's activity control stays a link to the log.
 */

import Link from "next/link";
import type { AuditEntry } from "@/lib/audit-query";
import { mergeAdjacent } from "@/lib/audit-collapse";
import { AuditTimeline } from "@/components/audit-timeline";
import { useLiveResource } from "@/components/use-live-resource";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { createContext, useContext, useState, type ReactNode } from "react";
import {
    Button,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle
} from "@polaris/ui";

export interface OpenSession {
    readonly id: string;
    /** What the row calls the session. */
    readonly device: string;
}

const SessionDetail = createContext<((session: OpenSession) => void) | null>(null);

/** Opens a session's timeline, or null where there is no dialog to open it in. */
export function useSessionDetail(): ((session: OpenSession) => void) | null {
    return useContext(SessionDetail);
}

export function SessionDetailProvider({ children }: { children: ReactNode }) {
    const t = useTranslations("components");
    const [session, setSession] = useState<OpenSession | null>(null);
    return (
        <SessionDetail.Provider value={setSession}>
            {children}
            <Dialog open={session !== null} onOpenChange={(open) => !open && setSession(null)}>
                <DialogContent className="max-w-2xl">
                    <DialogHeader>
                        <DialogTitle className="truncate">
                            {t("sessionDetail.title", { device: session?.device ?? "" })}
                        </DialogTitle>
                        <DialogDescription>{t("sessionDetail.description")}</DialogDescription>
                    </DialogHeader>
                    {session ? <Timeline key={session.id} id={session.id} /> : null}
                </DialogContent>
            </Dialog>
        </SessionDetail.Provider>
    );
}

interface Page {
    items: AuditEntry[];
    nextCursor: string | null;
}

function Timeline({ id }: { id: string }) {
    const t = useTranslations("components");
    const [older, setOlder] = useState<AuditEntry[]>([]);
    const [cursor, setCursor] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [failed, setFailed] = useState(false);
    const endpoint = `/api/account/activity?session=${encodeURIComponent(id)}`;
    const { data, loading, error } = useLiveResource<Page>({
        url: endpoint,
        cacheKey: `account.session.${id}`,
        intervalMs: 30_000,
        paused: older.length > 0,
        select: (body) => {
            const page = body as Partial<Page>;
            return {
                items: Array.isArray(page.items) ? page.items : [],
                nextCursor: typeof page.nextCursor === "string" ? page.nextCursor : null
            };
        }
    });
    const next = older.length > 0 ? cursor : (data?.nextCursor ?? null);

    async function loadOlder() {
        if (!next || busy) return;
        setBusy(true);
        setFailed(false);
        try {
            const response = await fetch(`${endpoint}&cursor=${encodeURIComponent(next)}`, {
                cache: "no-store"
            });
            if (!response.ok) throw new Error(String(response.status));
            const body = (await response.json()) as Page;
            setOlder((held) => [...held, ...body.items]);
            setCursor(body.nextCursor);
        } catch {
            setFailed(true);
        } finally {
            setBusy(false);
        }
    }

    return (
        <div className="flex max-h-[60vh] min-w-0 flex-col gap-3 overflow-y-auto overscroll-contain">
            <AuditTimeline
                entries={mergeAdjacent([...(data?.items ?? []), ...older])}
                loading={loading}
                error={error}
                emptyLabel={t("sessionDetail.empty")}
            />
            {next ? (
                <Button variant="ghost" size="sm" disabled={busy} onClick={() => void loadOlder()}>
                    {busy ? t("auditFeed.loadingOlder") : t("auditFeed.loadOlder")}
                </Button>
            ) : null}
            {failed ? (
                <p className="text-center text-sm text-danger">{t("auditFeed.olderFailed")}</p>
            ) : null}
            <Link
                href={`/account/activity?session=${id}`}
                className="self-center text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
            >
                {t("sessionDetail.openInActivity")}
            </Link>
        </div>
    );
}
