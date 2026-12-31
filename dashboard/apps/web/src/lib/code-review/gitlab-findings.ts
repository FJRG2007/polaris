/**
 * A GitLab review's findings: what the model is asked to answer, where each one
 * can sit on the diff, and how it reads there. Pure.
 *
 * Positions follow GitLab's discussions API: an added line is named by
 * `new_line` alone, a removed one by `old_line` alone, an unchanged one by both.
 */

import { z } from "zod";
import type { GitlabChange } from "@/lib/code-review/gitlab-api";

export const SEVERITIES = ["critical", "major", "minor", "nit"] as const;

/** GitLab's suggestion reaches at most this many lines above the comment. */
export const SUGGESTION_REACH = 100;

const findingSchema = z.object({
    path: z.string().min(1).max(400),
    line: z.number().int().positive(),
    startLine: z.number().int().positive().nullish(),
    side: z.enum(["LEFT", "RIGHT"]).catch("RIGHT"),
    severity: z.enum(SEVERITIES).catch("minor"),
    title: z.string().min(1).max(200),
    body: z.string().max(4000).default(""),
    suggestion: z.string().max(8000).nullish(),
    evidence: z.string().max(2000).default("")
});

export type ModelFinding = z.infer<typeof findingSchema>;

export interface ModelReview {
    summary: string;
    findings: ModelFinding[];
    /** The earlier findings the model says are fixed, by their number. */
    fixed: number[];
}

/** The most findings one review posts. */
export const FINDINGS_MAX = 40;

/** The model's answer, or null when it is not the JSON asked for. A finding
 *  that does not read is left out alone, not the review with it. */
export function parseModelReview(text: string): ModelReview | null {
    const from = text.indexOf("{");
    const to = text.lastIndexOf("}");
    if (from < 0 || to <= from) return null;
    let raw: unknown;
    try {
        raw = JSON.parse(text.slice(from, to + 1));
    } catch {
        return null;
    }
    const outer = z
        .object({
            summary: z.string().default(""),
            findings: z.array(z.unknown()).default([]),
            fixed: z.array(z.number().int()).catch([]).default([])
        })
        .safeParse(raw);
    if (!outer.success) return null;
    return {
        summary: outer.data.summary.slice(0, 6000),
        findings: outer.data.findings
            .flatMap((one) => {
                const parsed = findingSchema.safeParse(one);
                return parsed.success ? [parsed.data] : [];
            })
            .slice(0, FINDINGS_MAX),
        fixed: outer.data.fixed
    };
}

export const ANSWER_SHAPE = [
    "Answer with one JSON object and nothing else:",
    '{"summary": "one short paragraph", "findings": [{"path": "file", "line": 12, "startLine": 10, "side": "RIGHT", "severity": "critical|major|minor|nit", "title": "short", "body": "what breaks and why", "suggestion": "replacement for lines startLine to line, only when exact", "evidence": "a line of the file copied exactly"}], "fixed": [1]}',
    "`line` is the line number in the new file (`side` RIGHT), or in the old file for a removed line (`side` LEFT).",
    "`fixed` lists the numbers of the earlier findings the change has fixed. Leave it empty when there are none."
].join("\n");

export interface LinePosition {
    oldLine?: number;
    newLine?: number;
}

export interface DiffLines {
    right: Map<number, LinePosition>;
    left: Map<number, LinePosition>;
}

/** Where every line a unified diff shows can be commented. */
export function diffPositions(diff: string): DiffLines {
    const right = new Map<number, LinePosition>();
    const left = new Map<number, LinePosition>();
    let oldLine = 0;
    let newLine = 0;
    let inHunk = false;
    for (const line of diff.split("\n")) {
        const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
        if (header) {
            oldLine = Number(header[1]);
            newLine = Number(header[2]);
            inHunk = true;
            continue;
        }
        if (!inHunk) continue;
        if (line.startsWith("+")) {
            right.set(newLine, { newLine });
            newLine += 1;
        } else if (line.startsWith("-")) {
            left.set(oldLine, { oldLine });
            oldLine += 1;
        } else if (line.startsWith(" ")) {
            const both = { oldLine, newLine };
            right.set(newLine, both);
            left.set(oldLine, both);
            oldLine += 1;
            newLine += 1;
        }
    }
    return { right, left };
}

export interface DiffRefs {
    baseSha: string;
    startSha: string;
    headSha: string;
}

/** The `position` of a diff discussion, or null when the line is not on the diff. */
export function positionFor(
    changes: readonly GitlabChange[],
    refs: DiffRefs,
    finding: { path: string; line: number; side: "LEFT" | "RIGHT" }
): Record<string, string | number> | null {
    const change = changes.find((one) => one.path === finding.path);
    if (!change) return null;
    const lines = diffPositions(change.diff);
    const at = (finding.side === "LEFT" ? lines.left : lines.right).get(finding.line);
    if (!at) return null;
    return {
        position_type: "text",
        base_sha: refs.baseSha,
        start_sha: refs.startSha,
        head_sha: refs.headSha,
        old_path: change.oldPath ?? change.path,
        new_path: change.path,
        ...(at.oldLine === undefined ? {} : { old_line: at.oldLine }),
        ...(at.newLine === undefined ? {} : { new_line: at.newLine })
    };
}

/** Text the model wrote, kept from reaching people or starting quick actions. */
export function safeMarkdown(text: string): string {
    return (
        text
            // A line starting with a slash is a GitLab quick action.
            .replace(/^([ \t]*)\/(?=[a-z_]+)/gim, "$1\\/")
            // A mention would notify somebody the model named.
            .replace(/(^|[^\w`])@(?=\w)/g, "$1@\u200b")
            .replace(/<!--/g, "&lt;!--")
    );
}

/** A finding as its discussion reads. The suggestion, when it fits, replaces
 *  the lines from `startLine` to the line the comment sits on. */
export function findingNote(finding: ModelFinding, offered: boolean): string {
    const parts = [
        `**${safeMarkdown(finding.title.replace(/\s+/g, " "))}** (${finding.severity})`,
        safeMarkdown(finding.body)
    ];
    if (finding.suggestion !== null && finding.suggestion !== undefined) {
        const text = finding.suggestion.replace(/\r\n/g, "\n").replace(/\n$/, "");
        const fence = "`".repeat(
            Math.max(3, ...[...text.matchAll(/`{3,}/g)].map((run) => run[0].length + 1))
        );
        const above = finding.line - (finding.startLine ?? finding.line);
        parts.push(
            offered && above >= 0 && above <= SUGGESTION_REACH
                ? `${fence}suggestion:-${above}+0\n${text}\n${fence}`
                : `Suggested change, to apply by hand:\n\n${fence}\n${text}\n${fence}`
        );
    }
    return parts.filter(Boolean).join("\n\n");
}
