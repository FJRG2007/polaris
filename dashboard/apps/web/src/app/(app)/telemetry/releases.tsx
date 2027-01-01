"use client";

/**
 * A project's releases: each one a way into the issues seen in it, with whether
 * its stacks can be read, and how to make them readable when they cannot.
 */

import Link from "next/link";
import * as polls from "./telemetry-polls";
import { Tag, Trash2 } from "lucide-react";
import { runAction } from "@/lib/run-action";
import { deleteSourceMapsAction } from "./actions";
import { CopyButton } from "@/components/copy-button";
import { CodeSurface } from "@/components/code-surface";
import { useCallback, useEffect, useState } from "react";
import { RelativeTime } from "@/components/relative-time";
import { useLocale, useTranslations } from "@/components/i18n/i18n-provider";
import type { ReleaseRow } from "@/lib/telemetry/workflow-service";
import { Button, ConfirmDeleteDialog, EmptyState, Skeleton } from "@polaris/ui";

/** The commands a build runs, pointed at this server and this project. */
export function uploadSnippet(dsn: string, slug: string, release: string): string {
    const origin = dsn ? new URL(dsn).origin : "";
    return [
        `export SENTRY_URL=${origin}/api/telemetry`,
        "export SENTRY_ORG=polaris",
        `export SENTRY_PROJECT=${slug}`,
        "export SENTRY_AUTH_TOKEN=<API key>",
        "npx @sentry/cli sourcemaps inject ./dist",
        `npx @sentry/cli sourcemaps upload --release ${release} ./dist`
    ].join("\n");
}

/** A release name as it can be pasted into a shell, or a placeholder for one
 *  that cannot: it came from whatever reported. */
const shellSafe = (release: string | undefined): string =>
    release && /^[\w.@+/:-]+$/.test(release) ? release : "<release>";

function AddMaps({ snippet, open }: { snippet: string; open: boolean }) {
    const t = useTranslations("telemetry");
    return (
        <details className="rounded-lg border border-border" open={open}>
            <summary className="cursor-pointer px-3 py-2 text-sm font-medium">{t("releases.addTitle")}</summary>
            <div className="flex flex-col gap-2 border-t border-border px-3 py-3 text-xs text-muted-foreground">
                <p>{t("releases.addHint")}</p>
                <div className="flex items-start gap-2">
                    <CodeSurface
                        code={snippet}
                        language="bash"
                        ariaLabel={t("releases.addTitle")}
                        className="min-w-0 flex-1 rounded-md"
                    />
                    <CopyButton value={snippet} label={t("releases.copy")} />
                </div>
                <p>
                    {t("releases.token")}{" "}
                    <Link href="/account/api-keys" className="text-primary hover:underline">
                        {t("releases.apiKeys")}
                    </Link>
                </p>
            </div>
        </details>
    );
}

export function ReleasesScreen({
    projectId,
    project,
    readOnly,
    issuesHref
}: {
    projectId: string;
    project: { readonly dsn: string; readonly slug: string } | null;
    readOnly: boolean;
    issuesHref: (release: string) => string;
}) {
    const t = useTranslations("telemetry");
    const locale = useLocale();
    const percent = (share: number | null) =>
        new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 }).format((share ?? 0) / 100);
    const [rows, setRows] = useState<readonly ReleaseRow[] | null>(null);
    const [error, setError] = useState("");
    const [removing, setRemoving] = useState<string | null>(null);

    const load = useCallback(async () => {
        const result = await runAction(() => polls.telemetryReleases({ projectId }), setError);
        if (!result) return;
        setError(result.error ?? "");
        setRows(result.releases ?? []);
    }, [projectId]);

    useEffect(() => {
        setRows(null);
        void load();
    }, [load]);

    if (rows === null) {
        return (
            <div className="flex flex-col gap-2" aria-busy="true">
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-full" />
            </div>
        );
    }

    const unmapped = rows.find((row) => row.maps === 0);
    const help = project && !readOnly && (
        <AddMaps
            snippet={uploadSnippet(project.dsn, project.slug, shellSafe(unmapped?.release))}
            open={rows.every((row) => row.maps === 0)}
        />
    );

    return (
        <div className="flex flex-col gap-3">
            {error && (
                <p role="alert" className="text-sm text-danger">
                    {error}
                </p>
            )}
            {rows.length === 0 ? (
                <EmptyState icon={<Tag />} title={t("releases.none")} description={t("releases.noneHint")} />
            ) : (
                <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border">
                    {rows.map((row) => (
                        <li key={row.release} className="flex min-w-0 items-center gap-2 pe-2">
                            <Link
                                href={issuesHref(row.release)}
                                className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5 transition-colors hover:bg-muted"
                            >
                                <Tag className="size-3.5 shrink-0 text-muted-foreground" />
                                <span className="min-w-0 flex-1 basis-56 truncate font-mono text-sm" title={row.release}>
                                    {row.release}
                                </span>
                                {row.health?.crashFreeSessions !== null && row.health && (
                                    <span className="text-xs tabular-nums" title={t("releases.sessions", { count: row.health.sessions })}>
                                        {t("releases.crashFreeSessions", { share: percent(row.health.crashFreeSessions) })}
                                    </span>
                                )}
                                {row.health && row.health.crashFreeUsers !== null && (
                                    <span className="text-xs tabular-nums" title={t("releases.users", { count: row.health.users })}>
                                        {t("releases.crashFreeUsers", { share: percent(row.health.crashFreeUsers) })}
                                    </span>
                                )}
                                {row.health && row.health.newIssues > 0 && (
                                    <span className="text-xs tabular-nums text-danger">
                                        {t("releases.newIssues", { count: row.health.newIssues })}
                                    </span>
                                )}
                                {row.health && row.health.resolvedIssues > 0 && (
                                    <span className="text-xs tabular-nums text-muted-foreground">
                                        {t("releases.resolvedIssues", { count: row.health.resolvedIssues })}
                                    </span>
                                )}
                                <span className="text-xs text-muted-foreground">
                                    {row.maps > 0 ? t("releases.maps", { count: row.maps }) : t("releases.noMaps")}
                                </span>
                                <span className="text-xs tabular-nums text-muted-foreground">
                                    {t("releases.events", { count: row.events })}
                                </span>
                                <span className="hidden w-24 shrink-0 text-end text-xs text-muted-foreground sm:block">
                                    {row.lastSeen && <RelativeTime iso={row.lastSeen} />}
                                </span>
                            </Link>
                            {!readOnly && (
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon-sm"
                                    className={row.maps > 0 ? "shrink-0" : "invisible shrink-0"}
                                    disabled={row.maps === 0}
                                    aria-label={t("releases.removeMaps")}
                                    title={t("releases.removeMaps")}
                                    onClick={() => setRemoving(row.release)}
                                >
                                    <Trash2 className="size-3.5" />
                                </Button>
                            )}
                        </li>
                    ))}
                </ul>
            )}
            {help}
            <ConfirmDeleteDialog
                open={removing !== null}
                onOpenChange={(open) => {
                    if (!open) setRemoving(null);
                }}
                name={removing ?? ""}
                kind={t("releases.removeKind")}
                requireTyping={false}
                description={t("releases.removeBody")}
                confirmLabel={t("releases.removeConfirm")}
                onConfirm={async () => {
                    const release = removing;
                    setRemoving(null);
                    if (!release) return;
                    const result = await runAction(() => deleteSourceMapsAction({ projectId, release }), setError);
                    if (result?.error) setError(result.error);
                    else await load();
                }}
            />
        </div>
    );
}
