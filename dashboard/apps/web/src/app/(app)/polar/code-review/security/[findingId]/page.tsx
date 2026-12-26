/** One security finding in full. */

import { z } from "zod";
import { securityRepos } from "@/app/(app)/polar/code-review/security/repos";
import { notFound } from "next/navigation";
import { requireCodeReviewAccess } from "@/app/(app)/polar/code-review/access";
import { FindingDetail } from "./finding-detail";
import { readFinding } from "@/lib/code-review/security-findings";

export const dynamic = "force-dynamic";

const strings = z.array(z.string()).catch([]);
const blastSchema = z
    .object({
        dependencies: strings,
        consumers: strings,
        tests: strings,
        sensitive_paths: strings
    })
    .catch({ dependencies: [], consumers: [], tests: [], sensitive_paths: [] });
const pathSchema = z
    .array(z.object({ path: z.string(), line: z.number(), note: z.string().optional() }))
    .catch([]);

export default async function Page({ params }: { params: Promise<{ findingId: string }> }) {
    const { findingId } = await params;
    const { user, canManage } = await requireCodeReviewAccess();
    if (!z.string().uuid().safeParse(findingId).success) notFound();
    const repos = await securityRepos(user);
    const found = await readFinding(
        repos.map((repo) => repo.id),
        findingId
    );
    if (!found) notFound();
    const { repo, events, attackPath, blastRadius, ...finding } = found;
    return (
        <FindingDetail
            canManage={canManage}
            finding={{
                id: finding.id,
                title: finding.title,
                explanation: finding.explanation,
                evidence: finding.evidence,
                category: finding.category,
                severity: finding.severity,
                reachability: finding.reachability,
                exploitability: finding.exploitability,
                cwe: finding.cwe,
                path: finding.path,
                line: finding.line,
                headSha: finding.headSha,
                prNumber: finding.prNumber,
                status: finding.status,
                dismissReason: finding.dismissReason,
                dismissNote: finding.dismissNote,
                suggestedFix: finding.suggestedFix,
                fixPrompt: finding.fixPrompt,
                repoFullName: repo.repoFullName,
                attackPath: pathSchema.parse(attackPath ?? []),
                blast: blastSchema.parse(blastRadius ?? {}),
                events: events.map((event) => ({
                    id: event.id,
                    kind: event.kind,
                    detail: event.detail,
                    createdAt: event.createdAt.toISOString()
                }))
            }}
        />
    );
}
