"use client";

/** A finding: what is wrong and where, what it reaches, how to fix it, its
 *  history, and the choice to dismiss or reopen it. */

import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { RelativeTime } from "@/components/relative-time";
import { cweUrl, fileUrl, severityVariant } from "../words";
import { CodeBlock } from "@/components/rich-text/code-block";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { dismissFindingAction, reopenFindingAction } from "../actions";
import {
    DISMISS_REASONS,
    type Category,
    type DismissReason,
    type EventKind,
    type Exploitability,
    type FindingStatus,
    type Reachability,
    type Severity
} from "@/lib/code-review/security-findings-schema";
import {
    Badge,
    Button,
    Card,
    CardBody,
    CardHeader,
    CardTitle,
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    Select,
    Textarea,
    settingType
} from "@polaris/ui";

export interface FindingView {
    id: string;
    title: string;
    explanation: string;
    evidence: string;
    category: string;
    severity: string;
    reachability: string;
    exploitability: string;
    cwe: number | null;
    path: string;
    line: number;
    headSha: string | null;
    prNumber: number | null;
    status: string;
    dismissReason: string | null;
    dismissNote: string | null;
    suggestedFix: string | null;
    fixPrompt: string;
    repoFullName: string;
    attackPath: Array<{ path: string; line: number; note?: string }>;
    blast: {
        dependencies: string[];
        consumers: string[];
        tests: string[];
        sensitive_paths: string[];
    };
    events: Array<{ id: string; kind: string; detail: string | null; createdAt: string }>;
}

const BLAST = ["dependencies", "consumers", "tests", "sensitive_paths"] as const;

export function FindingDetail({
    finding,
    canManage
}: {
    finding: FindingView;
    canManage: boolean;
}) {
    const t = useTranslations("polar");
    const router = useRouter();
    const [open, setOpen] = useState(false);
    const [reason, setReason] = useState<DismissReason>("false_positive");
    const [note, setNote] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    // The dismiss dialog opens empty.
    useEffect(() => {
        if (!open) return;
        setReason("false_positive");
        setNote("");
        setError(null);
    }, [open]);

    const act = async (run: () => Promise<{ error?: string }>) => {
        setBusy(true);
        setError(null);
        const answer = await run().catch(() => ({
            error: t("codeReview.findings.errors.failed")
        }));
        setBusy(false);
        if (answer.error) return setError(answer.error);
        setOpen(false);
        setNote("");
        router.refresh();
    };

    const link = (path: string, line: number) => (
        <a
            className="min-w-0 break-all font-mono text-primary underline"
            href={fileUrl(finding.repoFullName, finding.headSha, path, line)}
            target="_blank"
            rel="noreferrer"
        >
            {path}:{line}
        </a>
    );

    const facts: Array<[string, React.ReactNode]> = [
        [
            t("codeReview.findings.filters.category"),
            t(`codeReview.findings.category.${finding.category as Category}`)
        ],
        [
            t("codeReview.findings.filters.reachability"),
            t(`codeReview.findings.reachability.${finding.reachability as Reachability}`)
        ],
        [
            t("codeReview.findings.detail.exploitability"),
            t(`codeReview.findings.exploitability.${finding.exploitability as Exploitability}`)
        ],
        [
            "CWE",
            finding.cwe ? (
                <a
                    className="text-primary underline"
                    href={cweUrl(finding.cwe)}
                    target="_blank"
                    rel="noreferrer"
                >
                    CWE-{finding.cwe}
                </a>
            ) : (
                "-"
            )
        ],
        [
            t("codeReview.findings.filters.status"),
            t(`codeReview.findings.status.${finding.status as FindingStatus}`)
        ]
    ];

    const section = (title: string, body: React.ReactNode) => (
        <Card>
            <CardHeader>
                <CardTitle>{title}</CardTitle>
            </CardHeader>
            <CardBody className="flex min-w-0 flex-col gap-2">{body}</CardBody>
        </Card>
    );
    const prose = (text: string) => (
        <p className={`min-w-0 whitespace-pre-wrap break-words ${settingType.body}`}>{text}</p>
    );

    return (
        <div className="flex min-w-0 flex-col gap-4">
            <Link
                href="/polar/code-review/security"
                className={`w-fit text-muted-foreground hover:text-foreground ${settingType.small}`}
            >
                {t("codeReview.findings.detail.back")}
            </Link>
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <Badge variant={severityVariant(finding.severity)}>
                        {t(`codeReview.findings.severity.${finding.severity as Severity}`)}
                    </Badge>
                    <h2 className="min-w-0 break-words text-sm font-semibold">{finding.title}</h2>
                </div>
                {canManage ? (
                    finding.status === "open" ? (
                        <Button variant="secondary" disabled={busy} onClick={() => setOpen(true)}>
                            {t("codeReview.findings.dismiss.action")}
                        </Button>
                    ) : (
                        <Button
                            variant="secondary"
                            disabled={busy}
                            onClick={() =>
                                void act(() => reopenFindingAction({ findingId: finding.id }))
                            }
                        >
                            {t("codeReview.findings.dismiss.reopen")}
                        </Button>
                    )
                ) : null}
            </div>
            {error && !open ? (
                <p role="alert" className={settingType.error}>
                    {error}
                </p>
            ) : null}
            <p className={`min-w-0 break-words ${settingType.hint}`}>
                {finding.repoFullName}
                {finding.prNumber ? ` #${finding.prNumber}` : ""} - {link(finding.path, finding.line)}
            </p>
            {finding.dismissReason ? (
                <p className={settingType.hint}>
                    {t(`codeReview.findings.dismiss.${finding.dismissReason as DismissReason}`)}
                    {finding.dismissNote ? ` - ${finding.dismissNote}` : ""}
                </p>
            ) : null}
            <dl className="grid min-w-0 grid-cols-2 gap-2 sm:grid-cols-5">
                {facts.map(([label, value]) => (
                    <div key={label} className="min-w-0">
                        <dt className={settingType.hint}>{label}</dt>
                        <dd className={`break-words ${settingType.body}`}>{value}</dd>
                    </div>
                ))}
            </dl>
            {section(
                t("codeReview.findings.detail.explanation"),
                <>
                    {prose(finding.explanation)}
                    {finding.attackPath.length > 0 ? (
                        <ol className={`list-decimal ps-5 ${settingType.small}`}>
                            {finding.attackPath.map((step, index) => (
                                <li key={index} className="break-words">
                                    {link(step.path, step.line)}
                                    {step.note ? ` - ${step.note}` : ""}
                                </li>
                            ))}
                        </ol>
                    ) : null}
                </>
            )}
            {section(t("codeReview.findings.detail.evidence"), prose(finding.evidence))}
            {section(
                t("codeReview.findings.detail.blast"),
                BLAST.every((key) => finding.blast[key].length === 0) ? (
                    <p className={settingType.hint}>{t("codeReview.findings.detail.noBlast")}</p>
                ) : (
                    BLAST.filter((key) => finding.blast[key].length > 0).map((key) => (
                        <div key={key} className="min-w-0">
                            <h4 className={settingType.hint}>
                                {t(`codeReview.findings.blast.${key}`)}
                            </h4>
                            <ul className={`list-disc ps-5 ${settingType.small}`}>
                                {finding.blast[key].map((name, index) => (
                                    <li key={index} className="break-all">
                                        {name}
                                    </li>
                                ))}
                            </ul>
                        </div>
                    ))
                )
            )}
            {finding.suggestedFix
                ? section(
                      t("codeReview.findings.detail.fix"),
                      <CodeBlock code={finding.suggestedFix} language="diff" />
                  )
                : null}
            {section(
                t("codeReview.findings.detail.prompt"),
                <CodeBlock code={finding.fixPrompt} language="markdown" />
            )}
            {section(
                t("codeReview.findings.detail.history"),
                <ul className={`flex flex-col gap-1 ${settingType.small}`}>
                    {finding.events.map((event) => (
                        <li key={event.id} className="break-words">
                            {t(`codeReview.findings.history.${event.kind as EventKind}`)}{" "}
                            <RelativeTime iso={event.createdAt} />
                            {event.detail ? ` - ${event.detail}` : ""}
                        </li>
                    ))}
                </ul>
            )}
            <Dialog open={open} onOpenChange={setOpen}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>{t("codeReview.findings.dismiss.title")}</DialogTitle>
                    </DialogHeader>
                    <div className="flex min-w-0 flex-col gap-3">
                        <Select
                            value={reason}
                            onValueChange={(value) => setReason(value as DismissReason)}
                            aria-label={t("codeReview.findings.dismiss.reason")}
                            options={DISMISS_REASONS.map((value) => ({
                                value,
                                label: t(`codeReview.findings.dismiss.${value}`)
                            }))}
                        />
                        <Textarea
                            value={note}
                            maxLength={1000}
                            onChange={(event) => setNote(event.target.value)}
                            aria-label={t("codeReview.findings.dismiss.note")}
                            placeholder={t("codeReview.findings.dismiss.note")}
                        />
                        {error ? (
                            <p role="alert" className={settingType.error}>
                                {error}
                            </p>
                        ) : null}
                        <div className="flex flex-wrap justify-end gap-2">
                            <Button variant="ghost" onClick={() => setOpen(false)}>
                                {t("codeReview.findings.dismiss.cancel")}
                            </Button>
                            <Button
                                disabled={busy}
                                onClick={() =>
                                    void act(() =>
                                        dismissFindingAction({
                                            findingId: finding.id,
                                            reason,
                                            note
                                        })
                                    )
                                }
                            >
                                {t("codeReview.findings.dismiss.action")}
                            </Button>
                        </div>
                    </div>
                </DialogContent>
            </Dialog>
        </div>
    );
}
