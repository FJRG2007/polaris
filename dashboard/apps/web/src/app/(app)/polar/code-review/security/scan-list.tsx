"use client";

/** Each repository's latest codebase scan, with its risk level, the attack
 *  surface it mapped, and buttons to scan now. */

import { scanNowAction } from "./actions";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { fileUrl, riskVariant } from "./words";
import { RelativeTime } from "@/components/relative-time";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { RepoScanState } from "@/lib/code-review/security-scan";
import type { Exposure, RiskLevel } from "@/lib/code-review/security-findings-schema";
import {
    Badge,
    Button,
    Card,
    CardBody,
    CardHeader,
    CardTitle,
    EmptyState,
    settingType
} from "@polaris/ui";

const POLL_MS = 10_000;

const running = (scan?: RepoScanState) => scan?.state === "queued" || scan?.state === "running";

export function ScanList({
    repos,
    scans,
    canManage
}: {
    repos: Array<{ id: string; repoFullName: string; enabled: boolean }>;
    scans: RepoScanState[];
    canManage: boolean;
}) {
    const t = useTranslations("polar");
    const router = useRouter();
    const [busy, setBusy] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const byRepo = new Map(scans.map((scan) => [scan.repoId, scan]));
    const active = scans.some(running);

    useEffect(() => {
        if (!active) return;
        const timer = setInterval(() => router.refresh(), POLL_MS);
        return () => clearInterval(timer);
    }, [active, router]);

    const start = async (repoId: string, scope: "deep" | "delta") => {
        setBusy(repoId);
        setError(null);
        const answer = await scanNowAction({ repoId, scope }).catch(() => ({
            error: t("codeReview.findings.errors.failed")
        }));
        setBusy(null);
        if (answer.error) setError(answer.error);
        router.refresh();
    };

    const status = (scan: RepoScanState) => {
        if (running(scan)) return t("codeReview.findings.scans.running");
        if (scan.complete) return t("codeReview.findings.scans.done");
        return t("codeReview.findings.scans.unfinished");
    };

    return (
        <Card>
            <CardHeader>
                <CardTitle>{t("codeReview.findings.scans.title")}</CardTitle>
            </CardHeader>
            <CardBody className="flex flex-col gap-3">
                {error ? (
                    <p role="alert" className={settingType.error}>
                        {error}
                    </p>
                ) : null}
                {repos.length === 0 ? (
                    <EmptyState bare title={t("codeReview.findings.scans.empty")} />
                ) : (
                    <ul className="flex max-h-96 min-w-0 flex-col gap-3 overflow-y-auto overscroll-contain">
                        {repos.map((repo) => {
                            const scan = byRepo.get(repo.id);
                            return (
                                <li key={repo.id} className="flex min-w-0 flex-col gap-1">
                                    <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                                            <span
                                                className={`min-w-0 truncate ${settingType.body}`}
                                                title={repo.repoFullName}
                                            >
                                                {repo.repoFullName}
                                            </span>
                                            {scan?.riskLevel ? (
                                                <Badge variant={riskVariant(scan.riskLevel)}>
                                                    {t(
                                                        `codeReview.findings.risk.${scan.riskLevel as RiskLevel}`
                                                    )}
                                                </Badge>
                                            ) : null}
                                        </div>
                                        {canManage && repo.enabled ? (
                                            <div className="flex shrink-0 gap-2">
                                                <Button
                                                    size="sm"
                                                    variant="secondary"
                                                    disabled={busy !== null || running(scan)}
                                                    onClick={() => void start(repo.id, "deep")}
                                                >
                                                    {t("codeReview.findings.scans.now")}
                                                </Button>
                                                <Button
                                                    size="sm"
                                                    variant="ghost"
                                                    disabled={
                                                        busy !== null || running(scan) || !scan
                                                    }
                                                    onClick={() => void start(repo.id, "delta")}
                                                >
                                                    {t("codeReview.findings.scans.changes")}
                                                </Button>
                                            </div>
                                        ) : null}
                                    </div>
                                    <p className={settingType.hint}>
                                        {scan ? (
                                            <>
                                                {status(scan)} <RelativeTime iso={scan.createdAt} />
                                                {scan.riskReason ? ` - ${scan.riskReason}` : null}
                                            </>
                                        ) : (
                                            t("codeReview.findings.scans.never")
                                        )}
                                    </p>
                                    {scan && scan.surface.length > 0 ? (
                                        <details>
                                            <summary className={`cursor-pointer ${settingType.small}`}>
                                                {t("codeReview.findings.surface.title", {
                                                    count: scan.surface.length
                                                })}
                                            </summary>
                                            <ul className="mt-1 flex max-h-64 min-w-0 flex-col gap-1 overflow-y-auto overscroll-contain">
                                                {scan.surface.map((entry, index) => (
                                                    <li
                                                        key={index}
                                                        className={`flex min-w-0 flex-wrap items-center gap-2 ${settingType.small}`}
                                                    >
                                                        <Badge
                                                            variant={
                                                                entry.exposure === "public"
                                                                    ? "warning"
                                                                    : "neutral"
                                                            }
                                                        >
                                                            {t(
                                                                `codeReview.findings.surface.${entry.exposure as Exposure}`
                                                            )}
                                                        </Badge>
                                                        <span className="min-w-0 break-words">
                                                            {entry.kind}: {entry.name}
                                                        </span>
                                                        <a
                                                            className="min-w-0 break-all font-mono text-primary underline"
                                                            href={fileUrl(
                                                                repo.repoFullName,
                                                                scan.headSha,
                                                                entry.path,
                                                                entry.line
                                                            )}
                                                            target="_blank"
                                                            rel="noreferrer"
                                                        >
                                                            {entry.path}
                                                            {entry.line ? `:${entry.line}` : ""}
                                                        </a>
                                                    </li>
                                                ))}
                                            </ul>
                                        </details>
                                    ) : null}
                                </li>
                            );
                        })}
                    </ul>
                )}
            </CardBody>
        </Card>
    );
}
