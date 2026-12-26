/**
 * Security findings: what a run's report stores, what the Security page reads,
 * and what a person can do to one. Every read is scoped to a list of repository
 * ids the caller already holds, and is bounded.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { createHash } from "node:crypto";
import {
    SURFACE_MOST,
    severityRank,
    type DismissReason,
    type EventKind,
    type FindingFilters,
    type ReportedFinding,
    type SecurityReport,
    type Severity
} from "@/lib/code-review/security-findings-schema";

export const FINDINGS_PAGE_SIZE = 30;
/** The history one finding keeps. */
const EVENTS_KEPT = 50;
const RECENT_DAYS = 30;

/**
 * Text a run wrote, with credentials and the run's own checkout paths taken out
 * before it is kept. Narrow on purpose: these fields carry code and diffs, so
 * only a recognizable key, or a literal assigned to a secret's name, is masked.
 */
export function clean(text: string): string {
    return text
        .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, "[redacted]")
        .replace(/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|AKIA[0-9A-Z]{16}|sk-[A-Za-z0-9_-]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,})/g, "[redacted]")
        .replace(/([a-z][a-z0-9+.-]{0,32}:\/\/)[^/\s:@]{1,256}:[^/\s@]{1,256}@/gi, "$1[redacted]@")
        .replace(/((?:key|token|secret|password|passwd|credential)[\w-]{0,32}["']?\s{0,4}[:=]\s{0,4})(["'`])[^"'`\r\n]{8,512}\2/gi, "$1$2[redacted]$2")
        .replace(/\/(?:workspace|home\/runner\/work\/[^/\s]{1,100}\/[^/\s]{1,100}|tmp\/polaris[\w-]{0,40})\//g, "");
}

export function fingerprintOf(finding: ReportedFinding): string {
    return createHash("sha256")
        .update(
            [finding.category, finding.cwe ?? "", finding.path, finding.quote_hash].join("\n")
        )
        .digest("hex");
}

async function note(findingId: string, kind: EventKind, detail: string | null, actorId?: string) {
    await prisma.codeSecurityFindingEvent.create({
        data: { findingId, kind, detail, actorId: actorId ?? null }
    });
    const stale = await prisma.codeSecurityFindingEvent.findMany({
        where: { findingId },
        orderBy: { createdAt: "desc" },
        skip: EVENTS_KEPT,
        select: { id: true }
    });
    if (stale.length > 0)
        await prisma.codeSecurityFindingEvent.deleteMany({
            where: { id: { in: stale.map((event) => event.id) } }
        });
}

export interface ReportingRun {
    runId: string;
    repoId: string;
}

/**
 * Keep what a run reported. The scope comes from the run, never from the body:
 * a scan row made at dispatch, or else the pull request the run is reviewing.
 * Null when the run is neither.
 */
export async function recordSecurityReport(
    caller: ReportingRun,
    report: SecurityReport,
    now = new Date()
): Promise<{ recorded: number; resolved: number } | null> {
    let scan = await prisma.codeSecurityScan.findUnique({
        where: { runId: caller.runId },
        select: { id: true, scope: true, prNumber: true, headSha: true }
    });
    if (!scan) {
        const run = await prisma.agentRun.findUnique({
            where: { id: caller.runId },
            select: { prNumber: true, headSha: true }
        });
        if (!run?.prNumber) return null;
        scan = await prisma.codeSecurityScan.create({
            data: {
                repoId: caller.repoId,
                runId: caller.runId,
                scope: "pull",
                prNumber: run.prNumber,
                headSha: run.headSha
            },
            select: { id: true, scope: true, prNumber: true, headSha: true }
        });
    }
    const headSha = report.head_sha ?? scan.headSha;
    const prNumber = scan.scope === "pull" ? scan.prNumber : null;

    let recorded = 0;
    for (const finding of report.findings) {
        const fingerprint = fingerprintOf(finding);
        const severity: Severity = finding.reachability === "none" ? "low" : finding.severity;
        const fields = {
            title: clean(finding.title),
            explanation: clean(finding.explanation),
            category: finding.category,
            severity,
            severityRank: severityRank(severity),
            reachability: finding.reachability,
            exploitability: finding.exploitability,
            cwe: finding.cwe ?? null,
            path: finding.path,
            line: finding.line,
            attackPath: finding.attack_path.map((step) => ({
                ...step,
                ...(step.note ? { note: clean(step.note) } : {})
            })),
            blastRadius: finding.blast_radius,
            suggestedFix: finding.suggested_fix ? clean(finding.suggested_fix) : null,
            fixPrompt: clean(finding.fix_prompt),
            evidence: clean(finding.verification.evidence),
            headSha,
            lastSeenAt: now
        };
        const held = await prisma.codeSecurityFinding.findUnique({
            where: { repoId_fingerprint: { repoId: caller.repoId, fingerprint } },
            select: { id: true, status: true, prNumber: true }
        });
        if (!held) {
            const made = await prisma.codeSecurityFinding.create({
                data: { ...fields, repoId: caller.repoId, fingerprint, prNumber, firstSeenAt: now },
                select: { id: true }
            });
            await note(made.id, "found", null);
        } else {
            const reopened = held.status === "fixed";
            await prisma.codeSecurityFinding.update({
                where: { id: held.id },
                data: {
                    ...fields,
                    // Once the default branch has it, it is not a pull request's.
                    prNumber: prNumber === null ? null : held.prNumber,
                    // A dismissal stands; only a fixed one comes back.
                    ...(reopened ? { status: "open", statusChangedAt: now } : {})
                }
            });
            await note(held.id, reopened ? "reopened" : "seen", null);
        }
        recorded += 1;
    }

    let resolved = 0;
    for (const gone of report.resolved) {
        const changed = await prisma.codeSecurityFinding.updateMany({
            where: {
                id: gone.id,
                repoId: caller.repoId,
                status: "open",
                // A pull request's run speaks only for that pull request.
                ...(prNumber === null ? {} : { prNumber })
            },
            data: { status: "fixed", statusChangedAt: now }
        });
        if (changed.count === 0) continue;
        await note(gone.id, "fixed", clean(gone.evidence));
        resolved += 1;
    }

    await prisma.codeSecurityScan.update({
        where: { id: scan.id },
        data: {
            headSha,
            riskLevel: report.risk.level,
            riskReason: clean(report.risk.reason),
            ...(report.attack_surface.length > 0
                ? { attackSurface: report.attack_surface.slice(0, SURFACE_MOST) }
                : {}),
            ...(report.complete ? { completedAt: now } : {})
        }
    });
    return { recorded, resolved };
}

const ROW_SELECT = {
    id: true,
    repoId: true,
    title: true,
    category: true,
    severity: true,
    severityRank: true,
    reachability: true,
    exploitability: true,
    cwe: true,
    path: true,
    line: true,
    status: true,
    prNumber: true,
    lastSeenAt: true,
    repo: { select: { repoFullName: true } }
} as const;

export interface FindingRow {
    id: string;
    repoFullName: string;
    title: string;
    category: string;
    severity: string;
    reachability: string;
    exploitability: string;
    cwe: number | null;
    path: string;
    line: number;
    status: string;
    prNumber: number | null;
    lastSeenAt: string;
}

export interface FindingsPage {
    rows: FindingRow[];
    next: string | null;
}

/** A page of findings, most severe first, newest first within a severity. */
export async function listFindings(
    repoIds: readonly string[],
    filters: FindingFilters
): Promise<FindingsPage> {
    const scope = filters.repoId ? repoIds.filter((id) => id === filters.repoId) : repoIds;
    if (scope.length === 0) return { rows: [], next: null };
    const [rank, after] = filters.cursor ? filters.cursor.split(":") : [null, null];
    const rows = await prisma.codeSecurityFinding.findMany({
        where: {
            repoId: { in: [...scope] },
            ...(filters.status ? { status: filters.status } : {}),
            ...(filters.severity ? { severity: filters.severity } : {}),
            ...(filters.category ? { category: filters.category } : {}),
            ...(filters.reachability ? { reachability: filters.reachability } : {}),
            ...(rank && after
                ? {
                      OR: [
                          { severityRank: { lt: Number(rank) } },
                          { severityRank: Number(rank), id: { lt: after } }
                      ]
                  }
                : {})
        },
        orderBy: [{ severityRank: "desc" }, { id: "desc" }],
        take: FINDINGS_PAGE_SIZE + 1,
        select: ROW_SELECT
    });
    const page = rows.slice(0, FINDINGS_PAGE_SIZE);
    const last = page.at(-1);
    return {
        rows: page.map(({ repo, repoId: _repoId, severityRank: _rank, lastSeenAt, ...row }) => ({
            ...row,
            repoFullName: repo.repoFullName,
            lastSeenAt: lastSeenAt.toISOString()
        })),
        next: rows.length > FINDINGS_PAGE_SIZE && last ? `${last.severityRank}:${last.id}` : null
    };
}

export interface FindingTotals {
    open: Record<Severity, number>;
    /** Over the last thirty days. */
    found: number;
    fixed: number;
    dismissed: number;
}

export async function findingTotals(
    repoIds: readonly string[],
    now = new Date()
): Promise<FindingTotals> {
    const totals: FindingTotals = {
        open: { critical: 0, high: 0, medium: 0, low: 0 },
        found: 0,
        fixed: 0,
        dismissed: 0
    };
    if (repoIds.length === 0) return totals;
    const inScope = { repoId: { in: [...repoIds] } };
    const since = new Date(now.getTime() - RECENT_DAYS * 24 * 60 * 60 * 1000);
    const [open, found, closed] = await Promise.all([
        prisma.codeSecurityFinding.groupBy({
            by: ["severity"],
            where: { ...inScope, status: "open" },
            _count: { _all: true }
        }),
        prisma.codeSecurityFinding.count({ where: { ...inScope, firstSeenAt: { gte: since } } }),
        prisma.codeSecurityFinding.groupBy({
            by: ["status"],
            where: {
                ...inScope,
                status: { in: ["fixed", "dismissed"] },
                statusChangedAt: { gte: since }
            },
            _count: { _all: true }
        })
    ]);
    for (const group of open) {
        if (Object.hasOwn(totals.open, group.severity))
            totals.open[group.severity as Severity] = group._count._all;
    }
    totals.found = found;
    for (const group of closed) {
        if (group.status === "fixed") totals.fixed = group._count._all;
        if (group.status === "dismissed") totals.dismissed = group._count._all;
    }
    return totals;
}

export async function readFinding(repoIds: readonly string[], findingId: string) {
    return prisma.codeSecurityFinding.findFirst({
        where: { id: findingId, repoId: { in: [...repoIds] } },
        include: {
            repo: { select: { repoFullName: true } },
            events: { orderBy: { createdAt: "desc" }, take: EVENTS_KEPT }
        }
    });
}

/** Dismiss an open finding, saying why. False when it is not one of these
 *  repositories' open findings. */
export async function dismissFinding(
    repoIds: readonly string[],
    userId: string,
    findingId: string,
    reason: DismissReason,
    text: string
): Promise<boolean> {
    const changed = await prisma.codeSecurityFinding.updateMany({
        where: { id: findingId, repoId: { in: [...repoIds] }, status: "open" },
        data: {
            status: "dismissed",
            dismissReason: reason,
            dismissNote: text || null,
            dismissedById: userId,
            statusChangedAt: new Date()
        }
    });
    if (changed.count === 0) return false;
    await note(findingId, "dismissed", text || null, userId);
    return true;
}

export async function reopenFinding(
    repoIds: readonly string[],
    userId: string,
    findingId: string
): Promise<boolean> {
    const changed = await prisma.codeSecurityFinding.updateMany({
        where: { id: findingId, repoId: { in: [...repoIds] }, status: { not: "open" } },
        data: {
            status: "open",
            dismissReason: null,
            dismissNote: null,
            dismissedById: null,
            statusChangedAt: new Date()
        }
    });
    if (changed.count === 0) return false;
    await note(findingId, "reopened", null, userId);
    return true;
}

/**
 * The security line a pull request's status comment can carry, or null when no
 * security pass has run on it. Only the level, the run's reason and a count:
 * the findings themselves stay in Polaris and in the review.
 */
export async function securityRiskLine(repoId: string, prNumber: number): Promise<string | null> {
    const scan = await prisma.codeSecurityScan.findFirst({
        where: { repoId, prNumber, riskLevel: { not: null } },
        orderBy: { createdAt: "desc" },
        select: { riskLevel: true, riskReason: true }
    });
    if (!scan?.riskLevel) return null;
    const open = await prisma.codeSecurityFinding.count({
        where: { repoId, prNumber, status: "open" }
    });
    const level = scan.riskLevel.charAt(0).toUpperCase() + scan.riskLevel.slice(1);
    // One line of plain text: no markup, links or mentions from the model.
    const reason = (scan.riskReason ?? "")
        .replace(/\s+/g, " ")
        .replace(/[<>[\]`|]/g, "")
        .replace(/@(?=\w)/g, "")
        .replace(/https?:\/\/\S+/g, "")
        .trim();
    const count = open === 1 ? "1 open security finding." : `${open} open security findings.`;
    return `**Security risk: ${level}.** ${reason}${reason && !/[.!?]$/.test(reason) ? "." : ""} ${count}`.replace(
        /\s+/g,
        " "
    );
}
