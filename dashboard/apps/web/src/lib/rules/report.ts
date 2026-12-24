/**
 * The words a verdict is published in, on GitHub. Pure, so what a pull request
 * is told is asserted in a test. In English: it is read on GitHub, by whoever
 * opens the pull request.
 */

import type { Violation } from "@/lib/rules/evaluate";

/** The first line of Polaris's rules comment, which is how it is found again. */
export const RULES_COMMENT_MARK = "<!-- polaris-rules -->";

/** GitHub refuses a summary or comment past 65535 characters. */
const BODY_MOST = 60_000;

/** A path comes from the pull request: in a code span it cannot mention or link. */
const code = (text: string): string => `\`${text.replace(/[`\r\n]/g, "")}\``;

export interface Verdict {
    readonly passed: boolean;
    readonly title: string;
    readonly body: string;
}

export function verdictOf(violations: readonly Violation[], rules: number): Verdict {
    if (violations.length === 0) {
        const title = rules === 0 ? "No rules to check" : `All ${rules} rules pass`;
        return { passed: true, title, body: title };
    }
    const title = `Rules broken: ${violations.length} of ${rules}`;
    const lines = violations.map(({ rule, where, unreadable }) => {
        const why = unreadable
            ? " Polaris could not read enough of the change to check this rule, so it fails."
            : "";
        const list = where.length ? `\n  ${where.map(code).join(", ")}` : "";
        return `- **${rule.name}**: ${rule.message}${why}${list}`;
    });
    const body = `${title}\n\n${lines.join("\n")}`;
    return { passed: false, title, body: body.length > BODY_MOST ? `${body.slice(0, BODY_MOST)}\n\n...` : body };
}

/** The verdict when the check itself failed: blocked, and saying so. */
export function failedVerdict(reason: string): Verdict {
    const title = "Rules could not be checked";
    return {
        passed: false,
        title,
        body: `${title}\n\n${reason}\n\nThe check fails until Polaris can read the change. Push again to retry.`
    };
}
