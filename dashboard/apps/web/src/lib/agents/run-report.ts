/**
 * What a server run tells its pull request's status comment: the checklist of
 * what it is doing, and what its review found. Stored on the run, so it outlives
 * the container.
 *
 * Every string here is model output written after reading somebody's code, and
 * the comment is signed by the App: nothing in it may become a link, a mention,
 * a tag or a box.
 *
 * Server-only.
 */

import { z } from "zod";

const MAX_ROWS = 30;
const MAX_LINE = 500;

const clip = (max: number) => z.string().transform((value) => value.slice(0, max));
const checkSchema = z.object({ passed: z.boolean(), explanation: clip(MAX_LINE) });
const level = z.number().int().min(1).max(5);

const reviewSchema = z.object({
    reviewId: z.number().int().nonnegative(),
    /** The head the review read, so it is not shown as about a later one. */
    commit: z
        .string()
        .regex(/^[0-9a-f]{7,64}$/)
        .optional(),
    hasFindings: z.boolean(),
    summary: clip(1500).optional(),
    walkthrough: z
        .array(z.object({ path: clip(300), summary: clip(MAX_LINE) }))
        .transform((rows) => rows.slice(0, MAX_ROWS))
        .optional(),
    effort: level.optional(),
    risk: level.optional(),
    titleCheck: checkSchema.optional(),
    descriptionCheck: checkSchema.optional()
});

export const reportSchema = z.object({
    progress: clip(8000).optional(),
    review: reviewSchema.optional()
});

export type RunReport = z.infer<typeof reportSchema>;

/** A stored or received report, or an empty one when it does not read. */
export function parseReport(raw: string | null | undefined): RunReport {
    if (!raw) return {};
    try {
        const parsed = reportSchema.safeParse(JSON.parse(raw));
        return parsed.success ? parsed.data : {};
    } catch {
        return {};
    }
}

/** Model text on one line, shown as written. */
export function plain(text: string): string {
    return text
        .replace(/\s+/g, " ")
        .trim()
        .replace(/[&<>|@[\]`*_~\\#!]/g, (char) => `&#${char.charCodeAt(0)};`)
        .replace(/:\/\//g, "&#58;//")
        .replace(/\bwww\./gi, "www&#46;");
}

function details(summary: string, content: string): string {
    return `<details>\n<summary>${summary}</summary>\n\n${content}\n\n</details>`;
}

/** The run's checklist, its boxes kept and everything else made plain. */
export function progressBlock(progress: string | undefined, running: boolean): string | null {
    const lines = (progress ?? "")
        .split("\n")
        .map((line) => {
            const [, mark = "", rest = line] = /^\s*(- \[[ x]\] |- |\d+\. )?(.*)$/.exec(line) ?? [];
            const text = plain(rest.slice(0, MAX_LINE));
            return text ? `${mark}${text}` : "";
        })
        .filter(Boolean)
        .slice(0, MAX_ROWS);
    if (lines.length === 0) return null;
    return running ? lines.join("\n") : details("What the run did", lines.join("\n"));
}

const EFFORT = ["Trivial", "Simple", "Moderate", "Complex", "Very complex"];
const RISK = ["Minimal", "Low", "Moderate", "High", "Critical"];

/** Walkthrough, effort, merge risk and pre-merge checks, as far as the run
 *  reported them. */
export function reviewSections(review: RunReport["review"]): string[] {
    if (!review) return [];
    const sections: string[] = [];
    if (review.risk)
        sections.push(`**Merge risk:** ${RISK[review.risk - 1]} (${review.risk}/5)`);
    const walk: string[] = [];
    if (review.summary) walk.push(plain(review.summary));
    if (review.walkthrough?.length) {
        const rows = review.walkthrough.map((row) => `| ${plain(row.path)} | ${plain(row.summary)} |`);
        walk.push(["**Changes**", "", "| Layer / File(s) | Summary |", "| :-- | :-- |", ...rows].join("\n"));
    }
    if (review.effort)
        walk.push(
            `**Estimated code review effort:** ${review.effort}/5 (${EFFORT[review.effort - 1]})`
        );
    if (walk.length) sections.push(details("Walkthrough", walk.join("\n\n")));
    const checks = [
        ["Title check", review.titleCheck],
        ["Description check", review.descriptionCheck]
    ] as const;
    const made = checks.flatMap(([name, check]) => (check ? [{ name, ...check }] : []));
    if (made.length) {
        const failed = made.filter((check) => !check.passed).length;
        const rows = made.map(
            (check) =>
                `| ${check.name} | ${check.passed ? "Passed" : "Warning"} | ${plain(check.explanation)} |`
        );
        sections.push(
            details(
                `Pre-merge checks: ${made.length - failed} passed, ${failed} warning${failed === 1 ? "" : "s"}`,
                ["| Check | Result | Explanation |", "| :-- | :-- | :-- |", ...rows].join("\n")
            )
        );
    }
    return sections;
}
